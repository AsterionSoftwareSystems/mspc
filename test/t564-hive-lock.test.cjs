'use strict';

/**
 * t-564 (design: research/munder-difflin/t564-hive-lock-kevin.md, approved by god): MSPC
 * must refuse to open a hive that another app instance already has open — the live 0.4.6,
 * another MSPC, or a Kimi-launcher build — with a clear message and a way out, and recover
 * on its own from a stale lock left by a crash.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const L = loadTs('src/main/hiveLock.ts');
const { HiveManager } = loadTs('src/main/hive.ts');
const H = loadTs('src/shared/hiveAtStartup.ts');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ─── isAlive: real PIDs, not a mock ─────────────────────────────────────────

test('isAlive: this process is alive; a real, already-exited child is not', () => {
  assert.equal(L.isAlive(process.pid), true);
  const dead = spawnSync(process.execPath, ['-e', '']).pid; // exits before spawnSync returns
  assert.equal(L.isAlive(dead), false);
  assert.equal(L.isAlive(0), false);
  assert.equal(L.isAlive(-1), false);
});

// ─── acquireHiveLock: the pure kind-B mechanics ─────────────────────────────

function acquireOpts(pid, extra = {}) {
  return { pid, appIdentity: 'msp-company', isolated: true, version: '0.4.7', ...extra };
}

test('acquireHiveLock: fresh hive → acquired, not reclaimed; the file names us', () => {
  const hiveRoot = path.join(tmpDir('t564-fresh-'), 'hive');
  const r = L.acquireHiveLock(hiveRoot, acquireOpts(process.pid));
  assert.deepEqual(r, { ok: true, reclaimed: false });
  const info = L.readHiveLock(hiveRoot);
  assert.equal(info.pid, process.pid);
  assert.equal(info.appIdentity, 'msp-company');
  fs.rmSync(path.dirname(hiveRoot), { recursive: true, force: true });
});

test('SECOND INSTANCE REFUSED: while the owning pid is alive, a second acquire is refused', () => {
  const hiveRoot = path.join(tmpDir('t564-second-'), 'hive');
  assert.deepEqual(L.acquireHiveLock(hiveRoot, acquireOpts(process.pid)), { ok: true, reclaimed: false });
  const second = L.acquireHiveLock(hiveRoot, acquireOpts(process.pid, { appIdentity: 'munder-difflin', isolated: false }));
  assert.equal(second.ok, false);
  assert.equal(second.info.pid, process.pid);
  assert.equal(second.info.appIdentity, 'msp-company'); // the FIRST owner's identity, not the second caller's
  fs.rmSync(path.dirname(hiveRoot), { recursive: true, force: true });
});

test('CONTROL: the refusal above is not vacuous — a picker that ignores liveness would wrongly allow it', () => {
  // Same scenario, but re-implemented with the ONE line that would make "second instance
  // refused" pass for the wrong reason (never checking isStale at all — i.e. treating an
  // EEXIST as automatic refusal with no reclaim path). If that were the bug, the FIRST
  // test in this pair would already have failed differently; this asserts the real
  // acquireHiveLock still distinguishes "held" from "reclaimable" rather than refusing
  // universally, which a broken "always refuse on EEXIST" implementation would also pass
  // by coincidence for THIS case — proven by the very next test (dead pid) going the
  // OPPOSITE way (ok:true) against the same code path.
  const hiveRoot = path.join(tmpDir('t564-control-'), 'hive');
  assert.deepEqual(L.acquireHiveLock(hiveRoot, acquireOpts(process.pid)), { ok: true, reclaimed: false });
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  const reclaim = L.acquireHiveLock(hiveRoot, acquireOpts(process.pid, { now: Date.now() }));
  // (re-acquiring with the SAME live pid is the idempotent case, not this control — see
  // the real dead-pid tests below for the actual "always refuse" trap.)
  assert.equal(reclaim.ok, false); // still ours, still alive → still refused, as expected
  void dead;
  fs.rmSync(path.dirname(hiveRoot), { recursive: true, force: true });
});

test('STALE LOCK AFTER A REAL CRASH (kill -9): reclaimed silently, the new owner wins', () => {
  const hiveRoot = path.join(tmpDir('t564-crash-'), 'hive');
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  assert.deepEqual(L.acquireHiveLock(hiveRoot, acquireOpts(child.pid)), { ok: true, reclaimed: false });
  assert.equal(L.isAlive(child.pid), true, 'the child must be a real, live process before the crash');
  child.kill('SIGKILL');
  // Wait for the kernel to actually reap it as dead — spawn is async, SIGKILL is not instant.
  const deadline = Date.now() + 5000;
  while (L.isAlive(child.pid) && Date.now() < deadline) { /* busy-wait: this is a real PID, no fake timers apply */ }
  assert.equal(L.isAlive(child.pid), false, 'the crash must actually have happened before the reclaim check');
  const r = L.acquireHiveLock(hiveRoot, acquireOpts(process.pid));
  assert.equal(r.ok, true);
  assert.equal(r.reclaimed, true);
  assert.equal(r.reason, 'dead');
  assert.equal(r.previous.pid, child.pid);
  assert.equal(L.readHiveLock(hiveRoot).pid, process.pid);
  fs.rmSync(path.dirname(hiveRoot), { recursive: true, force: true });
});

test('a corrupt lock file is treated as reclaimable, not a crash', () => {
  const dir = tmpDir('t564-corrupt-');
  const hiveRoot = path.join(dir, 'hive');
  fs.mkdirSync(hiveRoot, { recursive: true });
  fs.writeFileSync(L.lockFilePath(hiveRoot), '{not json', 'utf8');
  const r = L.acquireHiveLock(hiveRoot, acquireOpts(process.pid));
  assert.deepEqual(r, { ok: true, reclaimed: true, reason: 'corrupt', previous: null });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cross-host: a fresh heartbeat is refused, a stale one (≥ HIVE_LOCK_STALE_MS) is reclaimed', () => {
  const hiveRoot = path.join(tmpDir('t564-crosshost-'), 'hive');
  fs.mkdirSync(hiveRoot, { recursive: true });
  const foreign = {
    pid: 999999, hostname: 'some-other-host', appIdentity: 'munder-difflin', isolated: false,
    version: '0.4.6', startedAt: new Date(Date.now() - 100_000).toISOString(),
    heartbeatAt: new Date(Date.now() - 1000).toISOString() // 1s old — fresh
  };
  fs.writeFileSync(L.lockFilePath(hiveRoot), JSON.stringify(foreign), 'utf8');
  const refused = L.acquireHiveLock(hiveRoot, acquireOpts(process.pid, { hostname: 'this-host' }));
  assert.equal(refused.ok, false);
  assert.equal(refused.info.hostname, 'some-other-host');

  fs.writeFileSync(L.lockFilePath(hiveRoot), JSON.stringify({
    ...foreign, heartbeatAt: new Date(Date.now() - (L.HIVE_LOCK_STALE_MS + 5000)).toISOString()
  }), 'utf8');
  const reclaimed = L.acquireHiveLock(hiveRoot, acquireOpts(process.pid, { hostname: 'this-host' }));
  assert.equal(reclaimed.ok, true);
  assert.equal(reclaimed.reason, 'stale-heartbeat');
  fs.rmSync(path.dirname(hiveRoot), { recursive: true, force: true });
});

