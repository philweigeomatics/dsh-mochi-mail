// Choosing a model from an exact ID or a rough name. Synthetic lists, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MochiGateway } from '../lib/gateway.js';
import { chooseModel, words } from '../lib/model-choice.js';

const group = (id, name, models) => ({ id, name, models: models.map(model => ({ id: model, name: model })) });
const catalog = [
  group('deepseek-official', 'DeepSeek', ['deepseek-flash', 'deepseek-v4-pro']),
  group('baidu', 'Baidu Qianfan', ['deepseek-v4-pro', 'deepseek-v4.1-flash', 'ernie-5.0']),
  group('plan', 'Alibaba Token Plan', ['deepseek-v4.1-flash-1017', 'glm-5.4', 'MiniMax-M4']),
  group('anthropic', 'Anthropic', ['claude-haiku-4-5', 'claude-haiku-5-5', 'claude-opus-5-6', 'claude-opus-5-6-fast', 'claude-sonnet-5-6']),
  group('router', 'OpenRouter', ['acme/large', 'openai/gpt-6.3', 'openai/gpt-6.3-mini', 'google/gemini-3.5-flash-lite', 'google/gemini-3.8-flash']),
];
const defaults = { provider: 'deepseek-official', model: 'deepseek-flash' };
const providers = catalog.map(item => item.id);
const pick = (model, provider = '', extra = {}) => {
  const r = chooseModel({ model, provider }, { catalog, providers, defaults, ...extra });
  return r.error ?? `${r.provider}/${r.model}`;
};

test('rough names find the model a person would mean', () => {
  for (const [asked, expected] of Object.entries({
    'baidu deepseek': 'baidu/deepseek-v4.1-flash', 'a Baidu DeepSeek model, please': 'baidu/deepseek-v4.1-flash',
    '百度的DeepSeek模型': 'baidu/deepseek-v4.1-flash', 'baidu-deepseek': 'baidu/deepseek-v4.1-flash', 'baidu deepsek': 'baidu/deepseek-v4.1-flash',
    'baidu deepseek pro': 'baidu/deepseek-v4-pro', 'best baidu deepseek': 'baidu/deepseek-v4-pro',
    'alibaba deepseek': 'plan/deepseek-v4.1-flash-1017', 'mini max': 'plan/MiniMax-M4', 'zhipu 5.4': 'plan/glm-5.4',
    deepseek: 'deepseek-official/deepseek-flash', 'claude opus': 'anthropic/claude-opus-5-6', 'claude opus fast': 'anthropic/claude-opus-5-6-fast',
    claude: 'anthropic/claude-haiku-5-5', 'gpt 6.3': 'router/openai/gpt-6.3', 'openai mini': 'router/openai/gpt-6.3-mini',
    'gemini flash': 'router/google/gemini-3.8-flash',
  })) assert.equal(pick(asked), expected, asked);
  assert.equal(pick('deepseek', 'baidu'), 'baidu/deepseek-v4.1-flash');
  assert.equal(pick('deepseek', 'Baidu Qianfan'), 'baidu/deepseek-v4.1-flash');
  assert.deepEqual(words('Claude-Opus-5-6'), ['claude', 'opus', '5.6']);
});

test('a named company this DSH does not have is refused, not swapped', () => {
  for (const asked of ['tencent deepseek', 'baidu claude', 'kimi', 'the best model', 'gpt 7']) assert.match(pick(asked), /^No model here fits/, asked);
  assert.match(pick('deepseek', 'tencent'), /^No model here fits/);
  assert.match(pick('tencent deepseek'), /Closest: .*deepseek/);
});

test('exact IDs still win, including IDs that contain a slash', () => {
  assert.equal(pick('baidu/deepseek-v4-pro'), 'baidu/deepseek-v4-pro');
  assert.equal(pick('deepseek-v4-pro'), 'deepseek-official/deepseek-v4-pro');
  assert.equal(pick('acme/large', 'router'), 'router/acme/large');
  assert.equal(pick('router/acme/large'), 'router/acme/large');
  assert.equal(pick('acme/large', '', { defaults: { provider: 'router', model: 'openai/gpt-6.3' } }), 'router/acme/large');
  // The model list is advisory, so an unlisted ID is passed to its provider.
  assert.equal(pick('deepseek-official/deepseek-v9'), 'deepseek-official/deepseek-v9');
  assert.equal(pick('deepseek-v9'), 'deepseek-official/deepseek-v9');
  assert.equal(pick('hidden-1', 'quiet', { providers: [...providers, 'quiet'] }), 'quiet/hidden-1');
});

test('effort follows the model it was chosen for', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mochi-models-')), home = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  t.after(() => { if (home === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = home; rmSync(dir, { recursive: true, force: true }); });
  const efforts = { 'baidu/deepseek-v4-pro': ['low', 'high'], 'anthropic/claude-opus-5-6': ['medium'] };
  let listed = 0;
  const make = config => new MochiGateway({ logger: { warn() {}, info() {} }, config, ctx: {
    agentPresets: { list: async () => [{ id: 'mochi' }] },
    get: name => name === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'anthropic', model: 'claude-opus-5-6', reasoningEffort: 'medium' }) } : undefined,
    llm: { listProviders: () => catalog, listModels: async id => { listed++; return catalog.find(item => item.id === id).models; },
      resolveCallConfig: async c => { if (c.reasoningEffort && !efforts[`${c.provider}/${c.model}`]?.includes(c.reasoningEffort)) throw new Error(`no effort ${c.reasoningEffort}`); return c; } },
  } });
  const own = { defaultProvider: 'baidu', defaultModel: 'deepseek-v4-pro' };
  assert.equal((await make(own).resolveRoute({})).reasoningEffort, '');
  assert.equal((await make({ ...own, defaultEffort: 'low' }).resolveRoute({})).reasoningEffort, 'low');
  assert.equal((await make({}).resolveRoute({})).reasoningEffort, 'medium');
  assert.equal((await make({ defaultEffort: 'low' }).resolveRoute({})).reasoningEffort, '');
  const missed = await make({ ...own, defaultEffort: 'low' }).resolveRoute({ effort: 'max' });
  assert.deepEqual([missed.reasoningEffort, missed.effortMissed], ['low', 'max'], 'a missing level never stops the task');
  assert.equal((await make({ ...own, defaultEffort: 'low' }).resolveRoute({ effort: 'high' })).reasoningEffort, 'high');
  assert.equal((await make({ ...own, defaultEffort: 'low' }).resolveRoute({ effort: 'Default' })).reasoningEffort, 'low');
  assert.equal(listed, 0); // ordinary tasks never read the model lists

  const route = await make(own).resolveRoute({ model: 'baidu deepseek flash' });
  assert.equal(route.model, 'deepseek-v4.1-flash');
  assert.equal(route.modelAsked, 'baidu deepseek flash');
  assert.match(route.modelLabel, /Baidu Qianfan/);
  assert.equal((await make(own).resolveRoute({ model: 'baidu/deepseek-v4-pro' })).modelAsked, undefined);
});
