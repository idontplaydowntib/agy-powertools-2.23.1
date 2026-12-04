import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  CHAT_LIMITS,
  CREATED_MARKER,
  MESSAGE_MARKER,
  argumentMatchScore,
  cleanTitle,
  createAgentChatService,
  createChatActivityLog,
  extractChatToolCall,
  inFlightChatCalls,
  normalizeChatId,
  sameFolder,
  folderOf,
  sanitizeActivityEntry,
  formatAgentMessage,
  formatCreatedMessage
} from '../lib/agent-chats.mjs';
import { serveRuntime } from '../lib/runtime-control.mjs';
import { createChatMcpServer, forwardToolCall, normalizeToolArgs, validateToolCall } from '../scripts/chat-mcp.mjs';

const FOLDER = 'file:///c%3A/work/proj';
const OTHER = 'file:///c%3A/work/other';
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const C = 'cccccccc-0000-4000-8000-000000000003';
const D = 'dddddddd-0000-4000-8000-000000000004';
const S = 'eeeeeeee-0000-4000-8000-000000000005';
const NEW1 = 'f0000000-0000-4000-8000-000000000101';
const NEW2 = 'f0000000-0000-4000-8000-000000000102';

function setup(t, { chats, failSend = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'agy-chats-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const appDataDir = join(root, 'app');
  const dataDir = join(root, 'data');
  const now = Date.now();
  const state = {
    chats: (chats || [
      { id: A, title: 'Lead', running: true, projectId: 'p1', environmentId: 'e1', folderUri: FOLDER, sectionId: 'p1', updatedAtMs: now },
      { id: B, title: 'User chat', running: false, projectId: 'p1', environmentId: 'e1', folderUri: FOLDER, sectionId: 'p1', updatedAtMs: now - 3600_000 },
      { id: C, title: 'Elsewhere', running: false, projectId: 'p2', folderUri: OTHER, updatedAtMs: now - 3600_000 },
      { id: S, title: 'Sub', running: true, isChild: true, parentId: A, projectId: 'p1', folderUri: FOLDER, updatedAtMs: now }
    ]).map(c => ({ ...c }))
  };
  const calls = [];
  const page = {
    snapshot: async () => [{ key: 'win1', ok: true, chats: state.chats.map(c => ({ ...c })) }],
    call: async (key, op, payload) => {
      calls.push({ key, op, payload });
      if (op === 'create') {
        state.chats.push({ id: payload.chatId, title: payload.title, running: false, projectId: payload.projectId, environmentId: payload.environmentId, folderUri: '', updatedAtMs: Date.now() });
        return { ok: true, chatId: payload.chatId };
      }
      if (op === 'send') {
        if (failSend) return { ok: false, code: 'ui-unavailable', error: 'no composer' };
        return { ok: true, queued: Boolean(state.chats.find(c => c.id === payload.chatId)?.running) };
      }
      if (op === 'models') {
        return { ok: true, currentLabel: state.currentModel?.[payload.chatId] || 'Gemini Pro (Low)', options: state.modelOptions || [] };
      }
      if (op === 'archive') {
        const chat = state.chats.find(c => c.id === payload.chatId);
        if (chat) chat.archived = true;
        return { ok: true };
      }
      return { ok: false, code: 'page-error', error: 'unknown op' };
    }
  };
  const ids = [NEW1, NEW2];
  const make = () => createAgentChatService({ dataDir, appDataDir, page, callerRetryDelays: [0], newChatId: () => ids.shift() });
  return { root, appDataDir, dataDir, state, calls, page, make, service: make() };
}

function transcriptFile(appDataDir, id) {
  const dir = join(appDataDir, 'brain', id, '.system_generated', 'logs');
  mkdirSync(dir, { recursive: true });
  return join(dir, 'transcript_full.jsonl');
}
function writeSteps(appDataDir, id, steps) {
  writeFileSync(transcriptFile(appDataDir, id), steps.map(s => JSON.stringify(s)).join('\n') + '\n');
}
const mcpCall = (tool, args, server = 'agy-powertools_chats') => ({
  name: 'call_mcp_tool',
  args: { ServerName: server, ToolName: tool, Arguments: JSON.stringify(args), toolAction: 'Calling', toolSummary: 'chat' }
});
function inFlight(appDataDir, id, tool, args) {
  writeSteps(appDataDir, id, [
    { step_index: 0, type: 'USER_INPUT', status: 'DONE', source: 'USER_EXPLICIT', content: 'coordinate please' },
    { step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', source: 'MODEL', tool_calls: [mcpCall(tool, args)] }
  ]);
}

test('chat ids, titles and folder matching are validated', () => {
  assert.equal(normalizeChatId(A), A);
  for (const bad of ['', '../etc/passwd', 'a b', '-lead', 'x'.repeat(129), null, 42, 'id\u0000x']) assert.equal(normalizeChatId(bad), '');
  assert.equal(cleanTitle('  Helper\n\tchat  '), 'Helper chat');
  assert.equal(cleanTitle('x'.repeat(500)).length, CHAT_LIMITS.titleChars);
  assert.throws(() => cleanTitle(5), /title must be a string/);
  assert.equal(sameFolder(folderOf({ folderUri: FOLDER }), folderOf({ folderUri: 'file:///C:/work/proj/' })), true);
  assert.equal(sameFolder(folderOf({ folderUri: FOLDER }), folderOf({ folderUri: OTHER })), false);
  assert.equal(sameFolder(folderOf({ projectId: 'p1', environmentId: 'e1' }), folderOf({ projectId: 'p1' })), true);
  assert.equal(sameFolder(folderOf({ projectId: 'p1', environmentId: 'e1' }), folderOf({ projectId: 'p1', environmentId: 'e2' })), false);
});

test('transcript parsing finds only in-flight calls to the chat server', () => {
  assert.deepEqual(extractChatToolCall(mcpCall('chat_send', { chatId: B, message: 'hi' })), { tool: 'chat_send', args: { chatId: B, message: 'hi' } });
  assert.equal(extractChatToolCall(mcpCall('chat_send', {}, 'agy-powertools_external')), null);
  assert.equal(extractChatToolCall(mcpCall('run_command', {})), null);
  assert.equal(extractChatToolCall({ name: 'mcp_agy-powertools_chats_chat_list', args: {} })?.tool, 'chat_list');
  const planner = { type: 'PLANNER_RESPONSE', tool_calls: [mcpCall('chat_list', {}), { name: 'view_file', args: {} }] };
  assert.equal(inFlightChatCalls([planner]).length, 1);
  assert.equal(inFlightChatCalls([planner, { type: 'GENERIC' }]).length, 1, 'one of two results is still pending');
  assert.equal(inFlightChatCalls([planner, { type: 'GENERIC' }, { type: 'GENERIC' }]).length, 0);
  assert.equal(inFlightChatCalls([planner, { type: 'USER_INPUT' }]).length, 0);
  assert.equal(argumentMatchScore({ chatId: B, message: 'x' }, { message: 'x', chatId: B }), 3);
  assert.equal(argumentMatchScore({ chatId: B, message: 'x\r\n' }, { chatId: B, message: 'x' }), 2);
  assert.equal(argumentMatchScore({ chatId: B }, { chatId: C }), 0);
  assert.equal(argumentMatchScore({ limit: 5 }, { chatId: C }), 1);
});

test('create, send, read and inbox work end to end with the caller found from the transcript', async t => {
  const { appDataDir, calls, state, service, dataDir } = setup(t);
  inFlight(appDataDir, A, 'chat_create', { title: 'Helper', message: 'Build the parser' });
  const created = await service.handle({ tool: 'chat_create', args: { title: 'Helper', message: 'Build the parser' } });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal(created.chatId, NEW1);
  assert.equal(created.firstMessage, 'delivered');
  assert.deepEqual(created.caller, { id: A, source: 'transcript' });
  const createCall = calls.find(c => c.op === 'create');
  assert.equal(createCall.payload.callerId, A);
  assert.equal(createCall.payload.projectId, 'p1');
  assert.equal(createCall.payload.environmentId, 'e1');
  assert.equal(createCall.payload.folderUri, FOLDER);
  assert.equal(createCall.payload.title, 'Helper');
  const firstSend = calls.find(c => c.op === 'send' && c.payload.chatId === NEW1);
  assert.ok(firstSend.payload.text.startsWith(`${CREATED_MARKER} This chat (${NEW1}) was created by agent chat ${A} ("Lead")`));
  assert.ok(firstSend.payload.text.endsWith('\n\nBuild the parser'));

  inFlight(appDataDir, A, 'chat_list', {});
  const list = await service.handle({ tool: 'chat_list', args: {} });
  assert.equal(list.ok, true, JSON.stringify(list));
  assert.deepEqual(list.chats.map(c => c.id).sort(), [A, B, NEW1].sort(), 'same folder only, no child runs, includes the new chat through its record');
  assert.equal(list.chats.find(c => c.id === NEW1).agentCreated, true);
  assert.equal(list.chats.find(c => c.id === NEW1).createdBy, A);
  assert.equal(list.chats.find(c => c.id === B).agentCreated, false);
  assert.equal(list.chats.find(c => c.id === A).you, true);
  assert.equal(list.folder.name, 'proj');

  inFlight(appDataDir, A, 'chat_send', { chatId: NEW1, message: 'Status?' });
  const sentIdle = await service.handle({ tool: 'chat_send', args: { chatId: NEW1, message: 'Status?' } });
  assert.equal(sentIdle.ok, true, JSON.stringify(sentIdle));
  assert.equal(sentIdle.delivery, 'delivered');
  const sendCall = calls.filter(c => c.op === 'send').at(-1);
  assert.ok(sendCall.payload.text.startsWith(`${MESSAGE_MARKER} From agent chat ${A} ("Lead") to this chat (${NEW1}).`));
  assert.ok(sendCall.payload.text.includes('not typed by the user'));

  state.chats.find(c => c.id === NEW1).running = true;
  inFlight(appDataDir, A, 'chat_send', { chatId: NEW1, message: 'Also check tests' });
  const sentRunning = await service.handle({ tool: 'chat_send', args: { chatId: NEW1, message: 'Also check tests' } });
  assert.equal(sentRunning.delivery, 'queued', 'a running chat gets the message after its turn');

  state.chats.find(c => c.id === NEW1).running = true;
  state.chats.find(c => c.id === A).running = false;
  inFlight(appDataDir, NEW1, 'chat_inbox', {});
  const inbox = await service.handle({ tool: 'chat_inbox', args: {} });
  assert.equal(inbox.ok, true, JSON.stringify(inbox));
  assert.equal(inbox.chatId, NEW1);
  assert.equal(inbox.messages.length, 0, 'messages already placed in the chat are not unread');
  inFlight(appDataDir, NEW1, 'chat_inbox', { includeRead: true });
  const history = await service.handle({ tool: 'chat_inbox', args: { includeRead: true } });
  assert.equal(history.messages.length, 3);
  assert.ok(history.messages.every(m => m.alreadyInChat && m.from === A));

  writeSteps(appDataDir, NEW1, [
    { step_index: 0, type: 'USER_INPUT', content: firstSend.payload.text },
    { step_index: 1, type: 'PLANNER_RESPONSE', content: 'Working on it', tool_calls: [{ name: 'view_file', args: {} }] },
    { step_index: 2, type: 'GENERIC', content: 'file body' },
    { step_index: 3, type: 'PLANNER_RESPONSE', content: 'Parser done.' },
    { step_index: 4, type: 'PLANNER_RESPONSE', tool_calls: [mcpCall('chat_read', { chatId: NEW1 })] }
  ]);
  state.chats.find(c => c.id === NEW1).running = false;
  state.chats.find(c => c.id === A).running = true;
  inFlight(appDataDir, A, 'chat_read', { chatId: NEW1, limit: 3 });
  const read = await service.handle({ tool: 'chat_read', args: { chatId: NEW1, limit: 3 } });
  assert.equal(read.ok, true, JSON.stringify(read));
  assert.deepEqual(read.entries.map(e => [e.role, e.text, e.final]), [['user', firstSend.payload.text, undefined], ['agent', 'Working on it', false], ['agent', 'Parser done.', true]]);

  const log = service.readActivity({});
  assert.deepEqual(log.map(e => e.kind), ['message', 'message', 'created'], 'newest first, only agent-chat events');
  assert.equal(log[0].delivery, 'queued');
  const files = readFileSync(join(dataDir, 'agent-chats', 'activity.jsonl'), 'utf8');
  assert.equal(files.includes('file body'), false, 'reads are never logged');
});

test('archive refuses chats the user started and accepts agent-created chats', async t => {
  const { appDataDir, calls, service, dataDir, state } = setup(t);
  inFlight(appDataDir, A, 'chat_archive', { chatId: B });
  const refused = await service.handle({ tool: 'chat_archive', args: { chatId: B } });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'not-agent-created');

  // A hand-written record without the local signature is ignored.
  const registryFile = join(dataDir, 'agent-chats', 'registry.json');
  inFlight(appDataDir, A, 'chat_create', {});
  const created = await service.handle({ tool: 'chat_create', args: {} });
  assert.equal(created.ok, true, JSON.stringify(created));
  const registry = JSON.parse(readFileSync(registryFile, 'utf8'));
  registry.chats[B] = { ...registry.chats[NEW1], id: B };
  writeFileSync(registryFile, JSON.stringify(registry));
  inFlight(appDataDir, A, 'chat_archive', { chatId: B });
  assert.equal((await service.handle({ tool: 'chat_archive', args: { chatId: B } })).code, 'not-agent-created');

  // A signed record does not help when the chat starts with a message the user typed.
  service.registry.addPending({ id: B, createdBy: A, folder: { uri: FOLDER }, title: '' });
  writeSteps(appDataDir, B, [{ step_index: 0, type: 'USER_INPUT', content: 'my own task' }]);
  inFlight(appDataDir, A, 'chat_archive', { chatId: B });
  const mismatch = await service.handle({ tool: 'chat_archive', args: { chatId: B } });
  assert.equal(mismatch.code, 'not-agent-created');
  assert.match(mismatch.error, /user typed/);
  assert.equal(calls.some(c => c.op === 'archive'), false);

  inFlight(appDataDir, A, 'chat_archive', { chatId: NEW1 });
  const archived = await service.handle({ tool: 'chat_archive', args: { chatId: NEW1 } });
  assert.equal(archived.ok, true, JSON.stringify(archived));
  assert.deepEqual(calls.filter(c => c.op === 'archive').map(c => c.payload), [{ chatId: NEW1 }]);
  assert.ok(service.registry.get(NEW1).archivedAt > 0);
  assert.equal(state.chats.find(c => c.id === NEW1).archived, true);
  inFlight(appDataDir, A, 'chat_archive', { chatId: NEW1 });
  assert.equal((await service.handle({ tool: 'chat_archive', args: { chatId: NEW1 } })).alreadyArchived, true);
  assert.equal(calls.filter(c => c.op === 'archive').length, 1, 'archiving again does not call the app');
  assert.deepEqual(service.readActivity({}).map(e => e.kind), ['archived', 'created']);
});

test('the agent-created record persists across restarts and fails closed without its key', async t => {
  const { appDataDir, make, service, dataDir } = setup(t);
  inFlight(appDataDir, A, 'chat_create', { title: 'Keeper' });
  assert.equal((await service.handle({ tool: 'chat_create', args: { title: 'Keeper' } })).ok, true);
  const restarted = make();
  assert.equal(restarted.registry.get(NEW1)?.createdBy, A);
  inFlight(appDataDir, A, 'chat_list', {});
  assert.equal((await restarted.handle({ tool: 'chat_list', args: {} })).chats.find(c => c.id === NEW1).agentCreated, true);
  unlinkSync(join(dataDir, 'agent-chats', 'registry.key'));
  const keyless = make();
  assert.equal(keyless.registry.get(NEW1), null);
  inFlight(appDataDir, A, 'chat_archive', { chatId: NEW1 });
  assert.equal((await keyless.handle({ tool: 'chat_archive', args: { chatId: NEW1 } })).code, 'not-agent-created');
});

test('invalid ids, self-sends, other folders, child runs and archived targets are refused', async t => {
  const { appDataDir, service, state, calls } = setup(t);
  for (const chatId of ['../x', 'a'.repeat(129), '', 7]) {
    const res = await service.handle({ tool: 'chat_send', args: { chatId, message: 'hi' } });
    assert.equal(res.code, 'invalid-chat-id', String(chatId));
  }
  assert.equal((await service.handle({ tool: 'chat_delete', args: {} })).code, 'unknown-tool');
  inFlight(appDataDir, A, 'chat_send', { chatId: A, message: 'me' });
  assert.equal((await service.handle({ tool: 'chat_send', args: { chatId: A, message: 'me' } })).code, 'self-send');
  inFlight(appDataDir, A, 'chat_send', { chatId: S, message: 'my subagent' });
  assert.equal((await service.handle({ tool: 'chat_send', args: { chatId: S, message: 'my subagent' } })).code, 'self-send');
  inFlight(appDataDir, A, 'chat_send', { chatId: C, message: 'far' });
  assert.equal((await service.handle({ tool: 'chat_send', args: { chatId: C, message: 'far' } })).code, 'other-folder');
  inFlight(appDataDir, A, 'chat_read', { chatId: C });
  assert.equal((await service.handle({ tool: 'chat_read', args: { chatId: C } })).code, 'other-folder');
  inFlight(appDataDir, A, 'chat_send', { chatId: 'zzzzzzzz-0000', message: 'ghost' });
  assert.equal((await service.handle({ tool: 'chat_send', args: { chatId: 'zzzzzzzz-0000', message: 'ghost' } })).code, 'chat-not-found');
  state.chats.find(c => c.id === B).archived = true;
  inFlight(appDataDir, A, 'chat_send', { chatId: B, message: 'old' });
  assert.equal((await service.handle({ tool: 'chat_send', args: { chatId: B, message: 'old' } })).code, 'archived');
  assert.equal(calls.length, 0, 'nothing reached the app');
});

test('payload caps apply to messages, titles, reads and inbox pages', async t => {
  const { appDataDir, service, calls } = setup(t);
  const big = 'x'.repeat(CHAT_LIMITS.messageChars + 1);
  inFlight(appDataDir, A, 'chat_send', { chatId: B, message: big });
  assert.equal((await service.handle({ tool: 'chat_send', args: { chatId: B, message: big } })).code, 'message-too-large');
  assert.equal(validateToolCall('chat_send', { chatId: B, message: big }).code, 'message-too-large');
  assert.equal(validateToolCall('chat_send', { chatId: B, message: 5 }).code, 'invalid-arguments');
  assert.equal(validateToolCall('chat_send', []).code, 'invalid-arguments');
  inFlight(appDataDir, A, 'chat_send', { chatId: B, message: '   ' });
  assert.equal((await service.handle({ tool: 'chat_send', args: { chatId: B, message: '   ' } })).code, 'message-required');
  const longTitle = `Line one\nline two ${'t'.repeat(300)}`;
  inFlight(appDataDir, A, 'chat_create', { title: longTitle });
  const created = await service.handle({ tool: 'chat_create', args: { title: longTitle } });
  assert.equal(created.title.length, CHAT_LIMITS.titleChars);
  assert.equal(created.title.includes('\n'), false);
  assert.equal(calls.find(c => c.op === 'create').payload.title, created.title);

  const huge = 'y'.repeat(CHAT_LIMITS.readEntryChars + 500);
  writeSteps(appDataDir, B, Array.from({ length: 30 }, (_, i) => ({ step_index: i, type: 'PLANNER_RESPONSE', content: `${i} ${huge}` })));
  inFlight(appDataDir, A, 'chat_read', { chatId: B, limit: 99 });
  const read = await service.handle({ tool: 'chat_read', args: { chatId: B, limit: 99 } });
  assert.ok(read.entries.length <= CHAT_LIMITS.readMax);
  assert.ok(read.entries.every(e => e.text.length <= CHAT_LIMITS.readEntryChars + 20));
  assert.ok(read.entries.reduce((sum, e) => sum + e.text.length, 0) <= CHAT_LIMITS.readTotalChars + 20);
  assert.equal(read.truncated, true);
});

test('duplicate sends within the window are delivered once', async t => {
  const { appDataDir, service, calls } = setup(t);
  inFlight(appDataDir, A, 'chat_send', { chatId: B, message: 'run the build' });
  const [first, second] = await Promise.all([
    service.handle({ tool: 'chat_send', args: { chatId: B, message: 'run the build' } }),
    service.handle({ tool: 'chat_send', args: { chatId: B, message: 'run the build' } })
  ]);
  assert.equal(first.ok, true);
  assert.equal(second.duplicate, true);
  assert.equal(second.messageId, first.messageId);
  assert.equal(calls.filter(c => c.op === 'send').length, 1);
});

test('a message that cannot be placed stays in the receiver inbox', async t => {
  const { appDataDir, service, state } = setup(t, { failSend: true });
  inFlight(appDataDir, A, 'chat_send', { chatId: B, message: 'please review' });
  const res = await service.handle({ tool: 'chat_send', args: { chatId: B, message: 'please review' } });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'delivery-failed');
  assert.equal(res.storedInInbox, true);
  state.chats.find(c => c.id === A).running = false;
  state.chats.find(c => c.id === B).running = true;
  inFlight(appDataDir, B, 'chat_inbox', {});
  const inbox = await service.handle({ tool: 'chat_inbox', args: {} });
  assert.equal(inbox.messages.length, 1);
  assert.equal(inbox.messages[0].alreadyInChat, false);
  assert.ok(inbox.messages[0].text.includes('please review'));
  assert.equal(inbox.remainingUnread, 0);
  inFlight(appDataDir, B, 'chat_inbox', { limit: 1 });
  assert.equal((await service.handle({ tool: 'chat_inbox', args: { limit: 1 } })).messages.length, 0, 'returned messages are marked read');
  assert.equal(service.readActivity({})[0].delivery, 'inbox-only');
});

