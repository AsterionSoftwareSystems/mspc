'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

// t-2012: attachTouchScroll references requestAnimationFrame/cancelAnimationFrame (not Node
// globals) and constructs `new WheelEvent(...)` for the alternate-buffer path. Stubbed here,
// before loadTs runs the module, so the flick/wheel paths are exercised deterministically
// instead of skipped.
let rafCallbacks = [];
let rafId = 0;
global.requestAnimationFrame = (cb) => {
  const id = ++rafId;
  rafCallbacks.push({ id, cb });
  return id;
};
global.cancelAnimationFrame = (id) => {
  rafCallbacks = rafCallbacks.filter((r) => r.id !== id);
};
function flushRaf() {
  const batch = rafCallbacks;
  rafCallbacks = [];
  batch.forEach((r) => r.cb());
}
// Fresh fake-rAF queue per test — these are module-level (not per-instance) stand-ins for a
// real browser clock, so a flick left mid-flight by one test must never bleed into the next.
test.beforeEach(() => {
  rafCallbacks = [];
  rafId = 0;
});
global.WheelEvent = global.WheelEvent || class WheelEvent {
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  }
};

const {
  startDrag,
  dragMove,
  endDrag,
  flickLinesAt,
  flickSettled,
  flickTick,
  linesToWheelDeltaY,
  attachTouchScroll
} = loadTs('src/renderer/src/components/terminalTouchScroll.ts');

function makeHost(clientHeight = 200) {
  const listeners = new Map();
  const dispatched = [];
  return {
    clientHeight,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(e) {
      dispatched.push(e);
      return true;
    },
    _listeners: listeners,
    _dispatched: dispatched,
    _fire(type, evt) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(evt);
    }
  };
}

function makeElement() {
  const dispatched = [];
  return {
    dispatchEvent(e) {
      dispatched.push(e);
      return true;
    },
    _dispatched: dispatched
  };
}

function makeTerm(rows = 20, bufferType = 'normal') {
  const scrollCalls = [];
  return {
    rows,
    buffer: { active: { type: bufferType } },
    element: makeElement(), // t-2012 (Jim's review): the real xterm-created child element
    scrollLines(n) { scrollCalls.push(n); },
    _scrollCalls: scrollCalls,
    setBufferType(t) { this.buffer.active.type = t; }
  };
}

// ─── pure math ───────────────────────────────────────────────────────────────

test('dragMove: moving the finger UP (clientY decreasing) scrolls toward the newest output (positive lines) — the natural/content-follows-finger convention', () => {
  const state0 = startDrag(500, 1000);
  const { lines } = dragMove(state0, 460, 1016, 10); // moved up 40px at rowHeightPx=10 -> 4 lines
  assert.equal(lines, 4);
});

test('dragMove: moving the finger DOWN scrolls toward scrollback (negative lines)', () => {
  const state0 = startDrag(500, 1000);
  const { lines } = dragMove(state0, 540, 1016, 10); // moved down 40px
  assert.equal(lines, -4);
});

test('dragMove: fractional travel is carried instead of rounding to nothing every call', () => {
  let state = startDrag(100, 0);
  let r = dragMove(state, 95, 16, 10); // -5px = -0.5 line -> truncates to 0, carries 0.5 (sign flip: up = positive)
  assert.equal(r.lines, 0);
  state = r.state;
  r = dragMove(state, 90, 32, 10); // another -5px -> carry reaches 1.0 -> emits 1 line, carry resets
  assert.equal(r.lines, 1);
  assert.ok(Math.abs(r.state.carryLines) < 1e-9);
});

test('endDrag: a slow release (low trailing velocity) is a deliberate stop, not a flick', () => {
  const state = { lastY: 0, lastT: 0, velocityPxPerMs: 0.01, carryLines: 0 };
  assert.equal(endDrag(state, 10), null);
});

