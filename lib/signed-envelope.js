/**
 * The one-time signed-task email format.
 *
 * Only the base64url payload and its Ed25519 signature travel in the email.
 * The private key for that token stays with the personal agent; the desktop keeps only the
 * matching public key. The payload binds the exact task text, timing, title
 * and attachment hashes.
 */
import { signText } from './signing.js';

export const TASK_BEGIN = '-----BEGIN MOCHI SIGNED TASK-----';
export const TASK_END = '-----END MOCHI SIGNED TASK-----';
export const RESULT_BEGIN = '-----BEGIN MOCHI SIGNED RESULT-----';
export const RESULT_END = '-----END MOCHI SIGNED RESULT-----';

export const MAX_TASK_CHARS = 200_000;
export const CLOCK_SKEW_MS = 10 * 60_000;
const DAY_MS = 86_400_000;

function beginEnd(kind) {
  return kind === 'result' ? [RESULT_BEGIN, RESULT_END] : [TASK_BEGIN, TASK_END];
}

/**
 * Remove quoted lines before looking for blocks. A reply quoting the original
 * signed task must not be mistaken for a second instruction block.
 */
function unquoted(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter(line => !/^\s*>/.test(line))
    .join('\n');
}

/** Find the one top-level signed block of a kind. */
export function extractSignedBlock(text, kind = 'task') {
  const [begin, end] = beginEnd(kind);
  const clean = unquoted(text);
  const blocks = [];
  let from = 0;
  while (true) {
    const start = clean.indexOf(begin, from);
    if (start < 0) break;
    const finish = clean.indexOf(end, start + begin.length);
    if (finish < 0) return { ok: false, reason: 'unterminated-block' };
    blocks.push(clean.slice(start + begin.length, finish));
    from = finish + end.length;
  }
  if (blocks.length === 0) return { ok: false, reason: 'missing-signed-block' };
  if (blocks.length > 1) return { ok: false, reason: 'multiple-signed-blocks' };
  const body = blocks[0];
  // Mail clients and HTML-to-text conversions may wrap a long line. The
  // base64url payload and the hex signature carry no internal whitespace, so a
  // wrapped value is re-joined before verification; the signed bytes are the
  // compact string, never the wrapped display form.
  const match = body.match(/\bpayload\s*:\s*([A-Za-z0-9_\-\s]+?)\s*\n\s*signature\s*:\s*([0-9a-fA-F\s]+?)(?:\s*\n|\s*$)/);
  const payload = match?.[1]?.replace(/\s+/g, '');
  const signature = match?.[2]?.replace(/\s+/g, '').toLowerCase();
  if (!payload || !signature) return { ok: false, reason: 'malformed-signed-block' };
  if (!/^[0-9a-f]{128}$/.test(signature)) return { ok: false, reason: 'malformed-signature' };
  return { ok: true, payload, signature };
}

export function decodePayload(payloadBase64Url) {
  try {
    const text = Buffer.from(String(payloadBase64Url), 'base64url').toString('utf8');
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: 'payload-not-object' };
    return { ok: true, value };
  } catch {
    return { ok: false, reason: 'payload-not-json' };
  }
}

export function encodePayload(payload) {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/** Build a signed task block from a payload object and an Ed25519 private key. */
export function buildSignedTask(payload, privateKeyPem) {
  const payloadB64 = encodePayload(payload);
  return [
    TASK_BEGIN,
    `payload: ${payloadB64}`,
    `signature: ${signText(payloadB64, privateKeyPem)}`,
    TASK_END,
  ].join('\n');
}

export function buildSignedResult(payload, privateKeyPem) {
  const payloadB64 = encodePayload(payload);
  return [
    RESULT_BEGIN,
    `payload: ${payloadB64}`,
    `signature: ${signText(payloadB64, privateKeyPem)}`,
    RESULT_END,
  ].join('\n');
}

function isIsoDate(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

/** Shape checks that do not depend on time or on the token list. */
export function validateTaskPayload(payload) {
  if (!payload || typeof payload !== 'object') return { ok: false, reason: 'payload-not-object' };
  if (payload.version !== 1) return { ok: false, reason: 'unsupported-version' };
  if (typeof payload.tokenId !== 'string' || !payload.tokenId.trim()) return { ok: false, reason: 'missing-token-id' };
  if (!isIsoDate(payload.issuedAt) || !isIsoDate(payload.expiresAt)) return { ok: false, reason: 'invalid-timing' };
  if (typeof payload.instructions !== 'string' || !payload.instructions.trim()) return { ok: false, reason: 'missing-instructions' };
  if (payload.instructions.length > MAX_TASK_CHARS) return { ok: false, reason: 'instructions-too-long' };
  if (payload.title !== undefined && (typeof payload.title !== 'string' || payload.title.length > 200)) {
    return { ok: false, reason: 'invalid-title' };
  }
  if (payload.taskId !== undefined && (typeof payload.taskId !== 'string' || payload.taskId.length > 120)) {
    return { ok: false, reason: 'invalid-task-id' };
  }
  for (const field of ['mode', 'model', 'provider', 'effort']) {
    if (payload[field] !== undefined && (typeof payload[field] !== 'string' || payload[field].length > 200)) {
      return { ok: false, reason: `invalid-${field}` };
    }
  }
  const attachments = payload.attachments ?? [];
  if (!Array.isArray(attachments) || attachments.length > 50) return { ok: false, reason: 'invalid-attachments' };
  for (const item of attachments) {
    if (!item || typeof item !== 'object') return { ok: false, reason: 'invalid-attachment' };
    if (typeof item.name !== 'string' || !item.name.trim()) return { ok: false, reason: 'invalid-attachment-name' };
    if (!Number.isInteger(item.size) || item.size < 0) return { ok: false, reason: 'invalid-attachment-size' };
    if (typeof item.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(item.sha256)) {
      return { ok: false, reason: 'invalid-attachment-hash' };
    }
  }
  return { ok: true };
}

/**
 * Time checks. Freshness is judged at the moment the mail service received the
 * message (`receivedAt`, set by Exchange, not by the sender), so a task sent
 * while this computer was off still runs. The key list's own lifetime is always
 * judged against the desktop clock, which bounds how long mail can wait.
 */
export function validateTiming(payload, store, now = Date.now(), receivedAt = undefined) {
  const received = Date.parse(receivedAt ?? '');
  const arrival = Number.isFinite(received) ? Math.min(received, now) : now;
  const issued = Date.parse(payload.issuedAt);
  const expires = Date.parse(payload.expiresAt);
  const listExpires = Date.parse(store.expiresAt);
  const activated = Date.parse(store.activatedAt);
  if (![issued, expires, listExpires, activated].every(Number.isFinite)) return { ok: false, reason: 'invalid-timing' };
  if (now < activated) return { ok: false, reason: 'list-not-active' };
  if (now >= listExpires) return { ok: false, reason: 'list-expired' };
  if (issued > arrival + CLOCK_SKEW_MS) return { ok: false, reason: 'issued-in-future' };
  if (arrival - issued > CLOCK_SKEW_MS) return { ok: false, reason: 'stale-issued-at' };
  if (arrival > expires) return { ok: false, reason: 'task-expired' };
  if (expires > listExpires) return { ok: false, reason: 'task-outlives-list' };
  if (expires <= issued) return { ok: false, reason: 'invalid-timing' };
  if (expires - issued > 7 * DAY_MS) return { ok: false, reason: 'task-window-too-long' };
  return { ok: true };
}
