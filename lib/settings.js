/**
 * Shared settings operations for the Settings page and the mochi_mail tool.
 * One implementation, two callers. Values are persisted through the profile's
 * own config editor on this plugin's row, never by rewriting profile files.
 */
import { isAbsolute } from 'node:path';
import { keywordList } from './workspace-routing.js';
import { validTimeZone } from './day.js';

/** Well-known providers whose mailboxes Microsoft Graph cannot read. */
const NOT_OUTLOOK = /@(gmail|googlemail|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|fastmail|gmx|qq|163|126)\.[a-z.]+$/;

function asBoolean(value) {
  return value === true || value === 'true' || value === 1;
}

/**
 * Validate a submitted settings patch. Returns the sanitized patch to merge
 * into the plugin's own row; throws a user-readable Error when invalid.
 */
export async function sanitizeSettingsPatch(gateway, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('settings must be an object.');
  const next = {};
  const has = key => Object.prototype.hasOwnProperty.call(patch, key);
  const problems = [];

  if (has('mailboxAddress')) {
    const mailbox = String(patch.mailboxAddress ?? '').trim().toLowerCase();
    if (mailbox && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mailbox)) problems.push('Monitored mailbox must be a valid email address.');
    else if (NOT_OUTLOOK.test(mailbox)) problems.push("Mochi's own mailbox must be an Outlook.com or Microsoft 365 address for now. To send tasks from this address, add it to Allowed senders instead.");
    else next.mailboxAddress = mailbox;
  }
  if (has('tasksRoot')) {
    const root = String(patch.tasksRoot ?? '').trim();
    if (root && !isAbsolute(root)) problems.push('Task folder must be an absolute folder path, or blank for the default Desktop folder.');
    else next.tasksRoot = root;
  }
  if (has('allowFrom')) {
    const lines = String(patch.allowFrom ?? '').split(/[\n,;]+/).map(line => line.trim()).filter(Boolean);
    const invalid = lines.filter(line => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(line.toLowerCase()));
    if (invalid.length) problems.push(`Not valid email addresses in the allowlist: ${invalid.join(', ')}`);
    else next.allowFrom = [...new Set(lines.map(line => line.toLowerCase()))].join('\n');
  }
  if (has('subjectTag')) {
    const tag = String(patch.subjectTag ?? '').trim().replace(/^\[|\]$/g, '').trim();
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(tag)) problems.push('Subject tag may contain only letters, numbers, hyphens and underscores (1-32 characters).');
    else next.subjectTag = tag.toUpperCase();
  }
  if (has('pollMinutes')) {
    const n = Number(patch.pollMinutes);
    if (!Number.isFinite(n) || n < 1 || n > 1440) problems.push('Check interval must be between 1 and 1440 minutes.');
    else next.pollMinutes = Math.round(n);
  }
  if (has('autoSignIn')) next.autoSignIn = asBoolean(patch.autoSignIn);
  if (has('groupBy')) {
    const value = String(patch.groupBy ?? '').trim().toLowerCase() || 'date';
    if (!['date', 'topic', 'task'].includes(value)) problems.push('New tasks can be arranged by date, topic or task.');
    else { next.groupBy = value; next.autoWorkspace = value !== 'task'; }
  } else if (has('autoWorkspace')) {
    // The older on/off form of the same choice.
    next.autoWorkspace = asBoolean(patch.autoWorkspace);
    next.groupBy = next.autoWorkspace ? 'topic' : 'task';
  }
  if (has('timeZone')) {
    const zone = String(patch.timeZone ?? '').trim();
    if (zone && !validTimeZone(zone)) problems.push('Time zone must be blank or a name such as America/Vancouver.');
    else next.timeZone = zone;
  }
  if (has('shareModels')) next.shareModels = asBoolean(patch.shareModels);
  if (has('agentEffort')) next.agentEffort = asBoolean(patch.agentEffort);
  if (has('projectWorkspaceIds')) {
    const ids = [...new Set(String(patch.projectWorkspaceIds || '').split(/[\s,]+/).filter(Boolean))];
    const existing = new Set(String(gateway.configSnapshot().projectWorkspaceIds || '').split(/[\s,]+/));
    if (ids.length > 100 || ids.some(id => !/^[\w-]{1,100}$/.test(id) ||
        (!existing.has(id) && !gateway.ctx.workspaceRegistry?.get?.(id)))) problems.push('Choose a valid registered DSH project.');
    else next.projectWorkspaceIds = ids.join(',');
  }
  if (has('projectKeywords')) {
    const keywords = keywordList(patch.projectKeywords);
    const odd = keywords.filter(word => word.length < 2 || word.length > 60 || !/[\p{L}\p{N}]/u.test(word));
    if (keywords.length > 100) problems.push('Use at most 100 project keywords.');
    else if (odd.length) problems.push(`Project keywords must be 2 to 60 characters long: ${odd.join(', ').slice(0, 200)}`);
    else next.projectKeywords = keywords.join(', ');
  }
  if (has('replyOnAccept')) next.replyOnAccept = asBoolean(patch.replyOnAccept);
  if (has('replyOnComplete')) next.replyOnComplete = asBoolean(patch.replyOnComplete);
  if (has('maxTasksPerHour')) {
    const n = Number(patch.maxTasksPerHour);
    if (!Number.isFinite(n) || n < 0 || n > 10000) problems.push('Hourly task cap must be between 0 (no cap) and 10000.');
    else next.maxTasksPerHour = Math.round(n);
  }
  if (has('maxAttachments')) {
    const n = Number(patch.maxAttachments);
    if (!Number.isFinite(n) || n < 0 || n > 100) problems.push('Attachment limit must be between 0 and 100.');
    else next.maxAttachments = Math.round(n);
  }
  if (has('clientId')) {
    const value = String(patch.clientId ?? '').trim();
    if (value && !/^[A-Za-z0-9._-]{1,128}$/.test(value)) problems.push('Microsoft application (client) ID is not valid.');
    else next.clientId = value;
  }
  if (has('tenant')) {
    const value = String(patch.tenant ?? '').trim();
    if (value && !/^[A-Za-z0-9.-]{1,80}$/.test(value)) problems.push('Tenant must be blank (personal accounts) or a tenant name/ID.');
    else next.tenant = value;
  }
  if (has('mochiSignature')) {
    const value = String(patch.mochiSignature ?? '').replace(/\r\n?/g, '\n').trim();
    if (value.length > 2000) problems.push("Mochi's signature can be at most 2000 characters.");
    else next.mochiSignature = value;
  }
  if (problems.length) throw new Error(problems.join(' '));

  if (has('defaultPreset') || has('defaultProvider') || has('defaultModel') || has('defaultEffort')) {
    await applyRouteFields(gateway, patch, next);
  }
  return next;
}

