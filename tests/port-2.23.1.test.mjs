import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir, constants } from 'node:os';
import { join } from 'node:path';
import { checkForUpdates, fetchLocalizedReleaseNotes, projectInfo } from '../lib/updates.mjs';
import { startUpdate } from '../lib/update-manager.mjs';
import { createPriorityController } from '../lib/process-priority.mjs';
import { windowsPerfArgs } from '../scripts/launch-windows.mjs';
import { createRendererPerf, perfFlags, perfSelectors, perfStyleText } from '../lib/native-perf.mjs';
import { DEFAULT_SETTINGS, normalizeSettings } from '../lib/settings.mjs';

const noNetwork = async url => { throw new Error('unexpected network request: ' + url); };

test('the 2.23.1 port never checks, localizes or installs upstream releases', async () => {
  assert.equal(projectInfo().updatesDisabled, true);
  const project = { ...projectInfo() };
  const result = await checkForUpdates({ currentVersion: '2.19.4', project, fetcher: noNetwork, channel: 'beta' });
  assert.equal(result.status, 'disabled');
  assert.equal(await fetchLocalizedReleaseNotes({ version: '9.9.9', language: 'fr', project, fetcher: noNetwork }), null);
  const home = mkdtempSync(join(tmpdir(), 'agy-port-update-'));
  try {
    await assert.rejects(startUpdate({ currentVersion: '2.19.4', expectedVersion: '9.9.9', home, project, fetcher: noNetwork, launch: () => assert.fail('worker launched') }),
      error => error.code === 'UPDATES_DISABLED');
  } finally { rmSync(home, { recursive: true, force: true }); }
  const upstream = await checkForUpdates({ currentVersion: '2.19.4', project: { githubUrl: '' }, fetcher: noNetwork });
  assert.equal(upstream.status, 'unconfigured');
});

test('process priority lowers NORMAL and ABOVE_NORMAL Chromium processes and restores their original class', async () => {
  const BELOW = constants.priority.PRIORITY_BELOW_NORMAL, NORMAL = constants.priority.PRIORITY_NORMAL, HIGH = constants.priority.PRIORITY_HIGH;
  const table = new Map([[100, NORMAL], [101, NORMAL], [102, HIGH]]);
  let clock = 0, lists = 0;
  const controller = createPriorityController({
    listPids: async () => { lists++; return [100, 101, 102, 103]; },
    getPriority: pid => { if (!table.has(pid)) throw new Error('ESRCH'); return table.get(pid); },
    setPriority: (pid, value) => { if (!table.has(pid)) throw new Error('ESRCH'); table.set(pid, value); },
    now: () => clock
  });
  await controller.tick(true, 9222);
  assert.deepEqual(controller.lowered.sort(), [100, 101]);
  assert.equal(table.get(102), HIGH);
  await controller.tick(true, 9222);
  assert.equal(lists, 1, 'refresh is rate limited');
  clock += 61_000;
  table.set(101, NORMAL);
  table.delete(100);
  await controller.tick(true, 9222);
  assert.equal(lists, 2);
  assert.deepEqual(controller.lowered.sort(), [101]);
  table.set(101, HIGH);
  await controller.tick(false, 9222);
  assert.equal(table.get(101), HIGH, 'a priority changed by the user afterwards is kept');
  assert.deepEqual(controller.lowered, []);
  table.set(105, constants.priority.PRIORITY_ABOVE_NORMAL);
  const other = createPriorityController({ listPids: async () => [105], getPriority: pid => table.get(pid), setPriority: (pid, v) => table.set(pid, v), now: () => 0 });
  await other.tick(true, 1);
  assert.equal(table.get(105), BELOW);
  other.restore();
  assert.equal(table.get(105), constants.priority.PRIORITY_ABOVE_NORMAL, "GPU process returns to the class Chromium gave it");
});

