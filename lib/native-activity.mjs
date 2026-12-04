// Activity indicators for agent busy states (design: three-dot wave, orbit, pen, lens). Each one is tied
// to a native 2.23.1 busy label, which only exists while that agent is working, so it follows that agent.
const AGY_ACTIVITY_LABELS = '[data-testid="conversation-view"] .animate-shimmer-text';

const AGY_ACTIVITY_CSS = `
.ag {
  --ai-size: 20px;
  --u: calc(var(--ai-size) / 24);   /* 1 unit of a 24-unit icon grid */
  --sp: 1;                           /* per-instance speed jitter */
  --ph: 0s;                          /* per-instance phase offset (negative) */
  --ag-blue: #4285F4;
  --ag-violet: #9B72CB;
  --ag-pink: #D96570;
  --ag-text: #E8E8E8;
  --ag-ink: #E4E4E4;                 /* pen and lens body */
  display: inline-flex;
  align-items: center;
  gap: calc(var(--ai-size) * .42);
  color: var(--ag-text);
  font: 500 13.5px/1.25 "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif;
  letter-spacing: .005em;
  vertical-align: middle;
}
.ag-icon { position: relative; width: var(--ai-size); height: var(--ai-size); flex: none; }
.ag-layer { position: absolute; inset: 0; transition: opacity .24s ease; }
.ag-layer.is-hidden { opacity: 0; }

.ag-dot {
  --d: 4.5;
  position: absolute;
  width: calc(var(--u) * var(--d));
  height: calc(var(--u) * var(--d));
  margin: calc(var(--u) * var(--d) / -2) 0 0 calc(var(--u) * var(--d) / -2);
  border-radius: 50%;
  left: calc(var(--u) * var(--x));
  top: calc(var(--u) * var(--y));
}
.ag-c1 { background: var(--ag-blue); }
.ag-c2 { background: var(--ag-violet); }
.ag-c3 { background: var(--ag-pink); }

/* Thinking: color wave */
.ag-think .ag-dot {
  --y: 13;
  animation: ag-wave calc(1.35s * var(--sp)) cubic-bezier(.45, 0, .55, 1) infinite;
  animation-delay: calc(var(--ph) + var(--i) * .16s);
}
@keyframes ag-wave {
  0%, 62%, 100% { transform: translateY(0) scale(1); opacity: .72; }
  28% { transform: translateY(calc(var(--u) * -4.5)) scale(1.08); opacity: 1; }
}

/* Tools: orbit with easing so the dots bunch and spread */
.ag-arm {
  position: absolute; inset: 0;
  animation: ag-orbit calc(2s * var(--sp)) cubic-bezier(.5, .15, .5, .85) infinite;
  animation-delay: calc(var(--ph) + var(--i) * .17s);
  will-change: transform;
}
.ag-arm .ag-dot { --x: 12; --y: 5; }
@keyframes ag-orbit { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }

/* Creating / editing: pen writes three dots of ink */
.ag-edit .ag-dot { --y: 18.5; --d: 3.8; }
.ag-edit .ag-dot:nth-of-type(1) { animation: ag-ink1 calc(2.8s * var(--sp)) ease-out infinite var(--ph); }
.ag-edit .ag-dot:nth-of-type(2) { animation: ag-ink2 calc(2.8s * var(--sp)) ease-out infinite var(--ph); }
.ag-edit .ag-dot:nth-of-type(3) { animation: ag-ink3 calc(2.8s * var(--sp)) ease-out infinite var(--ph); }
@keyframes ag-ink1 { 0%, 9% { opacity: 0; transform: scale(.3); } 13% { opacity: 1; transform: scale(1.15); } 18%, 82% { opacity: 1; transform: scale(1); } 92%, 100% { opacity: 0; transform: scale(.6); } }
@keyframes ag-ink2 { 0%, 33% { opacity: 0; transform: scale(.3); } 37% { opacity: 1; transform: scale(1.15); } 42%, 82% { opacity: 1; transform: scale(1); } 92%, 100% { opacity: 0; transform: scale(.6); } }
@keyframes ag-ink3 { 0%, 57% { opacity: 0; transform: scale(.3); } 61% { opacity: 1; transform: scale(1.15); } 66%, 82% { opacity: 1; transform: scale(1); } 92%, 100% { opacity: 0; transform: scale(.6); } }
.ag-pen {
  position: absolute;
  left: calc(var(--u) * 3.55);          /* tip (0.45, 8.55 of 9) lands on x=4 */
  top: calc(var(--u) * 9.95);           /* and on y=18.5 */
  width: calc(var(--u) * 9); height: calc(var(--u) * 9);
  color: var(--ag-ink);
  transform-origin: 5% 95%;
  animation: ag-pen calc(2.8s * var(--sp)) cubic-bezier(.45, 0, .4, 1) infinite var(--ph);
  will-change: transform, opacity;
}
.ag-pen svg, .ag-lens svg { display: block; width: 100%; height: 100%; overflow: visible; }
@keyframes ag-pen {
  0%   { transform: translate(calc(var(--u) * -1), calc(var(--u) * -2.5)); opacity: 1; }
  10%  { transform: translate(0, 0) rotate(0deg); }
  14%  { transform: translate(calc(var(--u) * .5), calc(var(--u) * .2)) rotate(-4deg); }
  18%  { transform: translate(0, 0) rotate(0deg); }
  26%  { transform: translate(calc(var(--u) * 2.75), calc(var(--u) * -2.5)); }
  34%  { transform: translate(calc(var(--u) * 5.5), 0) rotate(0deg); }
  38%  { transform: translate(calc(var(--u) * 6), calc(var(--u) * .2)) rotate(-4deg); }
  42%  { transform: translate(calc(var(--u) * 5.5), 0) rotate(0deg); }
  50%  { transform: translate(calc(var(--u) * 8.25), calc(var(--u) * -2.5)); }
  58%  { transform: translate(calc(var(--u) * 11), 0) rotate(0deg); }
  62%  { transform: translate(calc(var(--u) * 11.5), calc(var(--u) * .2)) rotate(-4deg); }
  68%  { transform: translate(calc(var(--u) * 11), 0) rotate(0deg); opacity: 1; }
  80%  { transform: translate(calc(var(--u) * 12.5), calc(var(--u) * -3)); opacity: 1; }
  88%  { transform: translate(calc(var(--u) * 13), calc(var(--u) * -3.5)); opacity: 0; }
  90%  { transform: translate(calc(var(--u) * -1), calc(var(--u) * -2.5)); opacity: 0; }
  100% { transform: translate(calc(var(--u) * -1), calc(var(--u) * -2.5)); opacity: 1; }
}

/* Reading / searching: lens sweeps and magnifies each dot */
.ag-read .ag-dot { --y: 12.5; --d: 3.8; }
.ag-read .ag-dot:nth-of-type(1) { animation: ag-mag1 calc(3.2s * var(--sp)) ease-in-out infinite var(--ph); }
.ag-read .ag-dot:nth-of-type(2) { animation: ag-mag2 calc(3.2s * var(--sp)) ease-in-out infinite var(--ph); }
.ag-read .ag-dot:nth-of-type(3) { animation: ag-mag3 calc(3.2s * var(--sp)) ease-in-out infinite var(--ph); }
@keyframes ag-mag1 { 0%, 100% { transform: scale(1.55); opacity: 1; } 13%, 87% { transform: scale(1); opacity: .7; } }
@keyframes ag-mag2 { 0%, 12%, 38%, 62%, 88%, 100% { transform: scale(1); opacity: .7; } 25%, 75% { transform: scale(1.55); opacity: 1; } }
@keyframes ag-mag3 { 0%, 37%, 63%, 100% { transform: scale(1); opacity: .7; } 50% { transform: scale(1.55); opacity: 1; } }
.ag-lens {
  position: absolute;
  left: calc(var(--u) * 6.5); top: calc(var(--u) * 7);
  width: calc(var(--u) * 15); height: calc(var(--u) * 15);
  margin: calc(var(--u) * -1.5) 0 0 calc(var(--u) * -1.5);
  color: var(--ag-ink);
  animation: ag-lens calc(3.2s * var(--sp)) ease-in-out infinite var(--ph);
  will-change: transform;
}
/* lens ring centre sits at (12, 12.5) when untranslated */
@keyframes ag-lens {
  0%, 100% { transform: translate(calc(var(--u) * -7), 0); }
  25% { transform: translate(0, calc(var(--u) * -.9)); }
  50% { transform: translate(calc(var(--u) * 7), 0); }
  75% { transform: translate(0, calc(var(--u) * .9)); }
}

/* Generic working: quiet sequential breathing, no travel */
.ag-work .ag-dot {
  --y: 12; --d: 4.2;
  animation: ag-breathe calc(1.8s * var(--sp)) ease-in-out infinite;
  animation-delay: calc(var(--ph) + var(--i) * .3s);
}
@keyframes ag-breathe { 0%, 100% { opacity: .32; transform: scale(.82); } 40% { opacity: 1; transform: scale(1); } }

/* Finished and stopped: still dots, calm */
.ag-done .ag-dot { --y: 12; --d: 4; opacity: .9; }
.ag-stop .ag-dot { --y: 12; --d: 4; background: #5E5E62; }

/* Words: every word of every state is stacked in one grid cell, so the
   label is always as wide as the longest word and nothing shifts. */
.ag-words { display: grid; }
.ag-word {
  grid-area: 1 / 1;
  white-space: nowrap;
  opacity: 0;
  transform: translateY(.38em);
  transition: opacity .32s ease, transform .32s cubic-bezier(.2, .7, .3, 1);
}
.ag-word.is-on { opacity: 1; transform: none; }
.ag-word.is-off { opacity: 0; transform: translateY(-.38em); }
.ag-word.is-reset { transition: none; }
.ag.is-idle .ag-words { opacity: .58; transition: opacity .4s ease; }
.ag .ag-words { transition: opacity .4s ease; }

/* Paused and reduced motion */
.ag.is-paused *, .ag.is-paused *::before { animation-play-state: paused !important; }
.ag.is-still * { animation: none !important; }
.ag.is-still .ag-word, .ag.is-still .ag-layer { transition: opacity .01s; transform: none; }
.ag.is-still .ag-think .ag-dot:nth-of-type(2) { transform: translateY(calc(var(--u) * -3)); }
.ag.is-still .ag-arm { transform: rotate(calc(var(--i) * 120deg)); }
.ag.is-still .ag-pen { transform: translate(calc(var(--u) * 11), 0); }
.ag.is-still .ag-read .ag-dot:nth-of-type(2) { transform: scale(1.55); }
.ag.is-still .ag-work .ag-dot { opacity: .8; }
/* In the app: sit beside the native busy label. A one-word label is replaced visually but stays readable. */
[data-agy-activity] { display: inline-flex; flex: none; vertical-align: middle; margin-right: 6px; }
[data-agy-activity="icon"] .ag-words { display: none; }
/* Size to the visible word so the timer sits right after it. */
[data-agy-activity] .ag-words { position: relative; }
[data-agy-activity] .ag-word:not(.is-on) { position: absolute; left: 0; top: 0; white-space: nowrap; }
[data-agy-activity-time]:not(:empty) { margin-left: 6px; opacity: .6; font-variant-numeric: tabular-nums; }
[data-agy-activity-replaced] { position: absolute !important; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }`;

