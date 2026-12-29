// One workspace per day, and the model list for the personal agent. Synthetic data, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { both, fixture, second } from './fixture.mjs';
import { clockOffset, dayOf } from '../lib/day.js';
import { shareableModels } from '../lib/model-list.js';
import { sanitizeSettingsPatch } from '../lib/settings.js';
import { decodePayload, extractSignedBlock } from '../lib/signed-envelope.js';
import { workspaceFolder } from '../lib/workspace-routing.js';

const zone = { timeZone: 'America/Toronto' };
const llm = {
  listProviders: () => [{ id: 'plan', name: 'Baidu Plan' }, { id: 'official', name: 'DeepSeek' }],
  listModels: async id => (id === 'plan' ? [{ id: 'ds-41-flash', name: 'DeepSeek V4.1 Flash' }, { id: 'glm-54', name: 'GLM 5.4' }] : [{ id: 'flash', name: 'DeepSeek Flash' }]),
  resolveModelInfo: async (provider, id) => ({ name: (await llm.listModels(provider)).find(m => m.id === id)?.name ?? id, reasoning: { efforts: [] } }),
  resolveCallConfig: async route => route,
};
const withModels = f => { Object.assign(f.ctx.llm, llm); Object.assign(f.config, { defaultProvider: 'official', defaultModel: 'flash' }); return f; };