test('occlusion switches are opt-in and only added by the Windows launcher setting', () => {
  assert.deepEqual(windowsPerfArgs({}), []);
  assert.deepEqual(windowsPerfArgs({ perfKeepRenderingCovered: true, enabled: false }), []);
  assert.deepEqual(windowsPerfArgs({ perfKeepRenderingCovered: true }), ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding']);
});

test('performance settings default off and accept only booleans', () => {
  const keys = ['perfOffscreenTurns', 'perfCalmIndicators', 'perfPauseWhenUnfocused', 'perfLowPriority', 'perfKeepRenderingCovered'];
  for (const key of keys) assert.equal(DEFAULT_SETTINGS[key], false, key);
  const normalized = normalizeSettings({ perfOffscreenTurns: true, perfLowPriority: 'yes' });
  assert.equal(normalized.perfOffscreenTurns, true);
  assert.equal(normalized.perfLowPriority, false);
});

function fakeDom({ focused = true } = {}) {
  const attrs = new Set();
  const makeEl = () => {
    const own = new Map();
    return {
      isConnected: true,
      setAttribute(k, v) { own.set(k, String(v)); }, removeAttribute(k) { own.delete(k); },
      hasAttribute(k) { return own.has(k); }, toggleAttribute(k, on) { if (on) own.set(k, ''); else own.delete(k); return on; },
      get attrs() { return own; }
    };
  };
  const turns = [makeEl(), makeEl()];
  const scroller = { ...makeEl(), querySelectorAll: sel => (sel.includes(':not([data-agy-perf-turn])') ? turns.filter(t => !t.hasAttribute('data-agy-perf-turn')) : turns) };
  const head = { children: [], append(el) { el.isConnected = true; this.children.push(el); } };
  const root = { toggleAttribute(k, on) { if (on) attrs.add(k); else attrs.delete(k); }, removeAttribute(k) { attrs.delete(k); } };
  const listeners = {};
  const observed = [];
  class IO { constructor(cb, opts) { this.cb = cb; this.opts = opts; IO.last = this; } observe(el) { observed.push(el); } disconnect() { this.disconnected = true; } }
  const doc = {
    documentElement: root, head, hasFocus: () => focused,
    createElement: () => ({ isConnected: false, remove() { this.isConnected = false; head.children.splice(head.children.indexOf(this), 1); } }),
    getElementById: () => null,
    querySelectorAll: sel => (sel === perfSelectors().scroller ? [scroller] : sel.includes('data-agy-perf') ? turns.filter(t => t.hasAttribute('data-agy-perf-turn') || t.hasAttribute('data-agy-perf-far')) : [])
  };
  const win = { IntersectionObserver: IO, addEventListener: (k, fn) => { listeners[k] = fn; }, removeEventListener: k => { delete listeners[k]; } };
  return { doc, win, attrs, turns, head, IO, observed, listeners, setFocus: v => { focused = v; } };
}

test('performance tuning is automatic, keeps animations, follows pane count and reverts cleanly', () => {
  assert.deepEqual(perfFlags({ enabled: false }), { offscreenTurns: false, calmIndicators: false, pauseWhenUnfocused: false });
  // Old toggle values must not stop animations any more.
  assert.deepEqual(perfFlags({ perfCalmIndicators: true, perfPauseWhenUnfocused: true }), { offscreenTurns: true, calmIndicators: false, pauseWhenUnfocused: false });
  assert.doesNotMatch(perfStyleText(), /will-change|transform|zoom|scale\(/, 'no tweak may rescale or re-rasterize text');

  const dom = fakeDom({ focused: false });
  const query = dom.doc.querySelectorAll.bind(dom.doc);
  let panes = 1;
  dom.doc.querySelectorAll = selector => {
    const found = [...query(selector)];
    return selector === '[data-testid="conversation-view"]' ? Array.from({ length: panes }, () => found[0]) : found;
  };
  const perf = createRendererPerf({ doc: dom.doc, win: dom.win });
  perf.sync({ enabled: true });
  assert.equal(dom.IO.last.opts.rootMargin, perfSelectors().farMargin);
  assert.ok(!dom.attrs.has('data-agy-perf-calm'));
  assert.ok(!dom.attrs.has('data-agy-perf-unfocused'));
  assert.equal(perf.unfocusedThrottle, false);
  dom.IO.last.cb([{ target: dom.turns[0], isIntersecting: false }]);
  assert.ok(dom.turns[0].hasAttribute('data-agy-perf-far'));
  panes = 3;
  perf.scan();
  assert.equal(dom.IO.last.opts.rootMargin, '700px 0px');
  perf.sync({ enabled: false });
  assert.ok(!dom.turns[0].hasAttribute('data-agy-perf-far'));
  perf.dispose();
  assert.equal(dom.attrs.size, 0);
  assert.equal(dom.head.children.length, 0);
});

test('host skips re-injection on a deterministic compatibility error and backs off unhealthy restores', () => {
  const host = readFileSync(new URL('../lib/native-host.mjs', import.meta.url), 'utf8');
  assert.match(host, /!\(globalThis\.__agyCompatibilityError && !globalThis\.__agyPowertools && globalThis\.__agyBundleHash===/);
  assert.match(host, /unhealthyOnly:Boolean\(/);
  assert.match(host, /client\.restoreBackoffUntil = now \+ Math\.min\(300000, 4000 \* 2 \*\* Math\.min\(7, client\.restoreFailures - 1\)\)/);
  assert.match(host, /readFileSync\(join\(dir, 'native-perf\.mjs'\), 'utf8'\)/);
});