// Picks the animation from the native label. Unknown wording stays generic rather than guessing.
export function activityStateFor(text) {
  const value = String(text || '').toLowerCase();
  if (/\b(think|reason|plan|ponder)/.test(value)) return 'thinking';
  if (/\b(edit|writ|creat|apply|updat|draft)/.test(value)) return 'editing';
  if (/\b(read|search|analy|explor|view|brows|list|grep|find|fetch|scan)/.test(value)) return 'reading';
  if (/\b(run|execut|command|build|call|install|test)/.test(value)) return 'tools';
  return 'working';
}

// "Thinking..." and "Thinking for 10s" carry no detail beyond the state and a timer, so our words can
// stand in for them. Returns null when the label says more than that, else the timer text ('' if none).
export function genericActivityTimer(text) {
  const match = String(text || '').trim().match(
    /^(?:thinking|working|generating|loading|running|editing|analyzing)?[.…]*(?:\s*(?:for\s+)?\(?((?:\d+\s*[hms]\s*)+)\)?)?[.…]*$/i);
  return match ? (match[1] || '').trim() : null;
}

function createActivityClass() {
  const STATES = {
    thinking: { label: 'Thinking', idle: false, words: ['Pondering', 'Connecting dots', 'Mulling it over', 'Reasoning'] },
    tools:    { label: 'Running tools', idle: false, words: ['Tinkering', 'Building', 'Wiring it up', 'Running'] },
    editing:  { label: 'Editing', idle: false, words: ['Crafting', 'Drafting', 'Editing', 'Writing'] },
    reading:  { label: 'Reading', idle: false, words: ['Exploring', 'Digging in', 'Analyzing', 'Scanning'] },
    working:  { label: 'Working', idle: false, words: ['Working'] },
    done:     { label: 'Done', idle: true, words: ['Done'] },
    stopped:  { label: 'Stopped', idle: true, words: ['Stopped'] },
  };
  const ALL_WORDS = [...new Set(Object.values(STATES).flatMap(s => s.words))];

  const dots = (xs = [5, 12, 19]) => [1, 2, 3].map((n, i) =>
    `<span class="ag-dot ag-c${n}" style="--i:${i};--x:${xs[i]}"></span>`).join('');
  const PEN = `<svg viewBox="0 0 12 12" aria-hidden="true">
      <path d="M.6 11.4 1.5 8.2 8.3 1.4a1.2 1.2 0 0 1 1.7 0l.6.6a1.2 1.2 0 0 1 0 1.7L3.8 10.5Z" fill="currentColor"/>
      <path d="M.6 11.4 2.3 9.7" stroke="#101010" stroke-width=".7" stroke-linecap="round"/>
      <path d="M7.2 2.5 9.5 4.8" stroke="#101010" stroke-width=".6" opacity=".55"/></svg>`;
  const LENS = `<svg viewBox="0 0 15 15" aria-hidden="true">
      <circle cx="7" cy="7" r="4.4" fill="rgba(255,255,255,.07)" stroke="currentColor" stroke-width="1.5"/>
      <path d="M10.2 10.2 13.4 13.4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>`;

  const ICONS = {
    thinking: () => `<div class="ag-layer ag-think">${dots()}</div>`,
    tools: () => `<div class="ag-layer ag-tools">${[4.6, 4, 3.4].map((d, i) =>
      `<span class="ag-arm" style="--i:${i}"><span class="ag-dot ag-c${i + 1}" style="--d:${d}"></span></span>`).join('')}</div>`,
    editing: () => `<div class="ag-layer ag-edit">${dots([4, 9.5, 15])}<span class="ag-pen">${PEN}</span></div>`,
    reading: () => `<div class="ag-layer ag-read">${dots()}<span class="ag-lens">${LENS}</span></div>`,
    working: () => `<div class="ag-layer ag-work">${dots()}</div>`,
    done: () => `<div class="ag-layer ag-done">${dots()}</div>`,
    stopped: () => `<div class="ag-layer ag-stop">${dots()}</div>`,
  };

  const reduceQuery = matchMedia('(prefers-reduced-motion: reduce)');
  const rand = (a, b) => a + Math.random() * (b - a);

  class AgActivity {
    constructor({ state = 'working', size = 20, still = null } = {}) {
      this.el = document.createElement('span');
      this.el.className = 'ag';
      this.el.setAttribute('role', 'status');
      this.el.style.setProperty('--ai-size', size + 'px');
      this.el.style.setProperty('--sp', rand(.92, 1.08).toFixed(3));
      this.el.style.setProperty('--ph', (-rand(0, 3)).toFixed(2) + 's');
      this.el.innerHTML = `<span class="ag-icon" aria-hidden="true"></span>
        <span class="ag-words" aria-hidden="true">${ALL_WORDS.map(w => `<span class="ag-word">${w}</span>`).join('')}</span>`;
      this.icon = this.el.firstElementChild;
      this.wordEls = new Map([...this.el.querySelectorAll('.ag-word')].map(e => [e.textContent, e]));
      this.paused = false;
      this.forcedStill = still;
      this._onReduce = () => this._applyStill();
      reduceQuery.addEventListener('change', this._onReduce);
      this._applyStill();
      this.setState(state);
    }
    get still() { return this.forcedStill ?? reduceQuery.matches; }
    setState(state) {
      const def = STATES[state];
      if (!def || state === this.state) return;
      this.state = state;
      this.el.setAttribute('aria-label', def.label);
      this.el.classList.toggle('is-idle', def.idle);
      const old = [...this.icon.children];
      this.icon.insertAdjacentHTML('beforeend', ICONS[state]());
      const layer = this.icon.lastElementChild;
      if (old.length) {
        layer.classList.add('is-hidden');
        layer.getBoundingClientRect();
        layer.classList.remove('is-hidden');
        old.forEach(o => { o.classList.add('is-hidden'); setTimeout(() => o.remove(), 260); });
      }
      this.wordIndex = 0;
      this._showWord(def.words[0]);
      this._schedule();
    }
    setPaused(p) { this.paused = p; this.el.classList.toggle('is-paused', p); this._schedule(); }
    setStill(s) { this.forcedStill = s; this._applyStill(); }
    destroy() { clearTimeout(this.timer); reduceQuery.removeEventListener('change', this._onReduce); this.el.remove(); }

    _applyStill() { this.el.classList.toggle('is-still', this.still); }
    _showWord(word) {
      const next = this.wordEls.get(word);
      if (this.word === next) return;
      if (this.word) { this.word.classList.remove('is-on'); this.word.classList.add('is-off'); }
      next.classList.add('is-reset'); next.classList.remove('is-off', 'is-on');
      next.getBoundingClientRect();
      next.classList.remove('is-reset'); next.classList.add('is-on');
      this.word = next;
    }
    _schedule() {
      clearTimeout(this.timer);
      const words = STATES[this.state].words;
      if (this.paused || words.length < 2) return;
      this.timer = setTimeout(() => {
        this.wordIndex = (this.wordIndex + 1) % words.length;
        this._showWord(words[this.wordIndex]);
        this._schedule();
      }, rand(3400, 5200));
    }
  }
  return AgActivity;
}

