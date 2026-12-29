/**
 * Mochi mail gateway — host half.
 *
 * A dedicated mailbox (set by the user in Settings → Mochi Mail) is the inbox
 * and outbox for signed one-time email tasks. Each thread opens a fresh DSH
 * session in the day's workspace, a matched one or a new one, with the requested
 * agent mode and model. No other mailbox on this computer is touched.
 */
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { MochiGateway, DEFAULT_MOCHI_SIGNATURE } from './lib/gateway.js';
import { buildTools } from './lib/tools.js';
import { registerUiRoute } from './lib/ui-route.js';

export const name = 'mochi-mail';
export const inject = ['credentials', 'tools', 'sessionController', 'agents', 'workspaceRegistry', 'agentPresets', 'llm', 'sessions'];

async function loadSchemastery() {
  const anchors = [
    process.argv[1],
    process.env.DSH_INSTALL_DIR ? join(process.env.DSH_INSTALL_DIR, 'package.json') : undefined,
    join(homedir(), '.dsh', 'profiles', 'web', 'package.json'),
  ].filter(Boolean);
  for (const anchor of anchors) {
    try {
      const manifest = createRequire(anchor).resolve('@deepseek-ai/schemastery/package.json');
      const mod = await import(pathToFileURL(join(dirname(manifest), 'lib', 'index.mjs')).href);
      const z = mod.default ?? mod;
      if (typeof z?.object === 'function') return z;
    } catch {
      // Try the next anchor.
    }
  }
  return undefined;
}

const z = await loadSchemastery();
// A private copy can carry its own starting values in package.json. The public release has none.
const { mochiDefaults = {} } = createRequire(import.meta.url)('./package.json');
// Some DSH hosts extend Schemastery with live refs. The stock 3.18 schema
// only returns ordinary field values; the gateway accepts both representations.
const live = field => typeof field.volatile === 'function' ? field.volatile() : field;

/**
 * Use volatile settings when available. On plain Cordis, use the loader's
 * config update event. Installs start with a blank mailbox and allowlist.
 */
export const Config = z
  ? z.object({
    mailboxAddress: live(z.string().default('').description('The Outlook.com or Microsoft 365 mailbox Mochi monitors for signed tasks.')),
    allowFrom: live(z.string().default('').description('Sender addresses allowed to send tasks, one per line. This is normally your own email address(es) and your personal agent sending on your behalf.').role('textarea')),
    tasksRoot: live(z.string().default('').description('Folder where task workspaces are created on the Desktop. Blank uses ~/Desktop/Mochi Tasks.')),
    groupBy: live(z.string().default('').description('How new tasks are arranged: date (one workspace per day), topic (a matching project) or task (a workspace each). Blank means date.')),
    timeZone: live(z.string().default('').description('Time zone that decides which day a task belongs to, for example America/Vancouver. Blank uses this computer.')),
    shareModels: live(z.boolean().default(true).description('Include the names and IDs of your models in the keys file, so your personal agent can choose the one you ask for.')),
    agentEffort: live(z.boolean().default(true).description('Let your personal agent choose a thinking level for each task. Off means only when you name one.')),
    autoWorkspace: live(z.boolean().default(true).description('Older form of the choice above. Off means a workspace for each task.')),
    projectWorkspaceIds: live(z.string().default('').description('Additional DSH workspaces approved in Mochi Mail settings, by registered ID.')),
    projectKeywords: live(z.string().default(mochiDefaults.projectKeywords || '').description('Company or client names that keep projects apart. A task that mentions one joins only a project that mentions it too.')),
    subjectTag: live(z.string().default('DESKTOP-TASK').description('Subject tag required on task emails, shown as [DESKTOP-TASK].')),
    pollMinutes: live(z.number().default(1).description('How often to check the mailbox while DSH is running.')),
    autoSignIn: live(z.boolean().default(true).description('Start the Microsoft device-code sign-in automatically when no mailbox grant is stored.')),
    defaultPreset: live(z.string().default('mochi').description('Default agent mode (preset) used when a signed task does not name one.')),
    defaultProvider: live(z.string().default('').description('Default model provider for task sessions. Blank uses the DSH default.')),
    defaultModel: live(z.string().default('').description('Default model id for task sessions. Blank uses the DSH default.')),
    defaultEffort: live(z.string().default('').description('Default reasoning effort. Blank uses the model default.')),
    replyOnAccept: live(z.boolean().default(true).description('Send a short unsigned Started acknowledgement when a task begins.')),
    replyOnComplete: live(z.boolean().default(true).description('Email a signed result when a task finishes.')),
    maxTasksPerHour: live(z.number().default(30).description('Maximum accepted signed instructions per rolling hour; 0 disables the cap.')),
    maxAttachments: live(z.number().default(20).description('Maximum non-inline attachments per email.')),
    clientId: live(z.string().default('').description('Optional Microsoft Entra application (client) ID of your own. Blank uses the app built into Mochi Mail.')),
    tenant: live(z.string().default('').description('Optional Microsoft tenant, for a client ID of your own that is limited to one organization. Blank works for the built-in app.')),
    mochiSignature: live(z.string().default(DEFAULT_MOCHI_SIGNATURE).description("Mochi's own plain-text signature, appended to every reply Mochi sends. Blank sends no signature.").role('textarea')),
  })
  : undefined;

export function apply(ctx, config = {}) {
  let logger = console;
  try { if (typeof ctx.logger === 'function') logger = ctx.logger('mochi-mail') || console; } catch { logger = console; }

  const gateway = new MochiGateway({ ctx, config, logger });
  if (z && typeof z.string().volatile !== 'function' && typeof ctx.on === 'function') {
    // The stock loader persists the validated config after this hook returns.
    // Keep the existing gateway, FIFO and live completion watchers intact.
    ctx.on('internal/update', updated => { gateway.config = updated; });
  }
  // Read-only bridge for an optional Google connector plugin. No signing material,
  // mailbox configuration or other task history is exposed to the agent.
  ctx.effect(() => ctx.provide('mochiGoogleContext', {
    current(agent) {
      if (!agent || !agent.session) return undefined;
      const task = gateway.store.tasks.find(t => ['preparing', 'running'].includes(t.status) &&
        t.sessionId && ctx.agents.get(t.sessionId) === agent);
      if (!task) return undefined;
      return { thread: task.threadId, followUp: !!task.isFollowUp, instructions: task.instructions || '' };
    },
  }), 'mochi-mail: signed task context for Google Connect');

  for (const definition of buildTools(gateway)) {
    ctx.effect(() => ctx.tools.register(definition), `mochi-mail: tool ${definition.name}`);
  }

  registerUiRoute(ctx, gateway);

  ctx.effect(() => {
    gateway.start();
    return () => gateway.stop();
  }, 'mochi-mail: poller');
}
