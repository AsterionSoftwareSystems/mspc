'use strict';

/**
 * t-2056 (MSPC packaging, Kevin) — src/main/scm/astralCrashRecovery.ts: calling
 * ASTRAL's recoverPending() (store-wide re-verify, seconds per Jim's t-2054
 * profiling) ONLY after evidence of an actual crash, read off the real on-disk
 * `<astralStoreDir>/tmp/active/` marker convention verify.ts uses internally
 * (`<pid>@<startTime>[-suffix]` or the older bare `<pid>[-suffix]`) — never on
 * every normal launch.
 *
 * Real files, real PIDs (this process's own, and genuinely-dead ones found by
 * scanning upward from it) — no mocked fs, no fake backend beyond the minimal
 * shape `maybeRecoverAstralAfterCrash` actually reads (id, recover()).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const {
  astralStoreHasDeadMarker,
  maybeRecoverAstralAfterCrash,
  resetAstralCrashRecoveryMemoForTests
} = loadTs('src/main/scm/astralCrashRecovery.ts');

function makeStore() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 't2056-crash-store-'));
}

function activeDir(storeDir) {
  const dir = path.join(storeDir, 'tmp', 'active');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** A pid that is almost certainly not running on this machine right now — scan
 *  upward from our own very-recently-allocated pid (dead processes tend to sit
 *  just past it) rather than hardcoding a number that might collide. */
function findDeadPid() {
  for (let p = process.pid + 1; p < process.pid + 5000; p++) {
    try { process.kill(p, 0); } catch (e) { if (e.code === 'ESRCH') return p; }
  }
  throw new Error('could not find a dead pid to test with');
}

test.beforeEach(() => resetAstralCrashRecoveryMemoForTests());

// ── astralStoreHasDeadMarker ────────────────────────────────────────────────────

test('t-2056: no tmp/active directory at all → no dead marker (never throws)', () => {
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2056-crash-nostore-'));
  try {
    assert.equal(astralStoreHasDeadMarker(storeDir), false);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

test('t-2056: tmp/active exists but empty → no dead marker', () => {
  const storeDir = makeStore();
  try {
    activeDir(storeDir);
    assert.equal(astralStoreHasDeadMarker(storeDir), false);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

test('t-2056: a marker naming THIS process (live) → no dead marker', () => {
  const storeDir = makeStore();
  try {
    const dir = activeDir(storeDir);
    fs.writeFileSync(path.join(dir, `${process.pid}@123456`), '');
    assert.equal(astralStoreHasDeadMarker(storeDir), false);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

test('t-2056: a marker naming a DEAD pid (new format, <pid>@<start>) → dead marker found', () => {
  const storeDir = makeStore();
  const deadPid = findDeadPid();
  try {
    const dir = activeDir(storeDir);
    fs.writeFileSync(path.join(dir, `${deadPid}@999999`), '');
    assert.equal(astralStoreHasDeadMarker(storeDir), true);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

test('t-2056: a marker naming a dead pid, OLDER bare format (<pid>-op, no @start) → still found', () => {
  const storeDir = makeStore();
  const deadPid = findDeadPid();
  try {
    const dir = activeDir(storeDir);
    fs.writeFileSync(path.join(dir, `${deadPid}-op`), '');
    assert.equal(astralStoreHasDeadMarker(storeDir), true);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

test('t-2056: a malformed marker name (not a pid at all) is ignored, never throws, never false-positives alone', () => {
  const storeDir = makeStore();
  try {
    const dir = activeDir(storeDir);
    fs.writeFileSync(path.join(dir, 'not-a-pid-marker'), '');
    assert.equal(astralStoreHasDeadMarker(storeDir), false);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

// ── maybeRecoverAstralAfterCrash ─────────────────────────────────────────────────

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

test('t-2056: astral backend, store with NO dead marker → recover() never called', async () => {
  let called = false;
  const storeDir = makeStore();
  try {
    const backend = fakeAstralBackend(async () => { called = true; return []; });
    await maybeRecoverAstralAfterCrash(backend, '/repo', storeDir);
    assert.equal(called, false);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

test('t-2056: astral backend, store WITH a dead marker → recover(repoPath) called exactly once', async () => {
  let calls = [];
  const storeDir = makeStore();
  const deadPid = findDeadPid();
  try {
    fs.writeFileSync(path.join(activeDir(storeDir), `${deadPid}@111`), '');
    const backend = fakeAstralBackend(async (repoPath) => { calls.push(repoPath); return []; });
    await maybeRecoverAstralAfterCrash(backend, '/repo-x', storeDir);
    assert.deepEqual(calls, ['/repo-x']);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

test('t-2056: a SECOND call for the SAME store (even a different repoPath) does NOT call recover() again — store-wide, paid once per process', async () => {
  let calls = [];
  const storeDir = makeStore();
  const deadPid = findDeadPid();
  try {
    fs.writeFileSync(path.join(activeDir(storeDir), `${deadPid}@111`), '');
    const backend = fakeAstralBackend(async (repoPath) => { calls.push(repoPath); return []; });
    await maybeRecoverAstralAfterCrash(backend, '/repo-a', storeDir);
    await maybeRecoverAstralAfterCrash(backend, '/repo-b', storeDir);
    assert.deepEqual(calls, ['/repo-a']);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});

test('t-2056: two CONCURRENT first calls for the same store share one recover() pass, not two', async () => {
  let starts = 0;
  const storeDir = makeStore();
  const deadPid = findDeadPid();
  try {
    fs.writeFileSync(path.join(activeDir(storeDir), `${deadPid}@111`), '');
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
  const deadPid = findDeadPid();
  try {
    fs.writeFileSync(path.join(activeDir(storeDir), `${deadPid}@111`), '');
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
  const deadPid = findDeadPid();
  try {
    fs.writeFileSync(path.join(activeDir(storeDir), `${deadPid}@111`), '');
    const backend = fakeAstralBackend(async () => [{ op: 'publish', opId: 'x', state: 'interrupted' }]);
    const events = [];
    await maybeRecoverAstralAfterCrash(backend, '/repo', storeDir, (e) => events.push(e));
    assert.deepEqual(events, [{ kind: 'scm', op: 'recover-after-crash', backend: 'astral', ok: true, pending: 1 }]);
  } finally { fs.rmSync(storeDir, { recursive: true, force: true }); }
});
