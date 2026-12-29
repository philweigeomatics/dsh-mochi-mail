#!/usr/bin/env node
/**
 * The personal agent's signing helper for the Mochi one-time signed-task protocol.
 *
 *   node mochi-signer.mjs list --keys mochi-keys.json
 *   node mochi-signer.mjs sign --keys mochi-keys.json --to <desktop mailbox> --id 001 --title "Task title" \
 *        --model <id from the model list, or default> --effort <level, or default> --instructions-file task.txt \
 *        [--attach a.pdf --attach b.xlsx] [--task-id task-...]
 *   node mochi-signer.mjs models --keys mochi-keys.json [--update models.json]
 *   node mochi-signer.mjs verify-result --keys mochi-keys.json --file result-email.txt
 *
 * `sign` marks the chosen token used in the bundle before returning the email
 * JSON. When the bundle carries the desktop's model list, a new task must say
 * which model it wants, so a model the owner named is never dropped by accident.
 * It also says how hard that model should think, when the model offers a choice.
 * Never send the bundle or a private key to anyone, including by email.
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
    fail('Not a Mochi key bundle.');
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

// ------------------------------------------------------------------ models

const simple = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, ' ').trim();
const modelRows = bundle => (Array.isArray(bundle.models?.available) ? bundle.models.available : []);
const showModel = row => `${row.id}  (${row.name} on ${row.connection})`;

/** Words that appear in many model names, or in everyday requests, and so identify nothing. */
const COMMON = new Set(('the and for new with from model models api chat pro max mini nano large small medium light lite turbo plus ultra flash fast free '
  + 'preview latest beta exp experimental open code coder coding vision instruct thinking reasoning reasoner base cloud custom local '
  + 'default provider personal work team account key test main image audio search deep research plan token company platform service').split(' '));

function nameWords(rows) {
  const found = new Set();
  for (const row of rows) {
    for (const word of `${simple(row.connection)} ${simple(row.name)}`.split(' ')) {
      if (/\p{Script=Han}/u.test(word) ? word.length >= 2 : /^\p{L}{3,}/u.test(word) && !COMMON.has(word)) found.add(word);
    }
  }
  return [...found];
}

