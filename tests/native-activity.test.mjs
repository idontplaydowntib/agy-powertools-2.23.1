import test from 'node:test';
import assert from 'node:assert/strict';
import { activityStateFor, createActivityIndicators, genericActivityTimer } from '../lib/native-activity.mjs';

test('native busy labels map to the matching animation', () => {
  assert.equal(activityStateFor('Thinking...'), 'thinking');
  assert.equal(activityStateFor('Editing config.json'), 'editing');
  assert.equal(activityStateFor('Searching the web'), 'reading');
  assert.equal(activityStateFor('Running command'), 'tools');
  assert.equal(activityStateFor('Generating'), 'working');
  assert.equal(genericActivityTimer('Thinking...'), '');
  assert.equal(genericActivityTimer('Thinking for 10s'), '10s', 'the app adds a timer while it thinks');
  assert.equal(genericActivityTimer('Thinking for 1m 5s'), '1m 5s');
  assert.equal(genericActivityTimer('Working (42s)'), '42s');
  assert.equal(genericActivityTimer('Editing config.json'), null, 'detail stays visible');
  assert.equal(genericActivityTimer('Running 2 commands'), null);
});

test('an indicator follows its label and is removed when the agent stops', () => {
  const node = () => ({ attrs: new Map(), isConnected: true,
    setAttribute(k, v) { this.attrs.set(k, v); }, removeAttribute(k) { this.attrs.delete(k); },
    toggleAttribute(k, on) { if (on) this.attrs.set(k, ''); else this.attrs.delete(k); },
    append() {}, remove() { this.isConnected = false; } });
  let busy = true, timers = 0;
  const label = Object.assign(node(), { textContent: 'Thinking', classList: { contains: () => busy }, parentNode: { insertBefore() {} } });
  const doc = { createElement: node, head: { append() {} }, querySelectorAll: () => (busy ? [label] : []) };
  const win = { setInterval: () => ++timers, clearInterval: () => { timers = 0; } };
  const states = [];
  let destroyed = 0;
  class Fake { constructor({ state }) { states.push(state); this.el = {}; } setState(s) { states.push(s); } destroy() { destroyed++; } }
  const ui = createActivityIndicators({ doc, win, IndicatorClass: Fake });
  ui.sync({ enabled: true });
  ui.scan();
  assert.equal(ui.size, 1, 'one indicator per label');
  assert.ok(label.attrs.has('data-agy-activity-replaced'));
  label.textContent = 'Thinking for 10s';
  ui.scan();
  assert.ok(label.attrs.has('data-agy-activity-replaced'), 'custom words stay once the timer starts');
  label.textContent = 'Editing notes.md';
  ui.scan();
  assert.equal(states.at(-1), 'editing');
  assert.ok(!label.attrs.has('data-agy-activity-replaced'));
  busy = false;
  ui.scan();
  assert.equal(ui.size, 0);
  assert.equal(destroyed, 1);
  assert.equal(timers, 0, 'no timer while idle');
  ui.dispose();
});
