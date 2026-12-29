// Regression tests for the trust boundary. Synthetic keys, no network, isolated home.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MochiGateway } from '../lib/gateway.js';
import { MOCHI_CLIENT_ID } from '../lib/auth.js';
import { AuthError, GraphError } from '../lib/mailbox.js';
import { htmlToText } from '../lib/graph.js';
import { buildSignedTask, extractSignedBlock, validateTiming } from '../lib/signed-envelope.js';
import { createTokenList, readTokenStore, writeTokenStore } from '../lib/tokens.js';
import { buildTools } from '../lib/tools.js';

const owner = 'owner@example.org', bot = 'mochi@example.org';

function fixture(t, config = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mochi-sec-'));
  const home = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(() => {
    if (home === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = home;
    rmSync(dir, { recursive: true, force: true });
  });
  const live = new Map(), sent = [], created = [];
  const ctx = {
    agents: live, agentPresets: { list: async () => [{ id: 'mochi' }] }, llm: { resolveCallConfig: async x => x },
    credentials: { readRecord: async () => undefined, modifyRecord: async () => {}, deleteRecord: async () => {} },
  };
  const g = new MochiGateway({ ctx, logger: { warn() {}, info() {} }, config: {
    mailboxAddress: bot, allowFrom: owner, defaultProvider: 'p', defaultModel: 'm', clientId: 'test-app', ...config,
  } });
  g.handoffDir = join(dir, 'handoff');
  g.materializeIncoming = async task => { created.push(task.id); };
  g.advanceThread = async () => {};
  g.mailbox.send = async mail => { sent.push(mail); };
  g.mailbox.markRead = async () => {};
  g.mailbox.attachments = async () => ({ attachments: [] });
  const { store, privateTokens } = createTokenList({ days: 7, count: 8 });
  writeTokenStore(g.dataDir, store);
  let n = 0;
  const deliver = async ({ signedAgo = 0, receivedAgo = 0, payload = {}, tamper = false, from = owner } = {}) => {
    const key = privateTokens[n], id = 'mail-' + n++, issued = Date.now() - signedAgo;
    // The list must already be active when an old message was signed.
    let text = buildSignedTask({ version: 1, tokenId: key.id, title: 'T', instructions: 'Do it.',
      issuedAt: new Date(issued).toISOString(), expiresAt: new Date(issued + 600_000).toISOString(), ...payload }, key.privateKey);
    if (tamper) text = text.replace(/signature: ./, s => s.slice(0, -1) + (s.endsWith('0') ? '1' : '0'));
    g.mailbox.read = async () => ({ id, text, subject: '[DESKTOP-TASK] T', from: { address: from }, received: new Date(Date.now() - receivedAgo).toISOString() });
    const result = await g.handleCandidate({ id });
    return { result, key: readTokenStore(g.dataDir).tokens.find(item => item.id === key.id) };
  };
  return { dir, g, live, sent, created, deliver, store };
}

test('private keys are never written to disk and do not outlive the process', async t => {
  const { dir, g } = fixture(t);
  mkdirSync(g.handoffDir, { recursive: true });
  const leftovers = ['mochi-keys.json', 'beanie-keys.json'].map(name => join(g.handoffDir, name)); // 1.0 used the second name
  for (const file of leftovers) {
    writeFileSync(file, 'left by the command line or an older version');
    assert.equal(g.keyFileOnDisk(), file);
    g.issueTokens({ days: 7, count: 3 });
    assert.equal(existsSync(file), false);
    writeFileSync(file, 'again'); g.revokeTokens();
    assert.equal(existsSync(file), false);
  }
  g.issueTokens({ days: 7, count: 3 });
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile());
  for (const f of files) {
    if (f.name === 'result-signing-key.json') continue; // the desktop's own key, cannot sign tasks
    const text = readFileSync(join(f.parentPath, f.name), 'utf8');
    assert.doesNotMatch(text, /-----BEGIN PRIVATE KEY-----\s*(?:\\n)?[A-Za-z0-9+/]{20}/, f.name);
  }
  assert.equal(g.keyFileOnDisk(), null);
  assert.equal(JSON.parse((await g.downloadKeysBundle()).content).tokens.length, 3);
  assert.match((await g.handoffPrompt()).text, /BEGIN PRIVATE KEY/);
  g.privateBundle = null; // a restart
  await assert.rejects(() => g.downloadKeysBundle(), /no longer held/);
  assert.match((await g.handoffPrompt()).error, /no longer held/);
});

