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
 * Fix: one early guard in spawnAgentCore, gated on `opts.hive` (a hive-less
 * spawn is unaffected — same condition as the provisioning branch it sits
 * beside), refusing the whole spawn while `hive.lockGate().ok` is false.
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

/** Brace-balanced slice of the t-562j guard, anchored on its two fixed lines so
 *  a mutant that guts the body (but leaves the anchor) still gets sliced and
 *  then fails the behavioral assertions below, rather than silently passing an
 *  empty test. */
function sliceGuard(src) {
  const start = src.indexOf('const lockGate = hive.lockGate();');
  assert.ok(start >= 0, 'the t-562j lock-gate guard must exist in spawnAgentCore');
  const ifOpener = 'if (opts.hive && !lockGate.ok) {';
  const ifStart = src.indexOf(ifOpener, start);
  assert.ok(ifStart >= 0 && ifStart - start < 40, 'the guard\'s if-statement must immediately follow its lockGate read');
  let depth = 0;
  for (let j = src.indexOf('{', ifStart); j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(start, j + 1);
  }
  throw new Error('unbalanced t-562j guard block');
}

const GUARD_SRC = sliceGuard(SRC);

/** Execute the real guard source against a mocked `hive`. Returns the guard's
 *  return value (the ok:false object) or `undefined` when the guard falls
 *  through — exactly the shape spawnAgentCore itself sees, since an early
 *  `return` inside this slice exits the whole async function in the real code,
 *  and `undefined` here means "continue on to ptyManager.spawn as before". */
function runGuard(opts, lockGate) {
  const hive = { lockGate: () => lockGate };
  const fn = new Function('opts', 'hive', `${GUARD_SRC}\nreturn undefined;`);
  return fn(opts, hive);
}

const HIVE_OPTS = { id: 'agent-1', name: 'Agent One', provider: 'claude', cwd: '/tmp/x' };

// ── (a) a refused lock blocks a hive-registered spawn ───────────────────────

test('a refused lock (legacy-owner) refuses a hive-registered spawn with ok:false, never falling through', () => {
  const r = runGuard({ hive: HIVE_OPTS }, { ok: false, reason: 'legacy-owner', pid: 4242 });
  assert.equal(r.ok, false);
  assert.match(r.error, /refusing spawn: hive lock is refused \(legacy-owner\)/);
  assert.match(r.error, /this app instance does not own the hive/);
});

test('a refused lock (mspc-owner) is named in the same way', () => {
  const r = runGuard({ hive: HIVE_OPTS }, { ok: false, reason: 'mspc-owner', info: { pid: 1 } });
  assert.equal(r.ok, false);
  assert.match(r.error, /refusing spawn: hive lock is refused \(mspc-owner\)/);
});

// ── (b) an OK lock spawns exactly as before ──────────────────────────────────

test('an OK lock lets a hive-registered spawn fall through unblocked (spawns as before)', () => {
  const r = runGuard({ hive: HIVE_OPTS }, { ok: true });
  assert.equal(r, undefined, 'the guard must not intervene when the lock is held');
});

test('a hive-less spawn (opts.hive undefined) is unaffected by a refused lock — same scoping as the provisioning branch', () => {
  const r = runGuard({ hive: undefined }, { ok: false, reason: 'legacy-owner', pid: 1 });
  assert.equal(r, undefined, 'a spawn with no hive registration was never gated on hive.enabled() either, so it must not be gated here');
});

// ── (c) "Try again" clears the refusal and lets the NEXT spawn through ──────

test('the guard re-reads hive.lockGate() fresh every call, so a "Try again" that clears the refusal lets the next spawn through', () => {
  // Same call site, two different lockGate() results — modeling one process
  // instance whose lock state moves from refused to held between attempts
  // (exactly what the HivePicker's "Try again" does via bootstrapHiveServices).
  const blocked = runGuard({ hive: HIVE_OPTS }, { ok: false, reason: 'legacy-owner', pid: 99 });
  assert.equal(blocked.ok, false, 'first attempt, still locked: refused');
  const cleared = runGuard({ hive: HIVE_OPTS }, { ok: true });
  assert.equal(cleared, undefined, 'second attempt, lock now held: spawn proceeds');
});

// ── wiring: the guard sits BEFORE the actual process spawn, not after ───────

test('the guard is wired in spawnAgentCore strictly before the unconditional ptyManager.spawn call', () => {
  const guardIdx = SRC.indexOf('const lockGate = hive.lockGate();');
  const spawnIdx = SRC.indexOf('const res = ptyManager.spawn(opts, owner);');
  assert.ok(guardIdx >= 0 && spawnIdx >= 0, 'both the guard and the final spawn call must exist');
  assert.ok(guardIdx < spawnIdx, 'the guard must run before the process is actually spawned — an early return here is what stops ptyManager.spawn from ever running');
});

// ── wiring: the guard is scoped on opts.hive, matching the existing provisioning gate ──

test('the guard shares its opts.hive scoping with the existing (insufficient-alone) hive.enabled() provisioning gate', () => {
  assert.match(SRC, /if \(opts\.hive && !lockGate\.ok\) \{/);
  assert.match(SRC, /if \(opts\.hive && hive\.enabled\(\)\) \{/);
});