test('caller resolution uses meta, transcripts, a verified fromChatId or a single running chat', async t => {
  const { appDataDir, service, state } = setup(t);
  state.chats.push({ id: D, title: 'Second', running: true, projectId: 'p1', environmentId: 'e1', folderUri: FOLDER, updatedAtMs: Date.now() });
  assert.equal((await service.handle({ tool: 'chat_list', args: {}, meta: { conversationId: D } })).caller.source, 'meta');
  // No transcript evidence and two running chats.
  assert.equal((await service.handle({ tool: 'chat_list', args: {} })).code, 'caller-unknown');
  assert.equal((await service.handle({ tool: 'chat_list', args: { fromChatId: B } })).code, 'caller-unverified', 'an idle chat cannot be calling');
  assert.deepEqual((await service.handle({ tool: 'chat_list', args: { fromChatId: D } })).caller, { id: D, source: 'declared' });
  // Two chats made the identical call.
  inFlight(appDataDir, A, 'chat_list', {});
  inFlight(appDataDir, D, 'chat_list', {});
  assert.equal((await service.handle({ tool: 'chat_list', args: {} })).code, 'caller-ambiguous');
  inFlight(appDataDir, A, 'chat_list', { fromChatId: A });
  inFlight(appDataDir, D, 'chat_list', { fromChatId: A });
  assert.deepEqual((await service.handle({ tool: 'chat_list', args: { fromChatId: A } })).caller, { id: A, source: 'transcript+declared' });
  // A finished call is not in flight; with only one chat running it is the caller.
  appendFileSync(transcriptFile(appDataDir, A), JSON.stringify({ step_index: 2, type: 'GENERIC', content: 'done' }) + '\n');
  appendFileSync(transcriptFile(appDataDir, D), JSON.stringify({ step_index: 2, type: 'GENERIC', content: 'done' }) + '\n');
  state.chats.find(c => c.id === D).running = false;
  state.chats.find(c => c.id === S).running = false;
  assert.deepEqual((await service.handle({ tool: 'chat_list', args: {} })).caller, { id: A, source: 'single-running' });
  // A child run calling resolves to its top-level chat.
  state.chats.find(c => c.id === A).running = false;
  inFlight(appDataDir, S, 'chat_list', {});
  assert.deepEqual((await service.handle({ tool: 'chat_list', args: {} })).caller, { id: A, source: 'transcript' });
});