test('admin actions are refused for every descendant of an email task', async t => {
  const { g, live } = fixture(t);
  g.store.addTask({ id: 'task-1', threadId: 'task-1', sessionId: 'S-task', status: 'running' });
  const agent = (id, parentSession, origin = 'subagent') => ({ id, session: { header: { id, ...(parentSession ? { parentSession, origin } : {}) } } });
  const task = agent('S-task'), child = agent('S-child', 'S-task'), grandchild = agent('S-grand', 'S-child');
  const normal = agent('S-normal'), normalChild = agent('S-nchild', 'S-normal'), orphan = agent('S-orphan', 'S-gone');
  for (const a of [task, child, grandchild, normal, normalChild]) live.set(a.id, a);
  const run = who => buildTools(g)[0].execute({ action: 'issue_tokens', count: 1 }, { agent: who });
  for (const who of [task, child, grandchild, orphan]) assert.match((await run(who)).error ?? '', /only available to the owner/, who.id);
  for (const who of [normal, normalChild, agent('S-fork', 'S-gone', 'user')]) assert.equal((await run(who)).ok, true, who.id);
});

test('a mailbox Microsoft does not identify is never adopted', async t => {
  for (const [identify, expected] of [
    [async () => { throw new Error('offline'); }, /did not confirm/],
    [async () => ({}), /did not confirm/],
    [async () => ({ mail: 'someone@example.org' }), /Signed in as someone@example.org/],
    [async () => ({ mail: 'alias@example.org', userPrincipalName: bot.toUpperCase() }), null],
  ]) {
    const { g } = fixture(t);
    const saved = [];
    Object.assign(g.mailbox, { identify, pollSignIn: async () => ({ pending: false, record: {} }), acceptSignIn: async (_r, account) => { saved.push(account); } });
    g.store.state.login = { expiresAt: Date.now() + 60_000 };
    const result = await g.loginTick();
    if (expected) { assert.match(result.error, expected); assert.deepEqual(saved, []); assert.equal(g.store.state.loginPaused, true); }
    else assert.deepEqual(saved, [bot]);
  }
});

