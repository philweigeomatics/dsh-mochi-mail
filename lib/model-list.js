/**
 * The model list handed to the personal agent, inside the keys file.
 *
 * Every entry carries the names the owner sees in DSH next to the exact ID DSH needs,
 * so the owner can talk in display names and the agent can send the ID. It holds no
 * API keys and no web addresses.
 */
export const MAX_SHARED_MODELS = 300;

export const HOW_TO_USE = 'The owner names models in everyday words. Match those words against connection and name together, '
  + 'then send that entry\'s exact id in the payload field "model" (signing helper: --model <id>). '
  + 'If the owner names no model, leave "model" out (signing helper: --model default). '
  + 'If nothing matches, or several entries match equally well, ask the owner. Never pick a different one silently.';

const EFFORT_BASICS = ' "effort" lists the thinking levels a model offers, lightest first, and "usualEffort" is the one it runs with when you send none. '
  + 'Send a level exactly as written in the payload field "effort" (signing helper: --effort <level>). ';

export const HOW_TO_PICK_EFFORT = EFFORT_BASICS
  + 'For every new task, choose a level. If the owner names one, use it. Otherwise judge the task: '
  + 'a light level for lookups, short messages and reformatting; usualEffort for ordinary work; high for multi-step research, money, contracts, planning or code. '
  + 'Use a level above high, such as xhigh or max, only when the owner asks, because it costs more. If you cannot tell, leave "effort" out (signing helper: --effort default). '
  + 'In a reply, send "effort" only when the owner wants more or less thinking, or together with a new model.';

export const EFFORT_ON_REQUEST = EFFORT_BASICS
  + 'Do this only when the owner asks for a thinking level. Otherwise leave "effort" out (signing helper: --effort default).';

const clean = text => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);

/** @param catalog the result of gateway.modelCatalog() */
export function shareableModels(catalog, limit = MAX_SHARED_MODELS) {
  const entry = (provider, model) => ({ connection: clean(provider.name) || provider.id, name: clean(model.name) || model.id, id: `${provider.id}/${model.id}` });
  const chosen = `${catalog.default?.provider}/${catalog.default?.model}`;
  // One huge connection must not push the smaller ones off the list.
  const share = new Map();
  let room = limit, left = catalog.providers.length;
  for (const provider of [...catalog.providers].sort((a, b) => a.models.length - b.models.length)) {
    const count = Math.min(provider.models.length, Math.floor(room / left--));
    share.set(provider.id, count);
    room -= count;
  }
  const available = [], leftOut = {};
  for (const provider of catalog.providers) {
    const rows = provider.models.map(model => entry(provider, model));
    // The default always stays on the list.
    const kept = rows.sort((a, b) => (b.id === chosen) - (a.id === chosen)).slice(0, share.get(provider.id));
    available.push(...kept);
    if (rows.length > kept.length) leftOut[clean(provider.name) || provider.id] = rows.length - kept.length;
  }
  const usual = available.find(item => item.id === chosen);
  return {
    howToUse: HOW_TO_USE,
    asOf: catalog.fetchedAt,
    ...(usual ? { default: usual.id } : {}),
    ...(Object.keys(leftOut).length ? { notListed: leftOut } : {}),
    available,
  };
}

/**
 * Adds each model's thinking levels, so the agent can match the level to the task.
 * @param look (provider, model) => gateway.modelInfo(); a model it cannot describe is left as it is
 */
export async function addEfforts(list, look, { usual = '', agentChooses = true, waitMs = 15_000 } = {}) {
  const queue = [...list.available], until = Date.now() + waitMs;
  const worker = async () => {
    for (let item = queue.shift(); item && Date.now() < until; item = queue.shift()) {
      const cut = item.id.indexOf('/');
      const info = await look(item.id.slice(0, cut), item.id.slice(cut + 1));
      if (!info?.efforts?.length) continue;
      item.effort = info.efforts.map(level => level.id);
      const renamed = info.efforts.filter(level => level.name && level.name.toLowerCase() !== level.id.toLowerCase());
      if (renamed.length) item.effortNames = Object.fromEntries(renamed.map(level => [level.id, clean(level.name)]));
      const own = item.id === list.default && item.effort.includes(usual) ? usual : info.defaultEffort;
      if (own) item.usualEffort = own;
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  if (!list.available.some(item => item.effort)) return list;
  const { howToUse, ...rest } = list;
  return { howToUse: howToUse + (agentChooses ? HOW_TO_PICK_EFFORT : EFFORT_ON_REQUEST), effortChosenBy: agentChooses ? 'agent' : 'owner', ...rest };
}
