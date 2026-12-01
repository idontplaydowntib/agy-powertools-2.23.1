import { constants, getPriority as osGetPriority, setPriority as osSetPriority } from 'node:os';

// Lowers the CPU priority of Antigravity's Chromium processes (browser, renderer, GPU, utilities) to
// BELOW_NORMAL so a game in the foreground wins CPU contention, and puts back only what it changed.
// The language server is left alone so agents keep executing at normal priority.
const BELOW = constants.priority.PRIORITY_BELOW_NORMAL;
const NORMAL = constants.priority.PRIORITY_NORMAL;
// Chromium itself runs the GPU process at ABOVE_NORMAL (measured on 2.23.1) and backgrounded renderers at LOW.
const ADJUSTABLE = new Set([NORMAL, constants.priority.PRIORITY_ABOVE_NORMAL]);
const REFRESH_MS = 60_000;

// Reads the Chromium process list through the browser-level DevTools target (SystemInfo.getProcessInfo).
export async function listChromiumPids(port, { fetchImpl = globalThis.fetch, WebSocketImpl = globalThis.WebSocket, timeoutMs = 3000 } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof fetchImpl !== 'function' || typeof WebSocketImpl !== 'function') return [];
  const version = await (await fetchImpl(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) })).json();
  const url = String(version?.webSocketDebuggerUrl || '');
  if (!/^ws:\/\/(?:127\.0\.0\.1|localhost):\d+\/devtools\/browser\//.test(url)) return [];
  return await new Promise(resolve => {
    const socket = new WebSocketImpl(url);
    const done = value => { clearTimeout(timer); try { socket.close(); } catch {} resolve(value); };
    const timer = setTimeout(() => done([]), timeoutMs);
    socket.onerror = () => done([]);
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'SystemInfo.getProcessInfo' }));
    socket.onmessage = event => {
      let message;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      if (message?.id !== 1) return;
      const list = Array.isArray(message.result?.processInfo) ? message.result.processInfo : [];
      done([...new Set(list.map(item => item?.id).filter(id => Number.isInteger(id) && id > 4))].slice(0, 64));
    };
  });
}

export function createPriorityController({ listPids = listChromiumPids, getPriority = osGetPriority, setPriority = osSetPriority, now = () => Date.now() } = {}) {
  const lowered = new Map();
  let lastRun = 0, lastEnabled = false, running = false;
  const read = pid => { try { return getPriority(pid); } catch { return null; } };
  const write = (pid, value) => { try { setPriority(pid, value); return true; } catch { return false; } };
  function restore() {
    for (const [pid, original] of lowered) if (read(pid) === BELOW) write(pid, original);
    lowered.clear();
  }
  async function tick(enabled, port) {
    if (running) return;
    const changed = enabled !== lastEnabled;
    lastEnabled = enabled;
    if (!enabled) { if (changed || lowered.size) restore(); return; }
    if (!changed && now() - lastRun < REFRESH_MS) return;
    running = true;
    lastRun = now();
    try {
      const pids = await listPids(port);
      // Exited processes, and ones Chromium re-prioritized itself (it lowers hidden renderers), are re-evaluated.
      for (const pid of [...lowered.keys()]) if (read(pid) !== BELOW) lowered.delete(pid);
      // Only NORMAL/ABOVE_NORMAL processes are touched (Chromium's own background LOW and any user choice are kept);
      // the original class is restored later.
      for (const pid of pids) {
        if (lowered.has(pid)) continue;
        const original = read(pid);
        if (ADJUSTABLE.has(original) && write(pid, BELOW)) lowered.set(pid, original);
      }
    } catch { /* DevTools endpoint unavailable; retry on the next refresh. */ }
    finally { running = false; }
  }
  return { tick, restore, get lowered() { return [...lowered.keys()]; } };
}