test('the built-in Microsoft app is used unless the user enters their own', async t => {
  const realFetch = globalThis.fetch, posted = [];
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async (_url, init) => {
    posted.push(new URLSearchParams(String(init.body)).get('client_id'));
    return Response.json({ device_code: 'd', user_code: 'CODE', verification_uri: 'https://example.com', expires_in: 900 });
  };
  for (const clientId of ['', '  ', 'my-app']) {
    const { g } = fixture(t, { clientId });
    g.ctx.credentials.readRecord = async () => undefined;
    assert.equal((await g.startSignInNow()).userCode, 'CODE');
    assert.equal(g.configSnapshot().clientId, clientId, 'Settings shows only what the user entered');
  }
  assert.deepEqual(posted, [MOCHI_CLIENT_ID, MOCHI_CLIENT_ID, 'my-app']);
  assert.match(MOCHI_CLIENT_ID, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
});

test('a saved sign-in keeps its own app; a new app ID replaces it only once the new sign-in is approved', async t => {
  const { g } = fixture(t, { clientId: 'first-app' });
  let grant = { version: 1, account: bot, clientId: 'first-app', tenant: '', scope: 's', accessToken: 'old', refreshToken: 'r1', expiresAt: 0 };
  g.ctx.credentials.readRecord = async () => grant && { kind: 'grant', payload: grant };
  g.ctx.credentials.modifyRecord = async (_key, change) => { grant = (await change())?.payload; };
  g.ctx.credentials.deleteRecord = async () => { grant = undefined; };
  const realFetch = globalThis.fetch, posted = [];
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async (_url, init) => {
    posted.push(new URLSearchParams(String(init.body)));
    return Response.json({ access_token: 'fresh', refresh_token: 'r2', expires_in: 3600, token_type: 'Bearer', scope: 's' });
  };
  assert.equal(await g.mailbox.accessToken(), 'fresh');
  assert.equal(posted[0].get('client_id'), 'first-app');
  assert.equal((await g.startSignInNow()).alreadySignedIn, true);
  const app = async () => { g.ctx.agentPresets.list = async () => []; return (await g.status()).signInAppChanged; };
  assert.equal(await app(), false);
  // Cleared ID, as after an update: still connected through its old app, and offered the built-in one.
  g.config = { ...g.config, clientId: '' };
  assert.equal(await g.mailbox.accessToken({ force: true }), 'fresh');
  assert.equal(posted.at(-1).get('client_id'), 'first-app');
  assert.equal(await app(), true);
  // A mistyped ID leaves the mailbox connected.
  g.config = { ...g.config, clientId: 'typo' };
  assert.equal(await app(), true);
  g.mailbox.startSignIn = async () => { throw new Error('No such app registration'); };
  assert.match((await g.startSignInNow()).error, /No such app/);
  assert.equal(grant.clientId, 'first-app');
  assert.match((await g.status()).switchError, /No such app/);
  // A working ID starts a new sign-in. The old one keeps the inbox running until that is approved.
  g.config = { ...g.config, clientId: 'my-app' };
  g.mailbox.startSignIn = async () => ({ userCode: 'CODE', deviceCode: 'd', clientId: 'my-app', expiresAt: Date.now() + 60_000 });
  assert.equal((await g.startSignInNow()).userCode, 'CODE');
  assert.equal((await g.status()).switchError, '');
  let checks = 0;
  g.mailbox.listInbox = async () => { checks++; return []; };
  g.mailbox.pollSignIn = async () => ({ pending: true });
  await g.tick({ force: true });
  assert.deepEqual([checks, grant.clientId, g.store.state.login.userCode], [1, 'first-app', 'CODE']);
  // Every way the new sign-in can fail leaves the old one working and says why.
  const record = { version: 1, clientId: 'my-app', accessToken: 'x', expiresAt: Date.now() + 3_600_000 };
  const failures = [
    [async () => { throw new AuthError('must allow public client flows'); }, /public client flows/],
    [async () => ({ pending: false, record }), /someone@example\.org/],
  ];
  g.mailbox.identify = async () => ({ mail: 'someone@example.org' });
  for (const [poll, reason] of failures) {
    g.mailbox.pollSignIn = poll;
    await g.tick({ force: true });
    const now = await g.status();
    assert.match(now.switchError, reason);
    assert.deepEqual([grant.clientId, now.login, now.loginPaused], ['first-app', null, false]);
    await g.startSignInNow();
  }
  g.store.state.login.expiresAt = Date.now() - 1;
  await g.tick({ force: true });
  assert.match((await g.status()).switchError, /expired/);
  assert.equal(checks, 4);
  assert.equal((await g.startSignInNow()).userCode, 'CODE');
  g.mailbox.pollSignIn = async flow => ({ pending: false, record: { version: 1, clientId: flow.clientId, accessToken: 'x', expiresAt: Date.now() + 3_600_000 } });
  g.mailbox.identify = async () => ({ mail: bot });
  assert.equal((await g.loginTick()).signedIn, true);
  assert.equal(grant.clientId, 'my-app');
  assert.equal(await app(), false);
  assert.equal((await g.startSignInNow()).alreadySignedIn, true);
});

test('Google guidance reaches tasks only when that connector is installed', t => {
  const { g } = fixture(t);
  g.outboxInstruction = () => '';
  assert.doesNotMatch(g.buildPrompt({ id: 'x', instructions: 'Do it.' }), /google_/);
  g.ctx.tools = { get: name => name === 'google_evidence' ? {} : undefined };
  assert.match(g.buildPrompt({ id: 'x', instructions: 'Do it.' }), /google_mail/);
});

test('mail that waited while DSH was off still runs; mail that was late to the mailbox does not', () => {
  const now = Date.now(), H = 3_600_000, iso = x => new Date(x).toISOString();
  const store = { activatedAt: iso(now - 24 * H), expiresAt: iso(now + 24 * H) };
  const payload = { issuedAt: iso(now - 8 * H), expiresAt: iso(now - 8 * H + 600_000) };
  assert.equal(validateTiming(payload, store, now, iso(now - 8 * H + 5000)).ok, true);
  assert.equal(validateTiming(payload, store, now, iso(now - 7 * H)).reason, 'stale-issued-at');
  assert.equal(validateTiming(payload, store, now).reason, 'stale-issued-at');
  assert.equal(validateTiming(payload, store, now, 'garbage').reason, 'stale-issued-at');
  // A received time in the future cannot stretch the window, and an expired list always wins.
  assert.equal(validateTiming({ issuedAt: iso(now + H), expiresAt: iso(now + H + 600_000) }, store, now, iso(now + H)).reason, 'issued-in-future');
  assert.equal(validateTiming(payload, { ...store, expiresAt: iso(now - H) }, now, iso(now - 8 * H)).reason, 'list-expired');
});

test('a signed task that cannot start burns its key and tells the owner once', async t => {
  const { deliver, sent, created } = fixture(t);
  const mode = await deliver({ payload: { mode: 'nope' } });
  assert.equal(mode.result.reason, 'route-invalid');
  assert.ok(mode.key.usedAt);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, owner);
  assert.match(sent[0].body, /Unknown MODE "nope"/);
  await deliver({ payload: { taskId: 'task-unknown' } });
  assert.match(sent[1].body, /does not know/);
  assert.deepEqual(created, []);
});

