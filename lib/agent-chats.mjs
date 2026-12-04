// Agent-to-agent chats: the host-side service behind the chat_* MCP tools.
// The MCP server forwards each tool call to the inspector sidecar, which owns every file written here and
// talks to the Antigravity window through an injected page adapter ({ snapshot, call }).
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteFile } from './atomic-fs.mjs';

export const CHAT_TOOLS = Object.freeze(['chat_list', 'chat_models', 'chat_create', 'chat_send', 'chat_read', 'chat_inbox', 'chat_archive']);
export const CHAT_SERVER_KEY = 'chats';
export const CHAT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
export const MESSAGE_MARKER = '[Powertools agent message]';
export const CREATED_MARKER = '[Powertools agent chat]';
export const CHAT_LIMITS = Object.freeze({
  messageChars: 32_000,
  titleChars: 120,
  readDefault: 5,
  readMax: 20,
  readEntryChars: 8_000,
  readTotalChars: 48_000,
  inboxDefault: 20,
  inboxMax: 50,
  inboxPerChat: 200,
  inboxTotal: 1_000,
  inboxBytes: 4 * 1024 * 1024,
  inboxRetentionMs: 7 * 24 * 3600_000,
  logEntries: 500,
  logBytes: 512 * 1024,
  logRetentionMs: 14 * 24 * 3600_000,
  logPreviewChars: 1_000,
  registryEntries: 5_000,
  dedupeWindowMs: 30_000,
  requestBytes: 256 * 1024,
  listMax: 200,
  snapshotChats: 2_000,
  callerScanChats: 24,
  callerScanMaxAgeMs: 10 * 60_000
});

const LOG_KINDS = new Set(['message', 'created', 'archived']);
const DELIVERY_STATES = new Set(['pending', 'delivered', 'queued', 'inbox-only']);
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const LINE_BREAK_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const fail = (code, error, extra = {}) => ({ ok: false, code, error, ...extra });
const chatError = (code, message) => Object.assign(new Error(message), { code });

export function normalizeChatId(raw) {
  if (typeof raw !== 'string') return '';
  const id = raw.trim();
  return CHAT_ID_RE.test(id) ? id : '';
}

export function cleanTitle(raw) {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string') throw chatError('invalid-title', 'title must be a string.');
  return raw.replace(LINE_BREAK_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, CHAT_LIMITS.titleChars).trim();
}

export function cleanMessage(raw, { required = true } = {}) {
  if (raw === undefined || raw === null || raw === '') {
    if (required) throw chatError('message-required', 'message must be a non-empty string.');
    return '';
  }
  if (typeof raw !== 'string') throw chatError('invalid-message', 'message must be a string.');
  const text = raw.replace(/\r\n?/g, '\n').replace(CONTROL_RE, '');
  if (text.length > CHAT_LIMITS.messageChars) {
    throw chatError('message-too-large', `message is ${text.length} characters; the limit is ${CHAT_LIMITS.messageChars}. Put long content in a file inside the project folder and send its path instead.`);
  }
  if (required && !text.trim()) throw chatError('message-required', 'message must be a non-empty string.');
  return text;
}

// 2.23.1 has no separate strength setting: the picker lists each strength as its own model entry whose
// label ends in a parenthesized suffix, e.g. "Name (High)", grouped under one model name.
const STRENGTH_SUFFIX_RE = /\s*\(([^()]+)\)\s*$/;
const normChoice = value => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

export function splitModelLabel(label) {
  const text = String(label || '').trim();
  const m = text.match(STRENGTH_SUFFIX_RE);
  return m && m.index > 0 ? { base: text.slice(0, m.index).trim(), strength: m[1].trim() } : { base: text, strength: '' };
}

export function sanitizeModelList(raw) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!isPlainObject(item) || item.disabled === true || item.selectable === false) continue;
    const label = typeof item.label === 'string' ? item.label.replace(LINE_BREAK_RE, ' ').trim().slice(0, 200) : '';
    if (!label || seen.has(normChoice(label))) continue;
    seen.add(normChoice(label));
    const { base, strength } = splitModelLabel(label);
    out.push({ id: typeof item.id === 'string' && item.id ? item.id.slice(0, 200) : label, label, model: base, strength, ...(item.custom === true ? { custom: true } : {}) });
  }
  return out;
}

export function describeModels(list) {
  const groups = new Map();
  for (const option of list) {
    const key = normChoice(option.model);
    if (!groups.has(key)) groups.set(key, { model: option.model, strengths: [], options: [] });
    const group = groups.get(key);
    if (option.strength) group.strengths.push(option.strength);
    group.options.push({ id: option.id, label: option.label, ...(option.strength ? { strength: option.strength } : {}) });
  }
  return [...groups.values()];
}

// Resolves an agent's model/strength request against the live list; never falls back silently.
export function resolveModelChoice(list, { model = '', strength = '', currentLabel = '' } = {}) {
  const wantModel = normChoice(model);
  const wantStrength = normChoice(strength);
  if (!wantModel && !wantStrength) return null;
  const groups = describeModels(list);
  const groupOf = option => list.filter(o => normChoice(o.model) === normChoice(option.model));
  const modelNames = () => groups.map(g => (g.strengths.length ? `${g.model} [${g.strengths.join(', ')}]` : g.model)).join('; ');
  let picked = null;
  let group = null;
  if (wantModel) {
    picked = list.find(o => normChoice(o.id) === wantModel || normChoice(o.label) === wantModel) || null;
    group = picked ? groupOf(picked) : list.filter(o => normChoice(o.model) === wantModel);
    if (!group.length) throw chatError('unknown-model', `Unknown model "${model}". Available models: ${modelNames() || 'none'}.`);
  } else {
    picked = list.find(o => normChoice(o.label) === normChoice(currentLabel)) || null;
    if (!picked) throw chatError('unknown-model', `The chat's current model is not in the selectable list, so pass model too. Available models: ${modelNames() || 'none'}.`);
    group = groupOf(picked);
  }
  if (wantStrength) {
    const allStrengths = [...new Set(list.map(o => o.strength).filter(Boolean))];
    if (!allStrengths.some(s => normChoice(s) === wantStrength)) {
      throw chatError('unknown-strength', `Unknown strength "${strength}". Strengths offered by the available models: ${allStrengths.join(', ') || 'none'}.`);
    }
    const match = group.find(o => normChoice(o.strength) === wantStrength);
    const offered = group.map(o => o.strength).filter(Boolean);
    if (!match) throw chatError('strength-not-offered', `${group[0].model} does not offer strength "${strength}". It offers: ${offered.join(', ') || 'no strength choices'}.`);
    picked = match;
  } else if (!picked) {
    if (group.length !== 1) {
      throw chatError('strength-required', `${group[0].model} comes in several strengths (${group.map(o => o.strength || o.label).join(', ')}); pass strength or the full model label.`);
    }
    picked = group[0];
  }
  return { id: picked.id, label: picked.label, model: picked.model, strength: picked.strength };
}

