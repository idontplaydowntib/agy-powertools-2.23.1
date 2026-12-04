// MCP server for agent-to-agent chats. It validates each call and forwards it to the Powertools inspector
// sidecar over its loopback runtime endpoint; the sidecar owns all state and talks to the Antigravity window.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHAT_LIMITS, CHAT_TOOLS } from '../lib/agent-chats.mjs';
import { RUNTIME_CHAT_MAX_BYTES, runtimeRecords } from '../lib/runtime-control.mjs';

const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const CHAT_REQUEST_TIMEOUT_MS = 120_000;

function readPluginVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'package.json'), 'utf8'));
    if (typeof pkg?.version === 'string' && pkg.version.trim()) return pkg.version.trim();
  } catch {}
  return '0.0.0';
}

export const SERVER_INFO = { name: 'agy-powertools_chats', version: readPluginVersion() };

const WHEN_TO_USE = 'Use it only when the user asked you in this chat to work with other chats (for example "start a chat that does X", "ask the other chat", "coordinate with chat <id>"); do not start or message other chats on your own initiative. A message that only acknowledges (OK, done, thanks) needs no reply, so do not send one back.';
const MODEL_PARAM = {
  type: 'string',
  description: 'Optional. A model from chat_models: its id, its exact label, or its model name (case-insensitive). Unknown values are refused with the valid list. Omit to keep the current model.'
};
const STRENGTH_PARAM = {
  type: 'string',
  description: 'Optional. A strength the chosen (or current) model offers, as listed by chat_models, for example "High". Unknown or unsupported values are refused with the valid list.'
};
const FROM_CHAT_ID = {
  type: 'string',
  description: 'Optional. Your own chat id. Only needed when a chat tool reports that the calling chat could not be determined.'
};

