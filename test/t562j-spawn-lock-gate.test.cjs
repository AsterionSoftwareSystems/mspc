'use strict';

/**
 * t-562j — the failed 0.4.6→MSPC cutover: MSPC logged `[hive] lock refused:
 * legacy-owner` (root()=null) yet at teardown counted ptys=9 and logged
 * "keep-awake ON — agents running". RCA (kevin, conv-cutover-fail): spawnAgentCore
 * — the single door EVERY agent spawn comes through (`pty:spawn` IPC, used by
 * both manual hires AND useRestoreTeam's automatic boot restore; and the
 * realtime/voice god auto-spawn action) — never checked the hive lock. The
 * existing `if (opts.hive && hive.enabled())` gate only covers HIVE PROVISIONING
 * (registry/inbox/identity, itself already safe: hive.ensureAgent re-checks
 * root() and no-ops when locked) — hive.enabled() is DELIBERATELY true across a
 * lock refusal (so the HivePicker "Try again" retry still works), so it never
 * blocked the actual OS process spawn. `ptyManager.spawn(opts, owner)` ran
 * regardless of lock state, producing a real, hive-blind agent PTY that no lock
 * check ever sees but every PTY-count-based signal (keep-awake, ptys=N) does.
 *
 * Fix (6f36bdd): one early guard in spawnAgentCore, gated on `opts.hive` (a
 * hive-less spawn is unaffected — same condition as the provisioning branch it
 * sits beside), refusing the whole spawn unless this instance HOLDS the hive
 * lock.
 *
 * Hardened on Kelly's review (kelly-t-562j-kevin-v): the first cut gated on
 * `!hive.lockGate().ok`, but `lockGate()` is `_lockRefused ?? {ok:true}` — it
 * reads {ok:true} for BOTH "genuinely held" and "acquireLock was never called,
 * or threw, so _lockRefused was never set" (e.g. onboarding's
 * `try { bootstrapHiveServices() } catch { ... }`). That second case failed
 * OPEN. Gating on `hive.holdsLock()` instead only ever answers "did
 * acquireLock succeed and set _lockHeldPid" — true possession — so it fails
 * CLOSED in both an explicit refusal and a never-attempted/threw acquire.
 * `hive.enabled()` keeps a no-home configuration exempt (holdsLock() is
 * permanently false there too, but there's nothing to hold a lock against).
 *
 * index.ts is the Electron entry point (app.requestSingleInstanceLock(),
 * ipcMain.handle(...) at module scope, etc.) — it cannot be `require`d outside
 * Electron, so per this repo's convention for main/index.ts logic (see
 * t521-effect-lines.test.cjs's `body()` helper), the guard is extracted from the
 * real source by anchor text, brace-balanced, and executed in isolation with a
 * mocked `hive`. Deleting or defeating the guard makes these go red.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const SRC = read('src/main/index.ts');

/** Brace-balanced slice of the t-562j guard, anchored on its fixed opening
 *  condition so a mutant that guts the body (but leaves the anchor) still
 *  gets sliced and then fails the behavioral assertions below, rather than
 *  silently passing an empty test. */
function sliceGuard(src) {
  const ifOpener = 'if (opts.hive && hive.enabled() && !hive.holdsLock()) {';
  const ifStart = src.indexOf(ifOpener);
  assert.ok(ifStart >= 0, 'the t-562j lock-gate guard must exist in spawnAgentCore, gated on holdsLock()');
  let depth = 0;
  for (let j = src.indexOf('{', ifStart); j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(ifStart, j + 1);
  }
  throw new Error('unbalanced t-562j guard block');
}

const GUARD_SRC = sliceGuard(SRC);

/** Execute the real guard source against a mocked `hive`. Returns the guard's
 *  return value (the ok:false object) or `undefined` when the guard falls
 *  through — exactly the shape spawnAgentCore itself sees, since an early
 *  `return` inside this slice exits the whole async function in the real code,
 *  and `undefined` here means "continue on to ptyManager.spawn as before". */
function runGuard(opts, { enabled, holdsLock, lockGate }) {
  const hive = { enabled: () => enabled, holdsLock: () => holdsLock, lockGate: () => lockGate };
  const fn = new Function('opts', 'hive', `${GUARD_SRC}\nreturn undefined;`);
  return fn(opts, hive);
}

const HIVE_OPTS = { id: 'agent-1', name: 'Agent One', provider: 'claude', cwd: '/tmp/x' };

// ── (a) not holding the lock blocks a hive-registered spawn ────────────────

