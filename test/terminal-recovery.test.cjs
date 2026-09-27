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
  for (let i = 0; i < 5; i++) {
    schedulePtyRedraw(state, () => { redraws++; }, 5);
    await tick(1); // each call lands well inside the previous one's 5ms window
  }
  await tick(20);
  assert.equal(redraws, 1, 'a burst of fits must reschedule the SAME poke, never queue several');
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
