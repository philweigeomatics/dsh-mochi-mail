/**
 * Microsoft identity platform: device-code login plus refresh, scoped to Graph mail.
 *
 * The device-code flow is what makes a headless host possible: the user approves
 * once on any device, and the harness keeps a refresh token it can redeem
 * forever after. Nothing needs a browser tab or a running mail client.
 *
 * Tokens live as one credential record tagged `grant`; the store treats the
 * payload verbatim, so this module owns its shape and its version.
 */

const AUTHORITY = 'https://login.microsoftonline.com';
/**
 * Mochi Mail's own Microsoft app, used when Settings has no client ID. It is public
 * by design: it names the app and has no secret. If you publish a changed version of
 * Mochi, register your own app and put its ID here.
 */
export const MOCHI_CLIENT_ID = 'fe72cd31-b16a-4196-8f1c-1d460e82a9b7';
/** Delegated Graph scopes: send, read, and keep a mailbox-sized read window. */
export const GRAPH_SCOPES = [
  'offline_access',
  'openid',
  'profile',
  // `/me` is the cheapest way to confirm a token works and to name the mailbox;
  // the mail scopes alone do not authorize it (Graph answers 403 without this).
  'https://graph.microsoft.com/User.Read',
  'https://graph.microsoft.com/Mail.Send',
  'https://graph.microsoft.com/Mail.ReadWrite',
];
export const GRAPH_READ_ONLY_SCOPES = [
  'offline_access',
  'openid',
  'profile',
  'https://graph.microsoft.com/User.Read',
  'https://graph.microsoft.com/Mail.Read',
];

/** Reuse a token only while this much of its life is left. */
const EXPIRY_MARGIN_MS = 120_000;
const REQUEST_TIMEOUT_MS = 20_000;
const RECORD_VERSION = 1;

export class AuthError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'AuthError';
    this.details = details;
  }
}

/** Readable text for the AADSTS codes a device-code login actually reaches. */
const AADSTS_MESSAGES = {
  '7000218': 'The app registration must allow public client flows (Entra → App registrations → your app → Authentication → turn on Allow public client flows).',
  '65001': 'The app has not been granted Mail.Send and Mail.ReadWrite. Re-run the sign-in and accept the consent prompt.',
  '50059': 'Microsoft could not find an app with this client ID that works here. Check the ID under Advanced, or clear it to use Mochi\'s app. If the app is for one organization only, enter that organization in Tenant.',
  '9002346': 'This app is for personal Microsoft accounts only. Enter the word consumers in Tenant, save, and connect again.',
  '9002331': 'This app is for personal Microsoft accounts only. Enter the word consumers in Tenant, save, and connect again.',
  '700016': 'Microsoft could not find this app. If you entered a client ID under Advanced, check it or clear it. If you did not, update Mochi Mail or enter a client ID of your own.',
  '7000112': 'This Microsoft app has been switched off. Update Mochi Mail, or enter a different client ID under Advanced.',
  '700011': 'The app registration identifier is invalid, or the app does not allow personal Microsoft accounts.',
  '700022': 'The device code is invalid or already used. Start the sign-in again.',
  '70008': 'The refresh token expired. Sign in again.',
  '700082': 'The sign-in session expired. Sign in again.',
  '700003': 'The sign-in session is no longer valid. Start the sign-in again.',
  '50034': 'That account does not exist: check the address you entered.',
  '53003': 'A conditional access policy blocked the sign-in.',
  '50076': 'Multi-factor authentication is required: complete it in the browser and try again.',
  '90002': 'That account has no mailbox in this tenant.',
  '900023': 'The tenant field must be blank for a personal account, or a tenant name/ID for a work account. Do not put an email address there.',
};

function describeFailure(payload, httpStatus) {
  const doc = (payload !== null && typeof payload === 'object') ? payload : {};
  const description = typeof doc.error_description === 'string' ? doc.error_description : '';
  const codes = Array.isArray(doc.error_codes) ? doc.error_codes : [];
  const aadsts = String(codes[0] ?? (description.match(/AADSTS(\d+)/)?.[1] ?? ''));
  const mapped = AADSTS_MESSAGES[aadsts];
  if (mapped) return mapped + (aadsts ? ` (AADSTS${aadsts})` : '');
  const code = typeof doc.error === 'string' ? doc.error : '';
  // The authority's own description is the only detail left; keep it short and
  // strip the trace/correlation IDs that make it unreadable.
  const brief = description.split(/\s+Trace ID:/)[0].slice(0, 240);
  if (brief) return brief;
  return code || `HTTP ${httpStatus}`;
}

async function postForm(url, params, signal) {
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      signal: signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new AuthError(`Could not reach the Microsoft sign-in service: ${reason}`);
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }
  return { status: response.status, payload };
}

/** POST to the token endpoint with the scopes already consented. */
function tokenEndpoint(tenant) {
  const safe = /^[A-Za-z0-9.-]{1,80}$/.test(tenant ?? '') ? tenant : 'common';
  return `${AUTHORITY}/${safe}/oauth2/v2.0/token`;
}

