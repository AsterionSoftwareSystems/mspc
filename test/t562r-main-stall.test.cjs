'use strict';

/**
 * t-562r: KWin dropped MSPC for not reading its Wayland socket (t-562q), so the
 * main event loop had stalled, and nothing said for how long or when.
 *
 * src/main/mainStall.ts is tested for real here: with a fake clock and timer, and
 * once with a real synchronous block of this process's own loop. procTree's `ps`
 * path (macOS) is bounded by a timeout; it is tested through an injected exec and
 * once through the real `ps`. How index.ts wires the watch is pinned against the
 * source. What this does NOT prove: what stalled the Linux app — that is what the
 * `main-stall` events are for.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const { startStallWatch } = loadTs('src/main/mainStall.ts');
const P = loadTs('src/main/procTree.ts');
const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

function fake({ intervalMs = 500, thresholdMs = 1000, minGapMs = 10_000 } = {}) {
  let t = 0;
  let unrefd = false;
  const log = [];
  const out = [];
  const w = startStallWatch({
    append: (e) => log.push(e),
    writeStdout: (l) => out.push(l),
    now: () => t,
    wallNow: () => 1_789_000_000_000 + t,
    intervalMs, thresholdMs, minGapMs,
    setInterval: () => ({ unref: () => { unrefd = true; } }),
    clearInterval: () => {}
  });
  return { w, log, out, advance: (ms) => { t += ms; w.tick(); }, unrefd: () => unrefd };
}

test('t562r: an on-time loop logs nothing; a tick 1.5 s late logs ONE main-stall with the lag, to log.jsonl and stdout', () => {
  const h = fake();
  for (let i = 0; i < 10; i++) h.advance(500);
  h.advance(600); // 100 ms late: under the 1 s threshold
  assert.equal(h.log.length, 0, 'no event for an on-time or slightly late loop');
  h.advance(2000); // due at +500, came at +2000: 1500 ms late
  assert.equal(h.log.length, 1);
  assert.deepEqual({ kind: h.log[0].kind, ms: h.log[0].ms, at: h.log[0].at }, { kind: 'main-stall', ms: 1500, at: 1_789_000_000_000 + 7600 });
  assert.match(h.out[0], /^\[main-stall\] event loop blocked ~1500 ms$/);
  assert.ok(h.unrefd(), "the timer is unref'd: it never keeps a quitting app alive");
});

test('t562r: rate-limited — a second stall inside minGapMs is not logged, it is counted into the next event as suppressed', () => {
  const h = fake();
  h.advance(2500); // stall 1 (2000 ms): logged
  h.advance(2500); // stall 2, 2.5 s later: inside the 10 s gap, suppressed
  for (let i = 0; i < 14; i++) h.advance(500);
  h.advance(3000); // stall 3 (2500 ms), 12.5 s after the first event: logged, carrying stall 2
  assert.equal(h.log.length, 2);
  assert.equal(h.log[0].ms, 2000);
  assert.equal(h.log[0].suppressed, undefined);
  assert.deepEqual({ ms: h.log[1].ms, suppressed: h.log[1].suppressed }, { ms: 2500, suppressed: 1 });
});

test('t2159 F10a: a stall event is attributed to a beat that ended inside the window and took at least half of it', () => {
  let beat = null;
  const log = [];
  let t = 0;
  const w = startStallWatch({
    append: (e) => log.push(e),
    now: () => t,
    intervalMs: 500, thresholdMs: 1000, minGapMs: 10_000,
    setInterval: () => ({}), clearInterval: () => {},
    currentBeat: () => beat
  });
  // Window is [0, 2000), due at 500 -> lag 1500. A beat that ended at 1000 (inside the
  // window) having taken 900 ms (>= 1500/2 = 750) plausibly explains most of the stall.
  beat = { label: 'breakerBeat', endedAt: 1000, ms: 900 };
  t += 2000; // 1500 ms late
  w.tick();
  assert.equal(log.length, 1);
  assert.equal(log[0].beat, 'breakerBeat');
});

test("t2159 F10a (Jim's review on PR #7): a beat that finished before the window opened is unattributed, even as the most recent name on file", () => {
  const log = [];
  let t = 0;
  // endedAt -100 is BEFORE windowStart (0): whatever it was, it cannot have caused THIS stall.
  const w = startStallWatch({
    append: (e) => log.push(e), now: () => t, intervalMs: 500, thresholdMs: 1000, minGapMs: 10_000,
    setInterval: () => ({}), clearInterval: () => {},
    currentBeat: () => ({ label: 'stalePreviousBeat', endedAt: -100, ms: 5000 })
  });
  t += 2000;
  w.tick();
  assert.equal(log[0].beat, 'unattributed');
});

test("t2159 F10a (Jim's review on PR #7): a beat that ended inside the window but took under half of it is unattributed", () => {
  const log = [];
  let t = 0;
  // Window [0, 2000), lag 1500, half = 750. A 100 ms beat cannot plausibly be the 1500 ms cause.
  const w = startStallWatch({
    append: (e) => log.push(e), now: () => t, intervalMs: 500, thresholdMs: 1000, minGapMs: 10_000,
    setInterval: () => ({}), clearInterval: () => {},
    currentBeat: () => ({ label: 'quickBeat', endedAt: 1000, ms: 100 })
  });
  t += 2000;
  w.tick();
  assert.equal(log[0].beat, 'unattributed');
});

test('t2159 F10a: no currentBeat dep means no `beat` field at all; currentBeat returning null means "unattributed" (a real "we looked and found nothing")', () => {
  const log = [];
  let t = 0;
  const w1 = startStallWatch({ append: (e) => log.push(e), now: () => t, intervalMs: 500, thresholdMs: 1000, setInterval: () => ({}), clearInterval: () => {} });
  t += 2000;
  w1.tick();
  assert.equal('beat' in log[0], false);

  let t2 = 0;
  const log2 = [];
  const w2 = startStallWatch({ append: (e) => log2.push(e), now: () => t2, intervalMs: 500, thresholdMs: 1000, setInterval: () => ({}), clearInterval: () => {}, currentBeat: () => null });
  t2 += 2000;
  w2.tick();
  assert.equal(log2[0].beat, 'unattributed');
});

test('t562r: never throws — a sink that throws (the hive not up yet, stdout gone) is swallowed', () => {
  let t = 0;
  const w = startStallWatch({
    append: () => { throw new ReferenceError('hive used before its declaration'); },
    writeStdout: () => { throw new Error('EPIPE'); },
    now: () => t, intervalMs: 500, setInterval: () => ({}), clearInterval: () => {}
  });
  t = 5000;
  assert.doesNotThrow(() => w.tick());
  assert.doesNotThrow(() => w.stop());
});

test('t562r (real timers): a synchronous 1.3 s block of this event loop is logged as one main-stall', async () => {
  const log = [];
  const w = startStallWatch({ append: (e) => log.push(e), intervalMs: 100, thresholdMs: 1000 });
  try {
    await new Promise((r) => setTimeout(r, 150));
    const end = Date.now() + 1300;
    while (Date.now() < end) { /* block the loop, as a long spawnSync would */ }
    await new Promise((r) => setTimeout(r, 300));
  } finally { w.stop(); }
  const stalls = log.filter((e) => e.kind === 'main-stall');
  assert.equal(stalls.length, 1, JSON.stringify(log));
  assert.ok(stalls[0].ms >= 1000 && stalls[0].ms < 3000, `ms=${stalls[0].ms}`);
  assert.ok(Math.abs(stalls[0].at - Date.now()) < 5000, '`at` is wall time');
});