test('activity log keeps only agent-chat events, bounded and with capped previews', t => {
  const root = mkdtempSync(join(tmpdir(), 'agy-chats-log-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let clock = Date.parse('2026-12-01T00:00:00Z');
  const log = createChatActivityLog(root, { now: () => clock });
  for (const kind of ['read', 'list', 'inbox', 'note']) assert.equal(sanitizeActivityEntry({ kind, from: A, to: B, chatId: B }), null);
  assert.equal(sanitizeActivityEntry({ kind: 'message', from: A }), null, 'a message needs a recipient');
  assert.equal(log.append({ kind: 'message', from: A, to: B, preview: 'p'.repeat(5000) }).preview.length, CHAT_LIMITS.logPreviewChars + 1);
  for (let i = 0; i < CHAT_LIMITS.logEntries + 20; i++) log.append({ kind: 'created', from: A, chatId: NEW1, title: `t${i}` });
  const items = log.read({ limit: 1000 });
  assert.equal(items.length, CHAT_LIMITS.logEntries);
  assert.equal(items[0].title, `t${CHAT_LIMITS.logEntries + 19}`, 'newest first');
  assert.ok(readFileSync(join(root, 'activity.jsonl'), 'utf8').length <= CHAT_LIMITS.logBytes);
  clock += CHAT_LIMITS.logRetentionMs + 1;
  assert.equal(log.read({}).length, 0, 'entries past retention are hidden');
  log.append({ kind: 'archived', from: A, chatId: NEW1 });
  assert.equal(readFileSync(join(root, 'activity.jsonl'), 'utf8').trim().split('\n').length, 1, 'old entries are dropped on the next write');
  log.clear();
  assert.deepEqual(log.read({}), []);
});

test('runtime /chat route needs the token and bounds the body', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-chats-rt-'));
  const seen = [];
  const close = await serveRuntime({ directory: join(dir, 'runtime'), version: '0.0.0-test', stop: async () => {}, health: async () => ({ healthy: true }), chat: async body => { seen.push(body); return { ok: true, echo: body.tool }; } });
  t.after(async () => { await close(); rmSync(dir, { recursive: true, force: true }); });
  const { runtimeRecords } = await import('../lib/runtime-control.mjs');
  const [record] = runtimeRecords(join(dir, 'runtime'));
  const url = `http://127.0.0.1:${record.port}/chat`;
  assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 403);
  const ok = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${record.token}` }, body: JSON.stringify({ tool: 'chat_list', args: {} }) });
  assert.deepEqual(await ok.json(), { ok: true, echo: 'chat_list' });
  const tooBig = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${record.token}` }, body: 'x'.repeat(300 * 1024) }).catch(error => ({ status: error?.cause?.code || 'reset' }));
  assert.ok(tooBig.status === 413 || tooBig.status === 'reset' || tooBig.status === 'ECONNRESET' || tooBig.status === 'UND_ERR_SOCKET', String(tooBig.status));
  assert.equal(seen.length, 1);
});

