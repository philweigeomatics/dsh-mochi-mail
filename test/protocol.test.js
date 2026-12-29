import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hasSubjectTag, subjectTitle } from '../lib/envelope.js';
import { generateSigningKeyPair, signText, verifyText } from '../lib/signing.js';
import {
  buildSignedTask, buildSignedResult, extractSignedBlock, decodePayload,
  validateTaskPayload, validateTiming, TASK_BEGIN, TASK_END, RESULT_BEGIN, RESULT_END,
} from '../lib/signed-envelope.js';
import {
  createTokenList, writeTokenStore, readTokenStore, revokeTokenStore, isTokenStoreExpired,
  ensureResultSigningKey, readResultSigningKey, tokenStoreSummary, removeLegacyKeyFile,
} from '../lib/tokens.js';
import { normalizeEmail, parseAllowList, slugifyTitle, sanitizeAttachmentName } from '../lib/gateway.js';
import { createHash } from 'node:crypto';
import { buildTools, ADMIN_ACTIONS } from '../lib/tools.js';

const DAY = 86_400_000;

test('subject tag and title', () => {
  assert.equal(hasSubjectTag('[DESKTOP-TASK] Do the thing'), true);
  assert.equal(hasSubjectTag('Re: [desktop-task] Do the thing'), true);
  assert.equal(hasSubjectTag('DESKTOP-TASK: Do it'), true);
  assert.equal(hasSubjectTag('Normal subject'), false);
  assert.equal(subjectTitle('Re: [DESKTOP-TASK] Re: Model the market'), 'Model the market');
  assert.equal(subjectTitle('[DESKTOP-TASK]', 'DESKTOP-TASK'), 'Email task');
});

test('ed25519 signs and verifies; tampering breaks it', () => {
  const { publicKey, privateKey } = generateSigningKeyPair();
  const signature = signText('hello', privateKey);
  assert.match(signature, /^[0-9a-f]{128}$/);
  assert.equal(verifyText('hello', signature, publicKey), true);
  assert.equal(verifyText('hello!', signature, publicKey), false);
  assert.equal(verifyText('hello', signature, generateSigningKeyPair().publicKey), false);
  assert.equal(verifyText('hello', 'zz', publicKey), false);
});

test('token list: 100 one-time keys, each verifies only its own signature', () => {
  const now = Date.UTC(2026, 11, 24, 10, 0, 0);
  const { store, privateTokens } = createTokenList({ days: 10, count: 100, now });
  assert.equal(store.tokens.length, 100);
  assert.equal(privateTokens.length, 100);
  assert.equal(store.expiresAt, new Date(now + 10 * DAY).toISOString());
  assert.equal(store.activatedAt, new Date(now).toISOString());
  // Public store has no private material.
  assert.equal(JSON.stringify(store).includes('PRIVATE KEY'), false);
  const first = store.tokens[0];
  const firstPriv = privateTokens[0];
  assert.equal(verifyText('payload', signText('payload', firstPriv.privateKey), first.publicKey), true);
  assert.equal(verifyText('payload', signText('payload', firstPriv.privateKey), store.tokens[1].publicKey), false);
});

test('days must be positive and bounded', () => {
  assert.throws(() => createTokenList({ days: 0 }), /positive/);
  assert.throws(() => createTokenList({ days: NaN }), /positive/);
  assert.throws(() => createTokenList({ days: 400 }), /no greater than 365/);
  assert.throws(() => createTokenList({ count: 0 }), /between 1 and 500/);
  assert.equal(createTokenList({ days: 1.5, count: 2 }).store.days, 1.5);
});

test('build a signed task, parse it, decode and validate it', () => {
  const now = Date.UTC(2026, 11, 24, 10, 0, 0);
  const { store, privateTokens } = createTokenList({ days: 7, count: 3, now });
  const issuedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + 10 * 60_000).toISOString();
  const payload = {
    version: 1, tokenId: '001', issuedAt, expiresAt, title: 'Map the market',
    instructions: 'Do the thing.\nSecond line with ünicode.', attachments: [],
  };
  const block = buildSignedTask(payload, privateTokens[0].privateKey);
  assert.ok(block.startsWith(TASK_BEGIN) && block.endsWith(TASK_END));
  const email = `Hello,\n\n${block}\n\nRegards`;
  const extracted = extractSignedBlock(email, 'task');
  assert.equal(extracted.ok, true);
  assert.deepEqual(decodePayload(extracted.payload).value, payload);
  const token = store.tokens.find(t => t.id === '001');
  assert.equal(verifyText(extracted.payload, extracted.signature, token.publicKey), true);
  assert.equal(verifyText(extracted.payload, extracted.signature, store.tokens[1].publicKey), false);
  assert.deepEqual(validateTaskPayload(payload), { ok: true });
  assert.deepEqual(validateTiming(payload, store, now + 60_000), { ok: true });
});

