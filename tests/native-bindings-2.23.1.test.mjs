import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

// Fixtures are captured from a real Antigravity 2.23.1 renderer and live outside the repository:
//   globals-2.23.1.json         name, wrapper kind, displayName and Function.prototype.toString of every global
//   schema-holders-2.23.1.json  key lists of the protobuf schema namespaces
//   static/main.js              UI bundle extracted from resources/bin/language_server.exe
const fixtureDir = process.env.AGY_FIXTURE_DIR || fileURLToPath(new URL('../../ag-2.23.1-renderer/', import.meta.url));
const globalsFile = join(fixtureDir, 'globals-2.23.1.json');
const holdersFile = join(fixtureDir, 'schema-holders-2.23.1.json');
const MAIN_JS_SHA256 = 'ad12ecf66061edab6a3835d1360e1bad50787bc7b2f2c9d86568281360864696';
const skip = !existsSync(globalsFile) || !existsSync(holdersFile) ? 'Antigravity 2.23.1 renderer fixture not present' : false;

function loadContext() {
  const globals = JSON.parse(readFileSync(globalsFile, 'utf8'));
  const holders = JSON.parse(readFileSync(holdersFile, 'utf8'));
  const created = [];
  const React = {
    createElement: (type, props, ...children) => { const el = { type, props: props || {}, children }; created.push(el); return el; },
    useCallback: fn => fn
  };
  const ctx = vm.createContext({ React, createFileRoute: () => options => options });
  vm.runInContext(`(()=>{const sources=new WeakMap();const original=Function.prototype.toString;
    Function.prototype.toString=function(){return sources.has(this)?sources.get(this):original.call(this);};
    globalThis.__define=(name,source,wrap,displayName)=>{const fn=function(){};sources.set(fn,source);let value=fn;
      for(const kind of [...wrap].reverse())value=kind==='forwardRef'?{$$typeof:Symbol.for('react.forward_ref'),render:value}:{$$typeof:Symbol.for('react.memo'),type:value};
      if(displayName)value.displayName=displayName;globalThis[name]=value;};})()`, ctx);
  const builtins = new Set(vm.runInContext('Object.getOwnPropertyNames(globalThis)', ctx));
  for (const entry of globals) {
    if (typeof entry.source !== 'string' || !/^[A-Za-z_$][\w$]*$/.test(entry.name) || builtins.has(entry.name) || entry.source.includes('[native code]')) continue;
    ctx.__define(entry.name, entry.source, entry.wrap || [], entry.displayName || '');
  }
  for (const [name, keys] of Object.entries(holders)) {
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) continue;
    ctx[name] = Object.fromEntries(keys.map(key => [key, { typeName: key }]));
  }
  delete ctx.__define;
  vm.runInContext(readFileSync(new URL('../lib/native-bindings.js', import.meta.url), 'utf8'), ctx);
  return { ctx, created };
}

test('2.23.1 fixture is the bundle extracted from the installed build', { skip }, () => {
  const mainJs = join(fixtureDir, 'static', 'main.js');
  if (!existsSync(mainJs)) return;
  assert.equal(createHash('sha256').update(readFileSync(mainJs)).digest('hex'), MAIN_JS_SHA256);
});

