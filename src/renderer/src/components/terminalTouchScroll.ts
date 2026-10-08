/**
 * t-2012 — one-finger touch scrolling for the agent terminal.
 *
 * SIGN CONVENTION (the one thing to get right and keep straight): "positive" always means
 * "toward the bottom / the newest output", matching both `term.scrollLines(n>0)` and
 * `WheelEvent.deltaY > 0`. Touch itself uses the opposite-of-that-on-screen-position
 * convention every touchscreen now ships with ("natural"/content-follows-finger scrolling,
 * no separate toggle the way desktop mouse wheels sometimes have one): dragging a finger UP
 * the screen (`clientY` decreasing) reveals content below, i.e. produces a POSITIVE line
 * delta. All three math functions below (`dragMove`, `endDrag`'s velocity, `linesToWheelDeltaY`)
 * share this one convention so they can be composed without a sign flip at the boundary.
 *
 * The pure math (`startDrag`/`dragMove`/`endDrag`/`flickLinesAt`/`flickSettled`/`flickTick`/
 * `linesToWheelDeltaY`) takes and returns plain numbers only — no xterm, no DOM, no import —
 * so it can be unit tested directly. `attachTouchScroll` is the (impure) DOM/xterm wiring;
 * it takes only the minimal structural shape it needs (duck-typed interfaces below), so a test
 * can exercise it with plain fake objects instead of a real Terminal or a real HTMLElement.
 *
 * On purpose, nothing here forces Chromium's `--touch-events` command-line switch to
 * 'enabled': considered and rejected (t-2012 review, god's call) — the default 'auto' already
 * enables touch handling exactly when a touchscreen is detected, and forcing 'enabled' would
 * flip `'ontouchstart' in window` / `navigator.maxTouchPoints` on every Linux machine, touch or
 * not, which bundled libraries (Monaco's `Gesture.isTouchDevice()` among them) feature-detect
 * on. If a real touchscreen turns out not to generate `pointerType: 'touch'` events without it,
 * that is a case for gating the switch behind an explicit, default-off setting — not forcing it
 * unconditionally — with the regression measured first.
 */

export interface TouchDragState {
  readonly lastY: number;
  readonly lastT: number;
  /** Signed, smoothed px/ms; positive = trending toward the bottom/newest. */
  readonly velocityPxPerMs: number;
  /** Fractional line remainder not yet applied, carried so a slow drag still eventually
   *  produces a line instead of rounding to nothing forever. */
  readonly carryLines: number;
}

export function startDrag(y: number, t: number): TouchDragState {
  return { lastY: y, lastT: t, velocityPxPerMs: 0, carryLines: 0 };
}

/** Low-pass factor applied to each new instantaneous sample, 0..1 (higher = more reactive,
 *  lower = steadier — smooths out the jitter between individual touchmove samples so a flick's
 *  trailing velocity reflects the gesture, not the last noisy sample). */
const VELOCITY_SMOOTHING = 0.35;

/** One touchmove/pointermove sample. Returns the INTEGER line count to apply now, plus the
 *  updated state (which carries the fractional remainder forward). `rowHeightPx` is the
 *  terminal's current cell height in CSS px (host.clientHeight / term.rows at drag start). */
export function dragMove(
  state: TouchDragState,
  y: number,
  t: number,
  rowHeightPx: number
): { state: TouchDragState; lines: number } {
  const dt = Math.max(1, t - state.lastT); // guards duplicate/out-of-order timestamps
  const dy = y - state.lastY;
  const instantVelocity = -dy / dt;
  const velocityPxPerMs = state.velocityPxPerMs + VELOCITY_SMOOTHING * (instantVelocity - state.velocityPxPerMs);
  const carry = state.carryLines + -dy / rowHeightPx;
  const lines = Math.trunc(carry);
  return {
    state: { lastY: y, lastT: t, velocityPxPerMs, carryLines: carry - lines },
    lines
  };
}

export interface FlickPlan {
  readonly v0LinesPerMs: number; // signed
  readonly decayPerMs: number;
}