test('chat MCP server lists seven tools and forwards calls only to a local runtime', async t => {
  const root = mkdtempSync(join(tmpdir(), 'agy-chats-mcp-'));
  const dataDir = join(root, 'data');
  const received = [];
  const close = await serveRuntime({ directory: join(dataDir, 'runtime'), version: '0.0.0-test', stop: async () => {}, health: async () => ({}), chat: async body => { received.push(body); return { ok: true, tool: body.tool }; } });
  t.after(async () => { await close(); rmSync(root, { recursive: true, force: true }); });

  assert.equal((await forwardToolCall({ tool: 'chat_list', args: {} }, { dataDirs: [join(root, 'empty')] })).code, 'powertools-not-running');
  const direct = await forwardToolCall({ tool: 'chat_list', args: {} }, { dataDirs: [dataDir] });
  assert.deepEqual(direct, { ok: true, tool: 'chat_list' });

  const server = createChatMcpServer({ writeMessage: () => {}, forward: body => forwardToolCall(body, { dataDirs: [dataDir] }) });
  const refused = await server.handleToolCall({ name: 'chat_send', arguments: { chatId: B, message: 'z'.repeat(CHAT_LIMITS.messageChars + 1) } });
  assert.equal(refused.isError, true);
  assert.equal(received.length, 1, 'an oversized message is refused before forwarding');

  // Real stdio round trip with a temp home so the real profile is never read.
  const child = spawn(process.execPath, [resolve('scripts/chat-mcp.mjs')], {
    env: { ...process.env, HOME: root, USERPROFILE: root, AGY_POWERTOOLS_DATA_DIR: dataDir, PLUGIN_DATA: '' },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  t.after(() => { try { child.kill(); } catch {} });
  const replies = new Map();
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) if (line.trim()) { const msg = JSON.parse(line); replies.set(msg.id, msg); }
  });
  const ask = (id, method, params = {}) => new Promise((resolvePromise, reject) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    const started = Date.now();
    const timer = setInterval(() => {
      if (replies.has(id)) { clearInterval(timer); resolvePromise(replies.get(id)); }
      else if (Date.now() - started > 10000) { clearInterval(timer); reject(new Error(`timeout ${method}`)); }
    }, 10);
  });
  const init = await ask(1, 'initialize', { protocolVersion: '2025-03-26' });
  assert.equal(init.result.serverInfo.name, 'agy-powertools_chats');
  const listed = await ask(2, 'tools/list');
  assert.deepEqual(listed.result.tools.map(tool => tool.name), ['chat_list', 'chat_models', 'chat_create', 'chat_send', 'chat_read', 'chat_inbox', 'chat_archive']);
  for (const tool of listed.result.tools) {
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    if (['chat_list', 'chat_create', 'chat_send', 'chat_archive'].includes(tool.name)) assert.match(tool.description, /only when the user asked you/, tool.name);
  }
  const called = await ask(3, 'tools/call', { name: 'chat_inbox', arguments: { limit: 3 }, _meta: { conversationId: A } });
  assert.equal(called.result.isError, false);
  assert.deepEqual(JSON.parse(called.result.content[0].text), { ok: true, tool: 'chat_inbox' });
  assert.deepEqual(received.at(-1), { tool: 'chat_inbox', args: { limit: 3 }, meta: { conversationId: A } });
});

