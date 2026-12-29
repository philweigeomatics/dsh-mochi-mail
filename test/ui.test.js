import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { handleUiRequest, originAllowed } from '../lib/ui-route.js';
import { sanitizeSettingsPatch } from '../lib/settings.js';
import { MochiGateway } from '../lib/gateway.js';
import { createTokenList, writeTokenStore, revokeTokenStore } from '../lib/tokens.js';

function req(body, headers = {}) {
  return new Request('http://127.0.0.1:3080/api/mochi-mail', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-mochi-mail': '1', 'sec-fetch-site': 'same-origin', host: '127.0.0.1:3080', ...headers },
    body: JSON.stringify(body),
  });
}

function fakeGateway(overrides = {}) {
  const presets = [{ id: 'mochi' }, { id: 'standard' }, { id: 'broken', broken: 'x' }];
  return {
    ctx: {
      agentPresets: { list: async () => presets },
      llm: {
        resolveCallConfig: async selection => {
          if (selection.model === 'no-such-model') throw new Error('unknown model');
          return selection;
        },
      },
      get: () => undefined,
    },
    configSnapshot: () => ({
      mailboxAddress: 'old@example.com', allowFrom: 'a@example.com', tasksRoot: '', subjectTag: 'DESKTOP-TASK',
      pollMinutes: 1, autoSignIn: true, defaultPreset: 'mochi', defaultProvider: '', defaultModel: '', defaultEffort: '',
      replyOnAccept: true, replyOnComplete: true, maxTasksPerHour: 30, maxAttachments: 20, clientId: '', tenant: '',
    }),
    status: async () => ({ ok: true, sample: true }),
    ...overrides,
  };
}

test('UI route refuses requests without the plugin header or from a foreign origin', async () => {
  const gateway = fakeGateway();
  const denied = await handleUiRequest(gateway, req({ action: 'status' }, { 'x-mochi-mail': '' }));
  assert.equal(denied.status, 403);
  const foreign = await handleUiRequest(gateway, req({ action: 'status' }, { origin: 'https://evil.example' }));
  assert.equal(foreign.status, 403);
  const wrongSite = await handleUiRequest(gateway, req({ action: 'status' }, { 'sec-fetch-site': 'cross-site' }));
  assert.equal(wrongSite.status, 403);
  assert.equal(originAllowed(req({}, { origin: 'http://127.0.0.1:3080' })), true);
  assert.equal(originAllowed(req({}, { origin: 'http://127.0.0.1:9999' })), false);
});

test('UI route dispatches status and rejects an unknown action as JSON', async () => {
  const gateway = fakeGateway();
  const ok = await handleUiRequest(gateway, req({ action: 'status' }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, value: { ok: true, sample: true } });
  const unknown = await handleUiRequest(gateway, req({ action: 'nope' }));
  assert.equal(unknown.status, 400);
  const doc = await unknown.json();
  assert.equal(doc.ok, false);
});

test('UI route requires confirmation before issuing or revoking keys', async () => {
  let issued = false;
  const gateway = fakeGateway({ issueTokens: () => { issued = true; return { expiresAt: new Date().toISOString() }; }, revokeTokens: () => ({ revoked: true }) });
  const body = await (await handleUiRequest(gateway, req({ action: 'issue_tokens', days: 3 }))).json();
  assert.equal(body.ok, false);
  assert.match(body.message, /Confirm issuing/);
  assert.equal(issued, false);
  const revoke = await (await handleUiRequest(gateway, req({ action: 'revoke_tokens' }))).json();
  assert.equal(revoke.ok, false);
  assert.match(revoke.message, /Confirm revoking/);
});

