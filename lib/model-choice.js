/**
 * Finds the model an email asks for, from an exact ID or a rough name such as
 * "baidu deepseek". No model call and no network: it only reads the model list.
 *
 * Every meaningful word must fit the provider or the model. A named provider that
 * this DSH does not have is therefore refused, never swapped for another account.
 * When several models fit: exact name, then the owner's default, then the lighter
 * one, then the newest.
 */

/** Company words, the ways a provider may be labelled, and that company's own models. */
const COMPANIES = [
  { words: ['baidu', '百度'], provider: ['baidu', 'qianfan', 'wenxin', '百度', '千帆'], models: ['ernie'] },
  { words: ['alibaba', 'aliyun', 'alicloud', '阿里', '阿里云', '阿里巴巴'], provider: ['alibaba', 'aliyun', 'alicloud', 'dashscope', 'bailian', 'qwen', '阿里', '百炼'], models: ['qwen'] },
  { words: ['tencent', '腾讯'], provider: ['tencent', 'hunyuan', '腾讯'], models: ['hunyuan'] },
  { words: ['zhipu', 'zai', '智谱'], provider: ['zhipu', 'zai', 'bigmodel', '智谱'], models: ['glm'] },
  { words: ['moonshot', '月之暗面'], provider: ['moonshot', 'kimi', '月之暗面'], models: ['kimi'] },
  { words: ['bytedance', 'volcengine', '字节', '火山'], provider: ['bytedance', 'volcengine', 'volces', '字节', '火山'], models: ['doubao'] },
  { words: ['anthropic'], provider: ['anthropic', 'claude'], models: ['claude'] },
  { words: ['openai', 'chatgpt'], provider: ['openai', 'chatgpt', 'codex'], models: ['gpt'] },
  { words: ['google'], provider: ['google', 'gemini', 'vertex'], models: ['gemini'] },
];
const CHINESE = { 深度求索: 'deepseek', 通义千问: 'qwen', 通义: 'qwen', 千问: 'qwen', 文心一言: 'ernie', 文心: 'ernie', 混元: 'hunyuan', 豆包: 'doubao', 最新: 'latest', 最便宜: 'cheapest', 最强: 'strongest', 模型: ' ', 的: ' ' };
const FILLER = new Set('a an any the one some my please use using with on in from via by of and model models version v api'.split(' '));
const WISH = { cheap: 'light', cheaper: 'light', cheapest: 'light', lightest: 'light', latest: 'new', newest: 'new', best: 'heavy', strongest: 'heavy', smartest: 'heavy' };
/** Model lists carry no prices, so size words stand in for cost. Unknown names count as middle. */
const SIZES = new Map([
  ...['flash', 'lite', 'mini', 'nano', 'air', 'haiku', 'turbo', 'small', 'instant', 'light', 'luna'].map(word => [word, -1]),
  ...['pro', 'max', 'opus', 'large', 'plus', 'reasoner', 'thinking'].map(word => [word, 1]),
  ...['ultra', 'fable', 'astra'].map(word => [word, 2]),
]);
/** Variants nobody means unless they say so. "fast" often costs more. */
const SPECIAL = new Set(['fast', 'preview', 'exp', 'experimental', 'beta', 'batch', 'vision', 'vl', 'image', 'audio', 'realtime', 'embedding', 'embed', 'rerank', 'tts', 'asr', 'ocr', 'guard', 'safeguard', 'search', 'free', 'tee', 'code', 'coder', 'codex', 'omni', 'highspeed', 'customtools', 'healthcare']);

