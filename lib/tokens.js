/**
 * One-time Ed25519 signing keys.
 *
 * The desktop stores only public keys. The personal agent keeps the matching private keys.
 * That means a task session with shell access can read the desktop store and
 * still cannot forge a task — and DSH does not have to give up its own tools.
 */
import {
  existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { generateSigningKeyPair } from './signing.js';

export const TOKEN_STORE_VERSION = 1;
export const TOKEN_ALGORITHM = 'Ed25519';
export const DEFAULT_TOKEN_COUNT = 100;
export const DEFAULT_TOKEN_DAYS = 7;
const DAY_MS = 86_400_000;

export function tokenStoreFile(dataDir) { return join(dataDir, 'tokens.json'); }
export function resultKeyFile(dataDir) { return join(dataDir, 'result-signing-key.json'); }

function atomicWriteJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(temp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(temp, path);
}

/** Read the active token store, or undefined when no list has been issued. */
export function readTokenStore(dataDir) {
  const file = tokenStoreFile(dataDir);
  if (!existsSync(file)) return undefined;
  try {
    const store = JSON.parse(readFileSync(file, 'utf8'));
    if (!store || store.version !== TOKEN_STORE_VERSION || !Array.isArray(store.tokens)) return undefined;
    if (store.algorithm !== TOKEN_ALGORITHM) return undefined;
    return store;
  } catch {
    return undefined;
  }
}

export function writeTokenStore(dataDir, store) {
  atomicWriteJson(tokenStoreFile(dataDir), store);
  return store;
}

export function revokeTokenStore(dataDir) {
  const store = readTokenStore(dataDir);
  if (!store) return false;
  store.tokens = [];
  store.revokedAt = new Date().toISOString();
  writeTokenStore(dataDir, store);
  return true;
}

export function isTokenStoreExpired(store, now = Date.now()) {
  return Boolean(store) && (Number.isNaN(Date.parse(store.expiresAt)) || now >= Date.parse(store.expiresAt));
}

/**
 * Create a fresh list. Returns the desktop store (public keys only) and the
 * private bundle that must be handed to the personal agent, never emailed.
 */
export function createTokenList({ days = DEFAULT_TOKEN_DAYS, count = DEFAULT_TOKEN_COUNT, now = Date.now() } = {}) {
  const daysNumber = Number(days);
  const countNumber = Math.floor(Number(count));
  if (!Number.isFinite(daysNumber) || daysNumber <= 0 || daysNumber > 365) {
    throw new Error('days must be a positive number no greater than 365.');
  }
  if (!Number.isFinite(countNumber) || countNumber < 1 || countNumber > 500) {
    throw new Error('count must be between 1 and 500.');
  }
  const tokens = [];
  const privateTokens = [];
  for (let i = 1; i <= countNumber; i++) {
    const id = String(i).padStart(3, '0');
    const pair = generateSigningKeyPair();
    tokens.push({ id, publicKey: pair.publicKey, usedAt: null });
    privateTokens.push({ id, privateKey: pair.privateKey });
  }
  const activatedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + daysNumber * DAY_MS).toISOString();
  const store = {
    version: TOKEN_STORE_VERSION,
    algorithm: TOKEN_ALGORITHM,
    listId: randomUUID(),
    activatedAt,
    expiresAt,
    days: daysNumber,
    count: countNumber,
    tokens,
  };
  return { store, privateTokens };
}

/**
 * The long-lived key DSH uses to sign result emails. The personal agent gets only the
 * public half. Stored beside the token store.
 */
export function ensureResultSigningKey(dataDir) {
  const file = resultKeyFile(dataDir);
  if (existsSync(file)) {
    try {
      const key = JSON.parse(readFileSync(file, 'utf8'));
      if (key?.privateKey && key?.publicKey) return key;
    } catch { /* recreate below */ }
  }
  const pair = generateSigningKeyPair();
  const key = { version: 1, algorithm: TOKEN_ALGORITHM, ...pair, createdAt: new Date().toISOString() };
  atomicWriteJson(file, key);
  return key;
}

export function readResultSigningKey(dataDir) {
  try {
    const key = JSON.parse(readFileSync(resultKeyFile(dataDir), 'utf8'));
    return key?.privateKey && key?.publicKey ? key : undefined;
  } catch {
    return undefined;
  }
}

/** Remove the old static-key file from the first prototype. */
export function removeLegacyKeyFile(dataDir) {
  try { unlinkSync(join(dataDir, 'bootstrap-key.txt')); } catch { /* already gone */ }
}

export function tokenStoreSummary(store, now = Date.now()) {
  if (!store) return null;
  const used = store.tokens.filter(token => token.usedAt).length;
  return {
    listId: store.listId,
    algorithm: store.algorithm,
    activatedAt: store.activatedAt,
    expiresAt: store.expiresAt,
    expired: isTokenStoreExpired(store, now),
    total: store.tokens.length,
    remaining: store.tokens.length - used,
    used,
    revokedAt: store.revokedAt ?? null,
  };
}
