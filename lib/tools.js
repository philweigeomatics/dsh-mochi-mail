/**
 * Agent-facing administration for the Mochi email gateway.
 *
 * Normal task flow needs no tool at all: the plugin polls, verifies a signed
 * one-time task, creates the workspace and starts the session. The tool exists
 * for setup, token-list issuance/revocation, allowlist edits and diagnostics.
 */

const json = value => [{ type: 'text', text: JSON.stringify(value) }];
const anyObject = { type: 'object', additionalProperties: true };

export const ADMIN_ACTIONS = new Set([
  'signin_start', 'signout', 'issue_tokens', 'revoke_tokens', 'allow_add', 'allow_remove', 'save_settings',
]);

/**
 * Is this caller an email task, or anything an email task started? A task can
 * delegate to subagents, each with its own session id, so the whole parent
 * chain is checked. A subagent whose ancestry cannot be traced is refused.
 */
export function isTaskSession(gateway, agent) {
  const tasks = new Set(gateway.store.tasks.map(task => task.sessionId).filter(Boolean));
  const seen = new Set();
  let current = agent;
  while (current) {
    const header = current.session?.header;
    const id = current.id ?? header?.id ?? current.session?.id;
    if (tasks.has(id)) return true;
    const parent = header?.parentSession;
    if (!parent) return header?.origin === 'subagent';
    if (tasks.has(parent) || seen.has(parent)) return true;
    seen.add(parent);
    const next = gateway.ctx?.agents?.get?.(parent);
    if (!next) return header.origin === 'subagent';
    current = next;
  }
  return false;
}

export function buildTools(gateway) {
  return [{
    name: 'mochi_mail',
    description: 'Administer Mochi Mail, the signed-email task gateway. Allowlisted, signed tasks get a new session: by default inside that day\'s workspace, or in a matching project or a fresh workspace (setting groupBy: date, topic or task). Replies reuse their session. Begin signed instructions with Workspace: task-xxxxxxxx to build on an earlier task without resuming its chat. Actions: status, models, tasks, poll_now, signin_start, signin_poll, signout, issue_tokens (days, count), revoke_tokens (confirm true), allow_add or allow_remove with address, save_settings (mailboxAddress, allowFrom, tasksRoot, groupBy, timeZone, shareModels, projectKeywords, subjectTag, pollMinutes, autoSignIn, defaultPreset, defaultProvider, defaultModel, defaultEffort, replyOnAccept, replyOnComplete, maxTasksPerHour, maxAttachments, clientId, tenant). Additional DSH projects require opt-in in Settings.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'models', 'signin_start', 'signin_poll', 'signout', 'poll_now', 'tasks', 'issue_tokens', 'revoke_tokens', 'allow_add', 'allow_remove', 'save_settings'],
        },
        address: { type: 'string', description: 'Email address for allow_add or allow_remove.' },
        settings: { type: 'object', additionalProperties: true, description: 'For save_settings: any of the editable settings fields. Blank defaultPreset uses "mochi"; blank defaultProvider/defaultModel/defaultEffort uses the DSH default.' },
        days: { type: 'number', description: 'For issue_tokens: how many days the new token list stays valid (default 7).' },
        count: { type: 'number', description: 'For issue_tokens: how many one-time keys to generate (default 100).' },
        confirm: { type: 'boolean', description: 'Must be true for revoke_tokens.' },
        probe: { type: 'boolean', description: 'For status: make a live Graph call to check the sign-in.' },
        limit: { type: 'number', description: 'For tasks: how many recent tasks to return (default 20).' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: { schema: anyObject, render: (_a, v) => json(v) },
    timeoutMs: 120_000,
    async execute(args, exec) {
      const action = args?.action;
      if (!action) throw new Error('action is required');
      if (isTaskSession(gateway, exec?.agent) && ADMIN_ACTIONS.has(action)) {
        return {
          ok: false,
          error: 'That administration action is only available to the owner from a normal DSH session, not from an email-task session.',
        };
      }
      if (action === 'status') return gateway.status({ probe: args?.probe === true });
      if (action === 'models') return gateway.modelCatalog({ refresh: true });
      if (action === 'save_settings') {
        if (Object.hasOwn(args.settings || {},'projectWorkspaceIds')) return {ok:false,error:'Choose additional projects in Settings > Mochi Mail.'};
        try {
          return await gateway.saveSettings(args?.settings);
        } catch (error) {
          return { ok: false, error: error?.message ?? String(error) };
        }
      }
      if (action === 'signin_start') return gateway.startSignInNow();
      if (action === 'signin_poll') return gateway.tick();
      if (action === 'signout') {
        await gateway.mailbox.signOut();
        gateway.store.state.login = null;
        gateway.store.state.loginPaused = false;
        gateway.store.save();
        return { signedOut: true };
      }
      if (action === 'poll_now') return gateway.tick({ force: true });
      if (action === 'tasks') {
        const limit = Math.max(1, Math.min(100, Number(args?.limit) || 20));
        return { count: gateway.store.tasks.length, tasks: gateway.tasksView(limit) };
      }
      if (action === 'issue_tokens') {
        try {
          return { ok: true, ...gateway.issueTokens({ days: Number(args?.days) || 7, count: Number(args?.count) || 100 }) };
        } catch (error) {
          return { ok: false, error: error?.message ?? String(error) };
        }
      }
      if (action === 'revoke_tokens') {
        if (args?.confirm !== true) {
          return { revoked: false, instructions: 'Revoking clears every unused token in the current list immediately. Call again with confirm true to revoke.' };
        }
        return { ok: true, ...gateway.revokeTokens() };
      }
      if (action === 'allow_add' || action === 'allow_remove') {
        if (!args?.address) return { ok: false, error: 'address is required' };
        try {
          const list = action === 'allow_add' ? gateway.addAllow(args.address) : gateway.removeAllow(args.address);
          return { ok: true, allowFrom: list };
        } catch (error) {
          return { ok: false, error: error?.message ?? String(error) };
        }
      }
      throw new Error(`Unknown action: ${action}`);
    },
  }];
}