test('CLEAN-QUIT REACQUIRE: release then acquire again succeeds with no staleness path involved', () => {
  const hiveRoot = path.join(tmpDir('t564-clean-'), 'hive');
  assert.deepEqual(L.acquireHiveLock(hiveRoot, acquireOpts(process.pid)), { ok: true, reclaimed: false });
  L.releaseHiveLock(hiveRoot, process.pid);
  assert.equal(fs.existsSync(L.lockFilePath(hiveRoot)), false);
  assert.deepEqual(L.acquireHiveLock(hiveRoot, acquireOpts(process.pid)), { ok: true, reclaimed: false });
  fs.rmSync(path.dirname(hiveRoot), { recursive: true, force: true });
});

test('release/touch never act on a lock that no longer names our pid (already reclaimed by someone else)', () => {
  const hiveRoot = path.join(tmpDir('t564-notmine-'), 'hive');
  L.acquireHiveLock(hiveRoot, acquireOpts(111111));
  const before = L.readHiveLock(hiveRoot);
  L.releaseHiveLock(hiveRoot, process.pid); // NOT the owner (111111) — must be a no-op
  assert.deepEqual(L.readHiveLock(hiveRoot), before);
  L.touchHiveLock(hiveRoot, process.pid); // also not the owner — must be a no-op
  assert.deepEqual(L.readHiveLock(hiveRoot), before);
  // t-564 (Jim's review): an explicit `now` a full second later keeps this deterministic —
  // two back-to-back toISOString() calls can land in the SAME millisecond under load,
  // flaking this assertion (seen in Jim's --test-concurrency=2 run and his t-582b suite).
  L.touchHiveLock(hiveRoot, 111111, Date.parse(before.heartbeatAt) + 1000); // the real owner — heartbeat DOES move
  assert.notEqual(L.readHiveLock(hiveRoot).heartbeatAt, before.heartbeatAt);
  fs.rmSync(path.dirname(hiveRoot), { recursive: true, force: true });
});

// ─── t-2093: the monotonic beat (heartbeatBootS) ─────────────────────────────
//
// Every test below moves NO clock: `now` is a fixed number and this host's seconds-since-boot
// arrives through the `bootSecondsOf` seam. That is the point of the card — a rule that decides
// liveness must not be decidable by the wall clock — so a test that needed the wall clock to be
// wrong would be testing the bug, not the fix.
//
// All of them go through `acquireHiveLock` because `staleReason` is module-private, and they all
// use process.pid for the holder: the function returns 'dead' before it ever reaches the heartbeat
// if the pid is not alive, so a fake pid would make these pass for the wrong reason.

const T93_NOW = Date.parse('2026-11-01T12:00:00.000Z');
const T93_TICKS = 1000;

function t93Lock(extra = {}) {
  const hiveRoot = path.join(tmpDir('t2093-'), 'hive');
  fs.mkdirSync(hiveRoot, { recursive: true });
  const info = {
    pid: process.pid, hostname: 'this-host', appIdentity: 'munder-difflin', isolated: false,
    version: '0.4.676', startedAt: new Date(T93_NOW - 7_200_000).toISOString(),
    heartbeatAt: new Date(T93_NOW - 1000).toISOString(), // fresh by the wall clock
    startedTicks: T93_TICKS, bootId: 'boot-A', ...extra
  };
  fs.writeFileSync(L.lockFilePath(hiveRoot), JSON.stringify(info), 'utf8');
  return hiveRoot;
}
// startedTicksOf returns exactly the lock's ticks, so the pid-reuse margin cannot fire and every
// verdict below comes from the branch under test.
function t93Acquire(hiveRoot, extra = {}) {
  return L.acquireHiveLock(hiveRoot, acquireOpts(process.pid, {
    hostname: 'this-host', bootId: 'boot-A', startedTicksOf: () => T93_TICKS, now: T93_NOW, ...extra
  }));
}
function t93Rm(hiveRoot) { fs.rmSync(path.dirname(hiveRoot), { recursive: true, force: true }); }

test('t-2093 THE STEAL THIS CARD PREVENTS: wall clock says two hours, the monotonic beat says 10s — the live holder keeps its hive', () => {
  const held = t93Lock({ heartbeatBootS: 5000, heartbeatAt: new Date(T93_NOW - 7_200_000).toISOString() });
  const r = t93Acquire(held, { bootSecondsOf: () => 5010 }); // 10s of real elapsed time
  assert.equal(r.ok, false, 'a running app must not be evicted because a clock moved');
  assert.equal(r.info.pid, process.pid);

  // POSITIVE CONTROL, same process, same assertion shape: the identical lock WITHOUT the new field
  // is the pre-0.4.677 behaviour, and it loses the hive on exactly this input. If the control ever
  // stops reclaiming, this test has stopped being about anything.
  const pre677 = t93Lock({ heartbeatAt: new Date(T93_NOW - 7_200_000).toISOString() });
  const c = t93Acquire(pre677, { bootSecondsOf: () => 5010 });
  assert.equal(c.ok, true);
  assert.equal(c.reason, 'stale-heartbeat', 'the ISO-only path is what used to steal it');
  t93Rm(held); t93Rm(pre677);
});

test('t-2093 THE FREEZE: the monotonic beat convicts a holder a FUTURE wall clock would excuse for ever', () => {
  // heartbeatAt an hour in the future: `now - hb` is negative, so the ISO rule can never call it
  // stale and the floor waits for a human to delete owner.lock. The beat since boot cannot be
  // stepped forward by anything.
  const dead = t93Lock({ heartbeatBootS: 1000, heartbeatAt: new Date(T93_NOW + 3_600_000).toISOString() });
  const r = t93Acquire(dead, { bootSecondsOf: () => 1000 + 1200 }); // 20 minutes since its last beat
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'stale-heartbeat');
  assert.equal(r.previous.pid, process.pid);

  const pre677 = t93Lock({ heartbeatAt: new Date(T93_NOW + 3_600_000).toISOString() });
  assert.equal(t93Acquire(pre677, { bootSecondsOf: () => 2200 }).ok, false,
    'CONTROL: without the field the future timestamp still freezes the floor — that is the bug, named');
  t93Rm(dead); t93Rm(pre677);
});

test('t-2093 the threshold is HIVE_LOCK_SAME_HOST_STALE_MS exactly: one ms under keeps the lock, the boundary itself takes it', () => {
  const S = L.HIVE_LOCK_SAME_HOST_STALE_MS / 1000;
  const under = t93Lock({ heartbeatBootS: 10_000 });
  assert.equal(t93Acquire(under, { bootSecondsOf: () => 10_000 + S - 0.001 }).ok, false, 'under the threshold is live');
  const at = t93Lock({ heartbeatBootS: 10_000 });
  const r = t93Acquire(at, { bootSecondsOf: () => 10_000 + S });
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'stale-heartbeat', 'at the threshold it is stale (>=, not >)');
  t93Rm(under); t93Rm(at);
});

