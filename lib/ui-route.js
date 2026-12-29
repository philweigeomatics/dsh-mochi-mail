/**
 * Host route for the Mochi settings page: POST /api/mochi-mail.
 *
 * The page is a same-origin browser view. Its operations go through one
 * handler; the agent tool (lib/tools.js) calls the same gateway methods. The
 * route is protected by a custom header, JSON-only content type, a same-origin
 * fetch check and an Origin/Host match, mirroring the other local plugins.
 */
import { saveSettings } from './settings.js';

const ROUTE = '/api/mochi-mail';
const HEADER = 'x-mochi-mail';

const reply = (status, value) => new Response(JSON.stringify(value), {
  status,
  headers: { 'content-type': 'application/json;charset=utf-8', 'cache-control': 'no-store' },
});

/** Same-origin check: a browser Origin, when present, must name the request Host. */
export function originAllowed(request) {
  const origin = request.headers.get('origin');
  if (origin === null) return true;
  let originHost;
  try { originHost = new URL(origin).host; } catch { return false; }
  let host = request.headers.get('host');
  if (!host) { try { host = new URL(request.url).host; } catch { host = ''; } }
  return Boolean(originHost) && originHost.toLowerCase() === host.toLowerCase();
}

const ACTIONS = {
  activity: gateway => gateway.activity(),
  projects: gateway => gateway.projectOptions(),
  status: (gateway, payload) => gateway.status({ probe: payload.probe === true }),
  models: (gateway, payload) => gateway.modelCatalog({ refresh: payload.refresh === true }),
  model_info: (gateway, payload) => gateway.modelInfo(String(payload.provider ?? ''), String(payload.model ?? '')),
  save_settings: (gateway, payload) => saveSettings(gateway, payload.settings),
  poll_now: gateway => gateway.tick({ force: true }),
  signin_start: gateway => gateway.startSignInNow(),
  signin_poll: gateway => gateway.tick(),
  signout: async gateway => {
    await gateway.mailbox.signOut();
    gateway.store.state.login = null;
    gateway.store.state.loginPaused = false;
    gateway.store.save();
    return { signedOut: true };
  },
  issue_tokens: async (gateway, payload) => {
    if (payload.confirm !== true) throw new Error('Confirm issuing a fresh list: it immediately invalidates the previous list.');
    return { ok: true, ...gateway.issueTokens({ days: Number(payload.days) || 7, count: Number(payload.count) || 100 }) };
  },
  revoke_tokens: async (gateway, payload) => {
    if (payload.confirm !== true) throw new Error('Confirm revoking all unused tokens.');
    return { ok: true, ...gateway.revokeTokens() };
  },
  handoff: gateway => gateway.handoffPrompt(),
  download_keys: gateway => gateway.downloadKeysBundle(),
  model_list: gateway => gateway.modelListText(),
  tasks: (gateway, payload) => ({ count: gateway.store.tasks.length, tasks: gateway.tasksView(Math.max(1, Math.min(100, Number(payload.limit) || 20))) }),
};

export async function handleUiRequest(gateway, request) {
  const site = request.headers.get('sec-fetch-site');
  if (request.method !== 'POST'
    || request.headers.get(HEADER) !== '1'
    || request.headers.get('content-type')?.split(';')[0] !== 'application/json'
    || (site && !['same-origin', 'none'].includes(site))
    || !originAllowed(request)) {
    return reply(403, { ok: false, message: 'Open the Mochi settings page inside DSH.' });
  }
  let body;
  try {
    const text = await request.text();
    if (text.length > 65536) throw new Error('Request too large');
    body = JSON.parse(text || '{}');
  } catch (error) {
    return reply(400, { ok: false, message: error?.message ?? String(error) });
  }
  const action = ACTIONS[body?.action];
  if (!action) return reply(400, { ok: false, message: `Unknown action ${body?.action}` });
  try {
    return reply(200, { ok: true, value: await action(gateway, body) });
  } catch (error) {
    return reply(200, { ok: false, message: error?.message ?? String(error) });
  }
}

export function registerUiRoute(ctx, gateway) {
  ctx.inject(['connection'], host => {
    host.effect(() => host.connection.fetch.register({
      path: ROUTE,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: request => handleUiRequest(gateway, request),
    }), 'mochi-mail: settings route');
  });
}

export { ROUTE };