async function applyRouteFields(gateway, patch, next) {
  const has = key => Object.prototype.hasOwnProperty.call(patch, key);
  const before = gateway.configSnapshot();
  const preset = has('defaultPreset') ? String(patch.defaultPreset ?? '').trim().toLowerCase() : before.defaultPreset;
  const usable = (await gateway.ctx.agentPresets.list()).filter(item => !item.broken);
  if (preset) {
    if (!usable.some(item => item.id === preset)) {
      throw new Error(`Unknown default mode. Available: ${usable.map(item => item.id).join(', ')}`);
    }
    next.defaultPreset = preset;
  } else {
    next.defaultPreset = '';
  }
  const provider = has('defaultProvider') ? String(patch.defaultProvider ?? '').trim() : before.defaultProvider;
  const model = has('defaultModel') ? String(patch.defaultModel ?? '').trim() : before.defaultModel;
  const effort = has('defaultEffort') ? String(patch.defaultEffort ?? '').trim() : before.defaultEffort;
  if ((provider && !model) || (!provider && model)) {
    throw new Error('Default provider and model must either both be blank (use the DSH default) or both be set.');
  }
  if (provider && model) {
    const selection = { provider, model, ...(effort ? { reasoningEffort: effort } : {}) };
    try {
      await gateway.ctx.llm.resolveCallConfig(selection);
    } catch (error) {
      throw new Error(`Default model ${provider}/${model}${effort ? ` (effort ${effort})` : ''} is not available: ${error?.message ?? error}`);
    }
  }
  if (has('defaultProvider')) next.defaultProvider = provider;
  if (has('defaultModel')) next.defaultModel = model;
  if (has('defaultEffort')) next.defaultEffort = effort;
  return next;
}

/**
 * Save settings and handle a mailbox change: removing the old mailbox grant
 * and starting a new sign-in for the new address. Returns a UI note.
 */
export async function saveSettings(gateway, patch) {
  const next = await sanitizeSettingsPatch(gateway, patch);
  if (!Object.keys(next).length) throw new Error('No changed settings were submitted.');
  const editor = gateway.ctx.get?.('configEditor');
  const entry = gateway.ctx.fiber?.entry;
  const beforeMailbox = gateway.configSnapshot().mailboxAddress.toLowerCase();
  if (entry && typeof editor?.edit === 'function') {
    await editor.edit(entry, current => ({ ...current, ...next }));
  } else if (entry?.options && typeof gateway.ctx.fiber.update === 'function') {
    // Stock Cordis persists changes through the plugin's own fiber. It invokes
    // the local internal/update handler rather than restarting active jobs.
    await gateway.ctx.fiber.update({ ...(entry.options.config || {}), ...next });
  } else {
    throw new Error('Settings cannot be saved in this DSH profile.');
  }
  const afterMailbox = gateway.configSnapshot().mailboxAddress.toLowerCase();
  let note = '';
  if (afterMailbox !== beforeMailbox) {
    const grant = await gateway.mailbox.readGrant();
    if (grant && String(grant.account ?? '').toLowerCase() !== afterMailbox) {
      await gateway.mailbox.signOut();
      gateway.store.state.login = null;
      gateway.store.state.loginPaused = false;
      gateway.store.save();
      note = 'The monitored mailbox changed, so the old sign-in was removed. A Microsoft sign-in for the new mailbox will start automatically.';
    }
    await gateway.tick({ force: true });
  }
  return { ok: true, note, config: gateway.configSnapshot() };
}