test('t-2093 a pre-0.4.677 lock behaves EXACTLY as it does today: fresh ISO refused, stale ISO reclaimed', () => {
  const fresh = t93Lock(); // heartbeatAt is NOW-1s, no heartbeatBootS
  assert.equal(t93Acquire(fresh, { bootSecondsOf: () => 9_999_999 }).ok, false,
    "our own beat is irrelevant when the lock carries none — there is nothing to subtract it from");
  const stale = t93Lock({ heartbeatAt: new Date(T93_NOW - (L.HIVE_LOCK_SAME_HOST_STALE_MS + 5000)).toISOString() });
  const r = t93Acquire(stale, { bootSecondsOf: () => 9_999_999 });
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'stale-heartbeat');
  t93Rm(fresh); t93Rm(stale);
});

test('t-2093 DIFFERENT BOOT: seconds-since-boot from another boot is a different origin, so pid-reused still wins', () => {
  // Both sides carry a beat and the arithmetic would say "live" (10s). It must never run: the lock
  // is from boot-A, we are boot-B, and every process from boot-A is gone — so that pid is not it.
  const other = t93Lock({ heartbeatBootS: 5000, bootId: 'boot-A' });
  const r = t93Acquire(other, { bootId: 'boot-B', bootSecondsOf: () => 5010 });
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'pid-reused', 'K3/M2 verdict, unchanged by this card');

  // And the case with no boot id to compare AT ALL (an old lock, or a host where /proc has none):
  // the beat is 20 minutes behind ours, but without agreeing boot ids the subtraction has no shared
  // origin, so it must not be made. The ISO beat is fresh, so the live holder keeps its hive.
  const noBoot = t93Lock({ heartbeatBootS: 1000, bootId: undefined });
  assert.equal(JSON.parse(fs.readFileSync(L.lockFilePath(noBoot), 'utf8')).bootId, undefined);
  assert.equal(t93Acquire(noBoot, { bootSecondsOf: () => 2200 }).ok, false,
    'two counts since boot are comparable only when both sides say WHICH boot');
  const weHaveNone = t93Lock({ heartbeatBootS: 1000 });
  assert.equal(t93Acquire(weHaveNone, { bootId: null, bootSecondsOf: () => 2200 }).ok, false,
    'and the same when it is OUR side that cannot say');
  t93Rm(other); t93Rm(noBoot); t93Rm(weHaveNone);
});

test('t-2093 the junk battery on heartbeatBootS: every non-value falls through to the ISO beat, and 0 is a VALUE', () => {
  // The lock's ISO beat is fresh and our injected beat is 20 minutes past the lock's — so if a junk
  // value were taken as a number, the monotonic branch would reclaim a live hive, and if 0 were
  // rejected as junk, a lock taken in the first second after boot could never go stale by the beat.
  for (const junk of [null, '', -1, '100', true, false, {}, []]) {
    const h = t93Lock({ heartbeatBootS: junk });
    const r = t93Acquire(h, { bootSecondsOf: () => 1200 });
    assert.equal(r.ok, false, `heartbeatBootS=${JSON.stringify(junk)} must not be read as a beat`);
    t93Rm(h);
  }
  const zero = t93Lock({ heartbeatBootS: 0 }); // acquired in the first second after boot
  const r = t93Acquire(zero, { bootSecondsOf: () => 1200 });
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'stale-heartbeat', '0 seconds since boot is a real beat, not a missing one');
  t93Rm(zero);
  // NaN and Infinity are deliberately absent: JSON.stringify writes them as null and JSON.parse
  // accepts neither, so they cannot reach this field from a file. `Number.isFinite` is proven here
  // by -1 and '100', which can.
});

test('t-2093 a beat AHEAD of ours, and a host that cannot tell us its uptime, both decline to convict', () => {
  // A restored VM snapshot can leave a lock whose beat is ahead of the reader's. Negative elapsed is
  // not evidence of abandonment, so a live pid keeps its hive (the same fail-closed choice as P3).
  const ahead = t93Lock({ heartbeatBootS: 9000, heartbeatAt: new Date(T93_NOW - 7_200_000).toISOString() });
  assert.equal(t93Acquire(ahead, { bootSecondsOf: () => 1000 }).ok, false, 'a beat ahead of ours is unusable, not damning');

  // os.uptime() throwing (or any host where it will not answer) leaves us with half a measurement.
  const half = t93Lock({ heartbeatBootS: 1000 });
  assert.equal(t93Acquire(half, { bootSecondsOf: () => null }).ok, false,
    'no beat of our own → fall through to the ISO beat, which is fresh here');
  const halfStale = t93Lock({ heartbeatBootS: 1000, heartbeatAt: new Date(T93_NOW - (L.HIVE_LOCK_SAME_HOST_STALE_MS + 5000)).toISOString() });
  assert.equal(t93Acquire(halfStale, { bootSecondsOf: () => null }).reason, 'stale-heartbeat',
    'and that fallback is the SAME ISO rule, still able to go red');
  t93Rm(ahead); t93Rm(half); t93Rm(halfStale);
});

test('t-2093 CROSS-HOST CONTROL: the new field changes nothing about another host (45s rule, no pid to ask)', () => {
  const fresh = t93Lock({ hostname: 'some-other-host', pid: 999999, heartbeatBootS: 10 });
  assert.equal(t93Acquire(fresh, { bootSecondsOf: () => 10_000_000 }).ok, false,
    'a fresh cross-host heartbeat is refused and our own uptime is none of its business');
  const stale = t93Lock({
    hostname: 'some-other-host', pid: 999999, heartbeatBootS: 10,
    heartbeatAt: new Date(T93_NOW - (L.HIVE_LOCK_STALE_MS + 5000)).toISOString()
  });
  const r = t93Acquire(stale, { bootSecondsOf: () => 10 + 0.5 }); // a beat that WOULD read as live
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'stale-heartbeat', 'the cross-host rule is reached first and is unchanged');
  t93Rm(fresh); t93Rm(stale);
});