export const TOOLS = [
  {
    name: 'chat_list',
    description: `List the Antigravity chats in the same project folder as this chat, with id, title, status (running or idle) and agentCreated (true when an agent made it with chat_create). The entry with you: true is this chat. ${WHEN_TO_USE}`,
    inputSchema: {
      type: 'object',
      properties: {
        includeArchived: { type: 'boolean', description: 'Also list archived chats.' },
        fromChatId: FROM_CHAT_ID
      },
      additionalProperties: false
    }
  },
  {
    name: 'chat_models',
    description: 'List the models and strengths the user can choose right now in Antigravity (from its own model picker), and which one this chat uses (current). Use the id, label or model name with a strength in chat_create or chat_send.',
    inputSchema: {
      type: 'object',
      properties: { fromChatId: FROM_CHAT_ID },
      additionalProperties: false
    }
  },
  {
    name: 'chat_create',
    description: `Create a new, normal Antigravity chat in the same project folder as this chat. It uses the user's permission settings and, unless you pass model or strength, the model this chat uses; a chosen model becomes the new chat's model. If you give a message, it is sent as the first user message, labeled as written by this chat, and the new chat starts working on it. Returns the new chat id. ${WHEN_TO_USE}`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: `Optional title shown in the sidebar (at most ${CHAT_LIMITS.titleChars} characters).` },
        message: { type: 'string', description: `Optional first message for the new chat (at most ${CHAT_LIMITS.messageChars} characters).` },
        model: MODEL_PARAM,
        strength: STRENGTH_PARAM,
        fromChatId: FROM_CHAT_ID
      },
      additionalProperties: false
    }
  },
  {
    name: 'chat_send',
    description: `Send a message to another chat in the same project folder. It arrives there as a normal user message labeled with this chat's id, so the receiver knows who wrote it. An idle chat starts working on it at once; a running chat gets it after its current turn ends and is never interrupted. model and strength apply to the turn this message starts only; the chat's own model selection and the user's defaults stay unchanged. Reply to agent messages only when they ask for an answer, and do not answer acknowledgements. ${WHEN_TO_USE}`,
    inputSchema: {
      type: 'object',
      properties: {
        chatId: { type: 'string', description: 'Id of the chat to message (from chat_list or chat_create).' },
        chat_id: { type: 'string', description: 'Alias of chatId. One of chatId or chat_id is required.' },
        message: { type: 'string', description: `The message (at most ${CHAT_LIMITS.messageChars} characters; for longer content write a file in the project folder and send its path).` },
        model: MODEL_PARAM,
        strength: STRENGTH_PARAM,
        fromChatId: FROM_CHAT_ID
      },
      required: ['message'],
      additionalProperties: false
    }
  },
  {
    name: 'chat_read',
    description: 'Read the latest messages of a chat in the same project folder: user messages and agent replies, oldest first. final: true marks a reply that ended a turn. Use it to check another chat\'s progress or answer.',
    inputSchema: {
      type: 'object',
      properties: {
        chatId: { type: 'string', description: 'Id of the chat to read.' },
        chat_id: { type: 'string', description: 'Alias of chatId. One of chatId or chat_id is required.' },
        limit: { type: 'integer', minimum: 1, maximum: CHAT_LIMITS.readMax, description: `How many recent messages to return (default ${CHAT_LIMITS.readDefault}).` },
        fromChatId: FROM_CHAT_ID
      },
      additionalProperties: false
    }
  },
  {
    name: 'chat_inbox',
    description: 'Read messages other agent chats sent to this chat. Messages already placed into this chat as user messages are marked alreadyInChat: true; messages that could not be placed are only here. Returned messages are marked read.',
    inputSchema: {
      type: 'object',
      properties: {
        includeRead: { type: 'boolean', description: 'Also return messages that were already read.' },
        limit: { type: 'integer', minimum: 1, maximum: CHAT_LIMITS.inboxMax, description: `How many messages to return (default ${CHAT_LIMITS.inboxDefault}).` },
        fromChatId: FROM_CHAT_ID
      },
      additionalProperties: false
    }
  },
  {
    name: 'chat_archive',
    description: `Archive (never delete) a chat that an agent created with chat_create. Chats the user started are always refused. ${WHEN_TO_USE}`,
    inputSchema: {
      type: 'object',
      properties: {
        chatId: { type: 'string', description: 'Id of the agent-created chat to archive.' },
        chat_id: { type: 'string', description: 'Alias of chatId. One of chatId or chat_id is required.' },
        fromChatId: FROM_CHAT_ID
      },
      additionalProperties: false
    }
  }
];

const fail = (code, error, extra = {}) => ({ ok: false, code, error, ...extra });

export function defaultDataDirs(env = process.env, home = homedir()) {
  const dirs = [join(home, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools')];
  for (const raw of [env.AGY_POWERTOOLS_DATA_DIR, env.PLUGIN_DATA]) {
    const dir = typeof raw === 'string' ? raw.trim() : '';
    if (dir && !dirs.some(d => resolve(d).toLowerCase() === resolve(dir).toLowerCase())) dirs.unshift(dir);
  }
  return dirs;
}

const pidOf = file => Number(String(file || '').match(/(?:^|[\\/])(\d+)-[\da-f-]+\.json$/)?.[1] || 0);
const isAlive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; } };

