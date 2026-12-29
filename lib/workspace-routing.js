// Only use signed task content to select among eligible, existing DSH workspaces.
// No model call, directory crawl, email transport subject or attachment analysis.
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, parse, relative } from 'node:path';

const ignored = new Set(('a an and or as at about by for of from in on into of to is it this that with the my our your me we i ' +
  'get please can you mochi muse task email desktop workspace new related previous last same work continue more also using use ' +
  'create make do send find gather collect check organize prepare compile write read review compare update revise add include ' +
  'follow up draft finish final next latest first second fresh start generate build research analyze summarize produce ' +
  'report reports file files receipt receipts invoice invoices statement statements attachment attachments docs documents ' +
  'sheet spreadsheet deck slides slide presentation summary plan data list records materials information notes meeting meetings ' +
  'project client stakeholder stakeholders engagement surveys survey gmail drive google calendar outlook local folder ' +
  'version revised pdf xlsx pptx docx word excel financial annual monthly quarterly return returns ' +
  'preparation prep filing compilation reconciliation evidence missing additional remaining all organisation ' +
  'researching document record interview interviews questionnaire results findings taxyear action items ' +
  'strategy strategic planning analysis finalizing presentations appendix overview').split(/\s+/));
const normalize = s => String(s || '').normalize('NFKC').toLowerCase().trim().replace(/^mochi\s*[·:|-]\s*/u, '').replace(/\s+/g, ' ');
const words = s => {
  const tokens = (normalize(s).match(/[\p{L}\p{N}]+/gu) || [])
    .map(w => /^(taxes|taxation|t4a?|t5|t2202|t5008|rrsp)$/.test(w) ? 'tax' : w);
  const tax = tokens.includes('tax');
  return [...new Set(tokens.filter(w => w.length >= 2 && !ignored.has(w)
    && !(tax && /^(slips?|charitable|donations?|deductions?|credits?|expenses?|medical|income|supporting|gathering|collecting|organizing|evidence)$/.test(w))))];
};
const years = tokens => tokens.filter(w => /^(?:19|20)\d\d$/.test(w));
const projectName = s => normalize(s).match(/(?:^|\s)(?:project|client)\s*[:#-]?\s+([\p{L}\p{N}]{3,})/u)?.[1];
// Everyday words, so they only keep tax work apart. Names such as a company belong in the owner's keywords.
const taxScope = /^(?:personal|corporate|business|company)$/;
const generic = new Set('sales market finance budget marketing business operations team testing personal company corporate staff people public funding workshop evaluation interviews next steps expenses review template research report client proposal recommendations performance planning service services satisfaction employee customer product project impact management'.split(' '));

// The owner's keywords from Settings. They only keep work apart; sharing one never joins two projects.
const plain = s => String(s || '').normalize('NFKC').toLowerCase();
export function keywordList(text) {
  const seen = new Set();
  return String(text || '').split(/[\n,;，；、]+/).map(k => k.trim().replace(/\s+/g, ' '))
    .filter(k => k && !seen.has(plain(k)) && seen.add(plain(k)));
}
// Whole words only, so "Arc" is not found in "March". Chinese, Japanese and Korean text has no spaces to rely on.
const spaceless = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}]';
const letter = `(?:(?!${spaceless})[\\p{L}\\p{N}])`;
function mentions(text, keyword) {
  const key = plain(keyword);
  const start = new RegExp('^' + spaceless, 'u').test(key) ? '' : `(?<!${letter})`;
  const end = new RegExp(spaceless + '$', 'u').test(key) ? '' : `(?!${letter})`;
  // "Acme-West", "Acme West" and "acme_west" are the same name.
  const body = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s_-]+/g, '[\\s_-]+');
  return new RegExp(start + body + end, 'u').test(plain(text));
}
const leadText = instructions => String(instructions || '').replace(/^\s*(?:workspace|工作区)\s*[:：].*$/imu,'').trim();
/** The keywords a task or project is about. The start of the brief only counts when the title names none. */
function keywordsOf(keywords, title, brief) {
  const named = keywords.filter(k => mentions(title, k));
  return named.length ? named : keywords.filter(k => mentions(leadText(brief).slice(0,320), k));
}
const sameKeywords = (a, b) => a.length === b.length && a.every(k => b.includes(k));