test('mcp_config registers the chat server next to the existing one', () => {
  const cfg = JSON.parse(readFileSync(resolve('mcp_config.json'), 'utf8'));
  assert.deepEqual(Object.keys(cfg.mcpServers), ['external', 'chats']);
  assert.deepEqual(cfg.mcpServers.chats.args, ['./scripts/chat-mcp.mjs']);
});

const plain = value => JSON.parse(JSON.stringify(value));

// Minimal React stand-in: renders function and class components once, runs effects, and routes render errors to the nearest class boundary.
function fakeReact() {
  let effects = [];
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...(props || {}), children: children.length > 1 ? children : children[0] } }),
    Component: class { constructor(props) { this.props = props; this.state = {}; } },
    useEffect: fn => { effects.push(fn); }
  };
  const render = node => {
    if (!node || typeof node !== 'object') return;
    const { type, props } = node;
    if (typeof type === 'function' && type.prototype instanceof React.Component) {
      const inst = new type(props);
      try { render(inst.render()); } catch (error) { inst.componentDidCatch?.(error); }
      return;
    }
    if (typeof type === 'function') { render(type(props)); return; }
    render(props.children);
  };
  const roots = { created: 0, unmounted: 0 };
  const ReactDOM = {
    createRoot: () => {
      roots.created += 1;
      return {
        render(tree) { effects = []; render(tree); const run = effects; effects = []; run.forEach(fn => fn()); },
        unmount() { roots.unmounted += 1; }
      };
    }
  };
  return { React, ReactDOM, roots };
}

function loadPageBridge({ summaries, running = [], bindings, sendLog, annotations, startCalls, throwInHook = false }) {
  const { React, ReactDOM, roots } = fakeReact();
  const hosts = { appended: 0, removed: 0 };
  const composer = { id: 'composer' };
  const service = { updateConversationAnnotations: async (ids, ann, merge) => { annotations.push({ ids, ann, merge }); } };
  const models = { getModelConfigForConversation: id => (id === A ? { value: 7, label: 'Cheap model' } : undefined), customModels: [], ensureConversationModelSeeded: (...args) => { models.seeded = args; } };
  const sidebar = { sidebarSectionsProvider: { getState: () => ({ sidebarSections: [{ uri: 'p1', sectionKind: { case: 'projectSection' }, conversations: [{ conversationId: A }] }, { uri: 'outside-of-project', sectionKind: { case: 'standaloneSection' }, conversations: [{ conversationId: B }] }, { uri: 'section:x', sectionKind: { case: 'derivedSection' }, conversations: [{ conversationId: S }] }] }) } };
  const adapter = {
    active: true,
    store: () => ({ getState: () => ({ trajectorySummaries: { summaries } }) }),
    runningConversationIds: () => running,
    composerCascadeId: el => (el === composer ? A : ''),
    providers: () => [{ value: sidebar }, { value: models }],
    wrap: child => child,
    service: () => service,
    sendAgentMessage: async payload => { sendLog.push(payload); }
  };
  const ctx = vm.createContext({
    React, ReactDOM, setTimeout, clearTimeout, Promise, Error,
    document: {
      createElement: () => ({ hidden: false, setAttribute() {}, remove() { hosts.removed += 1; } }),
      body: { appendChild() { hosts.appended += 1; } },
      querySelectorAll: () => [composer],
      querySelector: () => null
    },
    tc: (_schema, value) => JSON.parse(JSON.stringify(value)),
    I: { CascadeConfigSchema: {} },
    YF: undefined,
    Wb: undefined
  });
  ctx.__agyNativeAdapter = adapter;
  ctx.__agyNativeBindings = {
    chatStart: (section, opts) => { if (throwInHook) throw new Error('hook failed'); startCalls.push({ section, opts }); return { startConversation: async req => { startCalls.push({ req }); return { cascadeId: req.cascadeId }; } }; },
    ...bindings
  };
  vm.runInContext(readFileSync(resolve('lib/native-agent-chats.js'), 'utf8'), ctx);
  return { bridge: ctx.__agyAgentChats, roots, hosts, models };
}

test('page bridge snapshot, create, send and archive use the app hooks and clean up their probe root', async () => {
  const sendLog = [], annotations = [], startCalls = [];
  const summaries = {
    [A]: { summary: 'Lead', status: 2, lastModifiedTime: { seconds: 1700000000n }, trajectoryMetadata: { projectId: 'p1', environmentId: 'e1', workspaces: [{ workspaceFolderAbsoluteUri: FOLDER }] } },
    [S]: { summary: 'Sub', trajectoryMetadata: { parentConversationId: A } },
    [B]: { annotations: { title: 'Mine', archived: true }, trajectoryMetadata: {} },
    'bad id': { summary: 'x' }
  };
  const config = { plannerConfig: { toolConfig: { notifyUser: { artifactReviewMode: 1 } } } };
  const { bridge, roots, hosts, models } = loadPageBridge({
    summaries, running: [A], sendLog, annotations, startCalls,
    bindings: {
      chatConfig: id => ({ modelConfigOverride } = {}) => { assert.equal(modelConfigOverride, undefined); return { ...config, forChat: id }; },
      chatAgentSpec: ({ conversationId }) => ({ customAgentSpec: { forChat: conversationId || 'new' } }),
      chatReviewMode: projectId => (projectId === 'p1' ? 2 : undefined)
    }
  });
  const snap = plain(bridge.snapshot());
  assert.equal(snap.ok, true);
  assert.deepEqual(snap.chats.map(c => c.id), [A, S, B]);
  assert.deepEqual(snap.chats[0], { id: A, title: 'Lead', archived: false, running: true, isChild: false, parentId: '', projectId: 'p1', environmentId: 'e1', folderUri: FOLDER, sectionId: 'p1', updatedAtMs: 1700000000000 });
  assert.equal(snap.chats[1].isChild, true);
  assert.equal(snap.chats[2].archived, true);
  assert.equal(snap.chats[2].sectionId, 'outside-of-project', 'standalone chats route like the composer does');
  assert.equal(snap.chats[1].sectionId, '', 'other section kinds are not used for routing');
  assert.doesNotThrow(() => JSON.stringify(snap), 'snapshot holds plain values only');

  const created = plain(await bridge.create({ chatId: NEW1, callerId: A, sectionId: 'p1', projectId: 'p1', environmentId: 'e1', folderUri: FOLDER, title: 'Helper', initialText: 'hello' }));
  assert.deepEqual(created, { ok: true, chatId: NEW1 });
  assert.deepEqual(plain(startCalls[0]), { section: 'p1', opts: { conversationId: A } });
  for (const key of ['trajectoryType', 'parentConversationId', 'baseTrajectoryIdentifier', 'source']) assert.equal(Object.hasOwn(startCalls[1].req, key), false, 'a new chat is an ordinary top-level chat: ' + key);
  assert.deepEqual(plain(startCalls[1].req), { cascadeId: NEW1, items: [{ chunk: { case: 'text', value: 'hello' } }], sendConvoToProjectConfig: { projectId: 'p1', target: { case: 'environmentId', value: 'e1' } } });
  assert.deepEqual([...models.seeded], [NEW1, 7, undefined], 'the new chat gets the caller model');
  assert.deepEqual(plain(annotations[0]), { ids: [NEW1], ann: { title: 'Helper' }, merge: true });

  const workspaceOnly = await bridge.create({ chatId: NEW2, callerId: A, folderUri: FOLDER });
  assert.equal(workspaceOnly.ok, true);
  assert.deepEqual(plain(startCalls.at(-1).req), { cascadeId: NEW2, items: [], workspaceUri: FOLDER });

  const sent = plain(await bridge.send({ chatId: A, text: 'labeled message', projectId: 'p1' }));
  assert.deepEqual(sent, { ok: true, queued: true });
  const payload = plain(sendLog[0]);
  assert.equal(payload.cascadeId, A);
  assert.equal(payload.deliveryStrategy, 2, 'WHEN_IDLE');
  assert.deepEqual(payload.items, [{ chunk: { case: 'text', value: 'labeled message' } }]);
  assert.equal(payload.cascadeConfig.plannerConfig.toolConfig.notifyUser.artifactReviewMode, 2, 'project review mode applied');
  assert.equal(config.plannerConfig.toolConfig.notifyUser.artifactReviewMode, 1, 'the memoized app config is not modified');
  assert.deepEqual(payload.customAgentSpec, { forChat: A });

  assert.deepEqual(plain(await bridge.archive({ chatId: NEW1 })), { ok: true });
  assert.deepEqual(plain(annotations.at(-1)), { ids: [NEW1], ann: { archived: true }, merge: true });
  assert.equal((await bridge.send({ chatId: '../x', text: 'x' })).code, 'invalid-chat-id');

  await new Promise(r => setTimeout(r, 5));
  assert.equal(roots.created, 3);
  assert.equal(roots.unmounted, 3, 'every probe root is unmounted');
  assert.equal(hosts.removed, hosts.appended);
});