both('each new task of a day gets its own session and folder in that day\'s workspace', async (t, dsh) => {
  const { g, submit, finish, events, spaces, registry, agents, titles } = fixture(t, dsh, zone);
  const { task: one } = await submit({ title: 'Market map', instructions: 'Make a market map.', file: 'data', conversationId: 'a' });
  const { task: two } = await submit({ title: 'Trip budget', instructions: 'Plan a budget.', conversationId: 'b' });
  assert.equal(spaces.size, 1);
  assert.equal(one.workspaceId, two.workspaceId);
  assert.notEqual(one.sessionId, two.sessionId);
  assert.deepEqual([one.status, two.status], ['running', 'running'], 'two tasks of one day run side by side');
  assert.match(basename(one.dayFolder), /^\d{4}-\d\d-\d\d$/);
  assert.equal(dirname(one.dayFolder), g.tasksRoot());
  assert.match(registry.get(one.workspaceId).title, /^Mochi · [A-Z][a-z]{2} \d{1,2}, \d{4}$/);
  // DSH 0.3 only attaches a session whose folder is the workspace's own.
  assert.equal(agents.get(one.sessionId).session.cwd, workspaceFolder(registry, registry.get(one.workspaceId)));
  assert.deepEqual([titles.get(one.sessionId), titles.get(two.sessionId)], ['Market map', 'Trip budget'], 'the session is named after its task');
  assert.deepEqual([basename(one.folder), basename(two.folder)], ['market-map', 'trip-budget']);
  const prompt = events[0].message;
  assert.match(prompt, /market-map\/email\.md/);
  assert.match(prompt, /- market-map\/attachments\/invoice\.pdf/);
  assert.ok(prompt.includes(`market-map/outbox/${one.id}/`));
  assert.doesNotMatch(prompt, /Trip budget/);
  for (const path of ['email.md', 'attachments/invoice.pdf', `outbox/${one.id}`]) assert.ok(existsSync(join(one.folder, path)), path);

  const { task: reply } = await submit({ instructions: 'Add a chart.', conversationId: 'a', taskId: one.id });
  assert.equal(reply.status, 'queued', 'a reply waits for its own task only');
  await finish(one);
  for (let i = 0; i < 5 && reply.status === 'queued'; i++) await new Promise(setImmediate);
  assert.equal(reply.sessionId, one.sessionId);
  assert.equal(reply.folder, one.folder);
  assert.equal(two.status, 'running');
  assert.match(events.at(-1).message, /This task's folder is market-map\//);
  assert.equal(agents.get(one.sessionId).selected.length, 1, 'a plain reply never touches the model');
});

both('another day gets another workspace, and a later reply still goes home', async (t, dsh) => {
  // These two zones are 26 hours apart, so they never share a date.
  const { config, submit, finish, spaces, agents, registry } = fixture(t, dsh, { timeZone: 'Etc/GMT+12' });
  const { task: first } = await submit({ title: 'Con', conversationId: 'a' });
  assert.equal(basename(first.folder), 'task-con', 'Windows cannot create a folder called con');
  await finish(first);
  const { task: same } = await submit({ title: 'Con' });
  assert.equal(basename(same.folder), 'task-con-2');
  assert.equal(same.workspaceId, first.workspaceId);
  await finish(same);
  config.timeZone = 'Pacific/Kiritimati';
  const { task: later } = await submit({ title: 'Con' });
  assert.equal(spaces.size, 2);
  assert.notEqual(later.dayFolder, first.dayFolder);
  assert.notEqual(registry.get(later.workspaceId).title, registry.get(first.workspaceId).title);
  await finish(later);
  const { task: reply } = await submit({ instructions: 'More.', conversationId: 'a', taskId: first.id });
  assert.equal(reply.sessionId, first.sessionId);
  assert.equal(reply.workspaceId, first.workspaceId);
  assert.equal(agents.size, 3);
  await finish(reply);
});

test('the day follows the time zone, the computer\'s clock, and never an unreadable date', async () => {
  const at = '2026-12-27T07:30:00Z';
  assert.deepEqual(await dayOf(at, 'America/Toronto'), { key: '2026-12-27', label: 'Dec 27, 2026' });
  assert.equal((await dayOf(at, 'Asia/Shanghai')).key, '2026-12-27');
  // British Columbia stays on UTC-7 all year. Older rules would say Dec 26.
  assert.equal((await dayOf(at, '', async () => -420)).key, '2026-12-27');
  assert.equal((await dayOf(at, '', async () => -480)).key, '2026-12-26');
  assert.match((await dayOf('', '', async () => 0)).key, /^\d{4}-\d\d-\d\d$/);
});

test('the Windows clock is read as local time, on either side of midnight', async () => {
  const at = iso => () => Date.parse(iso);
  const clock = (iso, text, env = {}) => clockOffset({ platform: 'win32', env, now: at(iso), run: async () => text });
  const node = -new Date('2026-12-28T05:47:11Z').getTimezoneOffset();
  if (node > -660 && node < 300) { // the nearest-day rule needs a test machine within 12 hours of both answers
    assert.equal(await clock('2026-12-28T05:47:11Z', '22:47:11.05\r\n'), -420);
    assert.equal(await clock('2026-12-28T05:47:11Z', ' 6:47:12,40\r\n'), 60);
  }
  assert.equal(await clock('2026-12-28T05:47:11Z', ''), node);
  assert.equal(await clock('2026-12-28T05:47:11Z', '22:47:11.05', { TZ: 'UTC' }), node);
  const unix = text => clockOffset({ platform: 'linux', run: async () => text });
  assert.equal(await unix('-0700\n'), -420);
  assert.equal(await unix('+0545\n'), 345);
});

both('senders never share a day, and only a lone sender is shown the task root', async (t, dsh) => {
  const { g, submit, finish, registry, events } = fixture(t, dsh, zone);
  const { task: mine } = await submit({ title: 'Mine' });
  assert.ok(events[0].message.includes(g.tasksRoot()));
  await finish(mine);
  const { task: theirs } = await submit({ title: 'Theirs', from: second });
  assert.notEqual(theirs.workspaceId, mine.workspaceId);
  assert.equal(basename(theirs.dayFolder), `${basename(mine.dayFolder)} (2)`);
  assert.ok(registry.get(theirs.workspaceId).title.endsWith(second));
  assert.ok(!events.at(-1).message.includes(g.tasksRoot()));
  const { result } = await submit({ title: 'Peek', from: second, instructions: `Workspace: ${mine.id}\nRead it.` });
  assert.equal(result.outcome, 'failed', 'a task of another sender cannot be named');
});

both('naming an earlier dated task starts a new session that may read its files', async (t, dsh) => {
  const { submit, finish, events, registry } = fixture(t, dsh, zone);
  const { task: one } = await submit({ title: 'Survey' });
  await finish(one);
  const { task: two } = await submit({ title: 'Survey charts', instructions: `Workspace: ${one.id}\nChart the results.` });
  assert.equal(two.workspaceRoute, 'earlier');
  assert.notEqual(two.sessionId, one.sessionId);
  assert.notEqual(two.folder, one.folder);
  assert.ok(events.at(-1).message.includes(`Its files are in ${one.folder}`));
  await finish(two);
  registry.get(one.workspaceId).title = 'My renamed day';
  const { task: three } = await submit({ title: 'Third' });
  assert.equal(three.workspaceTitle, 'My renamed day');
});

both('a reply that names a model changes it, says so, and later replies keep it', async (t, dsh) => {
  const f = withModels(fixture(t, dsh, { ...zone, replyOnAccept: true }));
  const { submit, finish, agents, notices } = f;
  const { task: one } = await submit({ title: 'Report', conversationId: 'a' });
  assert.match(notices[0].body, /New session in Mochi · /);
  assert.match(notices[0].body, /Model: DeepSeek Flash on DeepSeek \(official\/flash\)\. This is your default; the email named no model\./);
  await finish(one);
  const { task: two } = await submit({ instructions: 'Again.', conversationId: 'a', taskId: one.id, model: 'plan/ds-41-flash' });
  assert.deepEqual(agents.get(one.sessionId).selected.at(-1), { provider: 'plan', model: 'ds-41-flash' });
  assert.match(notices.at(-1).body, /Continuing in the same session\.\nModel: DeepSeek V4\.1 Flash on Baidu Plan \(plan\/ds-41-flash\)\./);
  await finish(two);
  const sent = notices.length;
  const { task: three } = await submit({ instructions: 'Once more.', conversationId: 'a', taskId: one.id, model: 'default' });
  assert.equal(three.model, 'ds-41-flash');
  assert.equal(agents.get(one.sessionId).selected.length, 2);
  assert.equal(notices.length, sent);
  await finish(three);
  const { result } = await submit({ instructions: 'No.', conversationId: 'a', taskId: one.id, model: 'tencent gemini' });
  assert.equal(result.reason, 'route-invalid');
  const { task: usual } = await submit({ title: 'Fresh', model: 'default' });
  assert.equal(`${usual.provider}/${usual.model}`, 'official/flash');
});

test('when DSH refuses the new model, the owner is told why and the session is not left stuck on it', async t => {
  const f = withModels(fixture(t, '0.4', { ...zone, replyOnComplete: true })), { submit, finish, agents, notices, g } = f;
  const { task: one } = await submit({ title: 'Report', conversationId: 'a' });
  await finish(one);
  const { task: two } = await submit({ instructions: 'Again.', conversationId: 'a', taskId: one.id, model: 'plan/ds-41-flash' });
  const agent = agents.get(one.sessionId);
  agent.session.ownEvents = () => [{ type: 'turn/end', data: { reason: { kind: 'error', error: { message: 'Cannot switch: too long.', code: 'MODEL_SWITCH_COMPACTION_FAILED' } } } }];
  agent.session.deriveMessages = () => [];
  agent.finish();
  for (let i = 0; i < 10 && two.status === 'running'; i++) await new Promise(setImmediate);
  assert.equal(two.status, 'failed');
  assert.match(notices.at(-1).body, /Cannot switch: too long\. This session is back on official\/flash\./);
  assert.deepEqual(agent.selected.at(-1), { provider: 'official', model: 'flash' });
  assert.equal(g.store.findTask(one.id).model, 'flash');
});

test('the keys file and prompt carry display names and IDs, and the switch removes them', async t => {
  const f = withModels(fixture(t, '0.4', zone)), { g, config } = f;
  g.issueTokens({ days: 7, count: 2 });
  const file = JSON.parse((await g.downloadKeysBundle()).content);
  assert.deepEqual(file.models.available[0], { connection: 'Baidu Plan', name: 'DeepSeek V4.1 Flash', id: 'plan/ds-41-flash' });
  assert.equal(file.models.default, 'official/flash');
  assert.ok(Object.keys(file).indexOf('models') < Object.keys(file).indexOf('tokens'));
  assert.match((await g.handoffPrompt()).text, /find it by connection and name, then send its id/);
  const copied = await g.modelListText();
  assert.equal(copied.count, 3);
  assert.doesNotMatch(copied.text, /PRIVATE KEY/);
  // A connection renamed a moment ago carries its new name.
  f.ctx.llm.listProviders = () => [{ id: 'plan', name: 'Renamed' }];
  assert.equal(JSON.parse((await g.downloadKeysBundle()).content).models.available[0].connection, 'Renamed');
  config.shareModels = false;
  assert.equal(JSON.parse((await g.downloadKeysBundle()).content).models, undefined);
  await assert.rejects(() => g.modelListText(), /switched off/);
  // A model service that is down never blocks the keys.
  config.shareModels = true;
  f.ctx.llm.listProviders = () => { throw new Error('down'); };
  assert.equal(JSON.parse((await g.downloadKeysBundle()).content).tokens.length, 2);
});

test('a very long list keeps small connections whole, keeps the default and says what is missing', () => {
  const many = Array.from({ length: 400 }, (_, i) => ({ id: `m${i}`, name: `M ${i}` }));
  const list = shareableModels({ fetchedAt: 'now', default: { provider: 'big', model: 'm399' }, providers: [
    { id: 'big', name: 'Big', models: many }, { id: 'small', name: 'Small', models: many.slice(0, 5) }] }, 100);
  assert.equal(list.available.length, 100);
  assert.equal(list.available.filter(m => m.connection === 'Small').length, 5);
  assert.equal(list.default, 'big/m399');
  assert.deepEqual(list.notListed, { Big: 305 });
});

const levels = (...ids) => ids.map(id => ({ id, name: id === 'xhigh' ? 'Extra high' : id[0].toUpperCase() + id.slice(1) }));
const withLevels = f => {
  withModels(f);
  const offer = { 'official/flash': { efforts: levels('off', 'low', 'high', 'max'), defaultEffort: 'high' }, 'plan/ds-41-flash': { efforts: levels('low', 'xhigh') } };
  f.ctx.llm.resolveModelInfo = async (provider, id) => ({ ...await llm.resolveModelInfo(provider, id), reasoning: offer[`${provider}/${id}`] });
  f.ctx.llm.resolveCallConfig = async c => {
    if (c.reasoningEffort && !offer[`${c.provider}/${c.model}`]?.efforts.some(e => e.id === c.reasoningEffort)) throw new Error('no such level');
    return c;
  };
  return f;
};

test('the model list carries each model\'s thinking levels and who chooses', async t => {
  const { g, config } = withLevels(fixture(t, '0.4', zone));
  let list = await g.sharedModels();
  const row = id => list.available.find(item => item.id === id);
  assert.equal(list.effortChosenBy, 'agent');
  assert.match(list.howToUse, /For every new task, choose a level/);
  assert.deepEqual([row('official/flash').effort, row('official/flash').usualEffort, row('official/flash').effortNames], [['off', 'low', 'high', 'max'], 'high', undefined]);
  assert.deepEqual([row('plan/ds-41-flash').effortNames, row('plan/ds-41-flash').usualEffort], [{ xhigh: 'Extra high' }, undefined]);
  assert.equal('effort' in row('plan/glm-54'), false);
  Object.assign(config, { defaultEffort: 'low', agentEffort: false });
  list = await g.sharedModels();
  assert.equal(row('official/flash').usualEffort, 'low', 'the level from Settings is what the default model runs with');
  assert.equal(list.effortChosenBy, 'owner');
  assert.match(list.howToUse, /only when the owner asks for a thinking level/);
});

test('a task runs at the level it was sent with, and a reply can change only the level', async t => {
  const { submit, finish, agents, notices } = withLevels(fixture(t, '0.4', { ...zone, replyOnAccept: true }));
  const started = () => notices.filter(n => /Started/.test(n.subject)).at(-1).body;
  const { task: one } = await submit({ title: 'Report', conversationId: 'a', effort: 'LOW' });
  assert.equal(one.reasoningEffort, 'low');
  assert.match(started(), /Thinking level: Low\./);
  await finish(one);
  const { task: two } = await submit({ instructions: 'Think harder.', conversationId: 'a', taskId: one.id, effort: 'high' });
  assert.deepEqual(agents.get(one.sessionId).selected.at(-1), { provider: 'official', model: 'flash', reasoningEffort: 'high' });
  assert.match(started(), /same session[\s\S]*Thinking level: High\./);
  await finish(two);
  const { task: three } = await submit({ instructions: 'Even more.', conversationId: 'a', taskId: one.id, effort: 'xhigh' });
  assert.equal(three.reasoningEffort, 'high', 'a level this model lacks leaves the session as it was');
  assert.match(started(), /Thinking level: High\. This model does not offer “xhigh”\./);
  await finish(three);
  const count = agents.get(one.sessionId).selected.length;
  const { task: four } = await submit({ instructions: 'Go on.', conversationId: 'a', taskId: one.id, effort: 'default' });
  assert.equal(four.reasoningEffort, 'high');
  assert.equal(agents.get(one.sessionId).selected.length, count);
  await finish(four);
  const { task: usual } = await submit({ title: 'Other' });
  assert.equal(usual.reasoningEffort, '');
  assert.match(started(), /Thinking level: High\./, 'the usual level is named too');
});

test('the arrangement, time zone and model switch are checked before they are saved', async t => {
  const { g, config } = fixture(t);
  const save = patch => sanitizeSettingsPatch(g, patch);
  assert.equal(g.groupBy(), 'date');
  config.autoWorkspace = false; assert.equal(g.groupBy(), 'task');
  assert.deepEqual(await save({ groupBy: 'topic', autoWorkspace: false }), { groupBy: 'topic', autoWorkspace: true });
  assert.deepEqual(await save({ autoWorkspace: true }), { autoWorkspace: true, groupBy: 'topic' });
  assert.deepEqual(await save({ timeZone: ' America/Vancouver ', shareModels: false }), { timeZone: 'America/Vancouver', shareModels: false });
  assert.deepEqual(await save({ agentEffort: 'false' }), { agentEffort: false });
  await assert.rejects(() => save({ groupBy: 'colour' }), /date, topic or task/);
  await assert.rejects(() => save({ timeZone: 'Mars/Olympus' }), /Time zone/);
});

test('the signing helper never lets a named model slip away, and spends no key when it stops', async t => {
  const f = withModels(fixture(t, '0.4', zone));
  f.g.issueTokens({ days: 7, count: 24 });
  const dir = mkdtempSync(join(tmpdir(), 'mochi-sign-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keys = join(dir, 'mochi-keys.json'), helper = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'mochi-signer.mjs');
  writeFileSync(keys, (await f.g.downloadKeysBundle()).content);
  const node = args => spawnSync(process.execPath, [helper, ...args, '--keys', keys], { encoding: 'utf8' });
  const used = () => JSON.parse(readFileSync(keys, 'utf8')).tokens.filter(k => k.usedAt).length;
  let next = 0;
  const sign = (text, ...extra) => {
    const before = used(), id = String(next + 1).padStart(3, '0');
    const r = node(['sign', '--to', 'bot@example.org', '--id', id, '--title', 'Task', '--instructions', text, ...extra]);
    assert.equal(used() - before, r.status === 0 ? 1 : 0, 'a stopped task keeps its key');
    if (r.status !== 0) return { stopped: r.stderr };
    next++;
    return decodePayload(extractSignedBlock(JSON.parse(r.stdout).body, 'task').payload).value;
  };
  assert.match(sign('Write a report.').stopped, /Say which model/);
  assert.equal(sign('Write a report.', '--model', 'default').model, undefined);
  assert.equal(sign('Write a report.', '--model', 'plan/ds-41-flash').model, 'plan/ds-41-flash');
  assert.equal(sign('Write a report.', '--model', 'baidu plan deepseek v4.1 flash').model, 'plan/ds-41-flash');
  assert.equal(sign('Write a report.', '--model', 'GLM 5.4').model, 'plan/glm-54');
  assert.match(sign('Write a report.', '--model', 'baidu deepseek').stopped, /Closest entries:\n {2}plan\/ds-41-flash/);
  assert.equal(sign('Write a report.', '--model', 'plan/new', '--model-unlisted').model, 'plan/new');
  for (const text of ['Write a report. Use the Baidu DeepSeek model for it.', 'Research this with Baidu.', '用 DeepSeek 写一份报告。'])
    assert.match(sign(text, '--model', 'default').stopped, /seems to ask for a model/, text);
  assert.match(sign('Now redo it using GLM.', '--task-id', 'task-1').stopped, /seems to ask for a model/);
  assert.equal(sign('Add a chart.', '--task-id', 'task-1').model, undefined);
  assert.equal(sign('Compare Baidu and Tencent earnings.', '--model', 'default').model, undefined);
  assert.equal(sign('Use Baidu filings as evidence.', '--model', 'default', '--model-checked').model, undefined);

  const list = join(dir, 'models.json');
  writeFileSync(list, '{"available":[]}');
  assert.match(node(['models', '--update', list]).stderr, /was not changed/);
  writeFileSync(list, JSON.stringify({ available: [{ connection: 'New', name: 'Nova', id: 'new/nova' }] }));
  assert.equal(JSON.parse(node(['models', '--update', list]).stdout).available[0].id, 'new/nova');
  assert.equal(sign('Write a report.', '--model', 'nova').model, 'new/nova');
  // Thinking levels: a new task has to say, a reply does not, and only levels of the chosen model pass.
  writeFileSync(list, JSON.stringify({ effortChosenBy: 'agent', default: 'a/one', available: [
    { connection: 'A', name: 'One', id: 'a/one', effort: ['low', 'high'], usualEffort: 'low' }, { connection: 'A', name: 'Two', id: 'a/two', effort: ['low', 'xhigh'], effortNames: { xhigh: 'Extra high' } }, { connection: 'A', name: 'Tri', id: 'a/tri' }] }));
  node(['models', '--update', list]);
  assert.match(sign('Write.', '--model', 'default').stopped, /how hard One should think[\s\S]*low \[usual\], high/);
  assert.equal(sign('Write.', '--model', 'default', '--effort', 'High').effort, 'high');
  assert.equal(sign('Write.', '--model', 'default', '--effort', 'default').effort, undefined);
  assert.equal(sign('Write.', '--model', 'a/two', '--effort', 'extra high').effort, 'xhigh');
  assert.match(sign('Write.', '--model', 'a/two', '--effort', 'high').stopped, /no thinking level called "high"[\s\S]*low, xhigh/);
  assert.equal(sign('Write.', '--model', 'a/tri').effort, undefined);
  assert.equal(sign('Go on.', '--task-id', 'task-1').effort, undefined);
  assert.equal(sign('Think harder.', '--task-id', 'task-1', '--effort', 'high').effort, 'high');
  writeFileSync(list, JSON.stringify({ ...JSON.parse(readFileSync(list, 'utf8')), effortChosenBy: 'owner' }));
  node(['models', '--update', list]);
  assert.equal(sign('Write.', '--model', 'default').effort, undefined);
  // Keys made before the list existed work as before.
  const old = JSON.parse(readFileSync(keys, 'utf8')); delete old.models; writeFileSync(keys, JSON.stringify(old));
  assert.equal(sign('Use Baidu.').model, undefined);
  assert.equal(sign('Write.', '--model', 'baidu deepseek').model, 'baidu deepseek');
  assert.match(execFileSync(process.execPath, [helper, 'list', '--keys', keys], { encoding: 'utf8' }), /"used": true/);
});