test('settings sanitizer validates and normalizes fields', async () => {
  const gateway = fakeGateway();
  const patch = await sanitizeSettingsPatch(gateway, {
    mailboxAddress: 'Mochi.Tasks@Outlook.com', allowFrom: 'A@example.com\nb@example.com; a@example.com',
    subjectTag: '[my-tasks]', pollMinutes: '5', maxTasksPerHour: '0', maxAttachments: '10',
    autoSignIn: false, replyOnAccept: false, replyOnComplete: false, tasksRoot: tmpdir(),
  });
  assert.equal(patch.mailboxAddress, 'mochi.tasks@outlook.com');
  assert.equal(patch.allowFrom, 'a@example.com\nb@example.com');
  assert.equal(patch.subjectTag, 'MY-TASKS');
  assert.equal(patch.pollMinutes, 5);
  assert.equal(patch.maxTasksPerHour, 0);
  assert.equal(patch.autoSignIn, false);
  assert.equal(patch.replyOnAccept, false);
  assert.equal(patch.replyOnComplete, false);
  await assert.rejects(() => sanitizeSettingsPatch(gateway, { mailboxAddress: 'not-an-email' }), /valid email/);
  for (const provider of ['gmail.com', 'yahoo.co.uk', 'icloud.com']) {
    await assert.rejects(() => sanitizeSettingsPatch(gateway, { mailboxAddress: `mochi@${provider}` }), /must be an Outlook\.com or Microsoft 365/);
    assert.equal((await sanitizeSettingsPatch(gateway, { allowFrom: `owner@${provider}` })).allowFrom, `owner@${provider}`);
  }
  await assert.rejects(() => sanitizeSettingsPatch(gateway, { allowFrom: 'good@example.com\nbad' }), /Not valid email addresses/);
  await assert.rejects(() => sanitizeSettingsPatch(gateway, { tasksRoot: 'relative/path' }), /absolute folder/);
  await assert.rejects(() => sanitizeSettingsPatch(gateway, { subjectTag: 'bad tag!' }), /Subject tag/);
});

test('settings sanitizer validates routing defaults against live DSH presets and models', async () => {
  const gateway = fakeGateway();
  const patch = await sanitizeSettingsPatch(gateway, { defaultPreset: 'standard', defaultProvider: 'p', defaultModel: 'm', defaultEffort: 'high' });
  assert.equal(patch.defaultPreset, 'standard');
  assert.equal(patch.defaultProvider, 'p');
  assert.equal(patch.defaultModel, 'm');
  await assert.rejects(() => sanitizeSettingsPatch(gateway, { defaultPreset: 'broken' }), /Unknown default mode/);
  await assert.rejects(() => sanitizeSettingsPatch(gateway, { defaultProvider: 'p', defaultModel: 'no-such-model' }), /not available/);
  await assert.rejects(() => sanitizeSettingsPatch(gateway, { defaultProvider: 'p', defaultModel: '' }), /both be blank/);
  const cleared = await sanitizeSettingsPatch(gateway, { defaultProvider: '', defaultModel: '', defaultEffort: '' });
  assert.equal(cleared.defaultProvider, '');
});

