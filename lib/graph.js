/**
 * Microsoft Graph mail operations over HTTPS: send, list, search, read, attachments.
 *
 * Graph is the only headless path that both sends and reads an Outlook mailbox:
 * SMTP AUTH is disabled on many personal accounts, and IMAP cannot send at all.
 * Everything here is plain `fetch` on port 443.
 */

const GRAPH = 'https://graph.microsoft.com/v1.0';
const TIMEOUT_MS = 30_000;
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export class GraphError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.name = 'GraphError';
    this.status = status;
    this.code = code;
  }
}

/** A Graph call that refreshes the token once if it has been revoked. */
async function request(path, { method = 'GET', body, token, retryToken, signal, accept, redirect } = {}) {
  const url = path.startsWith('https://') ? path : GRAPH + path;
  const attempt = async (accessToken) => {
    let response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(accept ? { accept } : {}),
        },
        ...(body === undefined ? {} : { body }),
        ...(redirect ? { redirect } : {}),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new GraphError(`Could not reach Microsoft Graph: ${error instanceof Error ? error.message : String(error)}`);
    }
    return response;
  };

  let response = await attempt(token);
  if (response.status === 401 && retryToken) {
    // A 401 is the only unambiguous "this token is dead" signal; minting a new
    // one and retrying once is what keeps a long-lived session working when
    // Microsoft revokes an access token early.
    await response.body?.cancel().catch(() => {});
    response = await attempt(await retryToken());
  }
  return response;
}

async function call(path, options) {
  const response = await request(path, options);
  if (response.status === 204) return undefined;

  const text = await response.text();
  let doc;
  try {
    doc = text ? JSON.parse(text) : undefined;
  } catch {
    doc = undefined;
  }

  if (!response.ok) {
    const message = doc?.error?.message
      ? String(doc.error.message).slice(0, 400)
      : (text.slice(0, 400) || `HTTP ${response.status}`);
    throw new GraphError(message, { status: response.status, code: doc?.error?.code });
  }
  return doc;
}

/** Encode one address list for the `toRecipients` shape. */
function recipients(value) {
  if (!value) return undefined;
  const list = Array.isArray(value) ? value : String(value).split(/[,;]/);
  const addresses = list
    .map(item => String(item).trim())
    .filter(Boolean)
    .map(address => ({ emailAddress: { address } }));
  return addresses.length ? addresses : undefined;
}

const IMAGE_EXTENSION = { png: 'png', jpeg: 'jpg', jpg: 'jpg', gif: 'gif', webp: 'webp' };

/**
 * Move every `data:` image in the HTML into an inline attachment and point the
 * markup at it with a `cid:` reference.
 *
 * Gmail (web and apps) refuses to render images embedded as data URLs, so a
 * logo stored that way arrives as a broken image there, while Outlook shows it.
 * An inline attachment referenced by Content-ID renders in every client. The
 * same image used twice is attached once.
 */
