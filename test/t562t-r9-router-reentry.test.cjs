'use strict';

/**
 * t-562t follow-up (Kelly's gate, R9/R10): the guard that actually keeps TWO ROUTERS off one hive.
 *
 * t-562t made a thrown bootstrap KEEP the hive lock, so "Try again" RESUMES and re-runs every step —
 * including `hive.startRouter()`. Its tests prove that WIRING: the plan resolves to 'resume', the
 * steps re-run, the lock is not re-acquired. What they cannot prove is the thing the card's title is
 * about. Kelly measured it: removing the re-entry guard from startRouter SURVIVES the whole suite,
 * because the executable test injects SPIES.
 *
 *   A spy proves the call happened. It cannot prove the callee's guard works.
 *
 * So the safety of "no second router" rested on a pre-existing guard that nothing exercised on the
 * path t-562t creates. This file exercises it, on a real HiveManager over a real tmp hive:
 *
 *   startRouter(); startRouter();   ->  exactly ONE interval
 *
 * `setInterval` is counted rather than inspecting `routerTimer`, because the number of live timers IS
 * the number of routers — and the field is the thing a mutant would edit. Counting the syscall keeps
 * the assertion on the effect, not on the bookkeeping.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

/** A real HiveManager over a throwaway home, with setInterval/clearInterval counted. */
function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't562t-r9-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  hive.ensureHive();

  const realSet = global.setInterval;
  const realClear = global.clearInterval;
  const counts = { created: 0, cleared: 0 };
  const handles = [];
  global.setInterval = (...args) => {
    counts.created++;
    // A real handle so clearInterval works, but one that never fires during the test.
    const h = realSet(() => {}, 1_000_000);
    handles.push(h);
    void args;
    return h;
  };
  global.clearInterval = (h) => { counts.cleared++; return realClear(h); };
  t.after(() => {
    for (const h of handles) realClear(h);
    global.setInterval = realSet;
    global.clearInterval = realClear;
  });
  return { home, hive, counts };
}

test('(premise) the floor is enabled and counting — otherwise startRouter returns early and this measures nothing', (t) => {
  const { hive, counts } = floor(t);
  assert.equal(hive.enabled(), true, 'a disabled hive makes startRouter a no-op, so every count below would be 0 for the wrong reason');
  hive.startRouter();
  assert.equal(counts.created, 1, 'the interval counter is not wired to what startRouter actually calls');
});

test('R9: startRouter twice creates ONE interval — one hive, one router', (t) => {
  const { hive, counts } = floor(t);
  hive.startRouter();
  hive.startRouter();
  assert.equal(
    counts.created,
    1,
    `startRouter ran twice and created ${counts.created} intervals. Two intervals on one hive is TWO ROUTERS ` +
      'delivering from the same inboxes — the exact condition t-562t exists to prevent, reached through the ' +
      'resume path that card introduces. The guard is `if (this.routerTimer || !this.enabled()) return;`.'
  );
});

test('R9: and the guard is not a permanent lock — stop then start runs again', (t) => {
  // Without this, `startRouter() { return; }` would pass the test above. The guard must block a
  // SECOND concurrent router, not the router.
  const { hive, counts } = floor(t);
  hive.startRouter();
  hive.stopRouter();
  hive.startRouter();
  assert.equal(counts.created, 2, 'after stopRouter, startRouter must start a new one — the guard is not an off switch');
  assert.equal(counts.cleared, 1, 'stopRouter must actually clear the interval it started');
});

test('R9: a resumed bootstrap calls startRouter again, and that still yields one router', (t) => {
  // The shape t-562t creates, end to end: the same instance re-running the step after a part-way
  // failure. Three attempts, one router.
  const { hive, counts } = floor(t);
  for (let attempt = 0; attempt < 3; attempt++) hive.startRouter();
  assert.equal(counts.created, 1, 'three resumed attempts must leave exactly one router running');
  hive.stopRouter();
  assert.equal(counts.cleared, 1, 'and exactly one to clear — a leaked timer would be a router nobody can stop');
});
