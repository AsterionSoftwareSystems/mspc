'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const {
  cancelPtyRedraw,
  createTerminalRecoveryState,
  normalizePtyChunk,
  requestInitialPtyRedraw,
  schedulePtyRedraw,
  scheduleWebglRecovery,
  terminalInstanceKey
} = loadTs('src/renderer/src/components/terminalRecovery.ts');

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('terminal generation creates a new instance for the same PTY', () => {
  assert.equal(terminalInstanceKey('pty-agent', 0), 'pty-agent:0');
  assert.equal(terminalInstanceKey('pty-agent', 1), 'pty-agent:1');
});

test('terminal output accepts current and pre-revert message shapes', () => {
  assert.equal(normalizePtyChunk('current'), 'current');
  assert.equal(normalizePtyChunk({ seq: 7, data: 'pre-revert' }), 'pre-revert');
  assert.equal(normalizePtyChunk({ data: 7 }), '');
});

test('initial attach requests exactly one PTY redraw', () => {
  const state = createTerminalRecoveryState();
  let redraws = 0;
  assert.equal(requestInitialPtyRedraw(state, () => { redraws++; }), true);
  assert.equal(requestInitialPtyRedraw(state, () => { redraws++; }), false);
  assert.equal(redraws, 1);
});

test('t-876/O1: a grid-changing fit schedules exactly one deferred redraw', async () => {
  const state = createTerminalRecoveryState();
  let redraws = 0;
  schedulePtyRedraw(state, () => { redraws++; }, 5);
  assert.equal(redraws, 0, 'must not fire synchronously — the whole point is to wait for the TUI');
  await tick(20);
  assert.equal(redraws, 1);
});

test('t-876/O1: repeated fits (e.g. dragging the composer) coalesce into one poke, not one per fit', async () => {
  const state = createTerminalRecoveryState();
  let redraws = 0;
  // t-882: was window=5/tick=1 — a 5x margin real setTimeout can eat under load (event-loop
  // lag pushes a tick(1) past 5ms), letting the previous poke fire before the next fit
  // reschedules it and coalescing into 2 instead of 1. A 50x margin (window=50/tick=1) needs
  // the same tick to blow past FIFTY milliseconds to flake, which isn't "under load", it's
  // the process being starved outright — same real-timer pattern as its neighbors, just a
  // margin actually sized for a shared CI box instead of a quiet laptop.
  for (let i = 0; i < 5; i++) {
    schedulePtyRedraw(state, () => { redraws++; }, 50);
    await tick(1); // each call lands well inside the previous one's 50ms window
  }
  await tick(70);
  assert.equal(redraws, 1, 'a burst of fits must reschedule the SAME poke, never queue several');
});

test('t-897: schedulePtyRedraw RESCHEDULES on every call — a first-wins timer (no reschedule) fires too early', async () => {
  // Jim's review of t-882 flagged this preexisting gap: the coalescing test above only pins "at
  // most one redraw fires," which a "first-wins" mutant (`if (state.pendingRedrawTimer) return;`,
  // never clearing/resetting the timer) ALSO satisfies — it just fires ~delayMs after the FIRST
  // call instead of the LAST one, and a burst that starts early then keeps landing new fits would
  // poke Ink too soon, while it's still mid-resize. This measures WHEN it fires relative to the
  // LAST schedule call, not just that it fired exactly once.
  const state = createTerminalRecoveryState();
  const DELAY = 150;
  let firedAt = null;
  let lastCallAt = 0;
  for (let i = 0; i < 5; i++) {
    schedulePtyRedraw(state, () => { firedAt = Date.now(); }, DELAY);
    lastCallAt = Date.now();
    await tick(20); // spaced well inside DELAY so all 5 calls still coalesce into one timer
  }
  await tick(DELAY + 100);
  assert.ok(firedAt !== null, 'must fire eventually');
  const sinceLastCall = firedAt - lastCallAt;
  assert.ok(sinceLastCall >= DELAY - 40,
    `must fire ~${DELAY}ms after the LAST call (got ${sinceLastCall}ms) -- a first-wins timer would ` +
    `fire only ~${DELAY - 80}ms after the last call here, since it counts from the FIRST call instead`);
});