/** Below this trailing speed, a release is a deliberate stop, not a flick — matches a relaxed
 *  finger lift, not "I want this to keep going." ~150px/s. */
const MIN_FLICK_VELOCITY_PX_PER_MS = 0.15;
const FLICK_HALF_LIFE_MS = 300;
const FLICK_DECAY_PER_MS = Math.LN2 / FLICK_HALF_LIFE_MS;

/** On release: decide whether the drag's trailing velocity should continue as a flick. */
export function endDrag(state: TouchDragState, rowHeightPx: number): FlickPlan | null {
  if (Math.abs(state.velocityPxPerMs) < MIN_FLICK_VELOCITY_PX_PER_MS) return null;
  return { v0LinesPerMs: state.velocityPxPerMs / rowHeightPx, decayPerMs: FLICK_DECAY_PER_MS };
}

/** Cumulative lines scrolled by the flick `elapsedMs` after release — a pure function of time,
 *  so the caller can sample it from a real clock and diff successive calls. Converges to
 *  v0/decayPerMs; never reverses direction. */
export function flickLinesAt(plan: FlickPlan, elapsedMs: number): number {
  const { v0LinesPerMs, decayPerMs } = plan;
  return (v0LinesPerMs / decayPerMs) * (1 - Math.exp(-decayPerMs * elapsedMs));
}

/** True once the flick has decayed enough that the caller should stop ticking it. */
export function flickSettled(plan: FlickPlan, elapsedMs: number): boolean {
  return Math.exp(-plan.decayPerMs * elapsedMs) < 0.01;
}

/** One animation tick: given how many lines were already applied, returns the next integer
 *  delta to apply (the digital-differentiation trick avoids threading fractional carry state
 *  through the flick separately from `dragMove`'s). */
export function flickTick(
  plan: FlickPlan,
  elapsedMs: number,
  appliedLinesSoFar: number
): { appliedLines: number; delta: number; settled: boolean } {
  const appliedLines = Math.trunc(flickLinesAt(plan, elapsedMs));
  return { appliedLines, delta: appliedLines - appliedLinesSoFar, settled: flickSettled(plan, elapsedMs) };
}

/** Converts a line delta into the pixel delta a native WheelEvent would carry for the same
 *  travel (same sign convention as everything else here), for alternate-screen / mouse-tracking
 *  TUIs where `scrollLines` is meaningless (there's no scrollback to move). */
export function linesToWheelDeltaY(lines: number, rowHeightPx: number): number {
  return lines * rowHeightPx;
}

// ─── DOM/xterm wiring ────────────────────────────────────────────────────────
// Below this point everything is impure. The interfaces are intentionally the smallest
// structural shape that does the job, so a test can pass plain fake objects instead of a real
// Terminal/HTMLElement — this file imports neither.

export interface TouchScrollXterm {
  readonly rows: number;
  readonly buffer: { readonly active: { readonly type: string } }; // 'normal' | 'alternate'
  /** xterm's own wheel listener (bindMouse's `this.element`, the `.xterm` div xterm creates
   *  inside `host` on open()) is what must receive the synthetic wheel event — it is a CHILD
   *  of `host`, and DOM events only bubble up, never down, so dispatching on `host` itself
   *  would silently never reach it. Undefined until `term.open()` has run. */
  readonly element: EventTarget | undefined;
  scrollLines(amount: number): void;
}

export interface TouchScrollHost {
  readonly clientHeight: number;
  addEventListener(type: string, listener: (e: PointerEvent) => void): void;
  removeEventListener(type: string, listener: (e: PointerEvent) => void): void;
  dispatchEvent(e: Event): boolean;
}

export interface TouchScrollHandle {
  dispose(): void;
}

/** Safety cap on a single flick's animation loop, however slow its decay — guards against a
 *  runaway rAF loop from an unexpectedly tiny decay constant or a clock glitch. */
const FLICK_MAX_TICK_MS = 2500;