function deviceEndpoint(tenant) {
  const safe = /^[A-Za-z0-9.-]{1,80}$/.test(tenant ?? '') ? tenant : 'common';
  return `${AUTHORITY}/${safe}/oauth2/v2.0/devicecode`;
}

/**
 * Step 1 of the device-code flow. Returns what the user must see and the
 * interval to poll at; nothing is stored until the login completes.
 */
export async function startDeviceLogin({ clientId, tenant, scope = GRAPH_SCOPES, signal }) {
  const { status, payload } = await postForm(deviceEndpoint(tenant), {
    client_id: clientId,
    scope: scope.join(' '),
  }, signal);
  const doc = payload ?? {};
  if (status !== 200 || typeof doc.device_code !== 'string') {
    throw new AuthError(describeFailure(payload, status));
  }
  return {
    deviceCode: doc.device_code,
    userCode: doc.user_code,
    verificationUri: doc.verification_uri,
    verificationUriComplete: doc.verification_uri_complete,
    expiresAt: Date.now() + (Number(doc.expires_in) || 900) * 1000,
    intervalSec: Number(doc.interval) || 5,
    message: doc.message,
  };
}

/**
 * One poll of a pending device login. Returns `{ pending: true }` while the
 * user has not finished approving, and the token record once they have.
 */
export async function pollDeviceLogin({ clientId, tenant, deviceCode, scope = GRAPH_SCOPES, signal }) {
  const { status, payload } = await postForm(tokenEndpoint(tenant), {
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    client_id: clientId,
    device_code: deviceCode,
  }, signal);
  const doc = payload ?? {};
  const code = typeof doc.error === 'string' ? doc.error : '';
  if (code === 'authorization_pending') return { pending: true };
  if (code === 'slow_down') return { pending: true, slowDown: true };
  if (code === 'expired_token') {
    throw new AuthError('The device code expired before it was approved. Start the sign-in again.');
  }
  if (code === 'authorization_declined') {
    throw new AuthError('The authorization request was declined. Start the sign-in again and accept it.');
  }
  if (status !== 200 || typeof doc.access_token !== 'string') {
    throw new AuthError(describeFailure(payload, status));
  }
  return { pending: false, record: recordFrom(doc, { clientId, tenant, scope }) };
}

/** Build the persisted record from a token response, keeping the old refresh token if absent. */
function recordFrom(doc, { clientId, tenant, scope, previous }) {
  const refreshToken = typeof doc.refresh_token === 'string' && doc.refresh_token !== ''
    ? doc.refresh_token
    : previous?.refreshToken;
  if (!refreshToken) {
    throw new AuthError('The sign-in response carried no refresh token, so the login cannot be kept. Sign in again.');
  }
  return {
    version: RECORD_VERSION,
    clientId,
    tenant: tenant ?? '',
    scope: typeof doc.scope === 'string' && doc.scope !== '' ? doc.scope : (previous?.scope ?? ''),
    accessToken: doc.access_token,
    refreshToken,
    expiresAt: Date.now() + (Number(doc.expires_in) || 0) * 1000,
    account: previous?.account ?? '',
  };
}

/**
 * A usable access token for the stored grant: reuse it while comfortably fresh,
 * otherwise redeem the refresh token. Pass `force` after a server-side 401,
 * which is the only way to tell a revoked token from a transient failure.
 *
 * `rotate(newRecord)` persists the result; it is called inside the caller's
 * serialized record write so two concurrent refreshes cannot lose one token.
 */
export async function accessTokenFrom(record, { force = false, signal, rotate } = {}) {
  if (!record?.refreshToken) {
    throw new AuthError('Not signed in. Start the Microsoft sign-in to connect a mailbox.');
  }
  if (!force && record.accessToken && record.expiresAt - Date.now() > EXPIRY_MARGIN_MS) {
    return record.accessToken;
  }
  const { status, payload } = await postForm(tokenEndpoint(record.tenant), {
    grant_type: 'refresh_token',
    client_id: record.clientId,
    refresh_token: record.refreshToken,
    scope: record.scope || GRAPH_SCOPES.join(' '),
  }, signal);
  const doc = payload ?? {};
  if (status !== 200 || typeof doc.access_token !== 'string') {
    throw new AuthError(describeFailure(payload, status));
  }
  const next = recordFrom(doc, { clientId: record.clientId, tenant: record.tenant, scope: record.scope, previous: record });
  if (rotate) await rotate(next);
  return next.accessToken;
}

/** The signed-in identity, for status output. Never returns token material. */
export async function whoAmI(accessToken, signal) {
  let response;
  try {
    response = await fetch('https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName,displayName', {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new AuthError(`Could not reach Microsoft Graph: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (response.status === 401) throw new AuthError('Microsoft Graph rejected the access token.', { status: 401 });
  const doc = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = doc?.error?.message ? String(doc.error.message).slice(0, 240) : `HTTP ${response.status}`;
    throw new AuthError(detail);
  }
  return {
    mail: doc.mail ?? '',
    userPrincipalName: doc.userPrincipalName ?? '',
    displayName: doc.displayName ?? '',
  };
}
