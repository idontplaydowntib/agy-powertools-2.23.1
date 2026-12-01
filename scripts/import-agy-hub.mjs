// One-time import of AGY Control Center accounts into the Powertools account list.
// Practice run by default; --apply writes. Prints counts only, never emails or tokens.
// It writes only per-account Powertools vault slots: never the active Antigravity login, never the Hub files.
import { copyFileSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteJson } from '../lib/atomic-fs.mjs';
import { createCredentialVault } from '../lib/credential-vault.mjs';

const normalize = value => String(value || '').trim().toLowerCase();

// Same payload AGY Control Center writes when it switches to an account.
export function credentialEnvelope(account) {
  const token = account.token;
  return JSON.stringify({
    token: {
      access_token: token.access_token,
      token_type: token.token_type || 'Bearer',
      refresh_token: token.refresh_token,
      expiry: token.expiry || '',
      expires_in: token.expires_in ?? 3599
    },
    auth_method: account.auth_method || 'consumer',
    id_token_email: account.email,
    ...(token.id_token ? { id_token: token.id_token } : {})
  });
}

export function planImport(hubAccounts, existingAccounts = []) {
  const have = new Set(existingAccounts.map(a => normalize(a.email)));
  const plan = { ready: [], alreadyThere: 0, duplicateInHub: 0, noEmail: 0, incompleteLogin: 0 };
  const seen = new Set();
  for (const account of hubAccounts) {
    const email = normalize(account?.email);
    if (!email.includes('@')) plan.noEmail++;
    else if (seen.has(email)) plan.duplicateInHub++;
    else if (have.has(email)) plan.alreadyThere++;
    else if (!account.token?.access_token || !account.token?.refresh_token) plan.incompleteLogin++;
    else plan.ready.push(account);
    if (email) seen.add(email);
  }
  return plan;
}

function readState(path) {
  if (!existsSync(path)) return { version: 2, activeId: '', pendingAlias: '', pendingSwitch: null, lastAutoSwitchAtMs: 0, accounts: [] };
  // An unreadable list must stop the import; replacing it would drop saved accounts.
  const state = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(state?.accounts)) throw new Error('Powertools account list has an unexpected format');
  return state;
}

export function runImport({ hubFile, dataDir, vault, apply = false }) {
  const hub = JSON.parse(readFileSync(hubFile, 'utf8').replace(/^﻿/, ''));
  if (!Array.isArray(hub)) throw new Error('Hub account file has an unexpected format');
  const listPath = join(dataDir, 'accounts.json');
  const state = readState(listPath);
  const plan = planImport(hub, state.accounts);
  const summary = {
    mode: apply ? 'import' : 'practice run (nothing written)',
    inHub: hub.length, ready: plan.ready.length, alreadyInPowertools: plan.alreadyThere,
    duplicateInHub: plan.duplicateInHub, missingEmail: plan.noEmail, incompleteLogin: plan.incompleteLogin,
    // Windows rejects generic credentials above 2560 bytes.
    overWindowsSizeLimit: plan.ready.filter(a => Buffer.byteLength(credentialEnvelope(a), 'utf8') > 2560).length,
    imported: 0, failed: 0, backup: false
  };
  if (!apply || !plan.ready.length) return summary;
  if (existsSync(listPath)) { copyFileSync(listPath, `${listPath}.bak-before-hub-import`); summary.backup = true; }
  const signedIn = vault.inspectActive?.() || {};
  const activeEmail = normalize(signedIn.email);
  for (const account of plan.ready) {
    const id = `acct-${randomUUID().slice(0, 8)}`;
    const email = String(account.email).trim();
    const written = vault.writeTargetEnvelope(vault.targetFor(id), credentialEnvelope(account), { expectedEmail: email });
    const saved = written?.ok ? vault.inspectSaved(id) : null;
    if (!saved?.exists || normalize(saved.email) !== normalize(email)) {
      if (written?.ok) vault.removeSaved(id);
      summary.failed++;
      continue;
    }
    state.accounts.push({
      id, email, name: String(account.name || ''), alias: '', avatarUrl: '', tier: { id: '', name: '' }, groups: [],
      disabled: false, hasCredential: true, credHash: saved.hash || '', refreshHash: saved.refreshHash || ''
    });
    // Record which one is signed in now, without switching anything.
    // Antigravity's own saved login may carry no email, so the sign-in key fingerprint also identifies it.
    const isSignedIn = (activeEmail && activeEmail === normalize(email)) ||
      Boolean(signedIn.refreshHash && signedIn.refreshHash === saved.refreshHash);
    if (!state.activeId && isSignedIn) state.activeId = id;
    // Saved after each account so an interruption leaves no untracked vault slot behind.
    atomicWriteJson(listPath, state, { mode: 0o600 });
    summary.imported++;
  }
  return summary;
}

if (process.argv[1] && realpathSync(process.argv[1]).toLowerCase() === realpathSync(fileURLToPath(import.meta.url)).toLowerCase()) {
  const option = (name, fallback) => {
    const index = process.argv.indexOf(name);
    return index > 0 ? process.argv[index + 1] : fallback;
  };
  try {
    console.log(JSON.stringify(runImport({
      hubFile: option('--hub', join(homedir(), 'Documents', 'AGY Control Center', 'data', 'accounts.json')),
      dataDir: join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-powertools'),
      vault: createCredentialVault({}),
      apply: process.argv.includes('--apply')
    }), null, 2));
  } catch (error) {
    // Parse errors can quote file content, which may contain tokens.
    console.error('Import failed: ' + (error instanceof SyntaxError ? 'a JSON file could not be read' : error.code || error.message));
    process.exitCode = 1;
  }
}