function cleanChoice(raw, name) {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string') throw chatError(`invalid-${name}`, `${name} must be a string.`);
  const value = raw.replace(LINE_BREAK_RE, ' ').trim();
  if (value.length > 200) throw chatError(`invalid-${name}`, `${name} is too long.`);
  return value;
}

function boundedInt(raw, fallback, min, max) {
  const num = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(num)));
}

const quoteTitle = title => String(title || '').replaceAll('"', "'").slice(0, 80);

export function formatAgentMessage({ fromId, fromTitle = '', toId, text }) {
  const who = fromTitle ? `agent chat ${fromId} ("${quoteTitle(fromTitle)}")` : `agent chat ${fromId}`;
  return `${MESSAGE_MARKER} From ${who} to this chat (${toId}). Written by another agent through the Powertools chat tools, not typed by the user. If it asks for an answer, reply with chat_send to chat ${fromId}. A message that only acknowledges (OK, done, thanks) needs no reply.\n\n${text}`;
}

export function formatCreatedMessage({ fromId, fromTitle = '', chatId, text }) {
  const who = fromTitle ? `agent chat ${fromId} ("${quoteTitle(fromTitle)}")` : `agent chat ${fromId}`;
  return `${CREATED_MARKER} This chat (${chatId}) was created by ${who} with the Powertools chat_create tool. The message below was written by that agent, not typed by the user. If it asks for an answer, reply with chat_send to chat ${fromId}. A message that only acknowledges (OK, done, thanks) needs no reply.\n\n${text}`;
}

// A first user message written by these tools, for the archive cross-check against the transcript.
export function isToolWrittenFirstMessage(content, chatId) {
  const text = typeof content === 'string' ? content : '';
  return text.includes(`${CREATED_MARKER} This chat (${chatId})`) || (text.includes(MESSAGE_MARKER) && text.includes(`to this chat (${chatId})`));
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).filter(k => value[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

function decodeMaybeJson(value) {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']')) || (t.startsWith('"') && t.endsWith('"'))) {
    try { return JSON.parse(t); } catch {}
  }
  return value;
}

const isChatServerName = name => name === CHAT_SERVER_KEY || name.endsWith(`_${CHAT_SERVER_KEY}`) || name.endsWith(`/${CHAT_SERVER_KEY}`) || name.endsWith(`:${CHAT_SERVER_KEY}`);

// One planner tool call as {tool, args} when it is a call to this plugin's chat server.
export function extractChatToolCall(tc) {
  if (!isPlainObject(tc)) return null;
  const name = String(tc.name || '').trim().toLowerCase();
  if (!name) return null;
  let args = decodeMaybeJson(tc.args);
  if (!isPlainObject(args)) args = {};
  if (name === 'call_mcp_tool' || name.endsWith(':call_mcp_tool') || name.endsWith('_call_mcp_tool')) {
    const server = String(decodeMaybeJson(args.ServerName ?? args.serverName ?? args.server_name ?? '') || '').trim().toLowerCase();
    const tool = String(decodeMaybeJson(args.ToolName ?? args.toolName ?? args.tool_name ?? '') || '').trim().toLowerCase();
    if (!isChatServerName(server) || !CHAT_TOOLS.includes(tool)) return null;
    const inner = decodeMaybeJson(args.Arguments ?? args.arguments ?? {});
    return { tool, args: isPlainObject(inner) ? inner : {} };
  }
  for (const tool of CHAT_TOOLS) {
    if (name === tool || (name.endsWith(`_${tool}`) && name.includes(CHAT_SERVER_KEY))) return { tool, args };
  }
  return null;
}

// Chat tool calls of the newest planner step that have not produced a result line yet.
export function inFlightChatCalls(steps) {
  let results = 0;
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    const type = String(step?.type || '');
    if (type === 'PLANNER_RESPONSE') {
      const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
      if (!calls.length || results >= calls.length) return [];
      return calls.map(extractChatToolCall).filter(Boolean);
    }
    if (type === 'GENERIC' || type === 'ERROR_MESSAGE') results += 1;
    else if (type === 'USER_INPUT') return [];
  }
  return [];
}

// 3: identical arguments, 2: every shared field equal, 1: same tool only, 0: a shared field differs.
export function argumentMatchScore(received, recorded) {
  const a = isPlainObject(received) ? received : {};
  const b = isPlainObject(recorded) ? recorded : {};
  if (canonical(a) === canonical(b)) return 3;
  let shared = 0;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[key], y = b[key];
    if (x === undefined || y === undefined) continue;
    shared += 1;
    if (typeof x === 'string' || typeof y === 'string') {
      if (String(x).replace(/\r\n?/g, '\n').trim() !== String(y).replace(/\r\n?/g, '\n').trim()) return 0;
    } else if (canonical(x) !== canonical(y) && String(x) !== String(y)) return 0;
  }
  return shared > 0 ? 2 : 1;
}

function readFileSlice(filePath, start, length) {
  let fd = null;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(length);
    const read = readSync(fd, buf, 0, length, start);
    return buf.subarray(0, read).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== null) try { closeSync(fd); } catch {}
  }
}

