/** Durable, process-independent bookkeeping for the Mochi mailbox gateway. */
import {
  existsSync, mkdirSync, readFileSync, renameSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

export const STATE_VERSION = 1;

export function emptyState(now = Date.now()) {
  return {
    version: STATE_VERSION,
    createdAt: new Date(now).toISOString(),
    seen: {},
    tasks: [],
    addedAllow: [],
    removedAllow: [],
    acceptedAt: [],
    stats: {
      polls: 0,
      lastPollAt: null,
      lastInboxAt: null,
      lastError: null,
      rejected: {},
    },
    login: null,
  };
}

/**
 * State lives in ~/.dsh/data/mochi-mail/state.json. It is deliberately plain
 * JSON: it can be inspected when something goes wrong, and the polling loop
 * must survive a Host restart without re-running accepted emails.
 */
export class GatewayStore {
  constructor({ dataDir, logger = console }) {
    this.dataDir = dataDir;
    this.file = join(dataDir, 'state.json');
    this.logger = logger;
    this.state = this.load();
  }

  load() {
    const fallback = emptyState();
    if (!existsSync(this.file)) return fallback;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || parsed.version !== STATE_VERSION) {
        throw new Error('Unrecognised state version');
      }
      return {
        ...fallback,
        ...parsed,
        seen: parsed.seen && typeof parsed.seen === 'object' ? parsed.seen : {},
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
        addedAllow: Array.isArray(parsed.addedAllow) ? parsed.addedAllow : [],
        removedAllow: Array.isArray(parsed.removedAllow) ? parsed.removedAllow : [],
        acceptedAt: Array.isArray(parsed.acceptedAt) ? parsed.acceptedAt : [],
        stats: { ...fallback.stats, ...(parsed.stats ?? {}) },
        login: parsed.login ?? null,
      };
    } catch (error) {
      this.logger.warn?.(`mochi-mail: could not read ${this.file}: ${error.message}`);
      try {
        const backup = `${this.file}.corrupt-${Date.now()}`;
        renameSync(this.file, backup);
        this.logger.warn?.(`mochi-mail: moved the unreadable state to ${backup}`);
      } catch { /* starting empty is still better than refusing to load */ }
      return fallback;
    }
  }

  save() {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = `${this.file}.tmp`;
      writeFileSync(temp, JSON.stringify(this.state, null, 2), 'utf8');
      renameSync(temp, this.file);
    } catch (error) {
      this.logger.warn?.(`mochi-mail: could not write ${this.file}: ${error.message}`);
    }
  }

  /** Record an inspected message without keeping its subject or body. */
  markSeen(messageId, outcome, extra = {}) {
    this.state.seen[messageId] = { outcome, ...extra, at: new Date().toISOString() };
    const entries = Object.entries(this.state.seen);
    if (entries.length > 1200) {
      entries.sort((a, b) => String(a[1]?.at ?? '').localeCompare(String(b[1]?.at ?? '')));
      for (const [id] of entries.slice(0, entries.length - 1200)) delete this.state.seen[id];
    }
  }

  get tasks() { return this.state.tasks; }

  findTaskByMessage(messageId) {
    return this.state.tasks.find(task => task.messageId === messageId);
  }

  findTaskBySession(sessionId) {
    return this.state.tasks.find(task => task.sessionId === sessionId);
  }

  findTask(id) {
    return this.state.tasks.find(task => task.id === id);
  }

  addTask(task) {
    this.state.tasks.push(task);
  }
}