function priorTopic(task, keywords = []) {
  // Older tasks may have used an unsigned transport subject as their title.
  // When a signed title is absent, use the actual signed brief instead.
  const title = task.signedTitle || '';
  const lead = words(title);
  const brief = leadText(task.instructions).slice(0,300);
  const body = words(brief);
  const tokens = [...new Set([...lead,...body])];
  if (tokens.includes('tax') && years(tokens).length === 1 && (lead.includes('tax') || !lead.length || lead.every(w=>/^\d+$/.test(w)))) {
    const named = words(keywords.join(' '));
    const scope = tokens.filter(w => taxScope.test(w) || named.includes(w));
    return [...new Set([...lead, ...scope, years(tokens)[0], 'tax'])].join(' ');
  }
  if (lead.some(w=>!/^\d+$/.test(w))) return title;
  const project = projectName(brief);
  if (project && !ignored.has(project)) return ['project',project,...years(tokens)].join(' ');
  // Use a short project phrase, never an entire email as a workspace label.
  return body.length >= 2 && body.length <= 5 ? body.join(' ') : '';
}
const unique = rows => [...new Map(rows.map(row => [row.id, row])).values()];
export const samePath = (a,b) => Boolean(a && b && isAbsolute(a) && isAbsolute(b) && !relative(a,b));
export function realWorkspace(path) {
  try {
    if (!path || !isAbsolute(path) || path.startsWith('\\\\') || path === parse(path).root) return false;
    const stat = lstatSync(path);
    return stat.isDirectory() && !stat.isSymbolicLink() && samePath(path,realpathSync.native(path));
  } catch { return false; }
}
/** A workspace's folder. DSH 0.4 moved it from `workspace.path` to the workspace's default environment. */
export function workspaceFolder(registry, workspace) {
  if (!workspace) return '';
  if (typeof workspace.path === 'string') return workspace.path;
  try { return registry.environments.mainDirectory(workspace.defaultEnvironmentId) || ''; } catch { return ''; }
}
export function workspaceHint(text) {
  const line = String(text).trimStart().split(/\r?\n/,1)[0];
  const match = line.match(/^(?:workspace|工作区)\s*[:：]\s*(.+?)\s*$/iu);
  return match ? normalize(match[1]) : '';
}
export function projectIds(text) {
  return new Set(String(text || '').split(/[\s,]+/).filter(Boolean));
}

function score(row, input) {
  if (input.keywords?.length && !sameKeywords(row.keywords || keywordsOf(input.keywords, row.topic),
      keywordsOf(input.keywords, input.title, input.instructions))) return 0;
  const name = normalize(row.topic), title = normalize(input.title);
  const brief = String(input.instructions || '').slice(0,320);
  const old = words(name), lead = words(title), now = words(title + ' ' + brief);
  const oldYears = years(old), newYears = years(now);
  if (oldYears.length && newYears.length && (oldYears.some(w=>!newYears.includes(w)) || newYears.some(w=>!oldYears.includes(w)))) return 0;
  const overlap = old.filter(w => now.includes(w));
  const strong = overlap.filter(w=>!/^\d+$/.test(w) && !/^q[1-4]$/.test(w));
  if (!strong.length) return 0;
  // "2026 tax" is useful, but neither "tax", "2026" nor "report" alone is a project.
  if (old.includes('tax') !== now.includes('tax')) return 0;
  if (old.includes('tax') && (!oldYears.length || !newYears.length)) return 0;
  const tax = overlap.includes('tax') && oldYears.length && newYears.length;
  const anchor = projectName(name), requested = projectName(title) || projectName(brief);
  if (anchor && requested && anchor !== requested) return 0;
  if (requested && !old.includes(requested) && !ignored.has(requested)) return 0;
  if (tax && (lead.some(w=>!old.includes(w) && !/^\d+$/.test(w)) ||
      now.some(w=>taxScope.test(w) && !old.includes(w)))) return 0;
  const identities = old.filter(w => !/^\d+$/.test(w) && !generic.has(w));
  if (!tax && (!identities.length || !now.includes(identities[0]))) return 0;
  // "Project Cedar Harbour" and "Project Cedar Rapids" are different projects.
  // Never resolve a partial multi-word name solely on its common prefix.
  if (!tax && identities.some(w=>!now.includes(w))) return 0;
  if (!tax && lead.length && lead.some(w=>!generic.has(w) && !/^\d+$/.test(w))
      && !lead.some(w=>identities.includes(w))) return 0;
  const single = strong.length === 1 && !generic.has(strong[0]);
  const project = single && ((anchor === strong[0] && (lead.includes(anchor) || requested === anchor)) ||
      (old.length === 1 && strong[0].length >= 4 && lead[0] === strong[0]));
  if (tax && old.some(w => !now.includes(w) && !/^\d+$/.test(w))) return 0;
  if (name === title && (tax || strong.length >= 2 || project)) return 100;
  if (!tax && !project && strong.length < 2) return 0;
  if (!tax && !project && overlap.length / old.length < 0.6) return 0;
  return 50 + Math.min(25, strong.length * 5) + (tax ? 5 : 0) + (lead.some(w=>strong.includes(w)) ? 6 : 0);
}