const isNumber = token => /^\d/.test(token);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const compact = text => String(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** "DeepSeek-V4.1-Flash" and "deepseek v4-1 flash" both become deepseek, 4.1, flash. */
export function words(text) {
  let clean = String(text ?? '').normalize('NFKC').toLowerCase().replace(/\bz\.ai\b/g, 'zai');
  for (const [from, to] of Object.entries(CHINESE)) clean = clean.replaceAll(from, ` ${to} `);
  clean = clean.replace(/(?<![\d.])(\d{1,2})-(\d{1,2})(?![\d.])/g, '$1.$2');
  return (clean.match(/\d+(?:\.\d+)*|\p{Script=Han}+|[^\P{L}\p{Script=Han}]+/gu) ?? []).filter(token => token !== 'v');
}

/** One letter missing, added or wrong. */
function typo(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return a === b;
  let i = 0, j = 0;
  while (i < a.length && a[i] === b[i]) i++;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  return Math.max(a.length, b.length) - i - j <= 1;
}

/** How well one word fits a name: 4 exact, 3 start, 2 inside, 1 typo, 0 no. */
function fit(word, tokens, joined) {
  if (tokens.includes(word)) return 4;
  if (isNumber(word)) return tokens.some(token => token.startsWith(`${word}.`)) ? 3 : 0;
  if (word.length < 3) return 0;
  if (tokens.some(token => token.startsWith(word))) return 3;
  if (joined.includes(word)) return 2;
  return word.length > 4 && tokens.some(token => token.length > 4 && typo(word, token)) ? 1 : 0;
}

function describe(provider, model) {
  const id = words(model.id), name = words(model.name);
  return {
    provider: provider.id, providerName: provider.name || provider.id, model: model.id, name: model.name || model.id,
    providerWords: [...words(provider.id), ...words(provider.name)], providerJoined: compact(provider.id) + ' ' + compact(provider.name),
    modelWords: [...id, ...name], modelJoined: compact(model.id) + ' ' + compact(model.name),
    // Without the maker in "openai/gpt-6.3" or "OpenAI: GPT-6.3".
    id: words(model.id.split('/').pop()), title: words(String(model.name).split(': ').pop()),
  };
}

function scoreWord(word, item) {
  let best = Math.max(fit(word, item.providerWords, item.providerJoined), fit(word, item.modelWords, item.modelJoined));
  const company = COMPANIES.find(entry => entry.words.includes(word));
  if (company?.provider.some(label => item.providerJoined.includes(label))) best = 4;
  else if (company?.models.some(label => item.modelWords.includes(label))) best = Math.max(best, 3);
  return best;
}

/** Words in the model's name that the owner did not say. Dates and the provider do not count. */
function extras(item, asked) {
  const count = tokens => tokens.filter(token => !asked.some(word => fit(word, [token], token) > 1)
    && !item.providerWords.includes(token) && !(isNumber(token) && !token.includes('.') && token.length > 3)).length;
  return Math.min(count(item.id), count(item.title));
}
const weight = item => {
  const sizes = [...new Set(item.modelWords)].map(word => SIZES.get(word) ?? 0);
  return (sizes.includes(-1) ? -1 : 0) + Math.max(0, ...sizes);
};
/** The version is the first short number in the name; dates and sizes are not versions. */
const version = item => (item.modelWords.find((w, i) => isNumber(w) && (w.includes('.') || w.length < 3) && item.modelWords[i + 1] !== 'b') ?? '0').split('.').map(Number);
const newer = (a, b) => { const x = version(a), y = version(b); return (y[0] - x[0]) || ((y[1] ?? 0) - (x[1] ?? 0)); };

/** Models that fit a rough name, best first. */
export function matchModels(text, catalog, defaults = {}) {
  const all = words(text), wishes = new Set(all.map(word => WISH[word]).filter(Boolean));
  const asked = all.filter(word => !FILLER.has(word) && !WISH[word]);
  if (!asked.length) return [];
  const found = [];
  for (const provider of catalog) for (const model of provider.models) {
    const item = describe(provider, model), scores = asked.map(word => scoreWord(word, item));
    if (scores.includes(0)) continue;
    found.push({ ...item, score: scores.reduce((sum, n) => sum + n, 0), extra: extras(item, asked),
      special: item.modelWords.some(w => SPECIAL.has(w) && !asked.includes(w)) ? 1 : 0,
      usual: item.provider === defaults.provider && item.model === defaults.model ? 0 : 1,
      home: item.provider === defaults.provider ? 0 : 1 });
  }
  const top = Math.max(...found.map(item => item.score));
  const heavy = wishes.has('heavy') ? -1 : 1;
  return found.filter(item => item.score === top).sort((a, b) => {
    const size = heavy * (weight(a) - weight(b));
    if (wishes.size) return a.special - b.special || (wishes.has('new') ? newer(a, b) || size : size || newer(a, b)) || a.home - b.home;
    return (a.extra > 0) - (b.extra > 0) || a.usual - b.usual || a.special - b.special || size || newer(a, b) || a.home - b.home || a.extra - b.extra;
  });
}

/**
 * Turn the email's provider and model fields into one route.
 * Returns { provider, model, rough, label, others } or { error }.
 * `providers` are the IDs DSH can route to, including any without a model list.
 */
export function chooseModel({ provider = '', model = '' }, { catalog, providers, defaults }) {
  const askedProvider = String(provider).trim(), raw = String(model).trim();
  const registered = id => providers.find(item => item === id) ?? providers.find(item => same(item, id));
  const listed = (id, name) => catalog.find(item => item.id === id)?.models.find(item => same(item.id, name))?.id;
  const exact = (id, name) => { const hit = id && listed(id, name); return hit ? { provider: id, model: hit, rough: false } : null; };

  const named = askedProvider ? registered(askedProvider) : undefined;
  // Provider IDs and model IDs may both contain "/", so split only on a provider DSH knows.
  const prefix = providers.filter(id => raw.toLowerCase().startsWith(`${id.toLowerCase()}/`)).sort((a, b) => b.length - a.length)[0];
  const rest = prefix ? raw.slice(prefix.length + 1).trim() : raw;

  const direct = named
    ? exact(named, raw) ?? (prefix === named ? exact(named, rest) : null)
    : !askedProvider && ((prefix && exact(prefix, rest)) ?? exact(defaults.provider, raw));
  if (direct) return direct;

  const scope = named ?? (askedProvider ? undefined : prefix);
  const pool = scope ? catalog.filter(item => item.id === scope) : catalog;
  const text = scope ? (prefix === scope ? rest : raw) : `${askedProvider} ${raw}`;
  const fits = matchModels(text, pool, defaults);
  if (fits.length) {
    const [best, ...others] = fits;
    // Offer different sizes before more of the same.
    const seen = new Set([weight(best)]);
    const varied = others.filter(item => !seen.has(weight(item)) && seen.add(weight(item)));
    return { provider: best.provider, model: best.model, rough: true, label: labelOf(best),
      others: [...new Set([...varied, ...others])].slice(0, 3).map(labelOf) };
  }

  // The list is advisory: an ID can work without being on it. Pass on what looks like one.
  const looksLikeId = value => value && !/\s/.test(value);
  if (scope && looksLikeId(prefix === scope ? rest : raw)) return { provider: scope, model: prefix === scope ? rest : raw, rough: false };
  const home = catalog.find(item => item.id === defaults.provider);
  if (!askedProvider && defaults.provider && looksLikeId(raw) && /\d/.test(raw)
    && (!home || words(raw).some(word => !isNumber(word) && home.models.some(item => scoreWord(word, describe(home, item)) > 2)))) {
    return { provider: defaults.provider, model: raw, rough: false };
  }
  return { error: `No model here fits “${`${askedProvider} ${raw}`.trim()}”. ${suggest(text, pool.length ? pool : catalog)}` };
}

const labelOf = item => `${item.name} on ${item.providerName} (${item.provider}/${item.model})`;

function suggest(text, catalog) {
  const asked = words(text).filter(word => !FILLER.has(word) && !isNumber(word));
  const items = catalog.flatMap(provider => provider.models.map(model => describe(provider, model)));
  if (!items.length) return 'DSH lists no models right now.';
  const near = items.map(item => ({ item, n: asked.filter(word => scoreWord(word, item) > 1).length })).filter(x => x.n)
    .sort((a, b) => b.n - a.n).slice(0, 6).map(x => `${x.item.provider}/${x.item.model}`);
  if (near.length) return `Closest: ${near.join(', ')}.`;
  return `Providers here: ${[...new Set(items.map(item => item.providerName))].slice(0, 12).join(', ')}.`;
}