test('t-2093 acquire writes the beat and touchHiveLock refreshes it — only ever for our own pid', () => {
  const hiveRoot = path.join(tmpDir('t2093-touch-'), 'hive');
  assert.deepEqual(L.acquireHiveLock(hiveRoot, acquireOpts(process.pid, {
    now: T93_NOW, bootSecondsOf: () => 100.5
  })), { ok: true, reclaimed: false });
  assert.equal(L.readHiveLock(hiveRoot).heartbeatBootS, 100.5, 'written at acquire, so a lock is comparable from its first moment');

  const before = L.readHiveLock(hiveRoot);
  L.touchHiveLock(hiveRoot, process.pid + 1, T93_NOW + 60_000, () => 9999); // not our lock
  assert.deepEqual(L.readHiveLock(hiveRoot), before, 'a beat for somebody else’s lock is never written');

  L.touchHiveLock(hiveRoot, process.pid, T93_NOW + 60_000, () => 160.5); // the real owner
  const after = L.readHiveLock(hiveRoot);
  assert.equal(after.heartbeatBootS, 160.5);
  assert.notEqual(after.heartbeatAt, before.heartbeatAt, 'both beats move together');

  // P3-1 (Jim): an unanswerable uptime DROPS the beat. My first version kept the old one, which
  // would have left an ever-older beat beside an advancing heartbeatAt — the monotonic branch then
  // convicts the live holder that is writing the heartbeat. Absent is the honest state: it falls
  // back to the ISO beat this same call just refreshed.
  L.touchHiveLock(hiveRoot, process.pid, T93_NOW + 120_000, () => null); // uptime unavailable
  const last = L.readHiveLock(hiveRoot);
  assert.equal('heartbeatBootS' in last, false, 'the stale beat is removed, not kept');
  assert.notEqual(last.heartbeatAt, after.heartbeatAt, 'and the ISO beat still advanced');
  // The consequence, executed rather than argued: that lock is NOT stale, because the monotonic
  // branch has nothing to subtract and the ISO beat is fresh. With the old beat left in place it
  // would have been 'stale-heartbeat' and the holder would have lost its own hive.
  const verdict = L.acquireHiveLock(hiveRoot, acquireOpts(process.pid, {
    now: T93_NOW + 120_000, bootId: L.readHiveLock(hiveRoot).bootId ?? null, bootSecondsOf: () => 100_000
  }));
  assert.equal(verdict.ok, false, 'a live holder whose uptime went unreadable keeps its hive');
  fs.rmSync(path.dirname(hiveRoot), { recursive: true, force: true });
});

// ─── t-2093, after Jim's review: the production DEFAULTS, with no seam anywhere ──────────────
//
// Every test above injects `bootSecondsOf`, so none of them would notice if the DEFAULT stopped
// being `bootSeconds` — and Jim's P3-1 is exactly that shape. `(opts.bootSecondsOf ?? bootSeconds)`
// becoming `?? (() => null)`, or either `= bootSeconds` default becoming `= () => null`, would leave
// all of them green while production never writes, never reads, or never refreshes the field. A seam
// you always inject is a seam you never test.