export function chooseWorkspace(rows, input) {
  const hint = workspaceHint(input.instructions);
  if (['new','fresh','新建'].includes(hint)) return { reason:'forced-new' };
  if (hint) {
    const found = unique(rows.filter(r => [r.title,r.topic,...(r.taskIds || [])].some(name => normalize(name) === hint)));
    if (found.length !== 1) throw new Error('The named workspace is unavailable or ambiguous. Use the original task ID, an approved unique name, or Workspace: new.');
    return { workspace:found[0], reason:'named' };
  }
  if (input.auto === false) return {reason:input.offReason || 'automatic-off'};
  const matches = rows.map(row=>({row, points:score(row,input)})).filter(x=>x.points).sort((a,b)=>b.points-a.points);
  if (!matches.length) return {reason:'no-match'};
  if (matches[1] && matches[0].points-matches[1].points < 12) return {reason:'ambiguous'};
  return {workspace:matches[0].row,reason:'topic'};
}

export async function routeWorkspace(gateway, task) {
  const registry = gateway.ctx.workspaceRegistry;
  const grouping = gateway.groupBy();
  // A task that shares its day's workspace is found by ID. New work gets its own folder and may read that one.
  const hint = workspaceHint(task.instructions);
  const earlier = hint && gateway.store.tasks.find(t => t !== task && t.id === hint && t.dayFolder
    && t.from === task.from && (!t.mailbox || t.mailbox === task.mailbox));
  if (earlier) {
    if (!realWorkspace(earlier.folder)) throw new Error('The files of the named task moved or no longer exist.');
    return { reason:'earlier', earlier:earlier.folder };
  }
  const approved = projectIds(gateway.value('projectWorkspaceIds',''));
  const keywords = keywordList(gateway.value('projectKeywords',''));
  const roots = new Map();
  const unavailable = new Set();
  for (const prior of gateway.store.tasks) {
    if (!prior.workspaceId || prior === task) continue;
    if (prior.from !== task.from || (prior.mailbox && prior.mailbox !== task.mailbox)) {
      unavailable.add(prior.workspaceId); continue;
    }
    if (!prior.preparedAt || !prior.folder || !prior.threadId || prior.dayFolder) continue;
    if (!roots.has(prior.workspaceId) && !prior.isFollowUp && !prior.externalWorkspace && !['topic','named'].includes(prior.workspaceRoute)) {
      roots.set(prior.workspaceId,prior);
    }
  }
  const rows = [];
  const registered = registry.list ? await registry.list() : [];
  for (const w of registered) {
    if (unavailable.has(w.id)) continue;
    const original = roots.get(w.id);
    const path = workspaceFolder(registry,w);
    const owned = original && samePath(dirname(original.folder),gateway.tasksRoot()) && samePath(path,original.folder);
    if (!owned && !approved.has(w.id)) continue;
    const named = owned ? keywordsOf(keywords, original.signedTitle, original.instructions) : keywordsOf(keywords, w.title);
    const topic = owned ? priorTopic(original, named) : w.title;
    const ids = gateway.store.tasks.filter(t=>t.workspaceId === w.id && t.from === task.from).map(t=>t.id);
    rows.push({id:w.id,path,title:w.title,topic,keywords:named,taskIds:ids,external:!owned});
  }
  const result = chooseWorkspace(rows, { title:task.signedTitle, instructions:task.instructions, keywords, auto:grouping === 'topic', offReason:grouping === 'date' ? 'date' : 'automatic-off' });
  if (result.workspace) {
    const selected = result.workspace;
    if (!realWorkspace(selected.path) || !samePath(workspaceFolder(registry,registry.get(selected.id)),selected.path)) {
      if (result.reason === 'named') throw new Error('The requested workspace moved or no longer exists.');
      return { reason:'unavailable' };
    }
  }
  return result;
}
