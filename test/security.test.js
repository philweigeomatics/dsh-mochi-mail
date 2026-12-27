// Regression tests for the trust boundary. Synthetic keys, no network, isolated home.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MochiGateway } from '../lib/gateway.js';
import { GraphError } from '../lib/mailbox.js';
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

test('private keys are never written to disk and do not outlive the process', t => {
  const { dir, g } = fixture(t);
  mkdirSync(g.handoffDir, { recursive: true });
  writeFileSync(join(g.handoffDir, 'beanie-keys.json'), 'left by an older version');
  g.issueTokens({ days: 7, count: 3 });
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile());
  for (const f of files) {
    if (f.name === 'result-signing-key.json') continue; // the desktop's own key, cannot sign tasks
    const text = readFileSync(join(f.parentPath, f.name), 'utf8');
    assert.doesNotMatch(text, /-----BEGIN PRIVATE KEY-----\s*(?:\\n)?[A-Za-z0-9+/]{20}/, f.name);
  }
  assert.equal(existsSync(join(g.handoffDir, 'beanie-keys.json')), false);
  assert.equal(JSON.parse(g.downloadKeysBundle().content).tokens.length, 3);
  assert.match(g.handoffPrompt().text, /BEGIN PRIVATE KEY/);
  g.privateBundle = null; // a restart
  assert.throws(() => g.downloadKeysBundle(), /no longer held/);
  assert.match(g.handoffPrompt().error, /no longer held/);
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

test('no Microsoft sign-in starts until the user supplies their own app ID', async t => {
  const { g } = fixture(t, { clientId: '' });
  g.mailbox.startSignIn = async () => assert.fail('must not contact Microsoft');
  assert.equal((await g.loginTick()).needsClientId, true);
  assert.match((await g.startSignInNow()).error, /client\) ID/);
  assert.equal(g.mailbox.config().clientId, '');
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
