import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../lib/native-sidebar-monitor.js', import.meta.url), 'utf8');

test('sidebar monitor selects 2.23.1 conversation rows and their spinner', () => {
  assert.match(source, /const SIDEBAR_ROW = '\.agy-sidebar-row,\[data-testid="conversation-row-sidebar"\]';/);
  assert.doesNotMatch(source, /(closest|matches|querySelectorAll)\??\.?\('\.agy-sidebar-row'\)/);
  assert.match(source, /\[data-testid="conversation-row-sidebar"\]\[data-agy-sb-running="true"\] \[data-agy-sb-native-spinner="true"\]/);
  const marker = new RegExp(source.match(/\/(\(\?:dot\[-_ \][^\n]*?)\/i\.test\(marker\)/)[1], 'i');
  assert.ok(marker.test('status-loading-spinner animate-spin'));
  assert.ok(!marker.test('status-unread-dot'));
});