test('t-876/O1: cancelPtyRedraw stops a pending poke (detach/dispose before it fires)', async () => {
  const state = createTerminalRecoveryState();
  let redraws = 0;
  schedulePtyRedraw(state, () => { redraws++; }, 5);
  cancelPtyRedraw(state);
  await tick(20);
  assert.equal(redraws, 0, 'a detached/disposed pty must never receive a redraw it didn\'t ask for anymore');
});

test('t-876/O1: a synchronously-throwing redraw never escapes to the caller', async () => {
  const state = createTerminalRecoveryState();
  schedulePtyRedraw(state, () => { throw new Error('IPC boom'); }, 5);
  await tick(20); // must not crash the test process
  assert.equal(state.pendingRedrawTimer, null, 'the timer slot is cleared even when the callback throws');
});

// t-876/O1, Angela's gate: the 4 tests above pin schedulePtyRedraw/cancelPtyRedraw as FUNCTIONS,
// but nothing pinned that they're actually CALLED from the two real fit paths. Her mutant
// (deleting just the `schedulePtyRedraw(...)` line from tryFit's grid-changed branch) left
// 42/42 green across the 3 focused files — the wiring itself was untested, so tomorrow someone
// deletes those two lines and the original symptom (stale blank/clipped rows after a resize the
// TUI was still busy with) comes back silently. These pin the SOURCE: the call must sit INSIDE
// the same branch that calls `resizePty`, in both places that branch exists.
const GRID_CHANGED_BRANCH = /if \(entry\.term\.cols !== before\.cols \|\| entry\.term\.rows !== before\.rows\) \{[\s\S]*?\n(\s*)\}/;

test('t-876/O1: PtyTerminalView\'s tryFit calls schedulePtyRedraw INSIDE the grid-changed branch, not just defines it', () => {
  const ptv = read('src/renderer/src/components/PtyTerminalView.tsx');
  const m = GRID_CHANGED_BRANCH.exec(ptv);
  assert.ok(m, 'the grid-changed branch (cols/rows changed → resizePty) must exist in tryFit');
  assert.match(m[0], /window\.cth\.resizePty\(/, 'sanity: this is really the resize branch, not some other cols/rows check');
  assert.match(m[0], /schedulePtyRedraw\(/,
    "the deferred redraw must be called INSIDE this branch — Angela's MT1 (deleting just this call) must go red here");
});

test('t-876/O1: terminalPool\'s reflowTerminal calls schedulePtyRedraw INSIDE the SAME grid-changed branch', () => {
  const pool = read('src/renderer/src/components/terminalPool.ts');
  const m = GRID_CHANGED_BRANCH.exec(pool);
  assert.ok(m, 'the grid-changed branch (cols/rows changed → resizePty) must exist in reflowTerminal');
  assert.match(m[0], /window\.cth\.resizePty\(/, 'sanity: this is really the resize branch');
  assert.match(m[0], /schedulePtyRedraw\(/,
    'reflowTerminal (the wake/focus/webgl-loss path) needs the same nudge — a laptop reopened mid-resize is exactly a "busy TUI"');
});

test('WebGL recovery is deduped and repaints after two frames', () => {
  const state = createTerminalRecoveryState();
  const frames = [];
  let repaints = 0;
  const requestFrame = (cb) => frames.push(cb);

  assert.equal(scheduleWebglRecovery(state, requestFrame, () => { repaints++; }), true);
  assert.equal(scheduleWebglRecovery(state, requestFrame, () => { repaints++; }), false);
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.equal(repaints, 0);
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.equal(repaints, 1);
  assert.equal(state.webglRecoveryPending, false);
});