test("t562r: procTree's ps (macOS path) is bounded by a timeout, and a ps that times out returns an empty table without throwing", () => {
  let seen = null;
  let table;
  assert.doesNotThrow(() => {
    table = P.listProcesses({
      platform: 'darwin',
      exec: (cmd, args, opts) => {
        seen = { cmd, args, opts };
        const e = new Error('spawnSync ps ETIMEDOUT');
        e.code = 'ETIMEDOUT';
        throw e;
      }
    });
  });
  assert.deepEqual(table, []);
  assert.equal(seen.cmd, 'ps');
  assert.ok(seen.opts.timeout > 0 && seen.opts.timeout <= 5000, `timeout=${seen.opts.timeout}`);
});

test('t562r: the ps path still parses a normal table', () => {
  const t = P.listProcesses({
    platform: 'darwin',
    exec: () => '    1     0 Ss   Mon Sep 14 10:00:00 2026\n   42     1 S+   Mon Sep 14 10:00:01 2026\n'
  });
  assert.deepEqual(t.map((e) => [e.pid, e.ppid, e.state, e.start]), [
    [1, 0, 'Ss', 'Mon Sep 14 10:00:00 2026'],
    [42, 1, 'S+', 'Mon Sep 14 10:00:01 2026']
  ]);
});

test('t562r (real ps): the default exec, timeout included, still lists this process', { skip: spawnSync('ps', ['-p', '1']).status !== 0 && 'no ps here' }, () => {
  const t = P.listProcesses({ platform: 'darwin' });
  assert.ok(t.some((e) => e.pid === process.pid), 'this process is in the table');
});

test('t562r: index.ts starts the stall watch right after the exit log (before the fatal handlers), with TDZ-safe sinks', () => {
  const idx = src('src/main/index.ts');
  assert.match(idx, /import \{ startStallWatch \} from '\.\/mainStall';/);
  const install = idx.indexOf('installExitLog({');
  const watch = idx.indexOf('startStallWatch({');
  const uncaught = idx.indexOf("process.on('uncaughtException'");
  assert.ok(install !== -1 && install < watch && watch < uncaught, 'after installExitLog, before the fatal handlers');
  const call = idx.slice(watch, idx.indexOf('});', watch));
  assert.match(call, /append: \(event\) => \{ try \{ hive\.appendLog\(event\); \} catch/);
  assert.match(call, /writeStdout: \(line\) => \{ try \{ writeSync\(1, line \+ '\\n'\); \} catch/);
});

test("t2159 F10a (Jim's review on PR #7): runNamedBeat records {label, endedAt, ms} on performance.now(), and the router tick is wrapped too", () => {
  const idx = src('src/main/index.ts');
  assert.match(idx, /function runNamedBeat<T>\(label: string, fn: \(\) => T\): T \{\n\s*const startedAt = performance\.now\(\);\n\s*try \{\n\s*return fn\(\);\n\s*\} finally \{\n\s*const endedAt = performance\.now\(\);\n\s*lastBeat = \{ label, endedAt, ms: endedAt - startedAt \};/,
    'ms must be measured on the SAME beat run, not re-read later');
  // "Also wrap the router tick" — both the startup arm and the power-resume re-arm pass a
  // wrap function, plus the resume's own catch-up routeOnce() call.
  assert.match(idx, /hive\.startRouter\(1500, \(fn\) => runNamedBeat\('router', fn\)\);[\s\S]{0,400}startEphemeralWorkerWatcher/);
  assert.match(idx, /hive\.startRouter\(1500, \(fn\) => runNamedBeat\('router', fn\)\);\n\s*const drained = runNamedBeat\('router', \(\) => hive\.routeOnce\(\)\);/);
});
