#!/usr/bin/env node
/**
 * Beanie's signing helper for the Mochi one-time signed-task protocol.
 *
 *   node beanie-signer.mjs list --keys beanie-keys.json
 *   node beanie-signer.mjs sign --keys beanie-keys.json --to <desktop mailbox> --id 001 --title "Task title" \
 *        --instructions-file task.txt [--attach a.pdf --attach b.xlsx] [--task-id task-...]
 *   node beanie-signer.mjs verify-result --keys beanie-keys.json --file result-email.txt
 *
 * `sign` marks the chosen token used in the bundle before returning the email
 * JSON. Never send the bundle or a private key to anyone, including by email.
 */
import {
  createHash, createPrivateKey, createPublicKey, sign, verify,
} from 'node:crypto';
import { readFileSync, writeFileSync, statSync, renameSync } from 'node:fs';
import { basename } from 'node:path';

const TASK_BEGIN = '-----BEGIN MOCHI SIGNED TASK-----';
const TASK_END = '-----END MOCHI SIGNED TASK-----';
const RESULT_BEGIN = '-----BEGIN MOCHI SIGNED RESULT-----';
const RESULT_END = '-----END MOCHI SIGNED RESULT-----';

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const command = argv[0];
  const opts = { attach: [] };
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) fail(`Unexpected argument: ${arg}`);
    const key = arg.slice(2);
    if (key === 'attach') {
      if (!argv[i + 1]) fail('--attach needs a file path');
      opts.attach.push(argv[++i]);
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      opts[key] = true;
    } else {
      opts[key] = value;
      i++;
    }
  }
  return { command, opts };
}

function loadKeys(path) {
  let bundle;
  try { bundle = JSON.parse(readFileSync(path, 'utf8')); } catch (error) { fail(`Cannot read key bundle: ${error.message}`); }
  if (!bundle || bundle.version !== 1 || bundle.algorithm !== 'Ed25519' || !Array.isArray(bundle.tokens)) {
    fail('Not a Mochi Beanie key bundle.');
  }
  return bundle;
}