// Live runtime records, newest first.
export function liveRuntimes(dataDirs) {
  const out = [];
  for (const dir of dataDirs) {
    for (const record of runtimeRecords(join(dir, 'runtime'))) {
      const pid = pidOf(record.file);
      if (!pid || !isAlive(pid)) continue;
      let mtimeMs = 0;
      try { mtimeMs = statSync(record.file).mtimeMs; } catch {}
      out.push({ ...record, mtimeMs });
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

// Agents often write chat_id or id instead of chatId. Accept those spellings instead of failing the call.
const ID_ALIASES = Object.freeze({
  chatId: ['chat_id', 'chatID', 'id', 'conversationId', 'conversation_id', 'cascadeId', 'cascade_id'],
  fromChatId: ['from_chat_id', 'fromChatID']
});

export function normalizeToolArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args;
  const out = { ...args };
  for (const [canonical, aliases] of Object.entries(ID_ALIASES)) {
    for (const alias of aliases) {
      if (!Object.hasOwn(out, alias)) continue;
      // The canonical name wins when both are given.
      if (out[canonical] === undefined) out[canonical] = out[alias];
      delete out[alias];
    }
  }
  return out;
}

const CHAT_ID_TOOLS = new Set(['chat_send', 'chat_read', 'chat_archive']);

export function validateToolCall(name, args) {
  if (!CHAT_TOOLS.includes(name)) return fail('unknown-tool', `Unknown tool: ${name || '(none)'}`);
  if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args))) return fail('invalid-arguments', 'Arguments must be an object.');
  for (const key of ['message', 'title', 'chatId', 'fromChatId', 'model', 'strength']) {
    if (args?.[key] !== undefined && typeof args[key] !== 'string') return fail('invalid-arguments', `${key} must be a string.`);
  }
  if (CHAT_ID_TOOLS.has(name) && (typeof args?.chatId !== 'string' || !args.chatId.trim())) return fail('invalid-arguments', 'chatId is required (the id of the chat, from chat_list or chat_create).');
  if (name === 'chat_send' && typeof args?.message !== 'string') return fail('invalid-arguments', 'message is required.');
  if (typeof args?.message === 'string' && args.message.length > CHAT_LIMITS.messageChars) {
    return fail('message-too-large', `message is ${args.message.length} characters; the limit is ${CHAT_LIMITS.messageChars}. Put long content in a file inside the project folder and send its path instead.`);
  }
  return null;
}

export async function forwardToolCall(body, { dataDirs = defaultDataDirs(), fetchImpl = fetch, signal, timeoutMs = CHAT_REQUEST_TIMEOUT_MS } = {}) {
  const payload = JSON.stringify(body);
  if (Buffer.byteLength(payload, 'utf8') > RUNTIME_CHAT_MAX_BYTES) return fail('request-too-large', 'The tool call is too large.');
  const runtimes = liveRuntimes(dataDirs);
  if (!runtimes.length) return fail('powertools-not-running', 'The Powertools sidecar is not running. Open Antigravity with the Powertools plugin enabled and retry.');
  let last = null;
  for (const runtime of runtimes) {
    const timeout = AbortSignal.timeout(timeoutMs);
    let response;
    try {
      response = await fetchImpl(`http://127.0.0.1:${runtime.port}/chat`, {
        method: 'POST',
        headers: { authorization: `Bearer ${runtime.token}`, 'content-type': 'application/json' },
        body: payload,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      });
    } catch (error) {
      const code = error?.cause?.code || error?.code || '';
      last = fail('powertools-unreachable', `Could not reach the Powertools sidecar (${code || error?.name || 'error'}).`);
      // Only a refused connection proves nothing was started; any other failure may have had effects.
      if (code === 'ECONNREFUSED' || code === 'ECONNRESET') continue;
      return last;
    }
    if (response.status === 404) {
      try { await response.body?.cancel(); } catch {}
      last = fail('powertools-outdated', 'The running Powertools sidecar has no chat tools yet. Restart Antigravity once so it loads the updated plugin.');
      continue;
    }
    if (!response.ok) {
      try { await response.body?.cancel(); } catch {}
      return fail('powertools-error', `The Powertools sidecar answered HTTP ${response.status}.`);
    }
    let result;
    try { result = await response.json(); } catch { return fail('powertools-error', 'The Powertools sidecar returned an unreadable answer.'); }
    if (result?.code === 'ui-unavailable' && runtime !== runtimes.at(-1)) { last = result; continue; }
    return result && typeof result === 'object' ? result : fail('powertools-error', 'Empty answer from the Powertools sidecar.');
  }
  return last || fail('powertools-unreachable', 'Could not reach the Powertools sidecar.');
}