function parseLines(text, { dropFirst = false, dropLast = false } = {}) {
  const lines = text.split('\n');
  if (dropFirst && lines.length) lines.shift();
  if (dropLast && lines.length) lines.pop();
  const out = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    try {
      const obj = JSON.parse(t);
      if (isPlainObject(obj)) out.push(obj);
    } catch {}
  }
  return out;
}

export function transcriptPathFor(appDataDir, chatId) {
  const logs = join(appDataDir, 'brain', chatId, '.system_generated', 'logs');
  for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
    const file = join(logs, name);
    if (existsSync(file)) return file;
  }
  return '';
}

// Complete lines from the end of a transcript, widening the window until it holds a planner step.
function readTranscriptTail(filePath, { needPlanner = false, maxBytes = 2 * 1024 * 1024 } = {}) {
  let size = 0;
  try { size = statSync(filePath).size; } catch { return []; }
  if (!size) return [];
  for (const window of [64 * 1024, 512 * 1024, maxBytes]) {
    const length = Math.min(size, window);
    const start = size - length;
    const steps = parseLines(readFileSlice(filePath, start, length), { dropFirst: start > 0 });
    if (!needPlanner || start === 0 || steps.some(s => s.type === 'PLANNER_RESPONSE')) return steps;
    if (length === size) return steps;
  }
  return [];
}

export function firstUserInput(filePath, maxBytes = 1024 * 1024) {
  let size = 0;
  try { size = statSync(filePath).size; } catch { return null; }
  const length = Math.min(size, maxBytes);
  const steps = parseLines(readFileSlice(filePath, 0, length), { dropLast: length < size });
  return steps.find(s => s.type === 'USER_INPUT') || null;
}

export function readChatReplies(appDataDir, chatId, { limit = CHAT_LIMITS.readDefault } = {}) {
  const file = transcriptPathFor(appDataDir, chatId);
  if (!file) return { entries: [], truncated: false, transcript: false };
  const byStep = new Map();
  for (const step of readTranscriptTail(file)) {
    if (step.type !== 'USER_INPUT' && step.type !== 'PLANNER_RESPONSE') continue;
    if (typeof step.content !== 'string' || !step.content.trim()) continue;
    const key = Number.isInteger(step.step_index) ? step.step_index : `i${byStep.size}`;
    byStep.delete(key);
    byStep.set(key, step);
  }
  let picked = [...byStep.values()].slice(-limit);
  let truncated = false;
  let entries = picked.map(step => {
    const text = step.content.trim();
    const capped = text.length > CHAT_LIMITS.readEntryChars;
    if (capped) truncated = true;
    return {
      role: step.type === 'USER_INPUT' ? 'user' : 'agent',
      step: Number.isInteger(step.step_index) ? step.step_index : null,
      at: typeof step.created_at === 'string' ? step.created_at : '',
      ...(step.type === 'PLANNER_RESPONSE' ? { final: !(Array.isArray(step.tool_calls) && step.tool_calls.length) } : {}),
      text: capped ? `${text.slice(0, CHAT_LIMITS.readEntryChars)}\n[truncated]` : text
    };
  });
  let total = entries.reduce((sum, e) => sum + e.text.length, 0);
  while (entries.length > 1 && total > CHAT_LIMITS.readTotalChars) {
    total -= entries[0].text.length;
    entries = entries.slice(1);
    truncated = true;
  }
  return { entries, truncated, transcript: true };
}