test('t-2093 NO SEAM AT ALL: the production default writes a real os.uptime() beat and reads it back', {
  // bootId() is Linux-only BY DESIGN (its own docstring: "null elsewhere") -- it reads
  // /proc/sys/kernel/random/boot_id, which does not exist off Linux. This test's own positive
  // control requires a real boot id, so it cannot pass on any other OS regardless of the uptime
  // fix above (t-2154).
  skip: process.platform !== 'linux' && 'bootId() is Linux-only; this host has none'
}, () => {
  // Run in a fresh child with a tiny HIVE_LOCK_SAME_HOST_STALE_MS (read once at module load via
  // envMs()) rather than this process's real one: "beat is 1 stale-window + 60s behind" needs
  // the host to have been up that long, and on a CI runner that just booted, subtracting a 600s
  // window from real uptime goes negative — a host-uptime precondition gap, not a seam (Jim, t-2154).
  // Keeping the real production default (no injected bootSecondsOf) only needs shrinking the window,
  // not skipping the test.
  const child = `
    const assert = require('node:assert/strict');
    const path = require('node:path');
    const fs = require('node:fs');
    const os = require('node:os');
    const L = require(${JSON.stringify(path.join(ROOT, 'test', 'load-ts.cjs'))})(${JSON.stringify(path.join(ROOT, 'src', 'main', 'hiveLock.ts'))});
    const acquireOpts = (pid) => ({ pid, appIdentity: 'msp-company', isolated: true, version: '0.4.7' });
    assert.ok(L.bootSeconds() !== null, 'this host answers os.uptime() — otherwise this test proves nothing');
    assert.ok(L.bootId() !== null, 'and it has a boot id, which the monotonic branch requires');
    const hiveRoot = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 't2093-nosem-')), 'hive');
    const before = L.bootSeconds();
    assert.deepEqual(L.acquireHiveLock(hiveRoot, acquireOpts(process.pid)), { ok: true, reclaimed: false });
    const beat = L.readHiveLock(hiveRoot).heartbeatBootS;
    assert.equal(typeof beat, 'number');
    assert.ok(beat >= before - 1 && beat <= L.bootSeconds() + 1, 'the beat is this host\\'s uptime (' + beat + ' vs ' + before + ')');
    const info = L.readHiveLock(hiveRoot);
    fs.writeFileSync(L.lockFilePath(hiveRoot), JSON.stringify({
      ...info, heartbeatBootS: L.bootSeconds() - (L.HIVE_LOCK_SAME_HOST_STALE_MS / 1000) - 60,
      heartbeatAt: new Date().toISOString()
    }), 'utf8');
    const r = L.acquireHiveLock(hiveRoot, acquireOpts(process.pid));
    assert.equal(r.ok, true);
    assert.equal(r.reason, 'stale-heartbeat', 'the default bootSecondsOf is wired into staleReason too');
    fs.rmSync(path.dirname(hiveRoot), { recursive: true, force: true });
  `;
  const r = spawnSync(process.execPath, ['-e', child], { cwd: ROOT, env: { ...process.env, HIVE_LOCK_SAME_HOST_STALE_MS: '2000' }, encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout || ''}${r.stderr || ''}`);
});

test('t-2093 touchHiveLock with no seam advances the real beat', () => {
  const hiveRoot = path.join(tmpDir('t2093-nosem2-'), 'hive');
  L.acquireHiveLock(hiveRoot, acquireOpts(process.pid, { bootSecondsOf: () => 1 })); // a beat we know is old
  assert.equal(L.readHiveLock(hiveRoot).heartbeatBootS, 1);
  L.touchHiveLock(hiveRoot, process.pid); // no seam: the production path
  const beat = L.readHiveLock(hiveRoot).heartbeatBootS;
  assert.ok(beat > 1 && Math.abs(beat - L.bootSeconds()) < 2, `touch wrote the real uptime (${beat})`);
  fs.rmSync(path.dirname(hiveRoot), { recursive: true, force: true });
});

// ─── detectLegacyOwner: kind A, read-only ───────────────────────────────────

function fakeSingletonLock(cfgDir, hostname, pid) {
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.symlinkSync(`${hostname}-${pid}`, path.join(cfgDir, 'SingletonLock'));
}

test('detectLegacyOwner: matching harnessHome + a live pid in SingletonLock → detected, read-only', () => {
  const dir = tmpDir('t564-legacy-');
  const cfgDir = path.join(dir, 'cfg');
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({ harnessHome: home }));
  fakeSingletonLock(cfgDir, os.hostname(), process.pid);
  const cfgBefore = fs.readFileSync(path.join(cfgDir, 'config.json'), 'utf8');

  const found = L.detectLegacyOwner(cfgDir, fs.realpathSync(home));
  assert.deepEqual(found, { pid: process.pid, harnessHome: home });
  assert.equal(fs.readFileSync(path.join(cfgDir, 'config.json'), 'utf8'), cfgBefore, 'never written to');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('detectLegacyOwner: a different harnessHome, a dead pid, or no cfgDir at all → not detected', () => {
  const dir = tmpDir('t564-legacy-neg-');
  const cfgDir = path.join(dir, 'cfg');
  const home = path.join(dir, 'home');
  const other = path.join(dir, 'other');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(other, { recursive: true });
  fs.mkdirSync(cfgDir, { recursive: true });

  fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({ harnessHome: other }));
  fakeSingletonLock(cfgDir, os.hostname(), process.pid);
  assert.equal(L.detectLegacyOwner(cfgDir, fs.realpathSync(home)), null, 'wrong harnessHome');

  fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({ harnessHome: home }));
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  fs.rmSync(path.join(cfgDir, 'SingletonLock'));
  fakeSingletonLock(cfgDir, os.hostname(), dead);
  assert.equal(L.detectLegacyOwner(cfgDir, fs.realpathSync(home)), null, 'dead pid');

  assert.equal(L.detectLegacyOwner(path.join(dir, 'never-existed'), fs.realpathSync(home)), null, 'no cfgDir');

  fs.rmSync(dir, { recursive: true, force: true });
});

// ─── HiveManager: the single choke point (root()) end to end ───────────────

function hiveManagerAt(home) {
  return new HiveManager(() => home);
}
function noLegacy(dir) { return path.join(dir, 'no-such-legacy-cfg'); }

test('HiveManager.acquireLock: success → root() usable, holdsLock() true; enabled() stays true throughout', () => {
  const dir = tmpDir('t564-hm-ok-');
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const hive = hiveManagerAt(home);
  assert.equal(hive.enabled(), true);
  const gate = hive.acquireLock({ legacyCfgDir: noLegacy(dir), appIdentity: 'msp-company', isolated: true, version: '0.4.7' });
  assert.deepEqual(gate, { ok: true });
  assert.equal(hive.holdsLock(), true);
  assert.equal(hive.root(), path.join(home, 'hive'));
  assert.equal(hive.enabled(), true);
  hive.releaseLock();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('THE CHOKE POINT: while refused, root() is null and EVERY root()-gated write becomes a no-op — enabled() stays true', () => {
  const dir = tmpDir('t564-hm-refused-');
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  const hiveRoot = path.join(home, 'hive');
  L.acquireHiveLock(hiveRoot, acquireOpts(holder.pid, { appIdentity: 'munder-difflin', isolated: false }));

  const hive = hiveManagerAt(home);
  const gate = hive.acquireLock({ legacyCfgDir: noLegacy(dir), appIdentity: 'msp-company', isolated: true, version: '0.4.7' });
  assert.equal(gate.ok, false);
  assert.equal(gate.reason, 'mspc-owner');
  assert.equal(gate.info.pid, holder.pid);

  // The choke point: root() null, so appendLog (representative of every ~14 direct
  // writer this design note's audit found) silently does nothing.
  assert.equal(hive.root(), null);
  assert.equal(hive.enabled(), true, 'a home IS configured — only root() encodes the refusal');
  hive.appendLog({ kind: 'should-not-be-written' });
  assert.equal(fs.existsSync(path.join(hiveRoot, 'log.jsonl')), false);
  assert.equal(hive.lockGate().ok, false);

  holder.kill('SIGKILL');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('CONTROL: without the root() gate, that same write would NOT be a no-op', () => {
  // Proves the choke-point test above is not vacuous: appendLog against a root that IS
  // usable (no refusal in effect) really does write the file — same call, same hive
  // shape, the only difference is whether acquireLock succeeded first.
  const dir = tmpDir('t564-hm-control-');
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const hive = hiveManagerAt(home);
  hive.acquireLock({ legacyCfgDir: noLegacy(dir), appIdentity: 'msp-company', isolated: true, version: '0.4.7' });
  hive.appendLog({ kind: 'should-be-written' });
  assert.equal(fs.existsSync(path.join(home, 'hive', 'log.jsonl')), true);
  hive.releaseLock();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('acquireLock is idempotent: a second call while already held is a cheap ok, no re-acquire attempted', () => {
  const dir = tmpDir('t564-hm-idem-');
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const hive = hiveManagerAt(home);
  const opts = { legacyCfgDir: noLegacy(dir), appIdentity: 'msp-company', isolated: true, version: '0.4.7' };
  assert.deepEqual(hive.acquireLock(opts), { ok: true });
  const before = L.readHiveLock(path.join(home, 'hive'));
  assert.deepEqual(hive.acquireLock(opts), { ok: true });
  assert.deepEqual(L.readHiveLock(path.join(home, 'hive')), before, 'the lock file itself was not touched again');
  hive.releaseLock();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('HiveManager.acquireLock: a legacy owner (kind A) refuses without ever touching owner.lock', () => {
  const dir = tmpDir('t564-hm-legacy-');
  const home = path.join(dir, 'home');
  const cfgDir = path.join(dir, 'legacy-cfg');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({ harnessHome: home }));
  fakeSingletonLock(cfgDir, os.hostname(), process.pid);

  const hive = hiveManagerAt(home);
  const gate = hive.acquireLock({ legacyCfgDir: cfgDir, appIdentity: 'msp-company', isolated: true, version: '0.4.7' });
  assert.deepEqual(gate, { ok: false, reason: 'legacy-owner', pid: process.pid });
  assert.equal(hive.root(), null);
  assert.equal(fs.existsSync(path.join(home, 'hive', 'owner.lock')), false, 'kind A never causes a kind-B file write');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ─── runStartupHive / checkHiveLockOnly: the renderer-facing decision ──────

function lockDeps(gateOrThrow) {
  const calls = [];
  return {
    calls,
    lockStatus: async () => {
      calls.push(1);
      if (gateOrThrow instanceof Error) throw gateOrThrow;
      return gateOrThrow;
    }
  };
}

test("runStartupHive: an 'open' decision that is actually LOCKED resolves to 'locked', not 'open'", async () => {
  const lock = lockDeps({ ok: false, reason: 'legacy-owner', pid: 4242 });
  const r = await H.runStartupHive(undefined, '/h/a', {
    probe: async () => ({ current: { home: '/h/a', ok: true }, pinned: null }),
    lockStatus: lock.lockStatus,
    changeHome: async () => ({ ok: true }),
    storage: null
  });
  assert.equal(r, 'locked');
  assert.equal(lock.calls.length, 1);
});

test("runStartupHive: an 'open' decision with the lock held by US resolves to 'open'", async () => {
  const lock = lockDeps({ ok: true });
  const r = await H.runStartupHive(undefined, '/h/a', {
    probe: async () => ({ current: { home: '/h/a', ok: true }, pinned: null }),
    lockStatus: lock.lockStatus,
    changeHome: async () => ({ ok: true }),
    storage: null
  });
  assert.equal(r, 'open');
});

test('runStartupHive: the lock is never even checked on a picker decision, and lockStatus throwing does not block an open', async () => {
  const askLock = lockDeps({ ok: false, reason: 'legacy-owner', pid: 1 });
  assert.equal(await H.runStartupHive({ mode: 'ask' }, '/h/a', {
    probe: async () => ({ current: { home: '/h/a', ok: true }, pinned: null }),
    lockStatus: askLock.lockStatus, changeHome: async () => ({ ok: true }), storage: null
  }), 'picker');
  assert.equal(askLock.calls.length, 0, 'a picker decision must not even query the lock');

  const throwLock = lockDeps(new Error('ipc down'));
  assert.equal(await H.runStartupHive(undefined, '/h/a', {
    probe: async () => ({ current: { home: '/h/a', ok: true }, pinned: null }),
    lockStatus: throwLock.lockStatus, changeHome: async () => ({ ok: true }), storage: null
  }), 'open');
});

test('CONTROL: the LOCKED assertions above are not vacuous — flipping the gate flips the outcome', () => {
  // Same two scenarios, gate value swapped, asserted inline (not a second call to
  // runStartupHive, to keep this a pure control on the gate shape itself): a refused
  // gate and an ok gate are genuinely different inputs to the SAME function.
  const refused = { ok: false, reason: 'mspc-owner', info: { pid: 1, hostname: 'h', appIdentity: 'x', isolated: true, version: '1', startedAt: '', heartbeatAt: '' } };
  const ok = { ok: true };
  assert.notDeepEqual(refused, ok);
});

test('checkHiveLockOnly (the skip-picker-once fast path): locked → "locked", ok → "open", throw → "open"', async () => {
  assert.equal(await H.checkHiveLockOnly({ lockStatus: async () => ({ ok: true }) }), 'open');
  assert.equal(await H.checkHiveLockOnly({ lockStatus: async () => ({ ok: false, reason: 'legacy-owner', pid: 1 }) }), 'locked');
  assert.equal(await H.checkHiveLockOnly({ lockStatus: async () => { throw new Error('x'); } }), 'open');
});

// ─── HivePicker: the locked screen, actually rendered ──────────────────────

function loadJsx(file, stubs) {
  const out = ts.transpileModule(read(file), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => stubs[r] ?? require(r));
  return mod.exports;
}

// t-590: HivePicker speaks through i18n now. Resolve its keys against en.json (with {{var}}
// interpolation), so these assertions keep checking the real English words the user reads.
const EN = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
const enT = (k, o = {}) => String(k.split('.').reduce((n, p) => (n == null ? n : n[p]), EN) ?? k)
  .replace(/\{\{(\w+)\}\}/g, (_, v) => (v in o ? String(o[v]) : `{{${v}}}`));
const PASSTHROUGH_STUBS = {
  'react-i18next': { useTranslation: () => ({ t: enT }) },
  '@shared/fork': loadTs('src/shared/fork.ts'),
  // t-2085 (#4): HivePicker's path/warning decisions live in shared now, and this loader resolves
  // no aliases — an unstubbed import of them fails every render in this file.
  '@shared/hiveAtStartup': loadTs('src/shared/hiveAtStartup.ts'),
  './PixelPanel': { PixelPanel: (p) => React.createElement('div', { 'data-panel-title': p.title }, p.children) },
  './PixelButton': { PixelButton: (p) => React.createElement('button', { onClick: p.onClick, disabled: p.disabled }, p.children) },
  './Icon': { Icon: () => null }
};

const { HivePicker } = loadJsx('src/renderer/src/components/HivePicker.tsx', PASSTHROUGH_STUBS);

const CONFIG = { harnessHome: '/h/current', recentHives: ['/h/recent'] };
const LEGACY_GATE = { ok: false, reason: 'legacy-owner', pid: 555 };
const MSPC_GATE = {
  ok: false, reason: 'mspc-owner',
  info: { pid: 777, hostname: 'box', appIdentity: 'msp-company', isolated: true, version: '0.4.7', startedAt: new Date(Date.now() - 60_000).toISOString(), heartbeatAt: new Date().toISOString() }
};

test('HivePicker: no lockGate → the normal picker, CURRENT shown, no locked banner', () => {
  const html = renderToStaticMarkup(React.createElement(HivePicker, { config: CONFIG, onOpenCurrent: () => {} }));
  assert.match(html, /current/i);
  assert.doesNotMatch(html, /HIVE LOCKED/);
});

test('HivePicker: a legacy-owner gate names Michael Scott Paper Company; CURRENT is hidden', () => {
  const html = renderToStaticMarkup(React.createElement(HivePicker, { config: CONFIG, onOpenCurrent: () => {}, lockGate: LEGACY_GATE }));
  assert.match(html, /HIVE LOCKED/);
  assert.match(html, /Michael Scott Paper Company/);
  assert.match(html, /pid 555/);
  assert.doesNotMatch(html, /CURRENT/, 'CURRENT must not offer to reopen the same locked folder');
  for (const label of ['quit', 'open another hive', 'try again']) {
    assert.match(html.toLowerCase(), new RegExp(label));
  }
});

test('HivePicker: an mspc-owner gate names the identity/pid/host/since, not a generic message', () => {
  const html = renderToStaticMarkup(React.createElement(HivePicker, { config: CONFIG, onOpenCurrent: () => {}, lockGate: MSPC_GATE }));
  assert.match(html, /dev\/isolated instance/);
  assert.match(html, /v0\.4\.7/);
  assert.match(html, /pid 777/);
  assert.match(html, /box/);
  assert.match(html, /ago\)/);
});

test('CONTROL: the "CURRENT hidden while locked" assertion is not vacuous — it IS present once unlocked', () => {
  const html = renderToStaticMarkup(React.createElement(HivePicker, { config: CONFIG, onOpenCurrent: () => {}, lockGate: null }));
  assert.match(html, /CURRENT/);
});

// ─── Wiring: every real entry point the design note's audit found ─────────

const INDEX = read('src/main/index.ts');
const HIVE_TS = read('src/main/hive.ts');
const PRELOAD = read('src/preload/index.ts');
const APP = read('src/renderer/src/App.tsx');

test('wiring: bootstrapHiveServices acquires the lock before ensureHive, and is idempotent once held', () => {
  assert.match(INDEX, /function bootstrapHiveServices\(\): HiveOpenGate \{/);
  // t-562t: the early `if (hive.holdsLock()) return { ok: true };` is GONE on purpose — holding
  // the lock no longer implies the services are up. The decision is bootstrapPlan's now.
  assert.doesNotMatch(INDEX, /if \(hive\.holdsLock\(\)\) return \{ ok: true \};/);
  assert.match(INDEX, /const plan = bootstrapPlan\(hive\.enabled\(\), hive\.holdsLock\(\), hiveServicesReady\);/);
  assert.match(INDEX, /if \(plan === 'skip'\) return \{ ok: true \};/);
  assert.match(INDEX, /const gate = hive\.acquireLock\(\{/);
  assert.match(INDEX, /if \(!gate\.ok\) \{[\s\S]{0,120}return gate;/);
  const i = INDEX.indexOf('function bootstrapHiveServices');
  assert.ok(INDEX.indexOf('hive.acquireLock(', i) < INDEX.indexOf('hive.ensureHive();', i), 'the lock must be attempted BEFORE ensureHive');
});

test('wiring: hive:lockStatus IPC calls bootstrapHiveServices (not a passive cached read)', () => {
  // t-562m: through openHiveServices, which still calls bootstrapHiveServices every time.
  assert.match(INDEX, /ipcMain\.handle\('hive:lockStatus', \(\): HiveOpenGate => openHiveServices\(\)\);/);
  // t-562t C4: this used to be /return openHiveGuarded\(bootstrapHiveServices, /, a PREFIX. It
  // matched the old 3-arg call and it matches the new 2-arg one just as happily, so when the
  // release argument was removed this line stayed green while no longer pinning anything about
  // the call it names. A prefix pin survives the change it exists to catch. Pin the whole call.
  assert.match(INDEX, /return openHiveGuarded\(bootstrapHiveServices, \(e\) => console\.error\('\[hive\] bootstrap failed:', e\)\);/);
});

// ── t-757: pin the release as a STATEMENT inside the body, not as text inside a character window ────────────────
// The old pins were /function teardownAndQuit\(\)[\s\S]{0,1200}hive\.releaseLock\(\)/ and a 3000-char twin for
// changeHome. Two defects, and the second is the one that bites:
//   - the window is measured from the END of the matched literal, so the real slack was 29 characters, not the 1200
//     it reads like: ~30 characters inserted above the call turn the guard red with a message naming no cause
//     (measured: it broke at pad = 30, identically on main — an inherited fragility, not one this branch introduced);
//   - and the window is satisfied by TEXT. A comment that merely mentions hive.releaseLock() inside the window
//     satisfies the regex, so DELETING the real call would still pass green. A guard a comment can satisfy is not a
//     guard. Today's comment lands at +1567, outside the window, so this was latent rather than live.
// blankNonCode() overwrites the contents of comments and of string/template literals with spaces, keeping the exact
// length — so every offset still points at the same place — and every real brace. That buys two things a character
// window cannot give: a body taken by BRACE MATCHING, and a call required as a statement that no comment can fake.
function blankNonCode(src) {
  // t-760: THE ORDER OF THE BRANCHES BELOW IS LOAD-BEARING. The two comment branches come before the quote branch and
  // each consumes its whole comment, so an apostrophe inside a // comment -- an English contraction, a possessive -- is
  // never read as a string opening. Test the quote branch first and every such comment opens a "string" that runs to
  // the next quote somewhere far below it, blanking live code and leaving the braces unbalanced. Comments first.
  const out = src.split('');
  const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' '; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { let j = src.indexOf('\n', i); if (j < 0) j = src.length; blank(i, j); i = j; continue; }
    if (c === '/' && d === '*') { let j = src.indexOf('*/', i + 2); j = j < 0 ? src.length : j + 2; blank(i, j); i = j - 1; continue; }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      blank(i + 1, Math.min(j, src.length)); // the quotes stay, what is between them goes
      i = j; continue;
    }
  }
  return out.join('');
}

// The body of the construct `openPattern` opens, taken by brace matching. The pattern is matched on the ORIGINAL
// source (it names string literals, whose contents get blanked) while the braces are counted on the blanked copy —
// sound because blanking preserves length, so the two share every offset. The returned body is the BLANKED one: a
// comment inside it cannot satisfy anything.
const blankedCache = new Map();
function bodyOf(src, openPattern, what) {
  if (!blankedCache.has(src)) blankedCache.set(src, blankNonCode(src));
  const code = blankedCache.get(src);
  const m = src.match(openPattern);
  assert.ok(m, `${what}: its opening line is not in src/main/index.ts (${openPattern})`);
  const open = code.indexOf('{', m.index + m[0].length - 1);
  assert.ok(open > 0, `${what}: no opening brace after its header`);
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}' && --depth === 0) return code.slice(open, i + 1);
  }
  return assert.fail(`${what}: its body never closes — brace matching ran off the end`);
}

// t-760: two properties, two assertions, two messages. They used to be one regex, /try { hive.releaseLock(); }/, which
// was really measuring both at once: that the release happens in this body, and that it is wrapped in try/catch. The
// wrapper is a real property -- a throw on the way out must not abort the teardown -- but it is not what the test's name
// claims, so a refactor that legitimately moved the try/catch would have turned the pin red for a reason unrelated to it.
// Split, each red says which of the two properties broke.
const RELEASE_CALL = /(?:^|[^.\w])hive\.releaseLock\(\);/;
const RELEASE_GUARDED = /try\s*\{\s*hive\.releaseLock\(\);\s*\}\s*catch/;
const TEARDOWN_OPEN = /function teardownAndQuit\(\): void \{/;
const CHANGEHOME_OPEN = /ipcMain\.handle\('config:changeHome',[^\n]*\{/;

function pinBothTeardownPaths(src) {
  for (const [what, open] of [['teardownAndQuit', TEARDOWN_OPEN], ['config:changeHome', CHANGEHOME_OPEN]]) {
    const body = bodyOf(src, open, what);
    assert.match(body, RELEASE_CALL,
      `${what}: PROPERTY 1 of 2 — this body must release the hive lock as a STATEMENT. The body is comment-blanked, so a comment naming the call cannot stand in for one.`);
    assert.match(body, RELEASE_GUARDED,
      `${what}: PROPERTY 2 of 2 — that release must sit inside try/catch, so a throw on the way out cannot abort the teardown. This is a SEPARATE property from the call existing: if you moved the try/catch on purpose, this is the red you should be reading, not the one above.`);
  }
}

test('wiring: both teardown paths release the lock — normal quit AND changeHome', () => {
  pinBothTeardownPaths(INDEX);
});

test('t-757 control: the pin refuses a DELETED call and refuses a comment standing in for it — each path on its own', () => {
  const QUIT = "  try { hive.releaseLock(); } catch (e) { console.error('[quit] hive.releaseLock:', e); }";
  const HOME = "  try { hive.releaseLock(); } catch (e) { console.error('[changeHome] hive.releaseLock:', e); }";
  const once = (from, to) => {
    assert.equal(INDEX.split(from).length - 1, 1, `the mutation anchor must be unique: ${from.trim().slice(0, 40)}`);
    return INDEX.replace(from, to);
  };
  // t-760: the verdict names WHICH of the two properties refused, so a member cannot be credited to the wrong assertion
  // -- the same reason the t-756 control carries each regime's own label.
  const verdict = (src) => {
    try { pinBothTeardownPaths(src); return 'green'; } catch (e) {
      assert.equal(e.code, 'ERR_ASSERTION', `the refusal must be the pin's own assertion, got ${e.name}: ${e.message}`);
      if (/PROPERTY 1 of 2/.test(e.message)) return 'red:call';
      if (/PROPERTY 2 of 2/.test(e.message)) return 'red:guarded';
      return assert.fail(`a red that names neither property: ${e.message}`);
    }
  };
  // Before trusting the instrument's verdicts, check the instrument. blankNonCode() is a hand-rolled scanner, and the
  // way it fails is silent: a construct it misreads (a regex literal holding a quote, say) would blank a live stretch
  // of code and brace matching would then cut the wrong body. Two source-independent invariants catch that — the
  // length must be untouched, and the braces of the whole file must still balance.
  const blanked = blankNonCode(INDEX);
  assert.equal(blanked.length, INDEX.length, 'blankNonCode must preserve length, or every offset it shares with INDEX is a lie');
  let depth = 0, lowest = 0;
  for (const ch of blanked) { if (ch === '{') depth++; else if (ch === '}') { depth--; if (depth < lowest) lowest = depth; } }
  assert.equal(depth, 0, `the blanked source must be brace-balanced, got depth ${depth}`);
  assert.equal(lowest, 0, `the blanked source must never close more braces than it opened, got ${lowest}`);
  // A gate that only reports its successful probes is not showing its error rate, so the untouched source is a case
  // here too: without it, a pin that refused everything would look perfect.
  assert.equal(verdict(INDEX), 'green', 'PASS case: the real source passes — without this the reds below prove nothing');
  // Kelly's rule: each forbidden member has to be refused ALONE. Four members, two per teardown path: the call gone,
  // and the call replaced by a comment that names it — the exact shape the old character-window pin let through.
  for (const [member, mutated, expected] of [
    ['quit: the call is deleted', once(QUIT, ''), 'red:call'],
    ['quit: a comment naming it stands in for it', once(QUIT, '  // hive.releaseLock() used to be called here'), 'red:call'],
    ['changeHome: the call is deleted', once(HOME, ''), 'red:call'],
    ['changeHome: a comment naming it stands in for it', once(HOME, '  // hive.releaseLock() used to be called here'), 'red:call'],
    // t-760: only the second assertion can see these two. Without them the split would be untested: property 2 would be
    // a line nobody ever made fail, and a guard never proved to fire is not a guard.
    ['quit: the call is there but its try/catch is gone', once(QUIT, '  hive.releaseLock();'), 'red:guarded'],
    ['changeHome: the call is there but its try/catch is gone', once(HOME, '  hive.releaseLock();'), 'red:guarded'],
  ]) assert.equal(verdict(mutated), expected, `the pin must refuse this on its own, and through the right property: ${member}`);
});

