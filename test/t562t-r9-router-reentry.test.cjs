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

test('R9: a DISABLED hive starts no router — the other half of the same guard line', (t) => {
  // Added by t-879 because a mutant found the hole: the guard is
  // `if (this.routerTimer || !this.enabled()) return;`, and the tests above only exercised the
  // re-entry half. Dropping `|| !this.enabled()` — leaving `if (this.routerTimer) return;` —
  // survived the whole file. Two conditions on one line, one of them untested, and the suite
  // reported the line as covered. R10 already had its disabled-hive counterpart; R9 did not, and
  // the asymmetry was invisible because both halves live in the same statement.
  //
  // What the missing half costs: a HiveManager with no home has no inboxes, no registry and no
  // agent folders. A router ticking against that is not merely useless — `enabled()` is the check
  // every path uses before touching HIVE_ROOT, so a timer that runs without it is the one caller
  // that skipped the check, on a 1.5s loop.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't562t-r9-off-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => null); // no home → enabled() is false
  assert.equal(hive.enabled(), false, 'premise: this manager must be disabled, or the count below is 0 for the wrong reason');

  const realSet = global.setInterval;
  const realClear = global.clearInterval;
  let created = 0;
  // The handles are kept and cleared, exactly as floor() does. Without this the test HANGS the
  // runner when it fails: the mutant that removes `!this.enabled()` makes startRouter create a real
  // interval, and a live timer keeps node alive, so a red arrives as a stuck suite instead of a
  // failure. (Found by running that mutant: the process had to be killed, exit 143.) A test whose
  // failure mode is a hang teaches people to distrust the runner rather than read the red.
  const handles = [];
  global.setInterval = (...args) => { created++; void args; const h = realSet(() => {}, 1_000_000); handles.push(h); return h; };
  t.after(() => {
    for (const h of handles) realClear(h);
    global.setInterval = realSet;
  });

  hive.startRouter();
  assert.equal(created, 0,
    'startRouter created an interval on a hive with no home. The `!this.enabled()` half of the '
    + 'guard is gone, so a router is now ticking against a HIVE_ROOT that does not exist.');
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

/**
 * R10 — the other half Kelly named, which I told her was out of reach. It is not, and the technique
 * that reaches it is the one I wrote for this same card: `startEphemeralWorkerWatcher` lives in
 * index.ts, so it cannot be IMPORTED outside electron — but its body can be LIFTED and RUN, exactly
 * as t562t-bootstrap-resume lifts bootstrapHiveServices. "Cannot import" is not "cannot execute", and
 * I had already proved that hours earlier before declaring this uncoverable.
 */

const INDEX = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');

/** Every module-level name the watcher reaches for. Asserted as a PREMISE below: add a dependency and
 *  this file fails LOUDLY instead of faking a name it has never heard of. */
const WATCHER_DEPS = ['hive', 'spawnRequestsDir', 'mkdirSync', 'setInterval', 'ephemeralWorkerTick', 'WORKER_TICK_MS'];

function liftWatcher() {
  const at = INDEX.indexOf('function startEphemeralWorkerWatcher(): void {');
  assert.ok(at >= 0, 'startEphemeralWorkerWatcher is gone — re-check where the watcher is started');
  let depth = 0;
  let i = INDEX.indexOf('{', at);
  const from = i;
  for (; i < INDEX.length; i++) {
    if (INDEX[i] === '{') depth++;
    else if (INDEX[i] === '}' && --depth === 0) break;
  }
  return INDEX.slice(from + 1, i);
}

/** One simulated launch: the body in a closure that owns `workerWatchTimer`, runnable repeatedly. */
function watcher({ enabled = true } = {}) {
  const counts = { created: 0, cleared: 0, mkdir: 0 };
  const fakes = {
    hive: { enabled: () => enabled },
    spawnRequestsDir: () => '/tmp/t562t-r10-does-not-need-to-exist',
    mkdirSync: () => { counts.mkdir++; },
    setInterval: () => { counts.created++; return { fake: counts.created }; },
    ephemeralWorkerTick: async () => {},
    WORKER_TICK_MS: 1500
  };
  // eslint-disable-next-line no-new-func
  const make = new Function(...WATCHER_DEPS, `
    let workerWatchTimer = null;
    return { run: () => { ${liftWatcher()} }, timer: () => workerWatchTimer };
  `);
  const inst = make(...WATCHER_DEPS.map((d) => fakes[d]));
  return { run: () => inst.run(), timer: () => inst.timer(), counts };
}

test('R11 (t-879): the resume path re-runs the boot sweep — safe for STATE, not silent', () => {
  // The third repeated call on the resume path, and the one nobody had written down. t-562t pinned
  // the decision NOT to guard `settleAfterRestart` and `ensureDefaultMissions` (t562t-app-start-once
  // (c)) and named only those two; `disconnectOrphanedAgents()` runs on the same path and was left
  // undeclared. Without a line somewhere, "is it safe to re-run?" is answered by whoever next reads
  // the function, every time.
  //
  // MEASURED on the real `sweepDisconnectedAtBoot`, three passes over one registry that remembers
  // the mark, rather than argued from the source:
  //   - the marked SET is identical every pass, so the registry converges — it recomputes from
  //     (registry x live PTYs) instead of accumulating, which is why re-running is safe;
  //   - but `markDisconnected` and the summary line fire ONCE PER PASS. A resume after a part-way
  //     bootstrap failure therefore writes again and says "N agents disconnected after restart"
  //     again. On this path that is arguably right (it did sweep again) — it is recorded because it
  //     is a REPEAT a reader would otherwise assume was guarded away, not because it is a bug.
  //
  // NOTE for whoever changes this: `SweepAgent.disconnected` is declared in the interface and never
  // read. If you make the sweep skip already-disconnected agents, the second pass returns [] and
  // this test goes red — that is a deliberate behaviour change, so update this pin with the new
  // measurement instead of loosening it.
  const { sweepDisconnectedAtBoot } = loadTs('src/main/disconnectSweep.ts');
  const agents = { god: {}, w1: {}, w2: {}, arch: { archived: true } };
  const marks = [];
  const logs = [];
  const deps = {
    registry: () => ({ godId: 'god', agents }),
    hasLivePty: () => false,
    markDisconnected: (ids) => { marks.push([...ids]); for (const i of ids) agents[i].disconnected = true; },
    log: (l) => logs.push(l)
  };

  const passes = [sweepDisconnectedAtBoot(deps), sweepDisconnectedAtBoot(deps), sweepDisconnectedAtBoot(deps)];
  assert.deepEqual(passes[0], ['w1', 'w2'],
    'premise: the first pass must mark the two PTY-less workers — never god, never the archived one. '
    + 'If this changed, every comparison below is between the wrong things.');
  assert.deepEqual(passes[1], passes[0], 'the second pass must mark the SAME set — convergent, so the registry state is repeat-safe');
  assert.deepEqual(passes[2], passes[0], 'and the third');
  assert.equal(marks.length, 3,
    'the sweep no longer writes once per pass. If it now skips already-disconnected agents that is a '
    + 'change worth making deliberately: re-measure and rewrite this pin, do not relax the number.');
  assert.equal(logs.length, 3,
    'the summary line no longer repeats per pass. Same as above: record the new behaviour, do not '
    + 'weaken the assertion to fit it.');
});

test('(premise) the watcher harness knows EVERY dependency of startEphemeralWorkerWatcher', () => {
  const body = liftWatcher();
  const code = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').replace(/'(?:[^'\\]|\\.)*'/g, "''");
  const roots = new Set();
  const re = /(?<![.\w$])([A-Za-z_$][\w$]*)\s*(?=[.(])/g;
  let m;
  while ((m = re.exec(code))) roots.add(m[1]);
  for (const local of ['if', 'try', 'catch', 'void', 'const', 'return', 'dir']) roots.delete(local);
  assert.deepEqual(
    [...roots].sort(),
    [...WATCHER_DEPS].filter((d) => d !== 'WORKER_TICK_MS' && d !== 'workerWatchTimer').sort(),
    'the watcher gained or lost a dependency — update WATCHER_DEPS and the fakes together, and do NOT ' +
      'delete this assertion: a harness that tolerates an unknown dependency reports green while faking ' +
      'something it has never heard of'
  );
  assert.match(body, /workerWatchTimer \|\|/, 'the re-entry guard is gone from the source, which is the defect R10 exists to catch');
});

test('R10: startEphemeralWorkerWatcher twice creates ONE interval', () => {
  const w = watcher();
  w.run();
  w.run();
  assert.equal(
    w.counts.created,
    1,
    `the watcher started twice created ${w.counts.created} intervals. Two watchers poll the same ` +
      'spawn-requests dir, so one request can be picked up twice — the resume path of t-562t re-runs ' +
      'this step, which is why it needs the guard `if (workerWatchTimer || !hive.enabled()) return;`.'
  );
});

test('R10: a disabled hive starts no watcher at all', () => {
  const w = watcher({ enabled: false });
  w.run();
  assert.equal(w.counts.created, 0, 'no home configured means nothing to watch');
  assert.equal(w.counts.mkdir, 0, 'and it must not even create the directory');
});
