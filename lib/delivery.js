/**
 * A remote owner wants a result, not a copy of the working directory.
 * Use signed intent and the current turn only. A model can narrow delivery;
 * it cannot turn a software task into permission to mail a source bundle.
 */
import { isIP } from 'node:net';

const build = /\b(?:build|built|make|create|write|design|develop|ship|implement|program|code|host|publish|deploy|launch|install|configure|customi[sz]e|modify|fix|repair|patch|change|add|debug|upgrade|update|extend|test|refactor|improve|integrate|enable|set up|work on)\b/i;
const harness = /\b(?:deepseek harness|dsh|harness|plug-?ins?|connectors?|extensions?|codebase|repository|source code|api integration|mcp server|backend|command line|cli tool|bugfix|hotfix)\b/i;
const game = /\b(?:game|videogame|video game|playable demo|platformer|arcade game)\b/i;
const app = /\b(?:app|application|software|website|web site|webapp|web page|webpage|interactive dashboard|web tool|mobile tool|browser tool|saas|desktop program|pwa)\b/i;
const doc = /\b(?:pdf|excel|word document|docx?|xlsx?|csv|powerpoint|pptx?|slide deck|presentation|workbook|spreadsheet|financial model|valuation model|investment memo|consulting report|research report|final report|report|briefing|chart|infographic)\b/i;
const noFiles = /\b(?:no (?:files?|attachments?|downloads?)|(?:do not|don't|don’t|never)\s+(?:attach|send (?:any )?files?)|(?:text|summary|link|message)[ -]only|keep (?:it|everything|the files) local)\b|不要附件|只要摘要|不用发文件/i;
const filesRequested = /(?:\b(?:attach|send|return|deliver|email|give me|provide)\b|(?:^|[.;\n,]|\b(?:also|and|then|separately)\b)\s*(?:please\s+)?(?:include|generate|prepare|produce|create|write|make|export)\b)(?:(?!\b(?:app|software|game|website|connector|plugin|from|using|read|process|with|for|import|convert)\b)[^.\n;]){0,55}?\b(?:pdf|excel|word document|docx?|xlsx?|csv|powerpoint|pptx?|slide deck|workbook|spreadsheet|presentation|investment memo|financial model|valuation model|research report|consulting report)\b|(?:附上|发给我|另做|提供).{0,12}(?:报告|表格|演示文稿|PDF)/i;
const taxEvidence = /\b(?:tax(?:es)?|tax return|t4a?|rrsp)\b/i;
const evidence = /\b(?:organize|organise|gather|collect|locate|sort|index|find|compile|save|archive|download)\b[\s\S]{0,110}\b(?:invoices?|receipts?|evidence|slips?|tax|files?|records?|attachments?|statements?|documents?)\b/i;
const modeLine = /^[ \t]*Mochi-Delivery:[ \t]*(summary|documents|game|app|technical)[ \t]*$/im;
const linkLine = /^[ \t]*(?:Mochi-Link|Play|Open|Launch|Live URL|App URL|Game URL):[ \t]*(https?:\/\/[^\s<>]+)[ \t]*$/im;
const webAddress = /https?:\/\/[^\s<>"'\x60\\]+/gi;
const wantsLink = /\b(?:link|url|playable|where can I (?:open|play)|how (?:can|do) I (?:open|play))\b|链接/i;
const actualDocument = /^(?:(?:please|can you|could you|i need you to|i want you to)\s+)*(?:(?:prepare|write|create|make|build|draft|produce|update|send|return|attach|generate|deliver|email)\s+(?:me\s+)?(?:an?\s+|the\s+)?)?(?:excel(?: file| spreadsheet| workbook)?|investment memo|pdf|financial model|research report|consulting report|report|spreadsheet|presentation|slide deck|powerpoint|word document|valuation model)\b(?![- ](?:reader|converter|app|plugin|connector|tool|generator|parser|viewer|game|exporter|integration))/i;

function localRecords(request) {
  return taxEvidence.test(request) && evidence.test(request) &&
    !/\b(?:email(?!\s+attachments?)|attach|send|return)\b[^\n.]{0,60}\b(?:pdf|xlsx|spreadsheet|workbook|receipts?|invoices?|report)\b/i.test(request);
}

/** Ignore the transport subject, including on a reply whose parent was renamed. */
export function deliveryIntent(task) {
  const brief = String(task.instructions || '').replace(/^\s*(?:workspace|工作区)\s*[:：].*$/imu,'').trim();
  const title = String(task.signedTitle || '').trim();
  const primary = (title + '\n' + brief.slice(0,380)).trim();
  const request = title + '\n' + brief;
  if (localRecords(request)) return 'summary';
  if (/\b(?:summary|text|message)[ -]only\b|只要摘要/i.test(request)) return 'summary';
  // A report *about* software is a document. Mentioning a README, a PDF
  // input or a setup guide in a build brief does not make it a document task.
  if (actualDocument.test(brief) || /^(?:请)?(?:生成|制作|撰写|发送).{0,8}(?:报告|表格|演示文稿)/.test(brief)) return 'documents';
  if (/\b(?:summari[sz]e|review|analy[sz]e|read|explain|what is|what was|tell me about)\b/i.test(brief.split(/[.;\n]/,1)[0]) &&
      !filesRequested.test(brief) && !build.test(brief) && !wantsLink.test(brief)) return 'summary';
  const action = build.test(primary) || /制作|开发|编写|搭建|改造|自定义|修复|构建|部署|创建/.test(primary);
  const interactive = action || wantsLink.test(primary);
  if (/\b(?:customi[sz]e|patch|modify|configure|fix|update)\s+(?:(?:my|the|our)\s+)?(?:dsh|deepseek harness|harness|mochi mail)\b/i.test(brief)) return 'technical';
  if (interactive && (game.test(primary) || /游戏/.test(primary))) return 'game';
  if (interactive && (app.test(primary) || /应用|软件|网站|网页/.test(primary)) &&
      !/\b(?:connector|plug-?in|extension|mcp server|api integration)\b|插件|连接器/i.test(primary)) return 'app';
  if (action && (harness.test(primary) || /插件|连接器/.test(primary))) return 'technical';
  if (noFiles.test(request) && !wantsLink.test(primary)) return 'summary';
  if (doc.test(primary) || /报告|表格|演示文稿/.test(primary)) return 'documents';
  if (task.isFollowUp && ['technical','game','app','summary','documents'].includes(task.parentDelivery)) return task.parentDelivery;
  return 'auto';
}

export function deliveryInstructions(task, maxFiles, maxMB, prefix = '') {
  const hint = deliveryIntent(task);
  return [
    'The owner is away from their laptop. Your final answer goes directly to their phone and personal agent. Lead with the actual outcome, what changed, what you verified, and only the next action needed. Answer specific questions. Keep it short unless detail was requested. Never claim an email or deployment succeeded without evidence.',
    'Choose what the owner can use, not everything you created. End with a separate control line Mochi-Delivery: summary, technical, documents, game or app (choose ONE value). The gateway removes the control line. Suggested type: '+(hint==='auto'?'use your judgment':hint)+'.',
    'For Harness customizations, integrations, connectors, code changes or repairs: report what changed, whether it is installed/live, testing, and remaining setup. Keep code, ZIPs, READMEs, logs, screenshots of implementation and build artifacts on the computer. Never paste source code, encoded files, passwords or keys into the reply.',
    'For games and usable software, give the actual Play or Open URL, not code. Use an existing approved deployment target only within the owner’s authorization. Do not make anything public, create access grants, purchase hosting or open a tunnel just to get a link. Check the final HTTPS address using web_fetch in this turn. Confirm HTTP 200 and that the page is this build, not an error or login page. Check mobile usability when possible and mention any sign-in or expiry. Include the exact fetched URL on its own line: Mochi-Link: https://… . Never give a repo, source archive, local address or guessed URL. If unavailable, say what is built, why it is not accessible yet and the one next step needed for hosting. Do not claim it is playable.',
    'For consulting or investment deliverables, copy only the final requested, reviewable files (PDF, Word, Excel, PowerPoint, CSV, OpenDocument or finished images) directly into '+prefix+'outbox/'+task.id+'/. Preserve originals. Limits: '+maxFiles+' files, '+maxMB+' MB total. No archives, source, macros, installers, supporting raw files, temporary files or credentials. If the task is just a question, summary, collection of records, or local change, leave the outbox empty. Never send files via another channel to bypass this policy.',
    'For a mixed software + document assignment, include the app link or setup status and stage only separately requested final documents. Never promise the email contains a file: the gateway lists the files actually included.',
  ].join('\n');
}

/** The gateway never visits model-provided addresses. Require evidence of the
 * exact address in a successful tool result after this signed prompt. */
export function usableAddress(raw) {
  if (!raw || raw.length>2048 || !/^https:\/\//i.test(raw) || /[\s\\]/u.test(raw)) return '';
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase().replace(/\.$/,'');
    if (url.username || url.password || !host.includes('.') || isIP(host) || host.includes(':') || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(host) ||
      /(?:^|\.)(?:localhost|local|internal|lan|home|invalid|test|example|example\.com|example\.net|example\.org|localdomain|arpa|nip\.io|sslip\.io|github\.com|githubusercontent\.com|gitlab\.com|bitbucket\.org)$/i.test(host)) return '';
    const path = decodeURIComponent(url.pathname);
    if (/\.(?:zip|tar|gz|7z|rar|tgz|git|js|mjs|ts|py|exe|msi|dmg|apk|sh|ps1|bat|cmd|jar|iso|json|map|pdf|xlsx?|docx?|pptx?)\/?$/i.test(path)) return '';
    if (/(?:^|[?&#/;])(?:[\w-]*(?:token|secret|password|signature|credential)|api[_-]?key|key|pwd|code|authorization|auth|sig|session(?:id)?|jwt|sso|x-goog-signature)=/i.test(decodeURIComponent(url.search+url.hash))) return '';
    if (/\/(?:sign[-_]?in|login|oauth2?|authorize|auth\/callback|download|raw)(?:\/|$)/i.test(path)) return '';
    return url.href;
  } catch { return ''; }
}

export function turnEvidence(messages, promptId) {
  const links = new Set();
  const fetches = new Set();
  const start = promptId ? messages.findLastIndex(m=>m.id===promptId) : -1;
  if (start<0) return links;
  for (const message of messages.slice(start+1)) {
    if (message.role==='user' && message.source?.kind==='user') break;
    if (message.role==='assistant') {
      for (const block of message.content || []) {
        if (block.type==='tool-call' && block.name==='web_fetch' && block.id) fetches.add(block.id);
      }
    }
    if (message.source?.kind!=='tool' || !fetches.delete(message.source.callId)) continue;
    for (const block of message.content || []) {
      if (block.type!=='tool-result' || block.toolCallId!==message.source.callId) continue;
      // Only the host's leading web_fetch status line is evidence. URLs in
      // a page body, a search result, or output from a shell are not checks.
      const header = String(block.content?.[0]?.text || '').split('\n',1)[0].trim();
      const match = header.match(/^Fetched (\S+) \(HTTP (\d{3})\)$/);
      const link = usableAddress(match?.[1]);
      if (!link) continue;
      if (!block.isError && match[2]==='200' && links.size<200) links.add(link);
      else links.delete(link);
    }
  }
  return links;
}

export function deliveryPlan(task, text, succeeded, evidence = new Set()) {
  const preferred = text.match(modeLine)?.[1]?.toLowerCase();
  const hint = deliveryIntent(task);
  const requested = [task.signedTitle,task.instructions].join('\n');
  const chosen = hint === 'auto' ? (preferred || 'summary') :
    hint==='documents' && ['technical','game','app','summary'].includes(preferred) ? preferred : hint;
  const interactive = ['app','game'].includes(chosen);
  const technical = interactive || chosen === 'technical';
  const allowFiles = succeeded && !noFiles.test(requested) && preferred !== 'summary' &&
    (chosen==='documents' || (technical && filesRequested.test(requested)));
  const declared = text.match(linkLine)?.[1] || text.match(/\[(?:Play|Open|Launch)(?: [^\]\n]*)?\]\((https:\/\/[^)\s]+)\)/i)?.[1] || '';
  let body = text.replace(/^[ \t]*Mochi-(?:Delivery|Link):.*$/gim,'').trim();
  let link = '';
  if (technical || (chosen==='summary' && build.test(requested) &&
      (harness.test(requested) || game.test(requested) || app.test(requested)))) {
    // Do not inline source dumps or present desktop paths as playable links.
    body = body.replace(/^[ \t]*(\x60{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S])))?/gm,'')
      .replace(/data:[^\s]+;base64,[^\s]+/gi,'[local file]')
      .replace(/^[ \t]*(?:attached|attachments?|source (?:files?|code)|download(?: the)? (?:source|zip))\s*:.*$/gim,'')
      .replace(/^[^\n]*(?:\.zip\b|README\.md\b|[A-Z]:\\|\/(?:home|Users|mnt|tmp)\/)[^\n]*$/gim,'')
      .replace(/https?:\/\/[^\s<>"]+/gi, raw=>usableAddress(raw.replace(/[.,;:!?)\]}]+$/,'')) ? raw : '')
      .replace(/\b(?:file:\/\/|localhost:|127\.0\.0\.1:)\S*/gi,'').trim();
  }
  if (interactive) {
    const candidate = usableAddress(declared);
    if (succeeded && candidate && evidence.has(candidate)) link = candidate;
    body = body.replace(/\[(?:Play|Open|Launch)(?: [^\]\n]*)?\]\(https?:\/\/[^)\s]+\)/gi,'')
      .replace(webAddress,'').replace(/\b(?:file:\/\/|localhost:|127\.0\.0\.1:)\S*/gi,'')
      .replace(/^[ \t]*(?:Play|Open|Launch|Live URL|App URL|Game URL):[ \t]*$/gim,'')
      .replace(/\[([^\]\n]+)\]\(\s*\)/g,'$1').trim();
    const headline = link ? (chosen==='game'?'Play: ':'Open: ')+link :
      'No verified phone link yet. '+(succeeded?'I need a reachable address on an approved host before I can share it.':'The task did not finish.');
    body = headline + (body && !(link && /\blink[ -]only\b/i.test(requested)) ? '\n\n'+body : '');
  }
  if (!body.trim()) body = succeeded ? 'Task finished. No detailed summary was provided.' : 'Mochi could not complete the task.';
  return {mode:chosen, allowFiles, link, linkPending:interactive && !link, text:body.trim().slice(0,120000)};
}