test('handoff prompt is self-contained: spec, private keys, signer and destination', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mochi-handoff-'));
  try {
    const { store, privateTokens } = createTokenList({ days: 3, count: 2 });
    writeTokenStore(dir, store);
    const bundle = { version: 1, algorithm: 'Ed25519', listId: store.listId, validFrom: store.activatedAt, validUntil: store.expiresAt, tokens: privateTokens, desktopResultPublicKey: 'PUB' };
    const gw = Object.create(MochiGateway.prototype);
    gw.privateBundle = bundle;
    gw.dataDir = dir;
    gw.handoffDir = dir;
    gw.config = { mailboxAddress: 'bot@example.com', allowFrom: 'me@example.com', subjectTag: 'DESKTOP-TASK', shareModels: false };
    gw.store = { state: { addedAllow: [], removedAllow: [] } };
    const result = await gw.handoffPrompt();
    assert.equal(result.ok, true);
    assert.match(result.text, /HANDOFF SPEC/);
    assert.match(result.text, /YOUR PRIVATE KEY BUNDLE/);
    assert.match(result.text, /BEGIN PRIVATE KEY/);
    assert.match(result.text, /SIGNING HELPER/);
    assert.match(result.text, /bot@example\.com/);
    assert.match(result.text, /me@example\.com/);
    assert.equal(result.remaining, 2);
    // A revoked list must not hand out a private bundle.
    assert.equal(revokeTokenStore(dir), true);
    const afterRevoke = await gw.handoffPrompt();
    assert.equal(afterRevoke.ok, false);
    assert.match(afterRevoke.error, /revoked/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Mochi signature is configurable, appended to replies, and can be left blank', () => {
  const gw = Object.create(MochiGateway.prototype);
  gw.config = {};
  assert.equal(gw.signatureText(), 'Mochi\nDesktop email assistant for DeepSeek Harness');
  assert.deepEqual(gw.withSignature(['hello']), ['hello', '', '-- ', 'Mochi\nDesktop email assistant for DeepSeek Harness', '']);
  gw.config = { mochiSignature: { get: () => 'Mochi\nSmall helper for big lists\r\n' } };
  assert.equal(gw.signatureText(), 'Mochi\nSmall helper for big lists');
  assert.deepEqual(gw.withSignature(['hello']), ['hello', '', '-- ', 'Mochi\nSmall helper for big lists', '']);
  gw.config = { mochiSignature: '' };
  assert.equal(gw.signatureText(), '');
  assert.deepEqual(gw.withSignature(['hello']), ['hello', '']);
});

test('settings sanitizer accepts and bounds Mochi signature; model select catalog is live', async () => {
  const gateway = fakeGateway();
  const withSignature = await sanitizeSettingsPatch(gateway, { mochiSignature: '  Mochi\nBot  ' });
  assert.equal(withSignature.mochiSignature, 'Mochi\nBot');
  const cleared = await sanitizeSettingsPatch(gateway, { mochiSignature: '' });
  assert.equal(cleared.mochiSignature, '');
  await assert.rejects(() => sanitizeSettingsPatch(gateway, { mochiSignature: 'x'.repeat(2001) }), /2000 characters/);

  // Catalog: lists models per provider, tolerates a failing provider, and always
  // keeps the effective DSH default route selectable.
  const gw = Object.create(MochiGateway.prototype);
  gw.logger = { warn() {} };
  gw.config = { defaultProvider: '', defaultModel: '', defaultEffort: '', defaultPreset: 'mochi' };
  gw._modelCatalog = undefined;
  gw.ctx = {
    llm: {
      listProviders: () => [{ id: 'alpha', name: 'Alpha' }, { id: 'broken', name: 'Broken' }, { id: 'beta', name: 'Beta' }],
      listModels: async id => {
        if (id === 'broken') throw new Error('offline');
        if (id === 'alpha') return [{ id: 'a-one', name: 'A One' }, { id: 'a-two', name: 'a-two' }];
        return [{ id: 'b-one', name: 'B One' }];
      },
      resolveModelInfo: async (provider, model) => ({ name: `${provider}/${model}`, reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' } }),
    },
  };
  const catalog = await gw.modelCatalog();
  assert.deepEqual(catalog.providers.map(p => p.id), ['alpha', 'beta']);
  assert.equal(catalog.providers[0].models[0].name, 'A One');
  assert.deepEqual(catalog.default, { preset: 'mochi', provider: '', model: '', effort: '' });
  const info = await gw.modelInfo('alpha', 'a-one');
  assert.deepEqual(info.efforts, [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }]);
  assert.equal(info.defaultEffort, 'low');
});

test('downloadKeysBundle returns downloadable JSON for an active list and refuses inactive lists', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mochi-download-'));
  try {
    const gw = Object.create(MochiGateway.prototype);
    gw.dataDir = dir;
    gw.handoffDir = dir;
    gw.config = { shareModels: false };
    const put = (store, privateTokens) => {
      writeTokenStore(dir, store);
      gw.privateBundle = {
        version: 1, algorithm: 'Ed25519', listId: store.listId, validFrom: store.activatedAt, validUntil: store.expiresAt,
        tokens: privateTokens, desktopResultPublicKey: 'PUB',
      };
    };
    const active = createTokenList({ days: 3, count: 2 });
    put(active.store, active.privateTokens);
    const result = await gw.downloadKeysBundle();
    assert.equal(result.ok, true);
    assert.equal(result.filename, 'mochi-keys.json');
    assert.equal(result.remaining, 2);
    const parsed = JSON.parse(result.content);
    assert.equal(parsed.listId, active.store.listId);
    assert.equal(parsed.tokens.length, 2);
    assert.match(parsed.tokens[0].privateKey, /BEGIN PRIVATE KEY/);
    assert.equal(parsed.desktopResultPublicKey, 'PUB');

    const expired = createTokenList({ days: 1, count: 1, now: Date.now() - 2 * 86_400_000 });
    put(expired.store, expired.privateTokens);
    await assert.rejects(() => gw.downloadKeysBundle(), /expired/);

    const revoked = createTokenList({ days: 3, count: 1 });
    put(revoked.store, revoked.privateTokens);
    revokeTokenStore(dir);
    await assert.rejects(() => gw.downloadKeysBundle(), /revoked/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