test('unverified mail never gets a reply and never burns a key', async t => {
  const { deliver, sent } = fixture(t);
  const bad = await deliver({ tamper: true });
  assert.equal(bad.result.reason, 'bad-signature');
  assert.equal(bad.key.usedAt, null);
  assert.equal((await deliver({ from: 'stranger@example.org' })).result.outcome, 'ignored');
  assert.deepEqual(sent, []);
});

test('a Graph outage while reading attachments is retried, not treated as tampering', async t => {
  const { g, deliver, sent, created } = fixture(t);
  g.mailbox.attachments = async () => { throw new GraphError('throttled', { status: 429 }); };
  await assert.rejects(() => deliver(), /throttled/);
  assert.equal(readTokenStore(g.dataDir).tokens[0].usedAt, null);
  assert.equal(g.store.state.seen['mail-0'], undefined);
  assert.deepEqual([sent, created], [[], []]);
  g.mailbox.attachments = async () => ({ attachments: [{ name: 'extra.pdf', isInline: false, kind: 'file' }] });
  assert.equal((await deliver()).result.reason, 'attachment-mismatch');
  assert.match(sent[0].body, /do not exactly match/);
});

test('an HTML reply can quote the earlier task without blocking the new one', () => {
  const b = (p, s) => '-----BEGIN MOCHI SIGNED TASK-----<br>payload: ' + p + '<br>signature: ' + s.repeat(128) + '<br>-----END MOCHI SIGNED TASK-----';
  const block = extractSignedBlock(htmlToText('<div>' + b('new', 'a') + '</div><blockquote type="cite">x<blockquote>' + b('older', 'c') + '</blockquote>' + b('old', 'b') + '</blockquote>'));
  assert.deepEqual([block.ok, block.payload], [true, 'new']);
  assert.equal(extractSignedBlock(htmlToText('<blockquote>' + b('old', 'b') + '</blockquote>')).reason, 'missing-signed-block');
  assert.equal(htmlToText('<p>plain</p>'), 'plain');
});
