// Renderer-side performance tuning for the Antigravity UI (built against 2.23.1). It is automatic while
// the plugin is enabled, keeps every animation, and is fully reverted on disable or dispose.
// None of them scale, transform or rasterize text differently, so text stays as crisp as stock.

const AGY_PERF_STYLE_ID = 'agy-perf-style';
// Completed turns: only the latest turn carries data-turn-content="latest"; .scroll-mt-4 is unique to
// the turn content element in 2.23.1.
const AGY_PERF_TURN_SELECTOR = '.scroll-mt-4:not([data-turn-content])';
const AGY_PERF_SCROLLER_SELECTOR = '[data-testid="conversation-view"]';
const AGY_PERF_FAR_MARGIN = '1500px 0px';

// How far outside a pane a turn must be before it skips layout and paint. Each extra pane multiplies the
// retained work on the single renderer thread, and fewer logical processors leave less room for it.
function perfFarMargin(panes, threads) {
  if (panes >= 3) return '700px 0px';
  if (panes === 2 || (threads > 0 && threads <= 4)) return '1000px 0px';
  return AGY_PERF_FAR_MARGIN;
}

// Infinite loops that only decorate a busy state. Native: 2.23.1 compiled_tailwind.css; plugin: native-ui/panels CSS.
const AGY_PERF_DECORATIVE_LOOPS = [
  '.animate-spin', '.animate-pulse', '.animate-shimmer-text', '.skeleton-shimmer', '.animate-unread-ping', '[class*="animate-[fadeInWord"]',
  '.agy-beam-fallback-arc', '.agy-sb-slide', '.pt-fill[data-indeterminate=true]', '.pt-trail-dot', '.pt-skel', '.pt-skel-ring',
  '.pt-beam-sample-slide', '.pt-beam-p1', '.pt-beam-p2', '.pt-beam-p3', '.pt-run-spinner-dot', '.agy-beta-status', '.agy-beta-ghost-overlay'
];

export function perfStyleText() {
  return [
    // Same declarations 2.23.1 applies under prefers-reduced-motion: the mask animation repaints the
    // status label on the main thread every frame, once per streaming pane.
    'html[data-agy-perf-calm] .animate-shimmer-text,html[data-agy-perf-calm] .animate-shimmer-text.text-muted-foreground{animation:none!important;-webkit-mask-image:none!important;mask-image:none!important;color:var(--muted-foreground)}',
    'html[data-agy-perf-calm] .animate-shimmer-text .text-muted-foreground,html[data-agy-perf-calm] .animate-shimmer-text .text-foreground{color:var(--muted-foreground)}',
    'html[data-agy-perf-calm] .skeleton-shimmer{animation:none!important;background-image:none!important}',
    `html[data-agy-perf-unfocused] :is(${AGY_PERF_DECORATIVE_LOOPS.join(',')}){animation-play-state:paused!important}`,
    // Applied only to turns far outside their pane, so containment never clips or re-anchors visible UI.
    // "auto" keeps the last laid-out height, so the scrollbar does not jump.
    '[data-agy-perf-far]{content-visibility:auto;contain-intrinsic-size:auto 480px}'
  ].join('\n');
}

export function perfSelectors() {
  return { styleId: AGY_PERF_STYLE_ID, turn: AGY_PERF_TURN_SELECTOR, scroller: AGY_PERF_SCROLLER_SELECTOR, farMargin: AGY_PERF_FAR_MARGIN };
}

export function perfFlags(options = {}) {
  // Nothing is automatic. Skipping off-screen turns broke scrolling on 2.23.1: skipped turns collapsed to
  // the placeholder height (the scroller sets overflow-anchor:none, so the view moved), and the pane margin
  // never applied because the real scroller sits inside conversation-view. Static labels and pausing when
  // unfocused stay off so agents keep animating on a second screen during a game.
  return { offscreenTurns: false, calmIndicators: false, pauseWhenUnfocused: false };
}

