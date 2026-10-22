'use strict';

/**
 * t-2056 (MSPC packaging, Kevin) — src/main/scm/astralCrashRecovery.ts now
 * just calls ASTRAL's own `recover(repoPath, { ifCrashed: true })` (ASTRAL
 * commit c1970d6) exactly once per process per astral store — ASTRAL decides,
 * under its own lock, whether a crash marker or an interrupted capture/
 * publication actually needs the full re-verify pass, and skips cheaply
 * otherwise. See the module's own doc comment for the three earlier,
 * now-obsolete external-heuristic rounds this replaced.
 *
 * Real backend shape (id, recover()) — no mocked fs; there is nothing left in
 * this module that touches the filesystem at all.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  maybeRecoverAstralAfterCrash,
  resetAstralCrashRecoveryMemoForTests
} = loadTs('src/main/scm/astralCrashRecovery.ts');

function fakeAstralBackend(recoverImpl) {
  return { id: 'astral', recover: recoverImpl ?? (async () => []) };
}

test.beforeEach(() => resetAstralCrashRecoveryMemoForTests());

test('t-2056: git backend id → recover() never called (not astral, nothing to gate)', async () => {
  let called = false;
  const backend = { id: 'git', recover: async () => { called = true; return []; } };
  await maybeRecoverAstralAfterCrash(backend, '/repo', '/some/store');
  assert.equal(called, false);
});

test('t-2056: astral backend with NO recover() method → no-op, never throws', async () => {
  const backend = { id: 'astral' };
  await assert.doesNotReject(maybeRecoverAstralAfterCrash(backend, '/repo', '/some/store'));
});

test('t-2056: astral backend → recover(repoPath, { ifCrashed: true }) called exactly once, with the right args', async () => {
  const calls = [];
  const backend = fakeAstralBackend(async (repoPath, opts) => { calls.push({ repoPath, opts }); return []; });
  await maybeRecoverAstralAfterCrash(backend, '/repo-x', '/store-a');
  assert.deepEqual(calls, [{ repoPath: '/repo-x', opts: { ifCrashed: true } }]);
});

test('t-2056: a SECOND call for the SAME store (even a different repoPath) does NOT call recover() again — store-wide, paid once per process', async () => {
  const calls = [];
  const backend = fakeAstralBackend(async (repoPath) => { calls.push(repoPath); return []; });
  await maybeRecoverAstralAfterCrash(backend, '/repo-a', '/store-a');
  await maybeRecoverAstralAfterCrash(backend, '/repo-b', '/store-a');
  assert.deepEqual(calls, ['/repo-a']);
});

test('t-2056: a different store is NOT memoized together with another — each astralStoreDir gets its own attempt', async () => {
  const calls = [];
  const backend = fakeAstralBackend(async (repoPath, opts) => { calls.push({ repoPath, opts }); return []; });
  await maybeRecoverAstralAfterCrash(backend, '/repo', '/store-a');
  await maybeRecoverAstralAfterCrash(backend, '/repo', '/store-b');
  assert.equal(calls.length, 2);
});

test('t-2056: two CONCURRENT first calls for the same store share one recover() pass, not two', async () => {
  let starts = 0;
  const backend = fakeAstralBackend(async () => {
    starts++;
    await new Promise((r) => setTimeout(r, 20));
    return [];
  });
  await Promise.all([
    maybeRecoverAstralAfterCrash(backend, '/repo', '/store-a'),
    maybeRecoverAstralAfterCrash(backend, '/repo', '/store-a')
  ]);
  assert.equal(starts, 1);
});

test('t-2056: recover() REJECTING never throws out of maybeRecoverAstralAfterCrash — a spawn must never fail because of this', async () => {
  const backend = fakeAstralBackend(async () => { throw new Error('recover exploded'); });
  const events = [];
  await assert.doesNotReject(maybeRecoverAstralAfterCrash(backend, '/repo', '/store-a', (e) => events.push(e)));
  assert.equal(events.length, 1);
  assert.equal(events[0].ok, false);
  assert.match(events[0].error, /recover exploded/);
});

test('t-2056: a successful recover() logs ok:true with the pending count', async () => {
  const backend = fakeAstralBackend(async () => [{ op: 'publish', opId: 'x', state: 'interrupted' }]);
  const events = [];
  await maybeRecoverAstralAfterCrash(backend, '/repo', '/store-a', (e) => events.push(e));
  assert.deepEqual(events, [{ kind: 'scm', op: 'recover-after-crash', backend: 'astral', ok: true, pending: 1 }]);
});

test('t-2056 control: resetAstralCrashRecoveryMemoForTests actually clears the memo (proves the "once per process" tests above are testing memoization, not accidental isolation)', async () => {
  const calls = [];
  const backend = fakeAstralBackend(async (repoPath) => { calls.push(repoPath); return []; });
  await maybeRecoverAstralAfterCrash(backend, '/repo', '/store-a');
  resetAstralCrashRecoveryMemoForTests();
  await maybeRecoverAstralAfterCrash(backend, '/repo', '/store-a');
  assert.equal(calls.length, 2);
});
