'use strict';

/**
 * t-2056 (MSPC packaging, Kevin) — src/main/scm/astralCrashRecovery.ts: calling
 * ASTRAL's recoverPending() (store-wide re-verify, seconds per Jim's t-2054
 * profiling) ONLY after evidence of an actual crash, read off the real on-disk
 * `<astralStoreDir>/tmp/recover-pending` durable flag ASTRAL's own
 * `noteCrashes()` writes (ASTRAL commit 221d608 / ADR-037, landed 2026-10-22)
 * — never on every normal launch.
 *
 * REVISION: this file originally tested a first version that re-derived the
 * pid+start-time liveness decision itself by scanning `tmp/active/` markers.
 * That approach had a real hole Jim's review measured: any OTHER locked call
 * that ran `noteCrashes()` first would already have cleaned the dead marker
 * away before this module's own separate scan ran. ASTRAL's fix (Stanley,
 * 2026-10-22) makes the crash decision durable (a flag file that survives
 * until a FULL recovery actually clears it) — this module now just reads that
 * flag, with no pid/proc-parsing of its own left to get wrong.
 *
 * Real files, real backend shape (id, recover()) — no mocked fs beyond real
 * temp directories.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const {
  astralStoreHasPendingCrashRecovery,
  maybeRecoverAstralAfterCrash,
  resetAstralCrashRecoveryMemoForTests
} = loadTs('src/main/scm/astralCrashRecovery.ts');

function makeStore() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 't2056-crash-store-'));
}

function writeFlag(storeDir) {
  const dir = path.join(storeDir, 'tmp');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'recover-pending'), `${new Date().toISOString()}\n`);
}

test.beforeEach(() => resetAstralCrashRecoveryMemoForTests());

// ── astralStoreHasPendingCrashRecovery ──────────────────────────────────────

test('t-2056: no tmp dir at all → no pending recovery (never throws)', () => {
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2056-crash-nostore-'));
  try {
    assert.equal(astralStoreHasPendingCrashRecovery(storeDir), false);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

test('t-2056: tmp dir exists but no flag file → no pending recovery', () => {
  const storeDir = makeStore();
  try {
    fs.mkdirSync(path.join(storeDir, 'tmp'), { recursive: true });
    assert.equal(astralStoreHasPendingCrashRecovery(storeDir), false);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

test('t-2056: tmp/recover-pending present → pending recovery found', () => {
  const storeDir = makeStore();
  try {
    writeFlag(storeDir);
    assert.equal(astralStoreHasPendingCrashRecovery(storeDir), true);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

// ── P2 (Jim's first-pass, closed by ASTRAL's fix): the evidence must survive
// an EARLIER locked call already having cleaned up the (now-irrelevant)
// tmp/active/ marker this module no longer reads at all. ────────────────────

test("t-2056 P2: tmp/active/ already empty (as if an earlier locked call cleaned its marker) but the durable flag is still set → still a pending recovery", () => {
  const storeDir = makeStore();
  try {
    fs.mkdirSync(path.join(storeDir, 'tmp', 'active'), { recursive: true }); // empty: nothing left for the OLD approach to find
    writeFlag(storeDir);
    assert.equal(
      astralStoreHasPendingCrashRecovery(storeDir),
      true,
      'a scan of tmp/active/ alone would have missed this — the durable flag is the point of the fix'
    );
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

// ── maybeRecoverAstralAfterCrash ─────────────────────────────────────────────

function fakeAstralBackend(recoverImpl) {
  return { id: 'astral', recover: recoverImpl ?? (async () => []) };
}

test('t-2056: git backend id → recover() never called (not astral, nothing to gate)', async () => {
  let called = false;
  const backend = { id: 'git', recover: async () => { called = true; return []; } };
  await maybeRecoverAstralAfterCrash(backend, '/repo', makeStore());
  assert.equal(called, false);
});

test('t-2056: astral backend with NO recover() method → no-op, never throws', async () => {
  const backend = { id: 'astral' };
  await assert.doesNotReject(maybeRecoverAstralAfterCrash(backend, '/repo', makeStore()));
});

test('t-2056: astral backend, store with NO pending flag → recover() never called', async () => {
  let called = false;
  const storeDir = makeStore();
  try {
    const backend = fakeAstralBackend(async () => { called = true; return []; });
    await maybeRecoverAstralAfterCrash(backend, '/repo', storeDir);
    assert.equal(called, false);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

test('t-2056: astral backend, store WITH the pending flag → recover(repoPath) called exactly once', async () => {
  let calls = [];
  const storeDir = makeStore();
  try {
    writeFlag(storeDir);
    const backend = fakeAstralBackend(async (repoPath) => { calls.push(repoPath); return []; });
    await maybeRecoverAstralAfterCrash(backend, '/repo-x', storeDir);
    assert.deepEqual(calls, ['/repo-x']);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

test('t-2056: a SECOND call for the SAME store (even a different repoPath) does NOT call recover() again — store-wide, paid once per process', async () => {
  let calls = [];
  const storeDir = makeStore();
  try {
    writeFlag(storeDir);
    const backend = fakeAstralBackend(async (repoPath) => { calls.push(repoPath); return []; });
    await maybeRecoverAstralAfterCrash(backend, '/repo-a', storeDir);
    await maybeRecoverAstralAfterCrash(backend, '/repo-b', storeDir);
    assert.deepEqual(calls, ['/repo-a']);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

test('t-2056: two CONCURRENT first calls for the same store share one recover() pass, not two', async () => {
  let starts = 0;
  const storeDir = makeStore();
  try {
    writeFlag(storeDir);
    const backend = fakeAstralBackend(async () => {
      starts++;
      await new Promise((r) => setTimeout(r, 20));
      return [];
    });
    await Promise.all([
      maybeRecoverAstralAfterCrash(backend, '/repo', storeDir),
      maybeRecoverAstralAfterCrash(backend, '/repo', storeDir)
    ]);
    assert.equal(starts, 1);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

test('t-2056: recover() REJECTING never throws out of maybeRecoverAstralAfterCrash — a spawn must never fail because of this', async () => {
  const storeDir = makeStore();
  try {
    writeFlag(storeDir);
    const backend = fakeAstralBackend(async () => { throw new Error('recover exploded'); });
    const events = [];
    await assert.doesNotReject(maybeRecoverAstralAfterCrash(backend, '/repo', storeDir, (e) => events.push(e)));
    assert.equal(events.length, 1);
    assert.equal(events[0].ok, false);
    assert.match(events[0].error, /recover exploded/);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

test('t-2056: a successful recover() logs ok:true with the pending count', async () => {
  const storeDir = makeStore();
  try {
    writeFlag(storeDir);
    const backend = fakeAstralBackend(async () => [{ op: 'publish', opId: 'x', state: 'interrupted' }]);
    const events = [];
    await maybeRecoverAstralAfterCrash(backend, '/repo', storeDir, (e) => events.push(e));
    assert.deepEqual(events, [{ kind: 'scm', op: 'recover-after-crash', backend: 'astral', ok: true, pending: 1 }]);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});