test('tampered instructions or attachments change the decoded payload and fail the signature', () => {
  const now = Date.now();
  const { store, privateTokens } = createTokenList({ days: 7, count: 1, now });
  const payload = {
    version: 1, tokenId: '001', issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 600_000).toISOString(),
    title: 'Pay', instructions: 'Send $10 to A', attachments: [],
  };
  const block = buildSignedTask(payload, privateTokens[0].privateKey);
  const extracted = extractSignedBlock(block, 'task');
  const token = store.tokens[0];
  // Payload is immutable inside the block; a swapped payload has a different signature.
  const forged = buildSignedTask({ ...payload, instructions: 'Send $1000 to B' }, privateTokens[0].privateKey);
  const forgedExtract = extractSignedBlock(forged, 'task');
  assert.equal(verifyText(forgedExtract.payload, extracted.signature, token.publicKey), false);
  // Attachment change requires re-signing; the old signature no longer matches.
  const withAttachment = buildSignedTask({
    ...payload, attachments: [{ name: 'x.pdf', size: 3, sha256: createHash('sha256').update('abc').digest('hex') }],
  }, privateTokens[0].privateKey);
  const att = extractSignedBlock(withAttachment, 'task');
  assert.equal(verifyText(att.payload, extracted.signature, token.publicKey), false);
});

test('quoted old blocks are ignored; two unquoted blocks are rejected', () => {
  const now = Date.now();
  const { privateTokens } = createTokenList({ days: 7, count: 2, now });
  const mk = id => buildSignedTask({
    version: 1, tokenId: id, issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 600_000).toISOString(),
    title: id, instructions: 'x', attachments: [],
  }, privateTokens[Number(id) - 1].privateKey);
  const reply = `Thanks!\n\n> ${mk('001').split('\n').join('\n> ')}\n\n${mk('002')}`;
  const extracted = extractSignedBlock(reply, 'task');
  assert.equal(extracted.ok, true);
  assert.equal(decodePayload(extracted.payload).value.tokenId, '002');
  const two = extractSignedBlock(`${mk('001')}\n${mk('002')}`, 'task');
  assert.deepEqual(two, { ok: false, reason: 'multiple-signed-blocks' });
});

test('wrapped payload lines are rejoined before verification', () => {
  const now = Date.now();
  const { privateTokens } = createTokenList({ days: 7, count: 1, now });
  const payload = { version: 1, tokenId: '001', issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 600_000).toISOString(), title: 'Wrap', instructions: 'x'.repeat(200), attachments: [] };
  const block = buildSignedTask(payload, privateTokens[0].privateKey);
  const lines = block.split('\n');
  const p = lines[1];
  const wrapped = `${p.slice(0, 30)}\n${p.slice(30, 90)}\n${p.slice(90)}`;
  const email = [lines[0], wrapped, ...lines.slice(2)].join('\n');
  const extracted = extractSignedBlock(email, 'task');
  assert.equal(extracted.ok, true);
  assert.equal(decodePayload(extracted.payload).value.instructions, 'x'.repeat(200));
});

test('malformed blocks are rejected', () => {
  assert.deepEqual(extractSignedBlock('no block here', 'task'), { ok: false, reason: 'missing-signed-block' });
  assert.deepEqual(extractSignedBlock(`${TASK_BEGIN}\npayload: abc\n${TASK_END}`, 'task'), { ok: false, reason: 'malformed-signed-block' });
  assert.deepEqual(extractSignedBlock(`${TASK_BEGIN}\npayload: abc\nsignature: 1234\n${TASK_END}`, 'task'), { ok: false, reason: 'malformed-signature' });
  assert.equal(decodePayload('!!!').ok, false);
});