test('endDrag: a fast release produces a flick plan whose sign matches the trailing velocity', () => {
  const state = { lastY: 0, lastT: 0, velocityPxPerMs: 2, carryLines: 0 };
  const plan = endDrag(state, 10);
  assert.ok(plan);
  assert.equal(plan.v0LinesPerMs, 0.2);
  assert.ok(plan.decayPerMs > 0);
});

test('flickLinesAt: monotonically approaches v0/decayPerMs and never overshoots or reverses', () => {
  const plan = { v0LinesPerMs: 0.5, decayPerMs: 0.01 };
  const target = plan.v0LinesPerMs / plan.decayPerMs;
  const samples = [0, 10, 50, 200, 1000, 5000].map((t) => flickLinesAt(plan, t));
  for (let i = 1; i < samples.length; i++) {
    assert.ok(samples[i] >= samples[i - 1] - 1e-9, 'must not decrease for a positive plan');
    assert.ok(samples[i] <= target + 1e-9, 'must never exceed the asymptote');
  }
  assert.ok(Math.abs(samples[samples.length - 1] - target) < 1e-3);
});

test('flickSettled: false right after release, true once the decay has run its course', () => {
  const plan = { v0LinesPerMs: 0.5, decayPerMs: 0.01 };
  assert.equal(flickSettled(plan, 0), false);
  assert.equal(flickSettled(plan, 10000), true);
});

test('flickTick: delta is the integer difference from what was already applied', () => {
  const plan = { v0LinesPerMs: 1, decayPerMs: 0.01 };
  const first = flickTick(plan, 50, 0);
  const second = flickTick(plan, 100, first.appliedLines);
  assert.equal(second.appliedLines - first.appliedLines, second.delta);
});

test('linesToWheelDeltaY: same sign convention as scrollLines (positive = toward the bottom)', () => {
  assert.equal(linesToWheelDeltaY(4, 10), 40);
  assert.equal(linesToWheelDeltaY(-4, 10), -40);
});

// ─── DOM/xterm wiring (fake host + fake term — no real Terminal, no jsdom) ──

test('wiring only ever listens for pointer events — the mouse/wheel paths on the host are completely untouched', () => {
  const host = makeHost();
  attachTouchScroll(host, makeTerm());
  assert.deepEqual([...host._listeners.keys()].sort(), ['pointercancel', 'pointerdown', 'pointermove', 'pointerup']);
});

test('mouse and pen pointers never start or feed a gesture', () => {
  const host = makeHost();
  const term = makeTerm();
  attachTouchScroll(host, term);
  host._fire('pointerdown', { pointerType: 'mouse', pointerId: 1, clientY: 500 });
  host._fire('pointermove', { pointerType: 'mouse', pointerId: 1, clientY: 100 });
  host._fire('pointerup', { pointerType: 'mouse', pointerId: 1, clientY: 100 });
  host._fire('pointerdown', { pointerType: 'pen', pointerId: 2, clientY: 500 });
  host._fire('pointermove', { pointerType: 'pen', pointerId: 2, clientY: 100 });
  assert.deepEqual(term._scrollCalls, []);
  assert.deepEqual(host._dispatched, []);
});

test('normal buffer: a touch drag calls term.scrollLines proportional to finger travel', () => {
  const host = makeHost(200); // rowHeightPx = 200/20 = 10
  const term = makeTerm(20, 'normal');
  attachTouchScroll(host, term);
  host._fire('pointerdown', { pointerType: 'touch', pointerId: 7, clientY: 500 });
  host._fire('pointermove', { pointerType: 'touch', pointerId: 7, clientY: 460 }); // up 40px -> 4 lines
  assert.deepEqual(term._scrollCalls, [4]);
  assert.deepEqual(host._dispatched, []);
});