export function inlineDataImages(html) {
  const attachments = [];
  const byData = new Map();
  const rewritten = String(html).replace(
    /(<img\b[^>]*?\bsrc\s*=\s*)(["'])data:image\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)\2/gi,
    (match, before, quote, subtype, data) => {
      const type = subtype.toLowerCase();
      const extension = IMAGE_EXTENSION[type];
      // SVG and exotic formats are not reliably displayed by mail clients; leave them alone.
      if (!extension) return match;
      const bytes = data.replace(/\s+/g, '');
      let id = byData.get(bytes);
      if (!id) {
        id = `img${attachments.length + 1}-${Math.random().toString(36).slice(2, 10)}@dsh`;
        byData.set(bytes, id);
        attachments.push({
          '@odata.type': '#microsoft.graph.fileAttachment',
          name: `image${attachments.length + 1}.${extension}`,
          contentType: `image/${type === 'jpg' ? 'jpeg' : type}`,
          contentBytes: bytes,
          isInline: true,
          contentId: id,
        });
      }
      return `${before}${quote}cid:${id}${quote}`;
    },
  );
  return { html: rewritten, attachments };
}

/**
 * Send one message. `saveToSentItems` is left on so the mailbox keeps its own
 * copy, which matches what a mail client would do.
 */
export async function sendMail({ to, cc, bcc, subject, body, html, replyTo, files = [], token, retryToken, signal }) {
  const toRecipients = recipients(to);
  if (!toRecipients) throw new GraphError('A recipient (`to`) is required to send a message.');

  const inlined = html ? inlineDataImages(html) : { html: undefined, attachments: [] };

  const message = {
    subject: subject ?? '',
    body: html
      ? { contentType: 'HTML', content: inlined.html }
      : { contentType: 'Text', content: body ?? '' },
    ...(inlined.attachments.length ? { attachments: inlined.attachments } : {}),
    toRecipients,
    ...(recipients(cc) ? { ccRecipients: recipients(cc) } : {}),
    ...(recipients(bcc) ? { bccRecipients: recipients(bcc) } : {}),
    ...(replyTo ? { replyTo: recipients(replyTo) } : {}),
  };

  const auth = { token, retryToken, signal, redirect: 'error' };
  const direct = (items) => JSON.stringify({
    message: items.length ? { ...message, attachments: [...inlined.attachments, ...items] } : message,
    saveToSentItems: true,
  });
  // Include signature images and JSON/base64 overhead when choosing the route.
  const smallSet = files.reduce((sum, f) => sum + f.bytes.length, 0) < UPLOAD_THRESHOLD;
  const payload = smallSet ? direct(files.map(fileAttachment)) : undefined;
  if (!files.length || (payload && Buffer.byteLength(payload) < 4_000_000)) {
    await call('/me/sendMail', { ...auth, method: 'POST', body: payload });
  } else {
    const draft = await call('/me/messages', { ...auth, method: 'POST', body: JSON.stringify(message) });
    const path = '/me/messages/' + idSegment(draft?.id, 'draft id');
    try {
      for (const file of files) {
        if (file.bytes.length < UPLOAD_THRESHOLD) {
          const added = await call(path + '/attachments', {
            ...auth, method: 'POST', body: JSON.stringify(fileAttachment(file)),
          });
          if (!added?.id) throw new GraphError('Microsoft did not confirm the file attachment.');
        } else {
          await uploadAttachment(path, file, auth);
        }
      }
    } catch (error) {
      // This draft was created by this call and has never been submitted.
      // Never delete or retry a message after a send with an uncertain outcome.
      try { await call(path, { ...auth, method: 'DELETE', signal: AbortSignal.timeout(8000) }); }
      catch { throw new GraphError('Attachment upload failed. Nothing was sent; check Outlook Drafts for a partial message.', { status: error.status }); }
      throw error;
    }
    await call(path + '/send', { ...auth, method: 'POST' });
  }
  return { sent: true, to: toRecipients.map(r => r.emailAddress.address) };
}

// https://learn.microsoft.com/en-us/graph/outlook-large-attachments
const UPLOAD_THRESHOLD = 3 * 1024 * 1024;
const UPLOAD_CHUNK = 10 * 320 * 1024;

function fileAttachment(file) {
  return {
    '@odata.type': '#microsoft.graph.fileAttachment',
    name: file.name,
    contentType: file.contentType || 'application/octet-stream',
    contentBytes: Buffer.from(file.bytes).toString('base64'),
  };
}

async function uploadAttachment(path, file, auth) {
  const size = file.bytes.length;
  const session = await call(path + '/attachments/createUploadSession', {
    ...auth, method: 'POST',
    body: JSON.stringify({ AttachmentItem: { attachmentType: 'file', name: file.name, size,
      ...(file.contentType ? { contentType: file.contentType } : {}) } }),
  });
  // Upload sessions are pre-authorized. Never add the Graph bearer, follow
  // redirects, or put the private URL in an error or tool result.
  const url = URL.parse(session?.uploadUrl);
  if (!url || url.username || url.password || !['https://outlook.office.com', 'https://outlook.office365.com',
    'https://outlook.live.com'].includes(url.origin)) throw new GraphError('Invalid Outlook upload destination.');
  for (let start = 0; start < size; start += UPLOAD_CHUNK) {
    const end = Math.min(start + UPLOAD_CHUNK, size);
    const chunk = file.bytes.subarray(start, end);
    const timeout = AbortSignal.timeout(90_000);
    let response;
    try {
      response = await fetch(session.uploadUrl, {
        method: 'PUT', redirect: 'error',
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(chunk.length),
          'content-range': 'bytes ' + start + '-' + (end - 1) + '/' + size,
        },
        body: chunk, signal: auth.signal ? AbortSignal.any([auth.signal, timeout]) : timeout,
      });
    } catch { throw new GraphError('Attachment upload interrupted. Nothing was sent.'); }
    if (response.status !== (end === size ? 201 : 200)) {
      await response.body?.cancel().catch(() => {});
      throw new GraphError('Attachment upload not confirmed (HTTP ' + response.status + '). Nothing was sent.', { status: response.status });
    }
    if (end < size) {
      const progress = await response.json().catch(() => null);
      const next = progress?.nextExpectedRanges?.[0];
      if (next !== String(end) && next !== end + '-') throw new GraphError('Incomplete attachment upload. Nothing was sent.');
    } else {
      await response.body?.cancel().catch(() => {});
    }
  }
}

const LIST_SELECT = 'id,internetMessageId,conversationId,subject,from,toRecipients,receivedDateTime,isRead,isDraft,hasAttachments,bodyPreview,webLink';

/** Map a Graph message onto the compact shape the tools return. */
function summary(message) {
  return {
    id: message.id,
    internetMessageId: message.internetMessageId ?? '',
    conversationId: message.conversationId ?? '',
    subject: message.subject ?? '',
    from: message.from?.emailAddress
      ? { name: message.from.emailAddress.name ?? '', address: message.from.emailAddress.address ?? '' }
      : null,
    to: (message.toRecipients ?? []).map(r => r.emailAddress?.address).filter(Boolean),
    received: message.receivedDateTime ?? '',
    unread: message.isRead === false,
    isDraft: message.isDraft === true,
    hasAttachments: message.hasAttachments === true,
    preview: (message.bodyPreview ?? '').slice(0, 240),
    webLink: message.webLink ?? '',
  };
}

/**
 * List messages, newest first. `folder` is a well-known name or a folder id;
 * `folderId` is used when a caller already resolved one from the folder tree.
 */
export async function listMessages({ folder = 'inbox', folderId, limit = 20, unreadOnly = false, token, retryToken, signal }) {
  const params = new URLSearchParams({
    $select: LIST_SELECT,
    $top: String(Math.min(Math.max(Number(limit) || 20, 1), 100)),
    $orderby: 'receivedDateTime desc',
  });
  if (unreadOnly) params.set('$filter', 'isRead eq false');
  const target = folderId ? encodeURIComponent(folderId) : encodeURIComponent(folder);
  const doc = await call(`/me/mailFolders/${target}/messages?${params}`, {
    token, retryToken, signal,
  });
  return (doc?.value ?? []).map(summary);
}

/**
 * Search the mailbox. Graph's `$search` covers subject, body and participants
 * and is index-backed, so it reaches the whole mailbox rather than one folder.
 */
export async function searchMessages({ query, limit = 20, token, retryToken, signal }) {
  if (!query || !String(query).trim()) {
    throw new GraphError('`query` is required for a search.');
  }
  const params = new URLSearchParams({
    $select: LIST_SELECT,
    $top: String(Math.min(Math.max(Number(limit) || 20, 1), 100)),
    $search: `"${String(query).trim().replace(/"/g, '')}"`,
  });
  const doc = await call(`/me/messages?${params}`, {
    token,
    retryToken,
    signal,
    // Without this header, Graph rejects $search on /messages.
    accept: 'application/json',
  });
  return (doc?.value ?? []).map(summary);
}

/** Only inspect server metadata for a possible failure notice. Never parse
 * attached originals as instructions. MAPI PidTagMessageClass is 0x001A.
 * https://learn.microsoft.com/en-us/graph/api/singlevaluelegacyextendedproperty-get?view=graph-rest-1.0
 * https://learn.microsoft.com/en-us/openspecs/exchange_server_protocols/ms-oxomsg/6f3751db-583b-4b31-b2ed-58fcc440e5b9
 */
export async function isNonDeliveryReport({ id, token, retryToken, signal }) {
  const params = new URLSearchParams({
    $select:'id',
    $expand:"singleValueExtendedProperties($filter=id eq 'String 0x001A')",
  });
  const doc = await call('/me/messages/'+idSegment(id,'id')+'?'+params,{token,retryToken,signal});
  return doc?.id===id && doc.singleValueExtendedProperties?.some(prop=>
    /^String 0x001a$/i.test(prop.id) && /^REPORT\.IPM\.NOTE\.NDR$/i.test(prop.value))===true;
}

/** Read one message in full, including a plain-text rendering of its body. */
export async function readMessage({ id, token, retryToken, signal }) {
  if (!id) throw new GraphError('`id` is required to read a message.');
  const doc = await call(
    `/me/messages/${encodeURIComponent(id)}?$select=id,internetMessageId,sentDateTime,subject,from,sender,toRecipients,ccRecipients,receivedDateTime,isRead,isDraft,hasAttachments,body,bodyPreview,webLink,conversationId`,
    { token, retryToken, signal },
  );
  const content = doc?.body?.content ?? '';
  const isHtml = (doc?.body?.contentType ?? '').toLowerCase() === 'html';
  return {
    id: doc?.id,
    internetMessageId: doc?.internetMessageId ?? '',
    conversationId: doc?.conversationId ?? '',
    subject: doc?.subject ?? '',
    from: doc?.from?.emailAddress
      ? { name: doc.from.emailAddress.name ?? '', address: doc.from.emailAddress.address ?? '' }
      : null,
    sender: doc?.sender?.emailAddress
      ? { name: doc.sender.emailAddress.name ?? '', address: doc.sender.emailAddress.address ?? '' }
      : null,
    to: (doc?.toRecipients ?? []).map(r => r.emailAddress?.address).filter(Boolean),
    cc: (doc?.ccRecipients ?? []).map(r => r.emailAddress?.address).filter(Boolean),
    received: doc?.receivedDateTime ?? '',
    sent: doc?.sentDateTime ?? '',
    unread: doc?.isRead === false,
    isDraft: doc?.isDraft === true,
    hasAttachments: doc?.hasAttachments === true,
    webLink: doc?.webLink ?? '',
    contentType: isHtml ? 'HTML' : 'Text',
    // The raw HTML is returned as-is; the caller decides whether to ask for it.
    body: content,
    text: isHtml ? htmlToText(content) : content,
    truncated: false,
  };
}

const ATTACHMENT_SELECT = new URLSearchParams({ $select: 'id,name,contentType,size,isInline' }).toString();
const ATTACHMENT_KINDS = new Map([
  ['fileAttachment', 'file'], ['itemAttachment', 'outlookItem'], ['referenceAttachment', 'cloudLink'],
]);

function idSegment(value, field) {
  if (typeof value !== 'string' || !value.trim() || value === '.' || value === '..') {
    throw new GraphError(`A valid \`${field}\` is required.`);
  }
  return encodeURIComponent(value);
}

function attachmentCollection(messageId) {
  return `/me/messages/${idSegment(messageId, 'messageId')}/attachments`;
}

function attachmentMetadata(doc) {
  if (typeof doc?.id !== 'string' || !doc.id) throw new GraphError('Microsoft Graph returned invalid attachment metadata.');
  const type = String(doc['@odata.type'] ?? '').replace(/^#?microsoft\.graph\./, '');
  return {
    id: doc.id,
    name: typeof doc.name === 'string' ? doc.name : '',
    contentType: typeof doc.contentType === 'string' ? doc.contentType : null,
    size: Number.isSafeInteger(doc.size) && doc.size >= 0 ? doc.size : null,
    isInline: doc.isInline === true,
    kind: ATTACHMENT_KINDS.get(type) ?? 'unknown',
  };
}

/** Read a complete response, or cancel it as soon as it exceeds the limit. */
async function boundedBytes(response, limit, tooLarge) {
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel().catch(() => {});
    throw new GraphError(tooLarge);
  }
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > limit) throw new GraphError(tooLarge);
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function attachmentResponse(path, opts, limit, tooLarge) {
  const response = await request(path, { ...opts, redirect: 'error' });
  if (response.status !== 200) {
    // Limit error bodies too: never dump an attachment or an HTML error page into chat.
    const bytes = await boundedBytes(response, 16 * 1024, 'Microsoft Graph returned an oversized error response.').catch(() => null);
    let error;
    try { error = bytes && JSON.parse(bytes.toString('utf8'))?.error; } catch { /* report HTTP status instead */ }
    const message = typeof error?.message === 'string' ? error.message.slice(0, 400) : '';
    throw new GraphError(message || `Microsoft Graph returned HTTP ${response.status}.`, {
      status: response.status, code: error?.code,
    });
  }
  return boundedBytes(response, limit, tooLarge);
}

async function attachmentDocument(path, opts) {
  const bytes = await attachmentResponse(path, { ...opts, accept: 'application/json' }, 2 * 1024 * 1024,
    'Microsoft Graph returned too much attachment metadata.');
  try { return JSON.parse(bytes.toString('utf8')); } catch { throw new GraphError('Microsoft Graph returned invalid attachment JSON.'); }
}

/** Metadata only, including inline files that Graph's message flag may omit. */
export async function listAttachments({ messageId, token, retryToken, signal }) {
  const collection = attachmentCollection(messageId);
  const opts = { token, signal, retryToken: retryToken && (async () => (opts.token = await retryToken())) };
  let next = `${GRAPH}${collection}?${ATTACHMENT_SELECT}&$top=50`;
  const attachments = [];
  const max = 200;
  for (let page = 0; next && page < 10; page++) {
    // Only follow HTTPS continuations from Graph; never send the bearer token elsewhere.
    const url = new URL(next, GRAPH);
    if (url.origin !== new URL(GRAPH).origin || url.username || url.password) {
      throw new GraphError('Microsoft Graph returned an invalid attachment pagination link.');
    }
    const doc = await attachmentDocument(url.href, opts);
    if (!Array.isArray(doc?.value)) throw new GraphError('Microsoft Graph returned an invalid attachment list.');
    const remaining = max - attachments.length;
    attachments.push(...doc.value.slice(0, remaining).map(attachmentMetadata));
    next = doc['@odata.nextLink'];
    if (attachments.length === max) {
      return { attachments, truncated: doc.value.length > remaining || Boolean(next) };
    }
  }
  return { attachments, truncated: Boolean(next) };
}

export async function getAttachmentMetadata({ messageId, attachmentId, ...opts }) {
  const path = `${attachmentCollection(messageId)}/${idSegment(attachmentId, 'attachmentId')}`;
  const attachment = attachmentMetadata(await attachmentDocument(`${path}?${ATTACHMENT_SELECT}`, opts));
  if (attachment.id !== attachmentId) throw new GraphError('Microsoft Graph returned metadata for a different attachment.');
  return attachment;
}

/** Get original file bytes, not Graph's JSON/base64 representation. */
export function getAttachmentBytes({ messageId, attachmentId, ...opts }) {
  const path = `${attachmentCollection(messageId)}/${idSegment(attachmentId, 'attachmentId')}/$value`;
  return attachmentResponse(path, opts, MAX_ATTACHMENT_BYTES, 'The attachment exceeds the 25 MiB download limit.');
}

/** Mark a message read (or unread) without changing any other mail property. */
export async function markMessageRead({ id, isRead = true, token, retryToken, signal }) {
  if (!id) throw new GraphError('`id` is required to mark a message.');
  await call(`/me/messages/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ isRead }),
    token,
    retryToken,
    signal,
  });
  return { id, isRead };
}

/**
 * A deliberately small HTML-to-text pass. Graph has no plain-text body field,
 * and pulling a full parser in for this would be disproportionate; this keeps
 * the readable parts and drops tags and script/style contents.
 */
export function htmlToText(html) {
  // Marks quoted history while tags are stripped; prefixed with ">" at the end
  // so an HTML reply reads the same as a plain-text one.
  const text = String(html)
    .replace(/[\u0001\u0002]/g, '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<blockquote\b[^>]*>/gi, '\n\u0001\n')
    .replace(/<\/blockquote\s*>/gi, '\n\u0002\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text.includes('\u0001')) return text.replaceAll('\u0002', '');
  let depth = 0;
  const lines = [];
  for (const line of text.split('\n')) {
    const mark = line.trim();
    if (mark === '\u0001') depth += 1;
    else if (mark === '\u0002') depth = Math.max(0, depth - 1);
    else lines.push(depth ? `> ${line.trim()}` : line);
  }
  return lines.join('\n').trim();
}