test('page bridge reports hook failures without leaving a probe behind', async () => {
  const { bridge, roots, hosts } = loadPageBridge({ summaries: { [A]: {} }, sendLog: [], annotations: [], startCalls: [], bindings: {}, throwInHook: true });
  const res = await bridge.create({ chatId: NEW1, callerId: A });
  assert.equal(res.ok, false);
  assert.equal(res.started, false, 'nothing was started, so the host may drop its pending record');
  assert.match(res.error, /hook failed/);
  assert.equal((await bridge.send({ chatId: A, text: 'x' })).code, 'unsupported', 'no config hook on this build');
  await new Promise(r => setTimeout(r, 5));
  assert.equal(roots.unmounted, roots.created);
  assert.equal(hosts.removed, hosts.appended);
});

function hostMockClient({ origin, sshKind = '', sshHost = '', chats = [] }) {
  const listeners = new Set();
  const replies = [];
  const evals = [];
  const client = {
    evals,
    onEvent(fn) { listeners.add(fn); },
    emit(event) { return Promise.all([...listeners].map(fn => fn(event))); },
    socket: { addEventListener() {}, close() {} },
    async send(method, params = {}) {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-frame' } } };
      if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'script-1' };
      if (method !== 'Runtime.evaluate') return {};
      const expr = String(params.expression || '');
      evals.push(expr);
      if (expr.includes('navigator.userAgent')) return { result: { value: { ua: 'Mozilla/5.0 Antigravity/2.23.1', sshKind, sshHost, title: 'Antigravity' } } };
      if (expr.includes('ssh.getState')) return { result: { value: { sshHost, title: '' } } };
      if (expr.includes('__agyAgentChats?.snapshot')) return { result: { value: { ok: true, chats } } };
      if (expr.startsWith('globalThis.__agyAgentChats.send(')) return { result: { value: { ok: true, queued: false } } };
      if (expr.includes('globalThis.__agyPowertoolsReceive')) {
        const m = expr.match(/globalThis\.__agyPowertoolsReceive\?\.\((\d+),([\s\S]+)\)$/);
        if (m) replies.push({ id: Number(m[1]), payload: JSON.parse(m[2]) });
        return { result: { value: true } };
      }
      return { result: { value: false } };
    }
  };
  return {
    client,
    attachContext: () => client.emit({ method: 'Runtime.executionContextCreated', params: { context: { id: 10, origin, auxData: { isDefault: true, frameId: 'main-frame' } } } }),
    async rpc(id, body) {
      await client.emit({ method: 'Runtime.bindingCalled', params: { name: '__agyPowertoolsHost', executionContextId: 10, payload: JSON.stringify({ id, ...body }) } });
      return replies.find(r => r.id === id)?.payload;
    }
  };
}

test('host chat entry point uses local windows only, whitelists page operations and follows the Powertools switch', async t => {
  const { startNativeIntegration } = await import('../lib/native-host.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'agy-chats-host-'));
  const appDir = join(dir, 'app');
  const portFile = join(dir, 'port');
  writeFileSync(portFile, '12393\n');
  const now = Date.now();
  const chats = [
    { id: A, title: 'Lead', running: true, folderUri: FOLDER, updatedAtMs: now },
    { id: B, title: 'Peer', running: false, folderUri: FOLDER, updatedAtMs: now }
  ];
  const local = hostMockClient({ origin: 'https://127.0.0.1:5041', chats });
  const remote = hostMockClient({ origin: 'https://127.0.0.1:5042', sshKind: 'ssh', sshHost: 'box', chats: [{ id: D, title: 'Remote', running: true, folderUri: FOLDER, updatedAtMs: now }] });
  const targets = [
    { id: 'local-1', type: 'page', title: 'Antigravity', url: 'https://127.0.0.1:5041/c/x', webSocketDebuggerUrl: 'ws://127.0.0.1:12393/devtools/page/local' },
    { id: 'ssh-1', type: 'page', title: 'Proj - Antigravity (SSH: box)', url: 'https://127.0.0.1:5042/c/y', webSocketDebuggerUrl: 'ws://127.0.0.1:12393/devtools/page/ssh' }
  ];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ json: async () => targets });
  let stop;
  t.after(async () => { globalThis.fetch = originalFetch; try { await stop?.(); } catch {} rmSync(dir, { recursive: true, force: true }); });
  stop = startNativeIntegration({
    portFile,
    dataDir: join(dir, 'data'),
    env: { ...process.env, ANTIGRAVITY_APP_DATA_DIR: appDir },
    onStatus() {},
    parseSessionData: id => ({ conversationId: id, contextWindow: { usedTokens: 0, maxTokens: 1000, models: [] }, telemetry: {}, turns: [], requests: [], errors: [], progress: { status: 'complete', tasks: [] } }),
    discover: async () => [],
    connect: async url => (url.endsWith('/ssh') ? remote.client : local.client)
  });
  await stop.ready;
  await local.attachContext();

  const listed = await stop.chat({ tool: 'chat_list', args: {}, meta: { conversationId: A } });
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.deepEqual(listed.chats.map(c => c.id).sort(), [A, B].sort());
  assert.equal(remote.client.evals.some(e => e.includes('__agyAgentChats?.snapshot') || e.startsWith('globalThis.__agyAgentChats.')), false, 'SSH windows are never asked');
  assert.ok(local.client.evals.some(e => e.includes('__agyAgentChats?.snapshot')));

  const sent = await stop.chat({ tool: 'chat_send', args: { chatId: B, message: 'hello "peer"\nline 2' }, meta: { conversationId: A } });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  const sendExpr = local.client.evals.find(e => e.startsWith('globalThis.__agyAgentChats.send('));
  const payload = JSON.parse(sendExpr.slice('globalThis.__agyAgentChats.send('.length, -1));
  assert.equal(payload.chatId, B);
  assert.ok(payload.text.endsWith('hello "peer"\nline 2'));

  const activity = await local.rpc(1, { method: 'agentChats.activity' });
  assert.equal(activity.ok, true);
  assert.deepEqual(activity.items.map(e => [e.kind, e.from, e.to]), [['message', A, B]]);
  assert.deepEqual(await local.rpc(2, { method: 'agentChats.clearActivity' }), { ok: true, items: [] });

  await local.rpc(3, { method: 'settings.set', settings: { enabled: false } });
  assert.equal((await stop.chat({ tool: 'chat_list', args: {}, meta: { conversationId: A } })).code, 'powertools-disabled');
});