test('native-bindings resolves exactly one 2.23.1 component per binding', { skip }, () => {
  const { ctx } = loadContext();
  const { bindings, names, warnings } = ctx.__agyResolveNativeBindings([]);
  assert.deepEqual([...warnings], []);
  const expected = {
    HC: 'g_', IC: 'h_', JC: 'i_+attrs', KC: 'j_', GC: 'f_', Uy: 'tA', XP: 'dX+describedby', UP: 'v3+testid', TP: 'u3', VP: 'w3',
    dq: 'W', k0: 'WZ', Sy: 'ty', kT: 'NL', lT: 'OL', mT: 'PL', nT: 'QL', um: 'Xm', HU: 'uy', resolve: 'qWb', segment: 'ZSb',
    menu: 'WDb', I: 'T', YF: 'te', Wz: 'NC', sidebarItems: 'Xrb', MUa: 'mWa', Gy: 'xJ', markdown: 'q3', tc: 'mc', Wb: 'p',
    IJ: '$E', LN: 'BJ', Shd: '(scope item fallback)',
    chatStart: 'nPb', chatConfig: 'rWb', chatAgentSpec: 'E4', chatReviewMode: 'ynb', ModelEnum: 'I'
  };
  for (const [key, name] of Object.entries(expected)) assert.equal(names[key], name, key);
  assert.equal(names.createProjectMsg, undefined);
  for (const key of ['HC', 'IC', 'KC', 'GC', 'TP', 'VP', 'kT', 'lT', 'mT', 'nT', 'resolve', 'segment', 'menu', 'tc', 'Wb', 'IJ', 'LN', 'HU']) {
    assert.equal(bindings[key], ctx[expected[key]], key);
  }
  assert.equal(bindings.I, ctx.T);
  assert.equal(bindings.YF, ctx.te);
  assert.deepEqual({ ...bindings.names }, { resolve: 'qWb', segment: 'ZSb', menu: 'WDb', sidebarItems: 'Xrb' });
});

test('2.23.1 adapters re-apply plugin DOM attributes the native components drop', { skip }, () => {
  const { ctx } = loadContext();
  const { bindings } = ctx.__agyResolveNativeBindings([]);

  const content = bindings.JC({ className: 'w-80', 'data-testid': 'agy-quick-popover', role: 'dialog', 'aria-label': 'Quick', children: 'body' });
  assert.equal(content.type, ctx.i_);
  assert.deepEqual({ ...content.props }, { className: 'w-80' });
  const inner = content.children[0];
  assert.equal(inner.props.style.display, 'contents');
  const attrs = {};
  inner.props.ref({ parentElement: { setAttribute: (key, value) => { attrs[key] = value; } } });
  assert.deepEqual(attrs, { 'data-testid': 'agy-quick-popover', role: 'dialog', 'aria-label': 'Quick' });
  assert.equal(bindings.JC({ className: 'x', children: 'y' }).children[0], 'y');

  const row = bindings.UP({ label: 'L', rightElement: null, 'data-testid': 'agy-setting-row-project' });
  assert.equal(row.props['data-testid'], 'agy-setting-row-project');
  assert.equal(row.children[0].type, ctx.v3);
  assert.equal(row.children[0].props['data-testid'], undefined);

  const toggle = bindings.XP({ checked: true, onCheckedChange() {}, 'aria-describedby': 'desc-1' });
  let described = '';
  toggle.props.ref({ querySelector: () => ({ setAttribute: (_key, value) => { described = value; } }) });
  assert.equal(described, 'desc-1');
  assert.equal(bindings.XP({ checked: false }).type, ctx.dX);

  assert.throws(() => bindings.Shd('repository', 'file:///x'), /Unsupported scope item/);
  assert.doesNotThrow(() => bindings.Shd('directory', 'file:///x'));
});

test('native-bindings degrades per feature when 2.23.1 hook targets disappear', { skip }, () => {
  const { ctx } = loadContext();
  for (const name of ['qWb', 'WDb', 'ZSb', 'uy', '$E']) delete ctx[name];
  const { bindings, names, warnings } = ctx.__agyResolveNativeBindings([]);
  assert.deepEqual([...warnings].map(w => w.split(' ')[0]).sort(), ['HU', 'IJ', 'menu', 'resolve', 'segment']);
  assert.equal(names.resolve, undefined);
  assert.equal(bindings.tc, undefined);
  assert.equal(bindings.HU({ sourceTrajectoryStepInfo: { stepIndex: 7 } }), 7);
  assert.equal(bindings.HU(undefined), -1);
  assert.equal(names.HC, 'g_');
});

test('native-bindings still fails closed when a core 2.23.1 component is missing', { skip }, () => {
  const { ctx } = loadContext();
  delete ctx.tA;
  assert.throws(() => ctx.__agyResolveNativeBindings([]), /Antigravity compatibility: Uy \(missing\)/);
});