test('an explicitly refused lock (legacy-owner) refuses a hive-registered spawn with ok:false, never falling through', () => {
  const r = runGuard({ hive: HIVE_OPTS }, { enabled: true, holdsLock: false, lockGate: { ok: false, reason: 'legacy-owner', pid: 4242 } });
  assert.equal(r.ok, false);
  assert.match(r.error, /refusing spawn: hive lock is refused \(legacy-owner\)/);
  assert.match(r.error, /this app instance does not own the hive/);
});

test('a refused lock (mspc-owner) is named in the same way', () => {
  const r = runGuard({ hive: HIVE_OPTS }, { enabled: true, holdsLock: false, lockGate: { ok: false, reason: 'mspc-owner', info: { pid: 1 } } });
  assert.equal(r.ok, false);
  assert.match(r.error, /refusing spawn: hive lock is refused \(mspc-owner\)/);
});

// ── Kelly's hardening pin: never-acquired/threw fails CLOSED, not open ──────

test("Kelly's pin: enabled() true, holdsLock() false, lockGate() still {ok:true} (never acquired, or acquireLock threw) — refused, not let through", () => {
  const r = runGuard({ hive: HIVE_OPTS }, { enabled: true, holdsLock: false, lockGate: { ok: true } });
  assert.equal(r.ok, false, 'holdsLock()===false must refuse even when lockGate() reports no refusal on record');
  assert.match(r.error, /refusing spawn: hive lock was never acquired/);
  assert.match(r.error, /this app instance does not own the hive/);
});

// ── (b) actually holding the lock spawns exactly as before ──────────────────

test('holding the lock lets a hive-registered spawn fall through unblocked (spawns as before)', () => {
  const r = runGuard({ hive: HIVE_OPTS }, { enabled: true, holdsLock: true, lockGate: { ok: true } });
  assert.equal(r, undefined, 'the guard must not intervene while this instance holds the lock');
});

test('a hive-less spawn (opts.hive undefined) is unaffected by a refused/never-held lock — same scoping as the provisioning branch', () => {
  const r = runGuard({ hive: undefined }, { enabled: true, holdsLock: false, lockGate: { ok: false, reason: 'legacy-owner', pid: 1 } });
  assert.equal(r, undefined, 'a spawn with no hive registration was never gated on hive.enabled() either, so it must not be gated here');
});

test('no harnessHome configured (enabled() false) is exempt — holdsLock() is permanently false there too, but there is nothing to hold a lock against', () => {
  const r = runGuard({ hive: HIVE_OPTS }, { enabled: false, holdsLock: false, lockGate: { ok: true } });
  assert.equal(r, undefined, 'a hive-registered spawn with no home configured must not be refused');
});

// ── (c) "Try again" (or a delayed successful acquire) lets the NEXT spawn through ──

test('a lock later acquired (holdsLock flips true) lets the very next spawn through, proving the guard re-checks fresh each call', () => {
  // Same call site, two different hive snapshots — modeling one process
  // instance whose lock state moves from not-held to held between attempts
  // (exactly what the HivePicker's "Try again" does via bootstrapHiveServices).
  const blocked = runGuard({ hive: HIVE_OPTS }, { enabled: true, holdsLock: false, lockGate: { ok: false, reason: 'legacy-owner', pid: 99 } });
  assert.equal(blocked.ok, false, 'first attempt, lock not held: refused');
  const cleared = runGuard({ hive: HIVE_OPTS }, { enabled: true, holdsLock: true, lockGate: { ok: true } });
  assert.equal(cleared, undefined, 'second attempt, lock now held: spawn proceeds');
});

// ── wiring: the guard sits BEFORE the actual process spawn, not after ───────

test('the guard is wired in spawnAgentCore strictly before the unconditional ptyManager.spawn call', () => {
  const guardIdx = SRC.indexOf('if (opts.hive && hive.enabled() && !hive.holdsLock()) {');
  const spawnIdx = SRC.indexOf('const res = ptyManager.spawn(opts, owner);');
  assert.ok(guardIdx >= 0 && spawnIdx >= 0, 'both the guard and the final spawn call must exist');
  assert.ok(guardIdx < spawnIdx, 'the guard must run before the process is actually spawned — an early return here is what stops ptyManager.spawn from ever running');
});

// ── wiring: the guard shares scoping with the existing provisioning gate ───

test('the guard shares its opts.hive scoping with the existing hive.enabled() provisioning gate', () => {
  assert.match(SRC, /if \(opts\.hive && hive\.enabled\(\) && !hive\.holdsLock\(\)\) \{/);
  assert.match(SRC, /if \(opts\.hive && hive\.enabled\(\)\) \{/);
});