/** A sentence that seems to ask for a model on the list, or undefined. */
function modelRequest(rows, text) {
  const names = nameWords(rows);
  for (const sentence of String(text).split(/[\n。！？!?;；]+|\.(?=\s|$)/)) {
    const plain = ` ${simple(sentence).replace(/deepseek harness/g, ' ')} `;
    const named = names.filter(name => (/\p{Script=Han}/u.test(name) ? plain.includes(name)
      : new RegExp(`(?<![a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z])`, 'u').test(plain)));
    if (!named.length) continue;
    if (/(?<![a-z])(?:use|using|run|running|model|models|provider|switch)(?![a-z])|用|模型|切换|运行|跑/u.test(plain)) return sentence.trim();
    if (named.some(name => new RegExp(`(?<![a-z])(?:with|via|through|on|by) (?:the |my |our )?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(plain))) return sentence.trim();
  }
  return undefined;
}

/** The exact ID for what the agent passed, or a list of the nearest entries. */
function findModel(rows, asked, provider) {
  const wanted = provider ? `${provider}/${asked}` : asked;
  const exact = rows.find(row => row.id === asked || row.id === wanted);
  if (exact) return { row: exact };
  const key = simple(provider ? `${provider} ${asked}` : asked);
  const same = rows.filter(row => {
    const connection = simple(row.connection), name = simple(row.name), id = row.id.slice(row.id.indexOf('/') + 1).toLowerCase();
    return [name, `${connection} ${name}`, `${name} ${connection}`, `${name} on ${connection}`].includes(key) || asked.toLowerCase() === id;
  });
  if (same.length === 1) return { row: same[0] };
  const words = key.split(' ').filter(Boolean);
  const near = same.length ? same : rows
    .map(row => ({ row, hits: words.filter(word => simple(`${row.connection} ${row.name} ${row.id}`).includes(word)).length }))
    .filter(item => item.hits).sort((a, b) => b.hits - a.hits).map(item => item.row);
  return { near: near.slice(0, 8), several: same.length > 1 };
}

/** The payload's model field. Every check runs before a key is used up. */
function modelField(bundle, opts, instructions) {
  for (const name of ['model', 'provider']) if (opts[name] === true) fail(`--${name} needs a value.`);
  const rows = modelRows(bundle);
  const asked = opts.model === undefined ? '' : String(opts.model).trim();
  const isDefault = asked.toLowerCase() === 'default';
  // Bundles made before the model list existed keep working as they did.
  if (!rows.length) return isDefault ? {} : { ...(asked ? { model: asked } : {}), ...(opts.provider ? { provider: String(opts.provider) } : {}) };
  if (!asked && opts.provider) fail('--provider needs --model as well. Use the exact id from: mochi-signer.mjs models --keys <bundle>');
  if (!asked && !opts['task-id']) {
    fail('Say which model this task should use. Nothing was signed and no key was used.\n'
      + 'If the owner named a model: --model <id>. See the list with: mochi-signer.mjs models --keys <bundle>\n'
      + 'If the owner named none: --model default');
  }
  if (!asked || isDefault) {
    const sentence = opts['model-checked'] ? undefined : modelRequest(rows, `${opts.title}\n${instructions}`);
    if (sentence) {
      fail(`The task text seems to ask for a model: "${sentence.slice(0, 200)}"\n`
        + 'The desktop does not choose a model from the text, so it would be ignored. Nothing was signed and no key was used.\n'
        + 'Pass that model with --model <id>. If the text is not asking for a model, add --model-checked.');
    }
    return {};
  }
  const found = findModel(rows, asked, opts.provider ? String(opts.provider) : '');
  if (found.row) return { model: found.row.id };
  if (opts['model-unlisted']) return { model: asked, ...(opts.provider ? { provider: String(opts.provider) } : {}) };
  return fail(`${found.several ? `More than one model is called "${asked}".` : `"${asked}" is not on the desktop's model list.`} Nothing was signed and no key was used.\n`
    + (found.near.length ? `Closest entries:\n${found.near.map(row => `  ${showModel(row)}`).join('\n')}\n` : '')
    + 'Pass one of the exact ids, or ask the owner. If the owner added the model after this list was made, use --model-unlisted.');
}

/** The payload's thinking level, checked against the chosen model before a key is used up. */
function effortField(bundle, opts, chosen) {
  if (opts.effort === true) fail('--effort needs a value.');
  const asked = opts.effort === undefined ? '' : String(opts.effort).trim();
  if (asked.toLowerCase() === 'default') return {};
  const isNew = !opts['task-id'];
  const id = chosen.model ?? (isNew ? bundle.models?.default : undefined);
  const row = modelRows(bundle).find(item => item.id === id);
  const levels = Array.isArray(row?.effort) ? row.effort : [];
  const names = row?.effortNames ?? {};
  const offer = levels.map(level => `${level}${names[level] ? ` (${names[level]})` : ''}${level === row.usualEffort ? ' [usual]' : ''}`).join(', ');
  if (!asked) {
    if (isNew && levels.length > 1 && bundle.models.effortChosenBy === 'agent') {
      fail(`Say how hard ${row.name} should think about this task: --effort <level>. Nothing was signed and no key was used.\n`
        + `Levels, lightest first: ${offer}\n`
        + 'If the owner named a level, use it. Otherwise go light for simple tasks and high for demanding ones. If you cannot tell: --effort default');
    }
    return {};
  }
  // The desktop checks a level this list cannot judge.
  if (!levels.length) return { effort: asked };
  const level = levels.find(item => [item, names[item]].some(text => simple(text) === simple(asked)));
  if (!level) fail(`${row.name} has no thinking level called "${asked}". Nothing was signed and no key was used.\nIt offers, lightest first: ${offer}`);
  return { effort: level };
}

function cmdModels(opts) {
  if (!opts.keys) fail('--keys is required');
  const bundle = loadKeys(opts.keys);
  if (opts.update !== undefined) {
    if (opts.update === true) fail('--update needs the path of the new list.');
    let list;
    try { list = JSON.parse(readFileSync(opts.update, 'utf8')); } catch (error) { fail(`Cannot read the model list: ${error.message}`); }
    const rows = list?.available;
    if (!Array.isArray(rows) || !rows.length || !rows.every(row => ['connection', 'name', 'id'].every(key => typeof row?.[key] === 'string' && row[key]) && row.id.includes('/'))) {
      fail('Not a Mochi model list. The keys file was not changed.');
    }
    bundle.models = list;
    saveKeys(opts.keys, bundle);
  }
  if (!modelRows(bundle).length) fail('This key bundle has no model list. Ask the owner for one: Mochi Mail settings, Copy model list.');
  console.log(JSON.stringify(bundle.models, null, 2));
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
  const chosen = modelField(bundle, opts, instructions);
  const thinking = effortField(bundle, opts, chosen);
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
    ...chosen,
    ...thinking,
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
  // Burn the token in the agent's copy before returning the email.
  token.usedAt = issuedAt;
  token.usedFor = payload.title;
  saveKeys(opts.keys, bundle);
  const output = {
    to: opts.to,
    subject: opts.subject ?? `[DESKTOP-TASK] ${payload.title}`,
    body,
    tokenId: token.id,
    taskId: payload.taskId ?? null,
    model: payload.model ?? (payload.taskId ? 'unchanged' : 'default'),
    effort: payload.effort ?? (payload.taskId && !payload.model ? 'unchanged' : 'default'),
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
else if (command === 'models') cmdModels(opts);
else {
  process.stderr.write('Commands: list, models, sign, verify-result\n');
  process.exit(1);
}
