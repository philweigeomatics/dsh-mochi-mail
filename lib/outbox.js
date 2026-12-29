/**
 * Choose which files a finished task sends back with its reply.
 *
 * Only final, phone-reviewable deliverables deliberately staged for this
 * message are eligible. A changed file is not permission to mail it.
 */
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { realWorkspace } from './workspace-routing.js';
import { deliveryPlan } from './delivery.js';

export const MAX_REPLY_FILES = 20;
/** Outlook.com refuses messages much above this once encoded. */
export const MAX_REPLY_BYTES = 18 * 1024 * 1024;

const DOCUMENTS = new Set([
  '.xlsx', '.xls', '.csv', '.docx', '.doc', '.pptx', '.ppt', '.pdf',
  '.ods', '.odt', '.odp', '.png', '.jpg', '.jpeg', '.webp',
]);
const CONTAINERS = {'.xlsx':'xl/workbook.xml', '.docx':'word/document.xml', '.pptx':'ppt/presentation.xml'};
const ODF = {'.ods':'spreadsheet', '.odt':'text', '.odp':'presentation'};
const NOT_FINAL = /^(?:[.~]|readme(?:\W|$)|changelog(?:\W|$)|license(?:\W|$)|(?:debug|build|test)[-_ ]?logs?\b)|\.(?:zip|tar|gz|rar|7z|exe|msi|js|mjs|bat|cmd|ps1|py|html?|vbs|jar|apk|key|pem|pfx)\./i;
const SECRET_NAMES = /^((?:mochi|beanie)-keys.*\.json|tokens\.json|result-signing-key\.json|\.credentials.*|\.env(\..*)?|.*\.(pem|key|pfx|p12))$/i;

export function outboxPath(task) {
  return join(task.folder, 'outbox', task.id);
}

// Lightweight file identification, not an antivirus scan. A renamed ZIP
// or script is not a PDF. Modern Office files really are ZIP containers.
function reviewable(bytes, ext) {
  const header = bytes.subarray(0,12).toString('hex');
  if (header.startsWith('504b0304')) {
    if (bytes.includes('vbaProject.bin') || bytes.includes('Basic/') || bytes.includes('Scripts/')) return false;
    if (CONTAINERS[ext]) return bytes.includes('[Content_Types].xml') && bytes.includes(CONTAINERS[ext]);
    return Boolean(ODF[ext]) && bytes.includes('application/vnd.oasis.opendocument.'+ODF[ext]);
  }
  switch (ext) {
    case '.pdf': return header.startsWith('255044462d');
    case '.png': return header.startsWith('89504e470d0a1a0a');
    case '.jpg': case '.jpeg': return header.startsWith('ffd8ff');
    case '.webp': return header.startsWith('52494646') && header.endsWith('57454250');
    case '.xls': case '.doc': case '.ppt':
      return header.startsWith('d0cf11e0a1b11ae1') && !bytes.includes(Buffer.from('VBA','utf16le'));
    case '.csv': {
      if (bytes.includes(0) || /^(?:4d5a|7f454c46|377abcaf271c|52617221|1f8b|2321)/.test(header)) return false;
      const start = bytes.subarray(0,2048).toString('utf8').trimStart();
      return !/^(?:<!doctype|<html|<script|#!|@echo|(?:import|export|function|const|let|var|require|class|def)\s)/i.test(start);
    }
    default: return false;
  }
}

/** Real files only: links are skipped so nothing outside the folder is followed. */
function filesIn(folder) {
  let names;
  try { names = readdirSync(folder); } catch { return []; }
  const files = [];
  for (const name of names.sort()) {
    const path = join(folder, name);
    let info;
    try { info = lstatSync(path); } catch { continue; }
    if (info.isFile() && info.nlink === 1) files.push({ name, path, size: info.size });
  }
  return files;
}

/** @returns {{files: {name,size,sha256,bytes}[], skipped: {name,reason}[]}} */
export function collectReplyFiles(task, plan = deliveryPlan(task || {},'',true)) {
  if (!plan.allowFiles || !realWorkspace(task?.folder) || !realWorkspace(outboxPath(task))) return { files: [], skipped: [] };
  const candidates = filesIn(outboxPath(task));
  const files = [];
  const skipped = [];
  const used = new Set();
  let total = 0;
  for (const file of candidates) {
    const skip = reason => skipped.push({ name: file.name, reason });
    const ext = extname(file.name).toLowerCase();
    if (SECRET_NAMES.test(file.name) || /(?:passwords?|credentials?|private[-_ ]?keys?|access[-_ ]?tokens?)\b/i.test(file.name)) { skip('looks like a key or credential file'); continue; }
    if (!DOCUMENTS.has(ext) || NOT_FINAL.test(file.name) || /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/u.test(file.name)) {
      skip('not a reviewable deliverable'); continue;
    }
    if (!file.size) { skip('empty file'); continue; }
    if (files.length >= MAX_REPLY_FILES) { skip(`more than ${MAX_REPLY_FILES} files`); continue; }
    if (total + file.size > MAX_REPLY_BYTES) { skip('too large to email'); continue; }
    let bytes;
    try { bytes = readFileSync(file.path); } catch { skip('could not be read'); continue; }
    if (bytes.length !== file.size || !bytes.length) { skip('file changed during collection'); continue; }
    if (bytes.includes('PRIVATE KEY-----')) { skip('contains a private key'); continue; }
    if (!reviewable(bytes,ext)) { skip('unexpected file format or macro'); continue; }
    let name = file.name;
    for (let n = 2; used.has(name.toLowerCase()); n++) {
      const ext = extname(file.name);
      name = `${file.name.slice(0, file.name.length - ext.length)}-${n}${ext}`;
    }
    used.add(name.toLowerCase());
    total += bytes.length;
    files.push({ name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), bytes });
  }
  return { files, skipped };
}
