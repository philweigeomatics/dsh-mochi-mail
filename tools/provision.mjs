#!/usr/bin/env node
/**
 * Provision a fresh one-time token list for the Mochi email gateway.
 *
 *   node tools/provision.mjs --days 10 --count 100
 *
 * Writes:
 *   ~/.dsh/data/mochi-mail/tokens.json       public keys + expiry (desktop store)
 *   ~/.dsh/data/mochi-mail/result-signing-key.json  desktop result key pair
 *   ~/Mochi Handoff/beanie-keys.json         private keys for Beanie (never email)
 *   ~/Mochi Handoff/BEANIE-SPEC.md
 *   ~/Mochi Handoff/beanie-signer.mjs
 *
 * The Settings page never writes private keys to disk; this command does. Move
 * beanie-keys.json to your agent and delete it here, because any task Mochi
 * runs could read it.
 *
 * Run this only while the desktop is at the desk: issuing a list immediately
 * invalidates the previous list.
 */
import { copyFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createTokenList, writeTokenStore, ensureResultSigningKey, removeLegacyKeyFile, readTokenStore,
} from '../lib/tokens.js';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const days = Number(arg('days', '7'));
const count = Number(arg('count', '100'));
const dataDir = arg('data-dir', join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'data', 'mochi-mail'));
const handoffDir = arg('handoff', join(homedir(), 'Mochi Handoff'));
const here = dirname(fileURLToPath(import.meta.url));

const existingBefore = existsSync(join(dataDir, 'tokens.json'));
const { store, privateTokens } = createTokenList({ days, count });
writeTokenStore(dataDir, store);
const resultKey = ensureResultSigningKey(dataDir);
removeLegacyKeyFile(dataDir);

mkdirSync(handoffDir, { recursive: true });
const bundle = {
  version: 1,
  algorithm: 'Ed25519',
  listId: store.listId,
  validFrom: store.activatedAt,
  validUntil: store.expiresAt,
  tokens: privateTokens,
  desktopResultPublicKey: resultKey.publicKey,
};
const bundlePath = join(handoffDir, 'beanie-keys.json');
writeFileSync(bundlePath, JSON.stringify(bundle, null, 2), { encoding: 'utf8', mode: 0o600 });
copyFileSync(join(here, '..', 'docs', 'BEANIE-SPEC.md'), join(handoffDir, 'BEANIE-SPEC.md'));
copyFileSync(join(here, 'beanie-signer.mjs'), join(handoffDir, 'beanie-signer.mjs'));

console.log(JSON.stringify({
  ok: true,
  listId: store.listId,
  activatedAt: store.activatedAt,
  expiresAt: store.expiresAt,
  days: store.days,
  count: store.count,
  tokensFile: join(dataDir, 'tokens.json'),
  beanieKeysPath: bundlePath,
  handoffDir,
  warning: 'beanie-keys.json is private. Move it to your agent, then delete it from this computer.',
  existingBefore,
}, null, 2));