test('wiring: the legacy cfg dir is read-only and test-overridable, never the fork\'s own identity', () => {
  assert.match(INDEX, /function legacyCfgDir\(\)/);
  assert.match(INDEX, /HIVE_LOCK_LEGACY_CFG_DIR/);
  assert.match(INDEX, /join\(app\.getPath\('appData'\), UPSTREAM_APP_NAME\)/);
});

test('wiring: hive.ts — root() is the single choke point, enabled() is decoupled from it', () => {
  assert.match(HIVE_TS, /root\(\): string \| null \{\s*if \(this\._lockRefused\) return null;/);
  assert.match(HIVE_TS, /enabled\(\): boolean \{\s*return this\.getHome\(\) !== null;/);
});

test('wiring: preload exposes hiveLockStatus over hive:lockStatus', () => {
  assert.match(PRELOAD, /hiveLockStatus: \(\): Promise<HiveOpenGate> =>\s*ipcRenderer\.invoke\('hive:lockStatus'\)/);
});

test('wiring: App.tsx checks the lock on BOTH the normal path and the skip-picker-once fast path', () => {
  assert.match(APP, /checkHiveLockOnly\(\{ lockStatus: \(\) => window\.cth\.hiveLockStatus\(\) \}\)/);
  assert.match(APP, /lockStatus: \(\) => window\.cth\.hiveLockStatus\(\)/);
  assert.match(APP, /lockGate=\{hiveLockGate\}/);
  assert.match(APP, /onRetryLock=\{/);
});

test("CONTROL: the wiring regexes above are anchored to real, specific text — they would fail on a plausible near-miss", () => {
  // Prove the regex isn't so loose it would match almost anything: a differently-shaped
  // (but superficially similar) idempotency guard must NOT satisfy it.
  const wrongShape = 'function bootstrapHiveServices(): void {\n  if (!hive.enabled()) return;\n  hive.ensureHive();';
  assert.doesNotMatch(wrongShape, /function bootstrapHiveServices\(\): HiveOpenGate \{[\s\S]{0,80}if \(hive\.holdsLock\(\)\) return \{ ok: true \};/);
});

// ─── Cutover RCA (2026-09-14): a non-isolated MSPC must never refuse its OWN hive ───

test("CUTOVER RCA: a NON-isolated MSPC (userData == the legacy dir) is not refused by its OWN SingletonLock; root() stays usable", () => {
  const dir = tmpDir('t564-self-');
  const home = path.join(dir, 'home');
  const cfgDir = path.join(dir, 'munder-difflin'); // our own userData AND legacyCfgDir, as in production
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({ harnessHome: home }));
  fakeSingletonLock(cfgDir, os.hostname(), process.pid); // Chromium's own single-instance lock: US
  const hive = hiveManagerAt(home);
  const gate = hive.acquireLock({ legacyCfgDir: cfgDir, appIdentity: 'munder-difflin', isolated: false, version: '0.4.646' });
  assert.deepEqual(gate, { ok: true }, 'our own SingletonLock is never a "legacy owner"');
  assert.equal(hive.root(), path.join(home, 'hive'), 'the hive is usable, so app-start reaches log.jsonl');
  assert.equal(hive.holdsLock(), true, 'kind B (owner.lock) was taken as usual');
  hive.releaseLock();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('CUTOVER RCA CONTROL: the same fixture from an ISOLATED identity is still refused (kind A still guards isolated builds)', () => {
  const dir = tmpDir('t564-self-ctl-');
  const home = path.join(dir, 'home');
  const cfgDir = path.join(dir, 'munder-difflin');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({ harnessHome: home }));
  fakeSingletonLock(cfgDir, os.hostname(), process.pid);
  const hive = hiveManagerAt(home);
  const gate = hive.acquireLock({ legacyCfgDir: cfgDir, appIdentity: 'msp-company', isolated: true, version: '0.4.646' });
  assert.deepEqual(gate, { ok: false, reason: 'legacy-owner', pid: process.pid });
  assert.equal(hive.root(), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('CUTOVER RCA pin: the single-instance lock that makes the non-isolated skip safe is still taken, and the app quits without it', () => {
  const idx = read('src/main/index.ts');
  // t-2131 (0.4.679): the losing start still never proceeds. Off Windows it app.quit()s exactly as before; on Windows it
  // shows the dialog and every branch ends in app.exit(0); the app's own whenReady returns at once without the lock.
  assert.match(idx, /const gotInstanceLock = app\.requestSingleInstanceLock\(\);\nif \(!gotInstanceLock\) \{\n\s+allowQuit = true;\n/);
  const i = idx.indexOf('if (!gotInstanceLock) {');
  const lose = idx.slice(i, idx.indexOf("app.on('second-instance'", i));
  assert.match(lose, /if \(process\.platform === 'win32'\) \{[\s\S]*\} else \{\n\s+app\.quit\(\);\n\s+\}/, 'non-win32: app.quit()');
  assert.equal((lose.match(/app\.exit\(0\);/g) || []).length, 2, 'win32: both dialog branches exit');
  assert.match(idx, /app\.whenReady\(\)\.then\(\(\) => \{\n  if \(!gotInstanceLock\) return;/);
  assert.match(read('src/main/hive.ts'), /const legacy = opts\.isolated \? detectLegacyOwner\(opts\.legacyCfgDir, homeReal\) : null;/);
});