export function createChatMcpServer({ writeMessage, forward = forwardToolCall } = {}) {
  const inFlight = new Map();
  const write = typeof writeMessage === 'function' ? writeMessage : msg => { try { process.stdout.write(JSON.stringify(msg) + '\n'); } catch {} };
  const result = (id, value) => write({ jsonrpc: '2.0', id, result: value });
  const error = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });

  async function handleToolCall(params, signal) {
    const name = typeof params?.name === 'string' ? params.name : '';
    const args = normalizeToolArgs(params?.arguments === undefined ? {} : params.arguments);
    let payload = validateToolCall(name, args);
    if (!payload) {
      const meta = params?._meta && typeof params._meta === 'object' && !Array.isArray(params._meta) ? params._meta : null;
      try {
        payload = await forward({ tool: name, args, ...(meta ? { meta } : {}) }, { signal });
      } catch (err) {
        payload = fail('powertools-error', err?.message || String(err));
      }
    }
    return {
      isError: payload?.ok === false,
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }]
    };
  }

  async function dispatchMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) { error(null, -32600, 'Invalid Request'); return; }
    const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined;
    const method = typeof msg.method === 'string' ? msg.method : '';
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
    if (!hasId) {
      if (method === 'notifications/cancelled') {
        try { inFlight.get(params.requestId)?.abort(new Error('Cancelled by client')); } catch {}
      }
      return;
    }
    if (method === 'initialize') {
      const protocolVersion = typeof params.protocolVersion === 'string' && params.protocolVersion.trim() ? params.protocolVersion.trim() : '2024-11-05';
      result(msg.id, { protocolVersion, capabilities: { tools: {} }, serverInfo: SERVER_INFO });
      return;
    }
    if (method === 'ping') { result(msg.id, {}); return; }
    if (method === 'tools/list') { result(msg.id, { tools: TOOLS }); return; }
    if (method === 'tools/call') {
      const controller = new AbortController();
      inFlight.set(msg.id, controller);
      try {
        result(msg.id, await handleToolCall(params, controller.signal));
      } finally {
        inFlight.delete(msg.id);
      }
      return;
    }
    error(msg.id, -32601, `Method not found: ${method}`);
  }

  return { serverInfo: SERVER_INFO, tools: TOOLS, dispatchMessage, handleToolCall };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  const norm = p => { let r = p; try { r = realpathSync(p); } catch { r = resolve(p); } return process.platform === 'win32' ? r.toLowerCase() : r; };
  try { return norm(fileURLToPath(import.meta.url)) === norm(process.argv[1]); } catch { return false; }
}

function startStdioServer() {
  const server = createChatMcpServer();
  const pending = new Set();
  const track = parsed => {
    const task = server.dispatchMessage(parsed).catch(err => {
      if (parsed && Object.hasOwn(parsed, 'id')) {
        try { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, error: { code: -32603, message: err?.message || 'Internal error' } }) + '\n'); } catch {}
      }
    });
    pending.add(task);
    task.finally(() => pending.delete(task));
  };
  const parseLine = line => {
    try { return JSON.parse(line); } catch {
      try { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n'); } catch {}
      return undefined;
    }
  };
  process.stdout.on('error', () => {});
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    buffer += chunk;
    // A single JSON-RPC line is bounded; drop a runaway line instead of growing without limit.
    if (buffer.length > 4 * RUNTIME_CHAT_MAX_BYTES && !buffer.includes('\n')) buffer = '';
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      const parsed = parseLine(line);
      if (parsed !== undefined) track(parsed);
    }
  });
  process.stdin.on('end', () => {
    const line = buffer.trim();
    if (line) { const parsed = parseLine(line); if (parsed !== undefined) track(parsed); }
    Promise.allSettled([...pending]).finally(() => process.exit(0));
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => process.exit(0));
}

if (isMainModule()) startStdioServer();