test('timing window: stale, future, expired task, expired list, activation', () => {
  const now = Date.UTC(2026, 11, 24, 10, 0, 0);
  const { store } = createTokenList({ days: 7, count: 1, now });
  const base = {
    version: 1, tokenId: '001', title: 't', instructions: 'x', attachments: [],
  };
  const iso = t => new Date(t).toISOString();
  const ok = { ...base, issuedAt: iso(now), expiresAt: iso(now + 600_000) };
  assert.deepEqual(validateTiming(ok, store, now + 60_000), { ok: true });
  assert.deepEqual(validateTiming({ ...ok, issuedAt: iso(now - 11 * 60_000), expiresAt: iso(now) }, store, now), { ok: false, reason: 'stale-issued-at' });
  assert.deepEqual(validateTiming({ ...ok, issuedAt: iso(now + 11 * 60_000), expiresAt: iso(now + 20 * 60_000) }, store, now), { ok: false, reason: 'issued-in-future' });
  assert.deepEqual(validateTiming({ ...ok, expiresAt: iso(now - 1) }, store, now), { ok: false, reason: 'task-expired' });
  const longList = createTokenList({ days: 10, count: 1, now });
  assert.deepEqual(validateTiming({ ...ok, expiresAt: iso(now + 8 * DAY) }, longList.store, now), { ok: false, reason: 'task-window-too-long' });
  assert.deepEqual(validateTiming(ok, store, Date.parse(store.expiresAt) + 1), { ok: false, reason: 'list-expired' });
  assert.deepEqual(validateTiming(ok, store, Date.parse(store.activatedAt) - 1), { ok: false, reason: 'list-not-active' });
  const laterTask = { ...ok, issuedAt: iso(Date.parse(store.expiresAt) - 60_000), expiresAt: iso(Date.parse(store.expiresAt) + 1) };
  assert.deepEqual(validateTiming(laterTask, store, Date.parse(store.expiresAt) - 30_000), { ok: false, reason: 'task-outlives-list' });
});

test('shape validation of payload fields', () => {
  const good = {
    version: 1, tokenId: '001', issuedAt: new Date().toISOString(), expiresAt: new Date().toISOString(),
    title: 'x', instructions: 'hello', attachments: [{ name: 'a.pdf', size: 10, sha256: 'a'.repeat(64) }],
  };
  assert.deepEqual(validateTaskPayload(good), { ok: true });
  assert.equal(validateTaskPayload({ ...good, version: 2 }).reason, 'unsupported-version');
  assert.equal(validateTaskPayload({ ...good, tokenId: '' }).reason, 'missing-token-id');
  assert.equal(validateTaskPayload({ ...good, instructions: '  ' }).reason, 'missing-instructions');
  assert.equal(validateTaskPayload({ ...good, attachments: [{ name: 'a', size: 10, sha256: 'zz' }] }).reason, 'invalid-attachment-hash');
  assert.equal(validateTaskPayload({ ...good, attachments: 'x' }).reason, 'invalid-attachments');
  assert.equal(validateTaskPayload({ ...good, mode: 5 }).reason, 'invalid-mode');
});

