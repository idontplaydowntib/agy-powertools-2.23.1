// Read-only bridge: shows AGY Control Center's quota and plan data for accounts that are not signed in.
// The Hub file also holds login tokens. Only the fields picked in hubQuotaFor leave this module,
// and nothing is written to either tool.
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const normalize = value => String(value || '').trim().toLowerCase();
const parseMs = value => {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

export function hubQuotaFor(record) {
  const groups = new Map();
  for (const window of Array.isArray(record?.quota_windows) ? record.quota_windows : []) {
    // The Hub's extra "shared" pool has no counterpart among the plugin's 5-hour and weekly buckets.
    if (window?.window !== '5h' && window?.window !== 'weekly') continue;
    if (typeof window.remainingFraction !== 'number' || !Number.isFinite(window.remainingFraction)) continue;
    const name = String(window.groupName || '');
    if (!name) continue;
    if (!groups.has(name)) groups.set(name, { displayName: name, buckets: [] });
    groups.get(name).buckets.push({
      bucketId: String(window.bucketId || ''),
      window: window.window,
      remainingFraction: Math.max(0, Math.min(1, window.remainingFraction)),
      resetTimeMs: parseMs(window.resetTime)
    });
  }
  const tierId = String(record?.tier_id || '');
  return {
    groups: [...groups.values()],
    tier: tierId ? { id: tierId, name: String(record.plan_name || tierId) } : null,
    syncedAtMs: parseMs(record?.last_synced)
  };
}

export function createHubQuotaOverlay({ file = join(homedir(), 'Documents', 'AGY Control Center', 'data', 'accounts.json') } = {}) {
  let stamp = '', byEmail = new Map();
  function refresh() {
    try {
      const stat = statSync(file);
      const next = `${stat.mtimeMs}:${stat.size}`;
      if (next === stamp) return;
      const records = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
      if (!Array.isArray(records)) return;
      byEmail = new Map(records.filter(r => r?.email).map(r => [normalize(r.email), hubQuotaFor(r)]));
      stamp = next;
    } catch (error) {
      // No Hub means no overlay. A half-written file keeps the last good copy. Errors are not
      // logged because JSON parse messages can quote file content.
      if (error?.code === 'ENOENT') { stamp = ''; byEmail = new Map(); }
    }
  }
  return function overlay(reply) {
    if (!Array.isArray(reply?.accounts) || !reply.accounts.length) return reply;
    refresh();
    return {
      ...reply,
      accounts: reply.accounts.map(account => {
        // The signed-in account keeps the live numbers from Antigravity itself.
        if (account.id === reply.activeId) return account;
        const hub = byEmail.get(normalize(account.email));
        if (!hub?.groups.length || (account.syncedAtMs || 0) > (hub.syncedAtMs || 0)) return account;
        // quotaSource tells the panel that syncedAtMs is the Hub's check time, not a use of the account.
        return { ...account, groups: hub.groups, syncedAtMs: hub.syncedAtMs, quotaSource: 'agy-hub', ...(hub.tier ? { tier: hub.tier } : {}) };
      })
    };
  };
}