export function normalizeFolderUri(raw) {
  if (typeof raw !== 'string') return '';
  let uri = raw.trim();
  if (!/^file:\/\//i.test(uri)) return '';
  try { uri = decodeURIComponent(uri); } catch {}
  uri = uri.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^file:\/\/\/[a-z]:/i.test(uri) || process.platform === 'win32' ? uri.toLowerCase() : uri;
}

export function folderOf(chat) {
  return {
    uri: normalizeFolderUri(chat?.folderUri || chat?.uri || ''),
    projectId: typeof chat?.projectId === 'string' ? chat.projectId : '',
    environmentId: typeof chat?.environmentId === 'string' ? chat.environmentId : ''
  };
}

// Two chats share a project folder when their workspace folder matches, or, without folder data, their project environment.
export function sameFolder(a, b) {
  if (a.uri && b.uri) return a.uri === b.uri;
  if (a.projectId || b.projectId) {
    return a.projectId === b.projectId && (!a.environmentId || !b.environmentId || a.environmentId === b.environmentId);
  }
  return !a.uri && !b.uri;
}

function folderName(folder) {
  if (folder.uri) return folder.uri.split('/').filter(Boolean).pop() || '';
  return '';
}

function sanitizeSnapshotChat(raw) {
  if (!isPlainObject(raw)) return null;
  const id = normalizeChatId(raw.id);
  if (!id) return null;
  const str = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
  return {
    id,
    title: str(raw.title, 200).replace(LINE_BREAK_RE, ' ').trim(),
    archived: raw.archived === true,
    running: raw.running === true,
    isChild: raw.isChild === true,
    parentId: normalizeChatId(raw.parentId),
    projectId: str(raw.projectId, 200),
    environmentId: str(raw.environmentId, 200),
    folderUri: str(raw.folderUri, 2048),
    sectionId: str(raw.sectionId, 2048),
    updatedAtMs: Number.isFinite(raw.updatedAtMs) ? raw.updatedAtMs : 0
  };
}

function hmacKey(dir) {
  const file = join(dir, 'registry.key');
  try {
    const hex = readFileSync(file, 'utf8').trim();
    if (/^[a-f0-9]{64}$/.test(hex)) return Buffer.from(hex, 'hex');
  } catch {}
  const key = randomBytes(32);
  atomicWriteFile(file, key.toString('hex'), { mode: 0o600, dirMode: 0o700 });
  return key;
}

// Chats created through chat_create. Only the host writes entries, with ids it generated itself; each entry
// is signed with a local key so a hand-edited record does not authorize chat_archive.
export function createChatRegistry(dir, { now = () => Date.now() } = {}) {
  const file = join(dir, 'registry.json');
  let key = null;
  let cache = null;
  let stamp = '';
  const keyBytes = () => (key ||= hmacKey(dir));
  const sign = entry => createHmac('sha256', keyBytes())
    .update(canonical([entry.id, entry.createdBy, entry.createdAt, entry.folder?.uri || '', entry.folder?.projectId || '', entry.folder?.environmentId || '']))
    .digest('hex');
  const validSig = entry => {
    if (typeof entry?.sig !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sig)) return false;
    const expected = Buffer.from(sign(entry), 'hex');
    return timingSafeEqual(expected, Buffer.from(entry.sig, 'hex'));
  };
  const fileStamp = () => { try { const st = statSync(file); return `${st.size}:${st.mtimeMs}`; } catch { return 'none'; } };
  const load = () => {
    const current = fileStamp();
    if (cache && current === stamp) return cache;
    let entries = {};
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (isPlainObject(parsed?.chats)) entries = parsed.chats;
    } catch {}
    cache = entries;
    stamp = current;
    return cache;
  };
  const save = entries => {
    const list = Object.values(entries);
    if (list.length > CHAT_LIMITS.registryEntries) {
      const order = list.sort((x, y) => (Number(Boolean(y.archivedAt)) - Number(Boolean(x.archivedAt))) || (x.createdAt - y.createdAt));
      for (const entry of order.slice(0, list.length - CHAT_LIMITS.registryEntries)) delete entries[entry.id];
    }
    atomicWriteFile(file, JSON.stringify({ version: 1, chats: entries }), { mode: 0o600, dirMode: 0o700 });
    cache = entries;
    stamp = fileStamp();
  };
  return {
    get(id) {
      const entry = load()[id];
      return entry && entry.id === id && validSig(entry) ? entry : null;
    },
    has(id) { return Boolean(this.get(id)); },
    addPending({ id, createdBy, folder, title }) {
      const entries = { ...load() };
      const entry = { id, createdBy, createdAt: now(), folder: { uri: folder.uri || '', projectId: folder.projectId || '', environmentId: folder.environmentId || '' }, title: title || '', state: 'pending', archivedAt: 0 };
      entry.sig = sign(entry);
      entries[id] = entry;
      save(entries);
      return entry;
    },
    markCreated(id, actualId = id) {
      const entries = { ...load() };
      const entry = entries[id];
      if (!entry || !validSig(entry)) return null;
      let next = { ...entry, state: 'created' };
      if (actualId !== id) {
        delete entries[id];
        next = { ...next, id: actualId };
        next.sig = sign(next);
      }
      entries[next.id] = next;
      save(entries);
      return next;
    },
    remove(id) {
      const entries = { ...load() };
      if (!entries[id]) return false;
      delete entries[id];
      save(entries);
      return true;
    },
    markArchived(id) {
      const entries = { ...load() };
      const entry = entries[id];
      if (!entry || !validSig(entry)) return null;
      entries[id] = { ...entry, archivedAt: now() };
      save(entries);
      return entries[id];
    },
    list() { return Object.values(load()).filter(e => validSig(e)); }
  };
}

// Messages addressed to a chat, so a receiver can pull what could not be pushed into its chat.
export function createChatInbox(dir, { now = () => Date.now() } = {}) {
  const file = join(dir, 'inbox.json');
  const load = () => {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      return Array.isArray(parsed?.messages) ? parsed.messages.filter(m => isPlainObject(m) && normalizeChatId(m.to) && normalizeChatId(m.from)) : [];
    } catch { return []; }
  };
  const prune = messages => {
    const cutoff = now() - CHAT_LIMITS.inboxRetentionMs;
    let kept = messages.filter(m => Number(m.createdAt) >= cutoff);
    const perChat = new Map();
    for (const m of kept) perChat.set(m.to, (perChat.get(m.to) || 0) + 1);
    const dropOldest = (list, shouldDrop) => {
      const byAge = [...list].sort((a, b) => (Number(Boolean(b.readAt)) - Number(Boolean(a.readAt))) || (a.createdAt - b.createdAt));
      const drop = new Set();
      for (const m of byAge) if (shouldDrop(m, drop)) drop.add(m.id);
      return list.filter(m => !drop.has(m.id));
    };
    kept = dropOldest(kept, m => {
      const count = perChat.get(m.to) || 0;
      if (count <= CHAT_LIMITS.inboxPerChat) return false;
      perChat.set(m.to, count - 1);
      return true;
    });
    let excess = kept.length - CHAT_LIMITS.inboxTotal;
    kept = dropOldest(kept, () => excess-- > 0);
    let bytes = Buffer.byteLength(JSON.stringify(kept), 'utf8');
    if (bytes > CHAT_LIMITS.inboxBytes) {
      kept = dropOldest(kept, m => {
        if (bytes <= CHAT_LIMITS.inboxBytes) return false;
        bytes -= Buffer.byteLength(JSON.stringify(m), 'utf8') + 1;
        return true;
      });
    }
    return kept;
  };
  const save = messages => {
    atomicWriteFile(file, JSON.stringify({ version: 1, messages: prune(messages) }), { mode: 0o600, dirMode: 0o700 });
  };
  return {
    add({ id = randomUUID(), from, to, fromTitle = '', text, delivery = 'pending' }) {
      const message = { id, from, to, fromTitle: String(fromTitle || '').slice(0, 200), createdAt: now(), delivery: DELIVERY_STATES.has(delivery) ? delivery : 'pending', readAt: 0, text: String(text || '').slice(0, CHAT_LIMITS.messageChars) };
      save([...load(), message]);
      return message;
    },
    update(id, patch) {
      const messages = load();
      const index = messages.findIndex(m => m.id === id);
      if (index < 0) return null;
      const next = { ...messages[index] };
      if (DELIVERY_STATES.has(patch.delivery)) next.delivery = patch.delivery;
      if (Number.isFinite(patch.readAt)) next.readAt = patch.readAt;
      if (typeof patch.error === 'string') next.error = patch.error.slice(0, 300);
      messages[index] = next;
      save(messages);
      return next;
    },
    take(chatId, { includeRead = false, limit = CHAT_LIMITS.inboxDefault } = {}) {
      const messages = load();
      const mine = messages.filter(m => m.to === chatId && (includeRead || !m.readAt)).sort((a, b) => a.createdAt - b.createdAt);
      const picked = mine.slice(-limit);
      const pickedIds = new Set(picked.map(m => m.id));
      const at = now();
      let changed = false;
      for (const m of messages) {
        if (pickedIds.has(m.id) && !m.readAt) { m.readAt = at; changed = true; }
      }
      if (changed) save(messages);
      const remainingUnread = messages.filter(m => m.to === chatId && !m.readAt).length;
      return { messages: picked, remainingUnread };
    },
    unreadCount(chatId) { return load().filter(m => m.to === chatId && !m.readAt).length; },
    all() { return load(); }
  };
}