function saveKeys(path, bundle) {
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(temp, JSON.stringify(bundle, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(temp, path);
}

function b64url(text) {
  return Buffer.from(text, 'utf8').toString('base64url');
}

function signPayload(payload, privateKeyPem) {
  const payloadB64 = b64url(JSON.stringify(payload));
  const signature = sign(null, Buffer.from(payloadB64, 'utf8'), createPrivateKey(privateKeyPem)).toString('hex');
  return { payloadB64, signature };
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function block(text, kind) {
  const begin = kind === 'result' ? RESULT_BEGIN : TASK_BEGIN;
  const end = kind === 'result' ? RESULT_END : TASK_END;
  const start = text.indexOf(begin);
  const finish = text.indexOf(end, start + begin.length);
  if (start < 0 || finish < 0) return undefined;
  return text.slice(start + begin.length, finish);
}

function readBlockFields(body) {
  const payload = body.match(/^\s*payload\s*:\s*([A-Za-z0-9_-]+)\s*$/m)?.[1];
  const signature = body.match(/^\s*signature\s*:\s*([0-9a-fA-F]{128})\s*$/m)?.[1]?.toLowerCase();
  if (!payload || !signature) return undefined;
  return { payload, signature };
}

function cmdList(opts) {
  if (!opts.keys) fail('--keys is required');
  const bundle = loadKeys(opts.keys);
  const now = Date.now();
  console.log(JSON.stringify({
    listId: bundle.listId,
    validFrom: bundle.validFrom,
    validUntil: bundle.validUntil,
    expired: now >= Date.parse(bundle.validUntil),
    tokens: bundle.tokens.map(token => ({ id: token.id, used: Boolean(token.usedAt), usedAt: token.usedAt ?? null })),
  }, null, 2));
}

function cmdSign(opts) {
  if (!opts.keys) fail('--keys is required');
  if (!opts.to) fail('--to <desktop mailbox> is required');
  if (!opts.id) fail('--id is required');
  if (!opts.title) fail('--title is required');
  if (!opts['instructions-file'] && !opts.instructions) fail('--instructions-file (or --instructions) is required');
  const bundle = loadKeys(opts.keys);
  const now = Date.now();
  if (now >= Date.parse(bundle.validUntil)) fail('This key bundle has expired.');
  const token = bundle.tokens.find(item => item.id === opts.id);
  if (!token) fail(`Token ${opts.id} is not in this bundle.`);
  if (token.usedAt) fail(`Token ${opts.id} was already used at ${token.usedAt}.`);
  const instructions = opts['instructions-file'] ? readFileSync(opts['instructions-file'], 'utf8') : String(opts.instructions);
  if (!instructions.trim()) fail('The instructions are empty.');
  const minutes = Number(opts['expires-minutes'] ?? 10);
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 1440) fail('--expires-minutes must be between 1 and 1440.');
  const issuedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + minutes * 60_000).toISOString();
  if (Date.parse(expiresAt) > Date.parse(bundle.validUntil)) fail('The task expiry is after the key bundle expiry.');
  const attachments = [];
  for (const file of opts.attach) {
    const name = basename(file);
    if (attachments.some(item => item.name === name)) fail(`Duplicate attachment name: ${name}`);
    attachments.push({ name, size: statSync(file).size, sha256: sha256File(file) });
  }
  const payload = {
    version: 1,
    tokenId: token.id,
    issuedAt,
    expiresAt,
    title: String(opts.title),
    instructions,
    attachments,
    ...(opts['task-id'] ? { taskId: String(opts['task-id']) } : {}),
    ...(opts.mode ? { mode: String(opts.mode) } : {}),
    ...(opts.model ? { model: String(opts.model) } : {}),
    ...(opts.provider ? { provider: String(opts.provider) } : {}),
    ...(opts.effort ? { effort: String(opts.effort) } : {}),
  };
  const { payloadB64, signature } = signPayload(payload, token.privateKey);
  const block = [TASK_BEGIN, `payload: ${payloadB64}`, `signature: ${signature}`, TASK_END].join('\n');
  // A readable copy for the humans in the thread. Every line is quoted (`>`),
  // so the verifier ignores it; only the signed block below is authoritative.
  // Editing this copy changes nothing that runs, and it cannot smuggle in a
  // second signed-block marker.
  const quoted = text => String(text ?? '').split(/\r?\n/).map(line => (line ? `> ${line}` : '>')).join('\n');
  const display = [
    'Readable copy for the record (quoted lines are ignored by verification; the signed block below is what runs):',
    '',
    `> Subject: [DESKTOP-TASK] ${payload.title}`,
    `> To: ${opts.to}`,
    `> Sent: ${issuedAt} (valid until ${expiresAt})`,
    '>',
    '> Instructions:',
    quoted(instructions),
    ...(attachments.length ? ['>', '> Attachments:', ...attachments.map(item => `> - ${item.name} (${item.size} bytes, SHA-256 ${item.sha256})`)] : []),
    '',
    block,
  ].join('\n');
  const body = display;
  // Burn the token in Beanie's copy before returning the email.
  token.usedAt = issuedAt;
  token.usedFor = payload.title;
  saveKeys(opts.keys, bundle);
  const output = {
    to: opts.to,
    subject: opts.subject ?? `[DESKTOP-TASK] ${payload.title}`,
    body,
    tokenId: token.id,
    taskId: payload.taskId ?? null,
  };
  if (opts.out) writeFileSync(opts.out, JSON.stringify(output, null, 2), 'utf8');
  console.log(JSON.stringify(output, null, 2));
  if (opts.attach.length) {
    process.stderr.write(`Attach these files to the email: ${opts.attach.join(', ')}\n`);
  }
}

function cmdVerifyResult(opts) {
  if (!opts.keys) fail('--keys is required');
  if (!opts.file) fail('--file is required');
  const bundle = loadKeys(opts.keys);
  const body = readBlockFields(block(readFileSync(opts.file, 'utf8'), 'result') ?? '');
  if (!body) fail('No signed result block found.');
  const publicKey = bundle.desktopResultPublicKey;
  if (!publicKey) fail('This bundle has no desktopResultPublicKey.');
  const valid = verify(null, Buffer.from(body.payload, 'utf8'), createPublicKey(publicKey), Buffer.from(body.signature, 'hex'));
  if (!valid) fail('Result signature is INVALID.');
  let payload;
  try { payload = JSON.parse(Buffer.from(body.payload, 'base64url').toString('utf8')); } catch { fail('Result payload is not JSON.'); }
  console.log(JSON.stringify({ verified: true, ...payload }, null, 2));
}

const { command, opts } = parseArgs(process.argv.slice(2));
if (command === 'list') cmdList(opts);
else if (command === 'sign') cmdSign(opts);
else if (command === 'verify-result') cmdVerifyResult(opts);
else {
  process.stderr.write('Commands: list, sign, verify-result\n');
  process.exit(1);
}