test('result blocks verify with the desktop result key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mochi-tokens-'));
  try {
    const key = ensureResultSigningKey(dir);
    const payload = { version: 1, kind: 'result', tokenId: '001', taskId: 'task-abc', threadId: 'task-abc', status: 'done', completedAt: new Date().toISOString(), result: 'All done.' };
    const block = buildSignedResult(payload, key.privateKey);
    assert.ok(block.startsWith(RESULT_BEGIN) && block.endsWith(RESULT_END));
    const extracted = extractSignedBlock(`Report\n\n${block}\n`, 'result');
    assert.equal(extracted.ok, true);
    assert.equal(verifyText(extracted.payload, extracted.signature, key.publicKey), true);
    assert.equal(verifyText(extracted.payload, extracted.signature, generateSigningKeyPair().publicKey), false);
    // A task block is not a result block.
    assert.equal(extractSignedBlock(block, 'task').ok, false);
    assert.deepEqual(readResultSigningKey(dir), key);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('token store file: read, revoke, expiry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mochi-store-'));
  try {
    const now = Date.now();
    const { store } = createTokenList({ days: 2, count: 5, now });
    writeTokenStore(dir, store);
    const read = readTokenStore(dir);
    assert.equal(read.tokens.length, 5);
    assert.equal(JSON.stringify(read).includes('PRIVATE KEY'), false);
    assert.equal(isTokenStoreExpired(read, now + DAY), false);
    assert.equal(isTokenStoreExpired(read, now + 2 * DAY), true);
    const summary = tokenStoreSummary(read, now);
    assert.equal(summary.remaining, 5);
    assert.equal(revokeTokenStore(dir), true);
    const revoked = readTokenStore(dir);
    assert.equal(revoked.tokens.length, 0);
    assert.ok(revoked.revokedAt);
    assert.equal(tokenStoreSummary(revoked, now).remaining, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('helpers: allowlist, slugs, attachment names', () => {
  assert.deepEqual(parseAllowList('A@x.com\nb@y.com; A@x.com'), ['a@x.com', 'b@y.com']);
  assert.equal(normalizeEmail('Alex <Alex.Smith@Example.com>'), 'alex.smith@example.com');
  assert.equal(slugifyTitle('  Market Sizing: EV Charging / BC  '), 'market-sizing-ev-charging-bc');
  assert.equal(slugifyTitle(''), 'task');
  assert.equal(sanitizeAttachmentName('../../evil?.pdf', 'fallback'), '_.._evil_.pdf');
  assert.equal(sanitizeAttachmentName('', 'fallback'), 'fallback');
  assert.equal(sanitizeAttachmentName('report.pdf', 'fallback'), 'report.pdf');
});

test('mochi-signer CLI: sign, list, verify-result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mochi-cli-'));
  try {
    const { store, privateTokens } = createTokenList({ days: 7, count: 2 });
    const key = ensureResultSigningKey(dir);
    const bundlePath = join(dir, 'mochi-keys.json');
    writeFileSync(bundlePath, JSON.stringify({
      version: 1, algorithm: 'Ed25519', listId: store.listId, validFrom: store.activatedAt, validUntil: store.expiresAt,
      tokens: privateTokens, desktopResultPublicKey: key.publicKey,
    }));
    const { execFileSync } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const cli = fileURLToPath(new URL('../tools/mochi-signer.mjs', import.meta.url));
    const attach = join(dir, 'brief.pdf');
    writeFileSync(attach, 'pdf-bytes');
    const out = execFileSync(process.execPath, [cli, 'sign', '--keys', bundlePath, '--to', 'mochi-tasks@outlook.com', '--id', '001', '--title', 'Test', '--instructions', 'Do the thing.', '--attach', attach], { encoding: 'utf8' });
    const mail = JSON.parse(out);
    assert.equal(mail.to, 'mochi-tasks@outlook.com');
    assert.match(mail.subject, /^\[DESKTOP-TASK\] Test$/);
    // The email stays readable to a human, and the readable copy is quoted so
    // it never counts as a second signed block or an instruction.
    assert.match(mail.body, /Readable copy for the record/);
    assert.match(mail.body, /> Instructions:\n> Do the thing\./);
    assert.match(mail.body, /> - brief\.pdf \(9 bytes, SHA-256 [0-9a-f]{64}\)/);
    const extracted = extractSignedBlock(mail.body, 'task');
    assert.equal(extracted.ok, true);
    const payload = decodePayload(extracted.payload).value;
    assert.equal(payload.instructions, 'Do the thing.');
    assert.deepEqual(payload.attachments, [{ name: 'brief.pdf', size: 9, sha256: createHash('sha256').update('pdf-bytes').digest('hex') }]);
    const token = store.tokens.find(t => t.id === '001');
    assert.equal(verifyText(extracted.payload, extracted.signature, token.publicKey), true);
    // Token burned in the agent's copy: re-signing 001 fails.
    assert.throws(() => execFileSync(process.execPath, [cli, 'sign', '--keys', bundlePath, '--to', 'mochi-tasks@outlook.com', '--id', '001', '--title', 'Again', '--instructions', 'x'], { encoding: 'utf8', stdio: 'pipe' }), /already used/);
    // --to is mandatory: no destination is baked into the signer.
    assert.throws(() => execFileSync(process.execPath, [cli, 'sign', '--keys', bundlePath, '--id', '002', '--title', 'No destination', '--instructions', 'x'], { encoding: 'utf8', stdio: 'pipe' }), /--to/);
    const list = JSON.parse(execFileSync(process.execPath, [cli, 'list', '--keys', bundlePath], { encoding: 'utf8' }));
    assert.equal(list.tokens.find(t => t.id === '001').used, true);
    assert.equal(list.tokens.find(t => t.id === '002').used, false);
    // Verify a desktop result.
    const resultBlock = buildSignedResult({ version: 1, kind: 'result', tokenId: '001', taskId: 'task-1', threadId: 'task-1', status: 'done', completedAt: new Date().toISOString(), result: 'Did it.' }, key.privateKey);
    const resultFile = join(dir, 'result.txt');
    writeFileSync(resultFile, `Done.\n\n${resultBlock}\n`);
    const verified = JSON.parse(execFileSync(process.execPath, [cli, 'verify-result', '--keys', bundlePath, '--file', resultFile], { encoding: 'utf8' }));
    assert.equal(verified.verified, true);
    assert.equal(verified.result, 'Did it.');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('admin actions are refused inside an email-task session', async () => {
  const gateway = { store: { tasks: [{ id: 'task-1', sessionId: 'session-task' }] } };
  const tool = buildTools(gateway)[0];
  assert.ok(ADMIN_ACTIONS.has('issue_tokens'));
  for (const action of ['issue_tokens', 'revoke_tokens', 'allow_add', 'signout']) {
    const result = await tool.execute({ action, days: 7, confirm: true, address: 'a@b.co' }, { agent: { id: 'session-task' } });
    assert.equal(result.ok, false);
    assert.match(result.error, /only available to the owner/);
  }
});