export function createRendererPerf({ doc = globalThis.document, win = globalThis.window || globalThis } = {}) {
  let flags = perfFlags({ enabled: false });
  let style = null;
  let disposed = false;
  const observers = new Map();
  let margin = AGY_PERF_FAR_MARGIN;
  const root = () => doc?.documentElement;

  function ensureStyle() {
    if (style?.isConnected || typeof doc?.createElement !== 'function' || !doc.head) return;
    style = doc.getElementById?.(AGY_PERF_STYLE_ID) || doc.createElement('style');
    style.id = AGY_PERF_STYLE_ID;
    style.textContent = perfStyleText();
    if (!style.isConnected) doc.head.append(style);
  }
  function isFocused() {
    try { return typeof doc.hasFocus === 'function' ? doc.hasFocus() : true; } catch { return true; }
  }
  function syncFocus() {
    root()?.toggleAttribute?.('data-agy-perf-unfocused', Boolean(!disposed && flags.pauseWhenUnfocused && !isFocused()));
  }
  function onIntersect(entries) {
    for (const entry of entries) entry.target.toggleAttribute?.('data-agy-perf-far', !entry.isIntersecting);
  }
  function observerFor(scroller) {
    let io = observers.get(scroller);
    if (!io && typeof win.IntersectionObserver === 'function') {
      io = new win.IntersectionObserver(onIntersect, { root: scroller, rootMargin: margin });
      observers.set(scroller, io);
    }
    return io;
  }
  function clearTurns() {
    for (const io of observers.values()) io.disconnect();
    observers.clear();
    for (const el of doc.querySelectorAll?.('[data-agy-perf-turn],[data-agy-perf-far]') || []) {
      el.removeAttribute('data-agy-perf-turn');
      el.removeAttribute('data-agy-perf-far');
    }
  }
  // Called from the plugin's debounced mount pass; only touches turns not yet observed.
  function scan() {
    if (disposed || !flags.offscreenTurns || typeof doc?.querySelectorAll !== 'function') return;
    for (const [scroller, io] of observers) if (!scroller.isConnected) { io.disconnect(); observers.delete(scroller); }
    const scrollers = [...doc.querySelectorAll(AGY_PERF_SCROLLER_SELECTOR)];
    const nextMargin = perfFarMargin(scrollers.length, win.navigator?.hardwareConcurrency || 0);
    // An observer's margin is fixed, so opening or closing a pane rebuilds them.
    if (nextMargin !== margin) { margin = nextMargin; clearTurns(); }
    for (const scroller of scrollers) {
      const turns = scroller.querySelectorAll?.(`${AGY_PERF_TURN_SELECTOR}:not([data-agy-perf-turn])`) || [];
      if (!turns.length) continue;
      const io = observerFor(scroller);
      if (!io) return;
      for (const turn of turns) { turn.setAttribute('data-agy-perf-turn', ''); io.observe(turn); }
    }
  }
  function sync(options) {
    if (disposed) return;
    const next = perfFlags(options);
    const any = next.offscreenTurns || next.calmIndicators || next.pauseWhenUnfocused;
    if (any) ensureStyle();
    if (flags.offscreenTurns && !next.offscreenTurns) clearTurns();
    flags = next;
    root()?.toggleAttribute?.('data-agy-perf-calm', flags.calmIndicators);
    syncFocus();
    scan();
  }
  win.addEventListener?.('focus', syncFocus);
  win.addEventListener?.('blur', syncFocus);
  return {
    sync,
    scan,
    get unfocusedThrottle() { return flags.pauseWhenUnfocused && !isFocused(); },
    dispose() {
      disposed = true;
      win.removeEventListener?.('focus', syncFocus);
      win.removeEventListener?.('blur', syncFocus);
      clearTurns();
      root()?.removeAttribute?.('data-agy-perf-calm');
      root()?.removeAttribute?.('data-agy-perf-unfocused');
      style?.remove?.();
      style = null;
    }
  };
}