test('chat tools stay chat to chat: no subagent or external worker code and no child-conversation requests', () => {
  const forbidden = [
    /subagent/i,
    /external[-_]?agent/i,
    /external_ask|external_worker_run|external_list_workers|externalWorker/,
    /subagents\.mjs/,
    /forkViaSideQuestion|sideQuestion|side_question|SIDE_QUESTION/,
    /DockedSubagentPane|SubagentWorkspaceView|AuxSubagentTab|openSubagent/,
    /baseTrajectoryIdentifier|subagentDescriptor|subagentSpec/,
    /\btrajectoryType\s*:/,
    /\bparentConversationId\s*:/,
    /startBattleMode|forkConversation/
  ];
  const files = ['lib/agent-chats.mjs', 'lib/native-agent-chats.js', 'scripts/chat-mcp.mjs'];
  for (const file of files) {
    const text = readFileSync(resolve(file), 'utf8');
    for (const re of forbidden) assert.doesNotMatch(text, re, `${file} must not reference ${re}`);
    for (const spec of [...text.matchAll(/from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]/g)].map(m => m[1] || m[2])) {
      assert.ok(spec.startsWith('node:') || ['./atomic-fs.mjs', '../lib/agent-chats.mjs', '../lib/runtime-control.mjs'].includes(spec), `${file} imports ${spec}`);
    }
  }
  // The host wiring for the chat tools must not touch the external worker service either.
  const host = readFileSync(resolve('lib/native-host.mjs'), 'utf8');
  const wiring = host.slice(host.indexOf('// Agent chats run only in local windows'), host.indexOf('  const canAutoSwitchSsh'));
  const entry = host.slice(host.indexOf('  stop.chat = async request =>'), host.indexOf('  stop.purgeTranslateCache'));
  assert.ok(wiring.length > 200 && entry.length > 50);
  for (const block of [wiring, entry]) {
    for (const re of forbidden) assert.doesNotMatch(block, re);
    assert.doesNotMatch(block, /externalAgent|createExternalAgentService/);
  }
  // A separate MCP server, not an addition to the external worker server.
  const cfg = JSON.parse(readFileSync(resolve('mcp_config.json'), 'utf8'));
  assert.deepEqual(cfg.mcpServers.chats.args, ['./scripts/chat-mcp.mjs']);
  assert.deepEqual(cfg.mcpServers.external.args, ['./scripts/external-agent-mcp.mjs']);
});

const MODEL_OPTIONS = [
  { label: 'Gemini Pro (Low)', id: 'M_PRO_LOW', selectable: true },
  { label: 'Gemini Pro (High)', id: 'M_PRO_HIGH', selectable: true },
  { label: 'Gemini Flash', id: 'M_FLASH', selectable: true },
  { label: 'Claude Sonnet (Thinking)', id: 'M_SONNET_T', selectable: true },
  { label: 'Retired Model', id: 'M_OLD', disabled: true, selectable: false },
  { label: 'Alias Only', id: 'Alias Only', selectable: false }
];

test('model and strength choices resolve against the live list and never fall back silently', async () => {
  const { sanitizeModelList, resolveModelChoice, describeModels, splitModelLabel } = await import('../lib/agent-chats.mjs');
  const list = sanitizeModelList(MODEL_OPTIONS);
  assert.deepEqual(list.map(o => o.label), ['Gemini Pro (Low)', 'Gemini Pro (High)', 'Gemini Flash', 'Claude Sonnet (Thinking)'], 'disabled and alias-only entries are not selectable');
  assert.deepEqual(splitModelLabel('Gemini Pro (High)'), { base: 'Gemini Pro', strength: 'High' });
  assert.deepEqual(describeModels(list)[0], { model: 'Gemini Pro', strengths: ['Low', 'High'], options: [{ id: 'M_PRO_LOW', label: 'Gemini Pro (Low)', strength: 'Low' }, { id: 'M_PRO_HIGH', label: 'Gemini Pro (High)', strength: 'High' }] });
  const pick = req => resolveModelChoice(list, { currentLabel: 'Gemini Pro (Low)', ...req });
  const code = req => { try { pick(req); return 'ok'; } catch (error) { return error.code; } };
  assert.equal(pick({}), null, 'omitted values inherit');
  assert.equal(pick({ model: 'm_pro_high' }).label, 'Gemini Pro (High)', 'valid id, any case');
  assert.equal(pick({ model: ' gemini   flash ' }).label, 'Gemini Flash', 'valid label');
  assert.equal(pick({ model: 'Gemini Pro', strength: 'HIGH' }).label, 'Gemini Pro (High)', 'model name plus strength');
  assert.equal(pick({ model: 'Gemini Pro (Low)', strength: 'High' }).label, 'Gemini Pro (High)', 'strength picks the sibling of a full label');
  assert.equal(pick({ strength: 'high' }).label, 'Gemini Pro (High)', 'strength alone applies to the current model');
  assert.equal(code({ model: 'Gemini Pro' }), 'strength-required');
  assert.equal(code({ model: 'GPT-9' }), 'unknown-model');
  let message = '';
  try { pick({ model: 'GPT-9' }); } catch (e) { message = e.message; }
  assert.match(message, /Gemini Pro \[Low, High\]; Gemini Flash; Claude Sonnet \[Thinking\]/, 'the error lists the valid models');
  assert.equal(code({ model: 'Retired Model' }), 'unknown-model', 'disabled entries are refused');
  assert.equal(code({ model: 'Gemini Pro', strength: 'Ultra' }), 'unknown-strength');
  assert.equal(code({ model: 'Gemini Pro', strength: 'Thinking' }), 'strength-not-offered');
  assert.equal(code({ model: 'Gemini Flash', strength: 'High' }), 'strength-not-offered');
  assert.throws(() => resolveModelChoice(list, { strength: 'High', currentLabel: 'Unknown' }), e => e.code === 'unknown-model');
});

test('chat_models, chat_create and chat_send pass a validated model and log it; omitted values change nothing', async t => {
  const { appDataDir, calls, state, service } = setup(t);
  state.modelOptions = MODEL_OPTIONS;
  inFlight(appDataDir, A, 'chat_models', {});
  const models = await service.handle({ tool: 'chat_models', args: {} });
  assert.equal(models.ok, true, JSON.stringify(models));
  assert.deepEqual(models.current, { id: 'M_PRO_LOW', label: 'Gemini Pro (Low)', model: 'Gemini Pro', strength: 'Low' });
  assert.deepEqual(models.models.map(m => m.model), ['Gemini Pro', 'Gemini Flash', 'Claude Sonnet']);

  inFlight(appDataDir, A, 'chat_create', { title: 'Cheap', message: 'go', model: 'Gemini Flash' });
  const created = await service.handle({ tool: 'chat_create', args: { title: 'Cheap', message: 'go', model: 'Gemini Flash' } });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.deepEqual(created.model, { label: 'Gemini Flash', model: 'Gemini Flash' });
  assert.equal(calls.find(c => c.op === 'create').payload.modelLabel, 'Gemini Flash');
  assert.equal(calls.find(c => c.op === 'send' && c.payload.chatId === NEW1).payload.modelLabel, 'Gemini Flash', 'the first message runs on the chosen model');

  inFlight(appDataDir, A, 'chat_send', { chatId: NEW1, message: 'think hard', model: 'gemini pro', strength: 'high' });
  const sent = await service.handle({ tool: 'chat_send', args: { chatId: NEW1, message: 'think hard', model: 'gemini pro', strength: 'high' } });
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.deepEqual(sent.model, { label: 'Gemini Pro (High)', model: 'Gemini Pro', strength: 'High' });
  assert.equal(calls.filter(c => c.op === 'send').at(-1).payload.modelLabel, 'Gemini Pro (High)');

  inFlight(appDataDir, A, 'chat_send', { chatId: NEW1, message: 'plain' });
  const plainSend = await service.handle({ tool: 'chat_send', args: { chatId: NEW1, message: 'plain' } });
  assert.equal(plainSend.model, 'inherited');
  assert.equal(Object.hasOwn(calls.filter(c => c.op === 'send').at(-1).payload, 'modelLabel'), false, 'omitted model sends exactly as before');

  const before = calls.length;
  for (const [args, expected] of [
    [{ chatId: NEW1, message: 'x', model: 'GPT-9' }, 'unknown-model'],
    [{ chatId: NEW1, message: 'x', model: 'Gemini Pro', strength: 'Ultra' }, 'unknown-strength'],
    [{ chatId: NEW1, message: 'x', model: 'Gemini Flash', strength: 'High' }, 'strength-not-offered'],
    [{ chatId: NEW1, message: 'x', model: 5 }, 'invalid-model']
  ]) {
    inFlight(appDataDir, A, 'chat_send', args);
    const res = await service.handle({ tool: 'chat_send', args });
    assert.equal(res.code, expected, JSON.stringify(res));
  }
  assert.equal(calls.slice(before).filter(c => c.op !== 'models').length, 0, 'refused choices never reach the chat');
  inFlight(appDataDir, A, 'chat_create', { model: 'GPT-9' });
  assert.equal((await service.handle({ tool: 'chat_create', args: { model: 'GPT-9' } })).code, 'unknown-model');
  assert.equal(calls.filter(c => c.op === 'create').length, 1, 'no chat is created for an unknown model');

  const log = service.readActivity({});
  assert.deepEqual(log.slice(0, 3).map(e => [e.kind, e.model, e.strength]), [['message', undefined, undefined], ['message', 'Gemini Pro (High)', 'High'], ['created', 'Gemini Flash', undefined]]);
});

