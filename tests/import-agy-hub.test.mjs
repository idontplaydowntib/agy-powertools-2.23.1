import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runImport } from '../scripts/import-agy-hub.mjs';
import { extractCredentialMeta } from '../lib/credential-vault.mjs';

const fake = (email, refresh = 'fake-refresh-' + email) =>
  ({ email, name: 'n', auth_method: 'consumer', token: { access_token: 'fake-access', refresh_token: refresh } });

function fakeVault(failEmail = '') {
  const slots = new Map();
  return {
    slots,
    targetFor: id => id,
    inspectActive: () => ({ exists: true, email: 'b@example.test' }),
    writeTargetEnvelope(id, text, { expectedEmail }) {
      if (expectedEmail === failEmail) return { ok: false };
      slots.set(id, text);
      return { ok: true };
    },
    inspectSaved: id => ({ exists: slots.has(id), hash: 'H', ...extractCredentialMeta(slots.get(id)) }),
    removeSaved: id => slots.delete(id)
  };
}

test('practice run writes nothing and the import keeps tokens out of the list and output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-import-'));
  try {
    const hubFile = join(dir, 'hub.json');
    const hubText = JSON.stringify([fake('a@example.test'), fake('A@example.test'), fake('b@example.test'),
      fake('c@example.test', ''), fake('d@example.test'), { token: {} }]);
    writeFileSync(hubFile, hubText);
    const vault = fakeVault('d@example.test');
    const dry = runImport({ hubFile, dataDir: dir, vault });
    assert.equal(dry.ready, 3);
    assert.equal(dry.duplicateInHub, 1);
    assert.equal(dry.incompleteLogin, 1);
    assert.equal(dry.missingEmail, 1);
    assert.equal(vault.slots.size, 0);
    assert.ok(!existsSync(join(dir, 'accounts.json')));

    const done = runImport({ hubFile, dataDir: dir, vault, apply: true });
    assert.equal(done.imported, 2);
    assert.equal(done.failed, 1);
    const list = readFileSync(join(dir, 'accounts.json'), 'utf8');
    assert.doesNotMatch(list + JSON.stringify(done), /fake-access|fake-refresh/);
    const state = JSON.parse(list);
    assert.equal(state.accounts.find(a => a.id === state.activeId).email, 'b@example.test');
    assert.equal(readFileSync(hubFile, 'utf8'), hubText, 'hub file untouched');

    const again = runImport({ hubFile, dataDir: dir, vault, apply: true });
    assert.equal(again.imported, 0);
    assert.equal(again.alreadyInPowertools, 2);
    assert.equal(vault.slots.size, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