export function createActivityIndicators({ doc = globalThis.document, win = globalThis.window || globalThis, IndicatorClass = null } = {}) {
  const entries = new Map();
  let Indicator = IndicatorClass, style = null, timer = null, enabled = false;

  function remove(label) {
    const entry = entries.get(label);
    if (!entry) return;
    entry.indicator.destroy();
    entry.host.remove();
    label.removeAttribute?.('data-agy-activity-replaced');
    entries.delete(label);
  }
  function stopTimer() { if (timer !== null) { win.clearInterval(timer); timer = null; } }
  function clear() {
    for (const label of [...entries.keys()]) remove(label);
    stopTimer();
    style?.remove?.();
    style = null;
  }
  function scan() {
    if (!enabled || !doc?.querySelectorAll) return;
    for (const [label, entry] of entries) {
      if (!label.isConnected || !entry.host.isConnected || !label.classList.contains('animate-shimmer-text')) remove(label);
    }
    for (const label of doc.querySelectorAll(AGY_ACTIVITY_LABELS)) {
      const text = label.textContent;
      const state = activityStateFor(text);
      const elapsed = genericActivityTimer(text);
      const mode = elapsed === null ? 'icon' : 'full';
      let entry = entries.get(label);
      if (!entry) {
        if (!label.parentNode) continue;
        if (!style?.isConnected) {
          style = doc.createElement('style');
          style.textContent = AGY_ACTIVITY_CSS;
          doc.head.append(style);
        }
        Indicator ||= createActivityClass();
        const indicator = new Indicator({ state, size: 16 });
        const host = doc.createElement('span');
        // The plugin's mutation observer skips its own roots, so word changes do not trigger remounts.
        host.setAttribute('data-agy-powertools-root', 'activity');
        host.setAttribute('aria-hidden', 'true');
        const time = doc.createElement('span');
        time.setAttribute('data-agy-activity-time', '');
        host.append(indicator.el, time);
        label.parentNode.insertBefore(host, label);
        entry = { indicator, host, time };
        entries.set(label, entry);
      }
      entry.indicator.setState(state);
      if (entry.mode !== mode) { entry.mode = mode; entry.host.setAttribute('data-agy-activity', mode); }
      // Written only on change: the timer ticks once a second but scans run more often.
      if (entry.time.textContent !== (elapsed || '')) entry.time.textContent = elapsed || '';
      label.toggleAttribute('data-agy-activity-replaced', mode === 'full');
    }
    // Runs only while something is busy: catches label text changes and labels that vanish quietly.
    if (entries.size && timer === null) timer = win.setInterval(scan, 700);
    else if (!entries.size) stopTimer();
  }
  function sync(options = {}) {
    enabled = options.enabled !== false;
    if (enabled) scan(); else clear();
  }
  return { sync, scan, dispose() { enabled = false; clear(); }, get size() { return entries.size; } };
}