/** Wires one-finger touch scrolling onto `host`. Mouse/pen pointers and real wheel events are
 *  never touched — only `pointerType === 'touch'` is read, so every other input path (mouse
 *  drag-select, trackpad/mouse wheel, pen) keeps running through xterm's own unmodified
 *  listeners. A second concurrent touch hands the gesture back to the browser immediately (so
 *  pinch-zoom / a platform two-finger gesture is never fought), and nothing here ever calls
 *  `preventDefault` — `touch-action: none` on the host (set by the caller) is what stops the
 *  browser's own panning, while tap-to-focus and long-press selection keep working exactly as
 *  the browser already implements them. */
export function attachTouchScroll(host: TouchScrollHost, term: TouchScrollXterm): TouchScrollHandle {
  let activePointerId: number | null = null;
  let touchPointerCount = 0;
  let drag: TouchDragState | null = null;
  let rowHeightPx = 1;
  let flickRaf = 0;
  let flickStart = 0;
  let flickPlan: FlickPlan | null = null;
  let flickApplied = 0;

  const stopFlick = (): void => {
    if (flickRaf) {
      cancelAnimationFrame(flickRaf);
      flickRaf = 0;
    }
    flickPlan = null;
  };

  const applyLines = (lines: number): void => {
    if (lines === 0) return;
    if (term.buffer.active.type === 'alternate') {
      // Jim's review (t-2012): dispatching on `host` never reached xterm's own wheel
      // listener — events bubble up from term.element (a child of host), never down from an
      // ancestor. `host` as a fallback only matters if a gesture somehow outraces open().
      (term.element ?? host).dispatchEvent(new WheelEvent('wheel', {
        deltaY: linesToWheelDeltaY(lines, rowHeightPx),
        deltaMode: 0,
        bubbles: true,
        cancelable: true
      }));
    } else {
      term.scrollLines(lines);
    }
  };

  const tickFlick = (): void => {
    if (!flickPlan) return;
    const elapsed = performance.now() - flickStart;
    const { appliedLines, delta, settled } = flickTick(flickPlan, elapsed, flickApplied);
    if (delta !== 0) {
      applyLines(delta);
      flickApplied = appliedLines;
    }
    if (settled || elapsed > FLICK_MAX_TICK_MS) {
      stopFlick();
      return;
    }
    flickRaf = requestAnimationFrame(tickFlick);
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType !== 'touch') return;
    touchPointerCount++;
    // t-2012: a second finger is a different gesture (pinch, platform selection) — step aside.
    if (touchPointerCount > 1) {
      drag = null;
      activePointerId = null;
      stopFlick();
      return;
    }
    stopFlick();
    activePointerId = e.pointerId;
    rowHeightPx = Math.max(1, host.clientHeight / Math.max(1, term.rows));
    drag = startDrag(e.clientY, performance.now());
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (e.pointerType !== 'touch' || e.pointerId !== activePointerId || !drag) return;
    const { state, lines } = dragMove(drag, e.clientY, performance.now(), rowHeightPx);
    drag = state;
    applyLines(lines);
  };

  const onPointerEnd = (e: PointerEvent): void => {
    if (e.pointerType !== 'touch') return;
    touchPointerCount = Math.max(0, touchPointerCount - 1);
    if (e.pointerId !== activePointerId) return;
    const plan = drag ? endDrag(drag, rowHeightPx) : null;
    activePointerId = null;
    drag = null;
    if (plan) {
      flickPlan = plan;
      flickStart = performance.now();
      flickApplied = 0;
      flickRaf = requestAnimationFrame(tickFlick);
    }
  };

  host.addEventListener('pointerdown', onPointerDown);
  host.addEventListener('pointermove', onPointerMove);
  host.addEventListener('pointerup', onPointerEnd);
  host.addEventListener('pointercancel', onPointerEnd);

  return {
    dispose(): void {
      stopFlick();
      host.removeEventListener('pointerdown', onPointerDown);
      host.removeEventListener('pointermove', onPointerMove);
      host.removeEventListener('pointerup', onPointerEnd);
      host.removeEventListener('pointercancel', onPointerEnd);
    }
  };
}