export function sanitizeActivityEntry(raw, { now = Date.now() } = {}) {
  if (!isPlainObject(raw) || !LOG_KINDS.has(raw.kind)) return null;
  const id = value => normalizeChatId(value);
  const preview = typeof raw.preview === 'string' ? raw.preview.replace(/\r\n?/g, '\n').replace(CONTROL_RE, '') : '';
  const entry = {
    at: Number.isFinite(raw.at) ? raw.at : now,
    kind: raw.kind,
    from: id(raw.from),
    ...(id(raw.to) ? { to: id(raw.to) } : {}),
    ...(id(raw.chatId) ? { chatId: id(raw.chatId) } : {}),
    ...(typeof raw.title === 'string' && raw.title.trim() ? { title: raw.title.replace(LINE_BREAK_RE, ' ').trim().slice(0, CHAT_LIMITS.titleChars) } : {}),
    ...(typeof raw.fromTitle === 'string' && raw.fromTitle.trim() ? { fromTitle: raw.fromTitle.replace(LINE_BREAK_RE, ' ').trim().slice(0, CHAT_LIMITS.titleChars) } : {}),
    ...(preview ? { preview: preview.length > CHAT_LIMITS.logPreviewChars ? `${preview.slice(0, CHAT_LIMITS.logPreviewChars)}…` : preview } : {}),
    ...(DELIVERY_STATES.has(raw.delivery) ? { delivery: raw.delivery } : {}),
    ...(typeof raw.model === 'string' && raw.model.trim() ? { model: raw.model.replace(LINE_BREAK_RE, ' ').trim().slice(0, CHAT_LIMITS.titleChars) } : {}),
    ...(typeof raw.strength === 'string' && raw.strength.trim() ? { strength: raw.strength.replace(LINE_BREAK_RE, ' ').trim().slice(0, 40) } : {})
  };
  if (!entry.from) return null;
  if (entry.kind === 'message' && !entry.to) return null;
  if (entry.kind !== 'message' && !entry.chatId) return null;
  return entry;
}

// Local record for the Powertools "Agent chats" section: agent-to-agent messages and agent-created or archived chats only.
export function createChatActivityLog(dir, { now = () => Date.now() } = {}) {
  const file = join(dir, 'activity.jsonl');
  const readAll = () => {
    try {
      return readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
    } catch { return []; }
  };
  const rewrite = entries => {
    let kept = entries.slice(-CHAT_LIMITS.logEntries);
    let text = kept.map(e => JSON.stringify(e)).join('\n') + (kept.length ? '\n' : '');
    while (kept.length > 1 && Buffer.byteLength(text, 'utf8') > CHAT_LIMITS.logBytes) {
      kept = kept.slice(1);
      text = kept.map(e => JSON.stringify(e)).join('\n') + '\n';
    }
    atomicWriteFile(file, text, { mode: 0o600, dirMode: 0o700 });
  };
  const fresh = entries => entries.filter(e => Number(e.at) >= now() - CHAT_LIMITS.logRetentionMs);
  return {
    append(raw) {
      const entry = sanitizeActivityEntry(raw, { now: now() });
      if (!entry) return null;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      appendFileSync(file, JSON.stringify(entry) + '\n', { encoding: 'utf8', mode: 0o600 });
      try {
        const st = statSync(file);
        const all = readAll();
        if (all.length > CHAT_LIMITS.logEntries || st.size > CHAT_LIMITS.logBytes || (all.length && Number(all[0].at) < now() - CHAT_LIMITS.logRetentionMs)) rewrite(fresh(all));
      } catch {}
      return entry;
    },
    read({ limit = 200 } = {}) {
      const items = fresh(readAll()).map(e => sanitizeActivityEntry(e, { now: now() })).filter(Boolean);
      return items.slice(-Math.max(1, Math.min(CHAT_LIMITS.logEntries, limit))).reverse();
    },
    clear() { atomicWriteFile(file, '', { mode: 0o600, dirMode: 0o700 }); }
  };
}