test('alternate screen buffer: a touch drag dispatches an equivalent wheel event on term.element (not host), so mouse-tracking TUIs still work', () => {
  // t-2012 (Jim's review): xterm's own wheel listener is bound to term.element, a CHILD of
  // host — DOM events bubble up, never down, so dispatching on host would never reach it.
  const host = makeHost(200);
  const term = makeTerm(20, 'alternate');
  attachTouchScroll(host, term);
  host._fire('pointerdown', { pointerType: 'touch', pointerId: 7, clientY: 500 });
  host._fire('pointermove', { pointerType: 'touch', pointerId: 7, clientY: 460 }); // up 40px -> 4 lines
  assert.deepEqual(term._scrollCalls, []);
  assert.deepEqual(host._dispatched, [], 'host itself must never receive the wheel event — xterm cannot see it there');
  assert.equal(term.element._dispatched.length, 1);
  assert.equal(term.element._dispatched[0].type, 'wheel');
  assert.equal(term.element._dispatched[0].deltaY, linesToWheelDeltaY(4, 10));
});

test('a second concurrent touch hands the gesture back to the browser — the first finger stops scrolling', () => {
  const host = makeHost(200);
  const term = makeTerm(20, 'normal');
  attachTouchScroll(host, term);
  host._fire('pointerdown', { pointerType: 'touch', pointerId: 1, clientY: 500 });
  host._fire('pointerdown', { pointerType: 'touch', pointerId: 2, clientY: 500 }); // second finger joins
  host._fire('pointermove', { pointerType: 'touch', pointerId: 1, clientY: 400 });
  assert.deepEqual(term._scrollCalls, []);
});

test('a tap (pointerdown + pointerup with no move) schedules no flick — nothing to continue', () => {
  const host = makeHost(200);
  const term = makeTerm(20, 'normal');
  attachTouchScroll(host, term);
  host._fire('pointerdown', { pointerType: 'touch', pointerId: 1, clientY: 500 });
  host._fire('pointerup', { pointerType: 'touch', pointerId: 1, clientY: 500 });
  assert.equal(rafCallbacks.length, 0);
  assert.deepEqual(term._scrollCalls, []);
});

test('a fast flick keeps scrolling after release, in the same direction, and self-reschedules', () => {
  // Settling itself (elapsed past the decay's tail) is proved deterministically by the pure
  // flickSettled/flickLinesAt tests above — elapsed here is real wall-clock (performance.now()),
  // so driving an actual ~2s decay to completion inside a synchronous unit test would either be
  // flaky (racing the real clock) or slow by design; this test only has to show the wiring
  // applies ticks in the right direction and keeps exactly one frame in flight at a time.
  const host = makeHost(200); // rowHeightPx = 10
  const term = makeTerm(20, 'normal');
  attachTouchScroll(host, term);
  host._fire('pointerdown', { pointerType: 'touch', pointerId: 3, clientY: 1000 });
  host._fire('pointermove', { pointerType: 'touch', pointerId: 3, clientY: 900 }); // fast swipe up
  host._fire('pointerup', { pointerType: 'touch', pointerId: 3, clientY: 900 });
  assert.equal(rafCallbacks.length, 1, 'a flick plan must schedule its first animation frame');

  flushRaf();
  assert.equal(rafCallbacks.length, 1, 'not yet settled this soon after release — exactly one frame stays in flight');
  assert.ok(term._scrollCalls.every((n) => n >= 0), 'an upward swipe must never scroll backward');
});

test('dispose removes every listener it added and cancels a pending flick', () => {
  const host = makeHost(200);
  const term = makeTerm(20, 'normal');
  const handle = attachTouchScroll(host, term);
  host._fire('pointerdown', { pointerType: 'touch', pointerId: 4, clientY: 1000 });
  host._fire('pointermove', { pointerType: 'touch', pointerId: 4, clientY: 900 });
  host._fire('pointerup', { pointerType: 'touch', pointerId: 4, clientY: 900 });
  assert.equal(rafCallbacks.length, 1);

  handle.dispose();
  assert.equal(rafCallbacks.length, 0, 'dispose must cancel a pending flick');
  for (const set of host._listeners.values()) assert.equal(set.size, 0);
});
