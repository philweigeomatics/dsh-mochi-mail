/**
 * The dedicated Mochi mailbox: a separate Microsoft Graph grant under its own
 * credential record. No other mailbox on this computer is touched.
 */
import {
  AuthError, GRAPH_SCOPES, MOCHI_CLIENT_ID, accessTokenFrom, pollDeviceLogin, startDeviceLogin, whoAmI,
} from './auth.js';
import {
  GraphError, getAttachmentBytes, listAttachments, listMessages, markMessageRead,
  readMessage, sendMail, isNonDeliveryReport,
} from './graph.js';

export class Mailbox {
  constructor({ credentials, pluginName = 'mochi-mail', readConfig, logger = console }) {
    this.credentials = credentials;
    this.pluginName = pluginName;
    this.readConfig = readConfig;
    this.logger = logger;
    this.refreshing = null;
  }

  recordKey(id) {
    return `${this.pluginName}/${id}`;
  }

  config() {
    const raw = this.readConfig() ?? {};
    return {
      // Blank means Mochi's own app.
      clientId: String(raw.clientId ?? '').trim() || MOCHI_CLIENT_ID,
      tenant: String(raw.tenant ?? '').trim(),
    };
  }

  async readGrant() {
    const record = await this.credentials.readRecord(this.recordKey('mailbox'));
    if (!record || record.kind !== 'grant') return undefined;
    const payload = record.payload;
    if (payload === null || typeof payload !== 'object' || payload.version !== 1) return undefined;
    return payload;
  }

  async writeGrant(next) {
    await this.credentials.modifyRecord(this.recordKey('mailbox'), async () => (
      next === undefined ? undefined : { kind: 'grant', payload: next }
    ));
  }

  async signOut() {
    await this.credentials.deleteRecord(this.recordKey('mailbox'));
  }

  /** A usable access token; refresh only when needed, serialized per process. */
  async accessToken({ force = false, signal } = {}) {
    if (this.refreshing) return this.refreshing;
    const task = (async () => {
      const grant = await this.readGrant();
      if (!grant) {
        throw new AuthError('Mochi mailbox is not signed in yet. Start the Microsoft sign-in to connect it.');
      }
      try {
        return await accessTokenFrom(grant, {
          force,
          signal,
          rotate: next => this.writeGrant({ ...next, account: grant.account }),
        });
      } catch (error) {
        if (error instanceof AuthError && /sign in again|expired|no longer valid|declined|revoked/i.test(error.message)) {
          try { await this.signOut(); } catch { /* the original message is what matters */ }
        }
        throw error;
      }
    })();
    this.refreshing = task;
    try {
      return await task;
    } finally {
      this.refreshing = null;
    }
  }

  async withToken(operation, { signal } = {}) {
    const token = await this.accessToken({ signal });
    const retryToken = () => this.accessToken({ force: true, signal });
    return operation(token, retryToken);
  }

  async startSignIn() {
    const { clientId, tenant } = this.config();
    const flow = await startDeviceLogin({ clientId, tenant, scope: GRAPH_SCOPES });
    return { ...flow, clientId, tenant, scope: GRAPH_SCOPES };
  }

  async pollSignIn(flow) {
    return pollDeviceLogin({
      clientId: flow.clientId || this.config().clientId,
      tenant: flow.tenant ?? this.config().tenant,
      deviceCode: flow.deviceCode,
      scope: flow.scope ?? GRAPH_SCOPES,
    });
  }

  async identify(record) {
    return whoAmI(record.accessToken);
  }

  async acceptSignIn(record, account) {
    // A refresh of the sign-in being replaced must not land on top of the new one.
    try { await this.refreshing; } catch { /* the old sign-in no longer matters */ }
    await this.writeGrant({ ...record, account: account || '' });
  }

  async status({ probe = false } = {}) {
    const grant = await this.readGrant();
    const base = {
      plugin: this.pluginName,
      clientId: this.config().clientId,
      // The app this sign-in was made with. It keeps refreshing through that app
      // even after a different ID is saved, until the mailbox is connected again.
      grantClientId: grant?.clientId || '',
      viewer: 'Microsoft Graph over HTTPS (no desktop Outlook, no SMTP)',
      signedIn: grant !== undefined,
      account: grant?.account || '',
      scopes: grant?.scope || '',
      connected: false,
    };
    if (!grant) return base;
    if (!probe) return { ...base, connected: true };
    try {
      const token = await this.accessToken();
      try {
        const me = await whoAmI(token);
        return { ...base, connected: true, account: me.mail || me.userPrincipalName || base.account, displayName: me.displayName };
      } catch {
        const messages = await this.listInbox({ limit: 1 });
        return { ...base, connected: true, mailboxReachable: true, identityUnavailable: true, latest: messages[0]?.received ?? '' };
      }
    } catch (error) {
      return { ...base, connected: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async listInbox({ limit = 40, signal } = {}) {
    return this.withToken((token, retryToken) => listMessages({
      folder: 'inbox', limit, token, retryToken, signal,
    }), { signal });
  }

  async read(id, { signal } = {}) {
    return this.withToken((token, retryToken) => readMessage({ id, token, retryToken, signal }), { signal });
  }

  async isNonDeliveryReport(id, { signal } = {}) {
    return this.withToken((token,retryToken)=>isNonDeliveryReport({id,token,retryToken,signal}),{signal});
  }

  async attachments(messageId, { signal } = {}) {
    return this.withToken((token, retryToken) => listAttachments({ messageId, token, retryToken, signal }), { signal });
  }

  async attachmentBytes(messageId, attachmentId, { signal } = {}) {
    return this.withToken((token, retryToken) => getAttachmentBytes({ messageId, attachmentId, token, retryToken, signal }), { signal });
  }

  async markRead(id, { signal } = {}) {
    return this.withToken((token, retryToken) => markMessageRead({ id, isRead: true, token, retryToken, signal }), { signal });
  }

  async send(args, { signal } = {}) {
    return this.withToken((token, retryToken) => sendMail({ ...args, token, retryToken, signal }), { signal });
  }
}

export { AuthError, GraphError };
