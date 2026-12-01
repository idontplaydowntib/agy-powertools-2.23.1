import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTurnExecution } from '../lib/progress.mjs';

const turn = { status: 'running', stepIndexStart: 10, startedAtMs: 1000 };
const idle = { conversationId: 'c', status: 1, turnStartStepIndex: 4 };
const status = (execution, now = 60000) => resolveTurnExecution(turn, execution, 'c', null, now).status;

test('reverted turn stops once the app reports the conversation idle', () => {
  assert.equal(status(idle), 'stopped');
  assert.equal(status({ ...idle, turnStartStepIndex: null }), 'stopped');
});

test('turn stays running when it may still be active', () => {
  assert.equal(status(idle, 5000), 'running');
  assert.equal(status({ ...idle, status: 2 }), 'running');
  assert.equal(status({ ...idle, notFullyIdle: true }), 'running');
  assert.equal(status({ ...idle, activeSubagents: [{}] }), 'running');
  assert.equal(status({ ...idle, conversationId: 'other' }), 'running');
  assert.equal(status(null), 'running');
});