test('page bridge applies a chosen model per turn or to the new chat only and never writes user defaults', async () => {
  const sendLog = [], annotations = [], startCalls = [], resolveCalls = [];
  const { bridge, models } = loadPageBridge({
    summaries: { [A]: { summary: 'Lead', trajectoryMetadata: { projectId: 'p1' } } },
    running: [], sendLog, annotations, startCalls,
    bindings: {
      chatConfig: () => args => { resolveCalls.push(args); return { plannerConfig: { planModel: args.modelConfigOverride?.value ?? 7 } }; },
      ModelEnum: { 7: 'MODEL_CHEAP', 9: 'MODEL_PRO_HIGH' }
    }
  });
  const cheap = { label: 'Cheap model', value: 7 }, pro = { label: 'Pro (High)', value: 9 }, alias = { label: 'Alias only', value: 0, modelAlias: 3 };
  const seeded = new Map();
  const forbidden = [];
  Object.assign(models, {
    modelSorts: [{ name: 'All', groups: [{ groupName: '', options: [cheap, pro, alias] }] }],
    visibleModelConfigs: [cheap, pro, alias],
    getModelConfigForConversation: id => (seeded.has(id) ? [cheap, pro].find(c => c.value === seeded.get(id)) : id === A ? cheap : undefined),
    ensureConversationModelSeeded: (id, value, label) => { models.seeded = [id, value, label]; seeded.set(id, value); }
  });
  for (const name of ['setLastSelectedAgentModel', 'setCurrentModelConfigByLabel', 'setModelForConversation', 'setModelConfigByLabelForConversation']) models[name] = () => forbidden.push(name);

  const listed = plain(bridge.models({ chatId: A }));
  assert.equal(listed.currentLabel, 'Cheap model');
  assert.deepEqual(listed.options, [
    { label: 'Cheap model', id: 'MODEL_CHEAP', disabled: false, selectable: true },
    { label: 'Pro (High)', id: 'MODEL_PRO_HIGH', disabled: false, selectable: true },
    { label: 'Alias only', id: 'Alias only', disabled: false, selectable: false }
  ]);

  assert.equal((await bridge.send({ chatId: A, text: 'm', modelLabel: 'Pro (High)' })).ok, true);
  assert.equal(resolveCalls.at(-1).modelConfigOverride, pro, 'the app per-turn override gets the picker entry itself');
  assert.equal(sendLog.at(-1).cascadeConfig.plannerConfig.planModel, 9);
  assert.equal((await bridge.send({ chatId: A, text: 'm' })).ok, true);
  assert.deepEqual(plain(resolveCalls.at(-1)), {}, 'no override without a choice');
  assert.equal((await bridge.send({ chatId: A, text: 'm', modelLabel: 'Alias only' })).code, 'model-unavailable');

  const created = plain(await bridge.create({ chatId: NEW1, callerId: A, projectId: 'p1', modelLabel: 'Pro (High)' }));
  assert.deepEqual(created, { ok: true, chatId: NEW1, modelSeeded: true });
  assert.deepEqual([...models.seeded], [NEW1, 9, undefined], 'only the new chat gets a model entry');
  assert.equal(startCalls[0].opts.conversationId, NEW1, 'the new-chat hook requests the chosen model');
  assert.equal((await bridge.create({ chatId: NEW2, callerId: A, modelLabel: 'Missing' })).code, 'model-unavailable');
  assert.deepEqual(forbidden, [], 'user default and per-chat setters are never called');
  assert.equal(seeded.has(A), false, 'the caller chat selection is untouched');
});

test('chat files never write user settings or model defaults', () => {
  for (const file of ['lib/agent-chats.mjs', 'lib/native-agent-chats.js', 'scripts/chat-mcp.mjs']) {
    const text = readFileSync(resolve(file), 'utf8');
    for (const re of [/setLastSelectedAgentModel|setCurrentModelConfigByLabel|setModelConfigByLabelForConversation|setModelForConversation/, /localStorage|sessionStorage|setPrefValue|storageService/, /settings\.set\(|'settings\.set'/, /mcp_config\.json/]) {
      assert.doesNotMatch(text, re, `${file} must not match ${re}`);
    }
  }
});

test('common spellings of the chat id are accepted and a missing id gets a clear error', async () => {
  assert.deepEqual(normalizeToolArgs({ chat_id: B, message: 'm' }), { chatId: B, message: 'm' });
  assert.deepEqual(normalizeToolArgs({ id: B }), { chatId: B });
  assert.deepEqual(normalizeToolArgs({ chatId: B, chat_id: D }), { chatId: B }, 'canonical name wins');
  assert.deepEqual(normalizeToolArgs({ from_chat_id: S }), { fromChatId: S });
  assert.equal(validateToolCall('chat_read', {}).code, 'invalid-arguments');
  assert.match(validateToolCall('chat_archive', {}).error, /chatId is required/);
  assert.equal(validateToolCall('chat_send', { chatId: B }).code, 'invalid-arguments');
  assert.equal(validateToolCall('chat_read', { chatId: B }), null);
  const seen = [];
  const server = createChatMcpServer({ writeMessage() {}, forward: async body => { seen.push(body.args); return { ok: true }; } });
  const reply = await server.handleToolCall({ name: 'chat_send', arguments: { chat_id: B, message: 'hi' } });
  assert.equal(reply.isError, false);
  assert.deepEqual(seen[0], { chatId: B, message: 'hi' });
  for (const tool of server.tools.filter(t => ['chat_send', 'chat_read', 'chat_archive'].includes(t.name))) {
    assert.ok(!(tool.inputSchema.required || []).includes('chatId'), 'schema must not reject the alias before the server maps it');
    assert.ok(tool.inputSchema.properties.chat_id, 'alias is declared');
  }
});

test('tool text and delivered messages tell agents not to answer bare acknowledgements', () => {
  assert.match(createChatMcpServer({ writeMessage() {} }).tools.find(t => t.name === 'chat_send').description, /needs no reply/);
  assert.match(formatAgentMessage({ fromId: A, toId: B, text: 'x' }), /needs no reply/);
  assert.match(formatCreatedMessage({ fromId: A, chatId: B, text: 'x' }), /needs no reply/);
});