export function createAgentChatService({
  dataDir,
  appDataDir,
  page,
  now = () => Date.now(),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  newChatId = () => randomUUID(),
  callerRetryDelays = [0, 200, 500, 900]
} = {}) {
  if (!dataDir) throw new Error('dataDir is required');
  const dir = join(dataDir, 'agent-chats');
  const registry = createChatRegistry(dir, { now });
  const inbox = createChatInbox(dir, { now });
  const activity = createChatActivityLog(dir, { now });
  const recentSends = new Map();

  async function loadSnapshot() {
    let windows;
    try { windows = await page.snapshot(); } catch (error) { windows = [{ ok: false, error: error?.message || String(error) }]; }
    const byId = new Map();
    const usable = (Array.isArray(windows) ? windows : []).filter(w => w?.ok && Array.isArray(w.chats));
    for (const win of usable) {
      for (const raw of win.chats.slice(0, CHAT_LIMITS.snapshotChats)) {
        const chat = sanitizeSnapshotChat(raw);
        if (chat && !byId.has(chat.id)) byId.set(chat.id, { ...chat, windowKey: win.key });
      }
    }
    if (!usable.length) {
      const reason = (Array.isArray(windows) ? windows : []).map(w => w?.error || w?.code).find(Boolean) || 'no window';
      throw chatError('ui-unavailable', `No Antigravity window with Powertools is ready (${String(reason).slice(0, 160)}). Open the Antigravity window, make sure Powertools is enabled, and retry.`);
    }
    const rootOf = id => {
      let current = id;
      for (let depth = 0; depth < 8; depth++) {
        const parent = byId.get(current)?.parentId;
        if (!parent || parent === current || !byId.has(parent)) break;
        current = parent;
      }
      return current;
    };
    return { byId, rootOf };
  }

  const folderFor = chat => {
    const own = folderOf(chat);
    if (own.uri || own.projectId) return own;
    const entry = registry.get(chat.id);
    return entry?.folder ? { uri: entry.folder.uri || '', projectId: entry.folder.projectId || '', environmentId: entry.folder.environmentId || '' } : own;
  };

  function scanTranscriptCallers(tool, args, snap) {
    const nowMs = now();
    const candidates = [...snap.byId.values()]
      .filter(c => c.running || nowMs - c.updatedAtMs <= CHAT_LIMITS.callerScanMaxAgeMs)
      .sort((a, b) => (Number(b.running) - Number(a.running)) || (b.updatedAtMs - a.updatedAtMs))
      .slice(0, CHAT_LIMITS.callerScanChats);
    const matches = [];
    for (const chat of candidates) {
      const file = transcriptPathFor(appDataDir, chat.id);
      if (!file) continue;
      try {
        if (nowMs - statSync(file).mtimeMs > CHAT_LIMITS.callerScanMaxAgeMs) continue;
      } catch { continue; }
      let best = 0;
      for (const call of inFlightChatCalls(readTranscriptTail(file, { needPlanner: true }))) {
        if (call.tool !== tool) continue;
        best = Math.max(best, argumentMatchScore(args, call.args));
      }
      if (best > 0) matches.push({ id: snap.rootOf(chat.id), score: best });
    }
    const top = matches.reduce((max, m) => Math.max(max, m.score), 0);
    return [...new Set(matches.filter(m => m.score === top).map(m => m.id))];
  }

  async function resolveCaller(tool, args, meta, snap) {
    for (const raw of [meta?.conversationId, meta?.cascadeId, meta?.parentConversationId, meta?.chatId]) {
      const id = normalizeChatId(raw);
      if (id && snap.byId.has(id)) return { id: snap.rootOf(id), source: 'meta' };
    }
    const declared = normalizeChatId(args.fromChatId);
    let found = [];
    for (const delay of callerRetryDelays) {
      if (delay > 0) await sleep(delay);
      found = scanTranscriptCallers(tool, args, snap);
      if (found.length) break;
    }
    if (found.length === 1) return { id: found[0], source: 'transcript' };
    if (found.length > 1) {
      if (declared && found.includes(snap.rootOf(declared))) return { id: snap.rootOf(declared), source: 'transcript+declared' };
      throw chatError('caller-ambiguous', 'Several chats made the same call at once, so the calling chat is ambiguous. Retry with fromChatId set to your own chat id.');
    }
    if (declared) {
      const chat = snap.byId.get(declared);
      if (chat && !chat.archived && (chat.running || now() - chat.updatedAtMs <= 120_000)) return { id: snap.rootOf(declared), source: 'declared' };
      throw chatError('caller-unverified', `fromChatId ${declared} is not a chat that is running right now, so it cannot be the caller.`);
    }
    const running = [...new Set([...snap.byId.values()].filter(c => c.running && !c.archived).map(c => snap.rootOf(c.id)))];
    if (running.length === 1) return { id: running[0], source: 'single-running' };
    throw chatError('caller-unknown', 'Could not determine which chat is calling. Retry once; if it still fails, pass fromChatId with your own chat id (the folder name of your artifacts directory under .gemini/antigravity/brain, or the id shown in the header of messages you received).');
  }

  const requireChat = (snap, id, label = 'chatId') => {
    const chatId = normalizeChatId(id);
    if (!chatId) throw chatError('invalid-chat-id', `${label} must be a chat id (letters, digits, "-" or "_", at most 128 characters).`);
    const chat = snap.byId.get(chatId);
    if (!chat) throw chatError('chat-not-found', `No chat with id ${chatId} exists in the open Antigravity window.`);
    if (chat.isChild) throw chatError('not-a-chat', `${chatId} is a child run inside another chat, not a top-level chat, so these tools do not manage it.`);
    return chat;
  };

  const requireSameFolder = (callerChat, target) => {
    if (target.id === callerChat.id) return;
    if (!sameFolder(folderFor(callerChat), folderFor(target))) {
      throw chatError('other-folder', `Chat ${target.id} is in a different project folder than the calling chat; these tools only work within one folder.`);
    }
  };

  async function withCaller(tool, args, meta, run) {
    const snap = await loadSnapshot();
    const caller = await resolveCaller(tool, args, meta, snap);
    const callerChat = snap.byId.get(caller.id);
    if (!callerChat) throw chatError('caller-unknown', 'The calling chat is not visible in the Antigravity window.');
    return run({ snap, caller, callerChat });
  }

  const callerInfo = caller => ({ id: caller.id, source: caller.source });

  async function pageCall(chat, op, payload) {
    let result;
    try {
      result = await page.call(chat.windowKey, op, payload);
    } catch (error) {
      return fail('page-error', error?.message || String(error));
    }
    if (!isPlainObject(result)) return fail('page-error', 'The Antigravity window returned no result.');
    return result;
  }

  async function deliver({ target, text, projectId, modelLabel = '' }) {
    return pageCall(target, 'send', { chatId: target.id, text, projectId: projectId || '', ...(modelLabel ? { modelLabel } : {}) });
  }

  // The model list comes from the window that shows the chat; currentLabel is that chat's model.
  async function loadModels(chat, chatId) {
    const res = await pageCall(chat, 'models', { chatId });
    if (!res.ok) throw chatError(res.code || 'models-unavailable', res.error || 'Could not read the model list from Antigravity.');
    return { list: sanitizeModelList(res.options), currentLabel: typeof res.currentLabel === 'string' ? res.currentLabel : '' };
  }

  async function chooseModel(chat, chatId, args) {
    const model = cleanChoice(args.model, 'model');
    const strength = cleanChoice(args.strength, 'strength');
    if (!model && !strength) return null;
    const { list, currentLabel } = await loadModels(chat, chatId);
    return resolveModelChoice(list, { model, strength, currentLabel });
  }

  const modelInfo = choice => (choice ? { label: choice.label, model: choice.model, ...(choice.strength ? { strength: choice.strength } : {}) } : 'inherited');

  const handlers = {
    async chat_list(args, meta) {
      return withCaller('chat_list', args, meta, ({ snap, caller, callerChat }) => {
        const folder = folderFor(callerChat);
        const includeArchived = args.includeArchived === true;
        const chats = [...snap.byId.values()]
          .filter(c => !c.isChild && (includeArchived || !c.archived || c.id === caller.id) && sameFolder(folder, folderFor(c)))
          .sort((a, b) => (Number(b.id === caller.id) - Number(a.id === caller.id)) || (b.updatedAtMs - a.updatedAtMs))
          .slice(0, CHAT_LIMITS.listMax)
          .map(c => {
            const entry = registry.get(c.id);
            return {
              id: c.id,
              title: c.title,
              status: c.running ? 'running' : 'idle',
              agentCreated: Boolean(entry),
              ...(entry ? { createdBy: entry.createdBy } : {}),
              ...(c.archived ? { archived: true } : {}),
              ...(c.id === caller.id ? { you: true } : {}),
              ...(c.updatedAtMs ? { updatedAt: new Date(c.updatedAtMs).toISOString() } : {})
            };
          });
        return {
          ok: true,
          you: { id: caller.id, title: callerChat.title },
          folder: { name: folderName(folder), ...(folder.projectId ? { projectId: folder.projectId } : {}) },
          chats,
          unreadInbox: inbox.unreadCount(caller.id),
          caller: callerInfo(caller)
        };
      });
    },

    async chat_models(args, meta) {
      return withCaller('chat_models', args, meta, async ({ caller, callerChat }) => {
        const { list, currentLabel } = await loadModels(callerChat, caller.id);
        const current = list.find(o => o.label.toLowerCase() === currentLabel.toLowerCase()) || null;
        return {
          ok: true,
          current: current ? { id: current.id, label: current.label, model: current.model, ...(current.strength ? { strength: current.strength } : {}) } : null,
          models: describeModels(list),
          caller: callerInfo(caller)
        };
      });
    },

    async chat_create(args, meta) {
      const title = cleanTitle(args.title);
      const message = cleanMessage(args.message, { required: false });
      return withCaller('chat_create', args, meta, async ({ caller, callerChat }) => {
        const folder = folderFor(callerChat);
        const choice = await chooseModel(callerChat, caller.id, args);
        const modelLabel = choice?.label || '';
        const chatId = newChatId();
        if (!normalizeChatId(chatId)) throw chatError('internal', 'Generated chat id is invalid.');
        registry.addPending({ id: chatId, createdBy: caller.id, folder, title });
        const firstText = message ? formatCreatedMessage({ fromId: caller.id, fromTitle: callerChat.title, chatId, text: message }) : '';
        const created = await pageCall(callerChat, 'create', {
          chatId,
          callerId: caller.id,
          sectionId: callerChat.sectionId,
          projectId: callerChat.projectId,
          environmentId: callerChat.environmentId,
          folderUri: callerChat.folderUri,
          title,
          initialText: firstText,
          ...(modelLabel ? { modelLabel } : {})
        });
        if (!created.ok) {
          // A definite refusal means no chat exists; an unknown outcome keeps the pending record, whose id no other chat can have.
          if (created.started === false) registry.remove(chatId);
          return fail(created.code || 'create-failed', created.error || 'Antigravity did not create the chat.');
        }
        const actualId = normalizeChatId(created.chatId) || chatId;
        registry.markCreated(chatId, actualId);
        let firstMessage = 'none';
        let firstError = '';
        let messageId = '';
        if (firstText) {
          const stored = inbox.add({ from: caller.id, to: actualId, fromTitle: callerChat.title, text: firstText });
          messageId = stored.id;
          const sent = await pageCall({ ...callerChat, id: actualId }, 'send', { chatId: actualId, text: firstText, projectId: callerChat.projectId || '', ...(modelLabel ? { modelLabel } : {}) });
          if (sent.ok) {
            firstMessage = sent.queued ? 'queued' : 'delivered';
            inbox.update(stored.id, { delivery: firstMessage, readAt: now() });
          } else {
            firstMessage = 'inbox-only';
            firstError = sent.error || sent.code || 'send failed';
            inbox.update(stored.id, { delivery: 'inbox-only', error: firstError });
          }
        }
        activity.append({ kind: 'created', from: caller.id, fromTitle: callerChat.title, chatId: actualId, title, preview: message, ...(firstText ? { delivery: firstMessage } : {}), ...(choice ? { model: choice.label, strength: choice.strength } : {}) });
        return {
          ok: true,
          chatId: actualId,
          title,
          folder: { name: folderName(folder), ...(folder.projectId ? { projectId: folder.projectId } : {}) },
          firstMessage,
          model: modelInfo(choice),
          ...(messageId ? { messageId } : {}),
          ...(firstError ? { firstMessageError: firstError } : {}),
          caller: callerInfo(caller)
        };
      });
    },

    async chat_send(args, meta) {
      const text = cleanMessage(args.message);
      const targetId = normalizeChatId(args.chatId);
      if (!targetId) throw chatError('invalid-chat-id', 'chatId must be a chat id (letters, digits, "-" or "_", at most 128 characters).');
      return withCaller('chat_send', args, meta, async ({ snap, caller, callerChat }) => {
        if (snap.rootOf(targetId) === caller.id || targetId === caller.id) {
          throw chatError('self-send', 'chatId is the calling chat itself; a chat cannot message itself.');
        }
        const target = requireChat(snap, targetId);
        if (target.archived) throw chatError('archived', `Chat ${target.id} is archived.`);
        requireSameFolder(callerChat, target);
        const choice = await chooseModel(target, target.id, args);
        const dedupeKey = createHash('sha256').update(`${caller.id}\n${target.id}\n${choice?.label || ''}\n${text}`).digest('hex');
        const nowMs = now();
        for (const [key, value] of recentSends) if (nowMs - value.at > CHAT_LIMITS.dedupeWindowMs) recentSends.delete(key);
        const previous = recentSends.get(dedupeKey);
        if (previous) {
          const result = await previous.promise;
          return { ...result, duplicate: true, note: 'The same message was sent to this chat moments ago; it was not delivered twice.' };
        }
        const run = (async () => {
          const labeled = formatAgentMessage({ fromId: caller.id, fromTitle: callerChat.title, toId: target.id, text });
          const stored = inbox.add({ from: caller.id, to: target.id, fromTitle: callerChat.title, text: labeled });
          const sent = await deliver({ target, text: labeled, projectId: target.projectId, modelLabel: choice?.label || '' });
          if (sent.ok) {
            const delivery = sent.queued ? 'queued' : 'delivered';
            inbox.update(stored.id, { delivery, readAt: now() });
            activity.append({ kind: 'message', from: caller.id, fromTitle: callerChat.title, to: target.id, title: target.title, preview: text, delivery, ...(choice ? { model: choice.label, strength: choice.strength } : {}) });
            return { ok: true, messageId: stored.id, chatId: target.id, delivery, model: modelInfo(choice), caller: callerInfo(caller) };
          }
          const error = sent.error || sent.code || 'delivery failed';
          inbox.update(stored.id, { delivery: 'inbox-only', error });
          activity.append({ kind: 'message', from: caller.id, fromTitle: callerChat.title, to: target.id, title: target.title, preview: text, delivery: 'inbox-only', ...(choice ? { model: choice.label, strength: choice.strength } : {}) });
          return fail('delivery-failed', `The message could not be put into chat ${target.id} (${String(error).slice(0, 200)}). It is stored in that chat's inbox, readable with chat_inbox.`, { messageId: stored.id, storedInInbox: true, caller: callerInfo(caller) });
        })();
        recentSends.set(dedupeKey, { at: nowMs, promise: run });
        try {
          return await run;
        } catch (error) {
          recentSends.delete(dedupeKey);
          throw error;
        }
      });
    },

    async chat_read(args, meta) {
      const targetId = normalizeChatId(args.chatId);
      if (!targetId) throw chatError('invalid-chat-id', 'chatId must be a chat id (letters, digits, "-" or "_", at most 128 characters).');
      const limit = boundedInt(args.limit, CHAT_LIMITS.readDefault, 1, CHAT_LIMITS.readMax);
      return withCaller('chat_read', args, meta, ({ snap, caller, callerChat }) => {
        const target = requireChat(snap, targetId);
        requireSameFolder(callerChat, target);
        const replies = readChatReplies(appDataDir, target.id, { limit });
        return {
          ok: true,
          chatId: target.id,
          title: target.title,
          status: target.running ? 'running' : 'idle',
          entries: replies.entries,
          ...(replies.truncated ? { truncated: true } : {}),
          ...(replies.transcript ? {} : { note: 'This chat has no transcript yet.' }),
          caller: callerInfo(caller)
        };
      });
    },

    async chat_inbox(args, meta) {
      const limit = boundedInt(args.limit, CHAT_LIMITS.inboxDefault, 1, CHAT_LIMITS.inboxMax);
      return withCaller('chat_inbox', args, meta, ({ caller }) => {
        const { messages, remainingUnread } = inbox.take(caller.id, { includeRead: args.includeRead === true, limit });
        return {
          ok: true,
          chatId: caller.id,
          messages: messages.map(m => ({
            id: m.id,
            from: m.from,
            ...(m.fromTitle ? { fromTitle: m.fromTitle } : {}),
            at: new Date(m.createdAt).toISOString(),
            delivery: m.delivery,
            alreadyInChat: m.delivery === 'delivered' || m.delivery === 'queued',
            text: m.text
          })),
          remainingUnread,
          caller: callerInfo(caller)
        };
      });
    },

    async chat_archive(args, meta) {
      const targetId = normalizeChatId(args.chatId);
      if (!targetId) throw chatError('invalid-chat-id', 'chatId must be a chat id (letters, digits, "-" or "_", at most 128 characters).');
      return withCaller('chat_archive', args, meta, async ({ snap, caller, callerChat }) => {
        const target = requireChat(snap, targetId);
        const entry = registry.get(target.id);
        if (!entry) {
          throw chatError('not-agent-created', `Chat ${target.id} was not created with chat_create, so agents may not archive it. Only the user can archive chats they started.`);
        }
        const transcript = transcriptPathFor(appDataDir, target.id);
        const first = transcript ? firstUserInput(transcript) : null;
        if (first && !isToolWrittenFirstMessage(first.content, target.id)) {
          throw chatError('not-agent-created', `Chat ${target.id} starts with a message the user typed, so agents may not archive it.`);
        }
        requireSameFolder(callerChat, target);
        if (target.archived) {
          if (!entry.archivedAt) registry.markArchived(target.id);
          return { ok: true, chatId: target.id, alreadyArchived: true, caller: callerInfo(caller) };
        }
        const result = await pageCall(target, 'archive', { chatId: target.id });
        if (!result.ok) return fail(result.code || 'archive-failed', result.error || 'Antigravity did not archive the chat.');
        registry.markArchived(target.id);
        activity.append({ kind: 'archived', from: caller.id, fromTitle: callerChat.title, chatId: target.id, title: target.title });
        return { ok: true, chatId: target.id, archived: true, ...(target.running ? { wasRunning: true } : {}), caller: callerInfo(caller) };
      });
    }
  };

  async function handle(request) {
    const tool = typeof request?.tool === 'string' ? request.tool : '';
    if (!CHAT_TOOLS.includes(tool)) return fail('unknown-tool', `Unknown tool: ${tool || '(none)'}`);
    const args = isPlainObject(request.args) ? request.args : {};
    const meta = isPlainObject(request.meta) ? request.meta : null;
    try {
      return await handlers[tool](args, meta);
    } catch (error) {
      return fail(error?.code || 'chat-error', error?.message || String(error));
    }
  }

  return {
    handle,
    readActivity: opts => activity.read(opts),
    clearActivity: () => activity.clear(),
    registry,
    inbox
  };
}
