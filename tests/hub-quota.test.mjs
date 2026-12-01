import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHubQuotaOverlay } from '../lib/hub-quota.mjs';

test('Hub quota fills inactive accounts only and never carries tokens', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-hubq-'));
  try {
    const file = join(dir, 'accounts.json');
    const window = (bucketId, kind, remainingFraction) =>
      ({ bucketId, window: kind, groupName: 'Gemini Models', remainingFraction, resetTime: '2026-12-02T00:00:00Z' });
    const record = email => ({ email, tier_id: 'fake-tier', plan_name: 'Pro', last_synced: '2026-12-01T05:00:00Z',
      token: { access_token: 'fake-access', refresh_token: 'fake-refresh' },
      quota_windows: [window('gemini-5h', '5h', 0.25), window('gemini-weekly', 'weekly', 2), window('extra', 'shared', 1)] });
    const text = JSON.stringify([record('A@example.test'), record('b@example.test')]);
    writeFileSync(file, text);
    const overlay = createHubQuotaOverlay({ file });
    const reply = { activeId: 'b', accounts: [{ id: 'a', email: 'a@example.test', groups: [] }, { id: 'b', email: 'b@example.test', groups: [] }] };
    const result = overlay(reply);
    assert.deepEqual(result.accounts[0].groups[0].buckets.map(b => [b.bucketId, b.remainingFraction]), [['gemini-5h', 0.25], ['gemini-weekly', 1]]);
    assert.equal(result.accounts[0].tier.name, 'Pro');
    assert.equal(result.accounts[0].quotaSource, 'agy-hub');
    assert.match(readFileSync(new URL('../lib/native-panels.js', import.meta.url), 'utf8'), /acct\.quotaSource==='agy-hub'\?null:acct\.syncedAtMs/, 'check time is not shown as last used');
    assert.equal(result.accounts[1], reply.accounts[1], 'signed-in account untouched');
    assert.deepEqual(reply.accounts[0].groups, [], 'stored reply is not mutated');
    assert.doesNotMatch(JSON.stringify(result), /fake-access|fake-refresh/);
    assert.equal(readFileSync(file, 'utf8'), text);
    writeFileSync(file, '[{"broken');
    assert.equal(overlay(reply).accounts[0].groups.length, 1, 'half-written file keeps last good data');
    rmSync(file);
    assert.deepEqual(overlay(reply).accounts[0].groups, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every local account reply gets Hub data, so removing an account cannot blank the others', () => {
  const host = readFileSync(new URL('../lib/native-host.mjs', import.meta.url), 'utf8');
  assert.match(host, /startsWith\('accounts\.'\) && !client\.sshHost && client\.sshKind !== 'ssh'\) reply = withHubQuota\(reply\);/);
  assert.equal(host.match(/withHubQuota\(/g).length, 1, 'one shared place, not per method');
});
