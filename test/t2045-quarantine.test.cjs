'use strict';

/**
 * t-2045 (angela's K2 follow-up to t-2041): MSPC's side of ASTRAL's workspace
 * quarantine — showing what's piling up, and a human-confirmed one-off delete.
 * Agreed with Stanley (2026-10-19) as astral-specific plumbing living on
 * `AstralBackend`/`Astral`, NOT the shared `SourceControlBackend` v1 contract.
 *
 * Reached by duck-typing, because the real `astral-scm` build installed on this
 * machine does not carry these methods yet (Stanley's half is still in flight,
 * timing pending with god) — every assertion here about "not supported yet" is
 * the REAL, current behavior against the genuine package, not a guess.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { listQuarantine, confirmDeleteQuarantine, loadQuarantineHandle } = loadTs('src/main/scm/astralQuarantine.ts');

const NOT_SUPPORTED = 'this ASTRAL build does not support quarantine management yet';

function ctx(actor) {
  return { opId: 'op-1', agentId: 'agent-1', actor };
}

// ---- listQuarantine: never throws, duck-types, global (no repoPath needed),
// and (Jim's F2) ALWAYS async — the committed ASTRAL build (stanley/2045-
// quarantine @ b39175f) returns a Promise here, under its own store lock, not a
// plain array as Stanley's own earlier description said. `await`ing a sync
// double still just resolves immediately, so both shapes are covered below. ----

test('listQuarantine(null) is empty — no backend at all', async () => {
  assert.deepEqual(await listQuarantine(null), []);
});

test("listQuarantine: a git backend is always empty — git has no quarantine concept", async () => {
  assert.deepEqual(await listQuarantine({ id: 'git' }), []);
});

test('listQuarantine: an astral backend with no `.astral` field is empty (older/incompatible shape)', async () => {
  assert.deepEqual(await listQuarantine({ id: 'astral' }), []);
});

test("listQuarantine: an astral backend whose `.astral` doesn't carry listQuarantine yet is empty — today's REAL state, not a guess", async () => {
  assert.deepEqual(await listQuarantine({ id: 'astral', astral: {} }), []);
  assert.deepEqual(await listQuarantine({ id: 'astral', astral: { listQuarantine: 'not a function' } }), []);
});

test('listQuarantine: a SYNCHRONOUS astral.listQuarantine (Stanley\'s original "no lock" description) is returned verbatim', async () => {
  const entries = [
    { id: 'q1', workspaceId: 'w1', repoPath: '/repo/a', originalPath: '/repo/a/ws', path: '/store/q/q1', state: 'quarantined', createdAt: '2026-10-19T00:00:00Z', deletable: 'safe' },
    { id: 'q2', workspaceId: 'w2', repoPath: '/repo/b', originalPath: '/repo/b/ws', path: '/store/q/q2', state: 'preserved', createdAt: '2026-10-18T00:00:00Z', deletable: 'needs-capture', why: 'changed in quarantine' }
  ];
  const backend = { id: 'astral', astral: { listQuarantine: () => entries } };
  assert.deepEqual(await listQuarantine(backend), entries);
});

test("listQuarantine: an ASYNCHRONOUS astral.listQuarantine (the REAL committed shape, b39175f) is awaited, not returned as a dangling Promise", async () => {
  const entries = [{ id: 'q1', workspaceId: 'w1', repoPath: '/repo/a', originalPath: '/repo/a/ws', path: '/store/q/q1', state: 'quarantined', createdAt: '2026-10-19T00:00:00Z', deletable: 'safe' }];
  const backend = { id: 'astral', astral: { listQuarantine: async () => entries } };
  const result = await listQuarantine(backend);
  assert.deepEqual(result, entries, 'the resolved array, not a Promise object, must come back');
  assert.ok(Array.isArray(result), 'calling .find() on the result must be safe — this is exactly what broke before F2 (Jim)');
});

// ---- confirmDeleteQuarantine: the ctx.actor==='human' gate ----

test("confirmDeleteQuarantine: ctx.actor !== 'human' THROWS — never a silent no-op, this is MSPC's own defense-in-depth, independent of ASTRAL's", async () => {
  const backend = { id: 'astral', confirmDeleteQuarantine: async () => ({ deleted: true }) };
  await assert.rejects(() => confirmDeleteQuarantine(backend, '/repo', 'q1', ctx('agent')), /ctx\.actor must be "human"/);
  await assert.rejects(() => confirmDeleteQuarantine(backend, '/repo', 'q1', ctx('system')), /ctx\.actor must be "human"/);
});

test('confirmDeleteQuarantine: a null backend reports "not supported yet", never throws', async () => {
  assert.deepEqual(await confirmDeleteQuarantine(null, '/repo', 'q1', ctx('human')), { deleted: false, reason: NOT_SUPPORTED });
});

test('confirmDeleteQuarantine: a git backend reports "not supported yet" — git never has this method', async () => {
  assert.deepEqual(await confirmDeleteQuarantine({ id: 'git' }, '/repo', 'q1', ctx('human')), { deleted: false, reason: NOT_SUPPORTED });
});

test("confirmDeleteQuarantine: an astral backend that doesn't carry the method yet reports 'not supported yet' — today's REAL state", async () => {
  assert.deepEqual(await confirmDeleteQuarantine({ id: 'astral' }, '/repo', 'q1', ctx('human')), { deleted: false, reason: NOT_SUPPORTED });
});

test('confirmDeleteQuarantine: once present, is called with EXACTLY (repoPath, id, ctx) and its result is returned verbatim', async () => {
  const calls = [];
  const backend = {
    id: 'astral',
    confirmDeleteQuarantine: async (repoPath, id, c) => { calls.push([repoPath, id, c]); return { deleted: true, capturedAs: 'cp-9' }; }
  };
  const theCtx = ctx('human');
  const result = await confirmDeleteQuarantine(backend, '/repo/a', 'q1', theCtx);
  assert.deepEqual(result, { deleted: true, capturedAs: 'cp-9' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['/repo/a', 'q1', theCtx]);
});

test('confirmDeleteQuarantine: a real per-entry refusal (deleted:false + reason) from ASTRAL is passed through untouched, not swallowed', async () => {
  const backend = { id: 'astral', confirmDeleteQuarantine: async () => ({ deleted: false, reason: 'in use by a process' }) };
  assert.deepEqual(await confirmDeleteQuarantine(backend, '/repo', 'q1', ctx('human')), { deleted: false, reason: 'in use by a process' });
});

// ---- loadQuarantineHandle: against THIS machine's real environment — astral-scm
// is not linked into msp-company's node_modules, so the default module name
// genuinely doesn't resolve. Same real-unavailability this repo's other scm
// tests rely on (t2033-scm-adapter.test.cjs). ----

test('loadQuarantineHandle: astral-scm not installed in THIS repo -> null, never throws', async () => {
  const backend = await loadQuarantineHandle();
  assert.equal(backend, null);
});

// ---- Against the REAL local ASTRAL package (skipped if not built). Stanley's
// half of t-2045 is on ASTRAL main now, so the real build CARRIES the methods:
// this pins what a fresh store answers for real (no entries; an id that is not
// one of this repo's is NOT_FOUND, thrown — the IPC handler in src/main/index.ts
// turns that throw into deleted:false). The "build without the methods" path
// stays pinned by the fakes above (t-2107: this used to expect NOT_SUPPORTED). ----

const ASTRAL_DIST = path.join(os.homedir(), 'Escritorio', 'ASTRAL', 'dist', 'index.js');
const HAS_ASTRAL = fs.existsSync(ASTRAL_DIST);
const SKIP_REASON = HAS_ASTRAL ? false : '~/Escritorio/ASTRAL/dist/index.js not found — build it first (cd ~/Escritorio/ASTRAL && npm run build)';

test('t-2045: against the REAL local astral-scm build (quarantine on ASTRAL main), a fresh store lists nothing and an unknown id is NOT_FOUND, never a silent "not supported"', { skip: SKIP_REASON }, async () => {
  const { loadAsEsm } = require('./load-ts-esm.cjs');
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2045-astral-store-'));
  const repo = makeRepo();
  const esm = loadAsEsm('src/main/scm/astralQuarantine.ts');
  try {
    const real = await import(esm.path);
    const backend = await real.loadQuarantineHandle({ astralModule: ASTRAL_DIST, astralStoreDir: storeDir });
    assert.ok(backend, 'the real package must still load and construct fine');
    assert.equal(backend.id, 'astral');
    assert.equal(typeof backend.confirmDeleteQuarantine, 'function', 'the real build carries confirmDeleteQuarantine');
    assert.equal(typeof backend.astral.listQuarantine, 'function', 'the real build carries listQuarantine');
    assert.deepEqual(await real.listQuarantine(backend), [], 'a fresh store has no quarantine entries');
    await assert.rejects(
      real.confirmDeleteQuarantine(backend, repo, 'whatever-id', ctx('human')),
      (e) => /NOT_FOUND: quarantine whatever-id is not one of/.test(String(e && e.message)),
      'an id that is not one of this repo\'s entries is refused for real, not reported as unsupported'
    );
  } finally {
    esm.cleanup();
    fs.rmSync(storeDir, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

// ---- End to end against Stanley's REAL committed quarantine methods (Jim's F2,
// as he and Stanley both asked for): d829b23 on stanley/2045-quarantine, a
// worktree at /tmp/claude/wt-astral-q at the time; that half is on ASTRAL main
// now, so the default target is the local ASTRAL main build (t-2107: the old
// worktree default was gone, so this skipped silently). Proves
// MSPC's wrapper genuinely lists and deletes a real quarantine entry, not just
// that it degrades gracefully when the methods don't exist. ----

const { execFileSync } = require('node:child_process');
// Jim's gate note: a bare default path means this test silently SKIPS on any
// machine without Stanley's exact local worktree — a gate could pass on nothing
// but a skip without anyone noticing. `MSPC_TEST_ASTRAL_Q_DIST` lets a reviewer
// (Kelly, CI, a different machine) point this at wherever they actually built
// it; when they've set it explicitly, a missing path FAILS instead of skipping
// — an explicit request that silently degrades to "not tested" is the exact
// failure mode this exists to close.
const ASTRAL_Q_DIST = process.env.MSPC_TEST_ASTRAL_Q_DIST || ASTRAL_DIST;
const HAS_ASTRAL_Q = fs.existsSync(ASTRAL_Q_DIST);
const SKIP_Q_REASON = HAS_ASTRAL_Q
  ? false
  : process.env.MSPC_TEST_ASTRAL_Q_DIST
    ? false // forces the test to run (and fail loudly on a bad path) rather than skip an explicit request
    : `${ASTRAL_Q_DIST} not found — ASTRAL is not built (cd ~/Escritorio/ASTRAL && npm run build, or set MSPC_TEST_ASTRAL_Q_DIST to point at a real astral-scm dist/index.js with these methods); see ASTRAL d829b23 (stanley/2045-quarantine)`;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

function makeRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 't2045-f2-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  return repo;
}

test("t-2045 F2: lists and human-confirms a REAL quarantine entry end to end against ASTRAL d829b23 — the exact path Jim/Stanley asked for", { skip: SKIP_Q_REASON }, async () => {
  const { loadAsEsm } = require('./load-ts-esm.cjs');
  const repo = makeRepo();
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2045-f2-store-'));
  const selectEsm = loadAsEsm('src/main/scm/select.ts');
  const quarantineEsm = loadAsEsm('src/main/scm/astralQuarantine.ts');
  try {
    const { selectBackend } = await import(selectEsm.path);
    const quarantine = await import(quarantineEsm.path);
    const { backend } = await selectBackend('astral', repo, { astralModule: ASTRAL_Q_DIST, astralStoreDir: storeDir });
    assert.equal(backend.id, 'astral');

    const ws = await backend.allocateWorkspace({ repoPath: repo, isolate: true, slug: 'f2-e2e' }, { opId: 'op-alloc', agentId: 'agent-f2', actor: 'system' });
    assert.ok(fs.existsSync(ws.path), 'ASTRAL must have created the workspace directory');

    // releaseWorkspace ALWAYS moves to quarantine first (adapter.ts: "the directory
    // is in quarantine until `astral gc` ... proves no process uses it") — no need
    // to dirty it first.
    const release = await backend.releaseWorkspace(ws, { opId: 'op-release', agentId: 'agent-f2', actor: 'system' });
    assert.equal(release.removed, true);

    const entries = await quarantine.listQuarantine(backend);
    const entry = entries.find((e) => e.workspaceId === ws.workspaceId);
    assert.ok(entry, `the released workspace must show up in listQuarantine() — got ${JSON.stringify(entries)}`);
    assert.equal(entry.originalPath, ws.path);
    assert.notEqual(entry.deletable, 'no', 'a just-released, unused workspace must be deletable');

    // Real-system flakiness, not a code bug: ASTRAL's own dirInUse scans /proc for
    // any process of THIS SAME unix user it cannot inspect (started at/after the
    // workspace's own creation) and answers 'unknown' rather than 'no' when it finds
    // one — on this machine that is a shared hive floor with many OTHER agents'
    // processes constantly starting/exiting as the same user, not something a fixed
    // short wait reliably rides out. ASTRAL's own documented policy is "kept for a
    // later run" (never delete on doubt) — correct, real behavior, never a bug to
    // work around in the shipped code. A generous number of quick retries, each
    // with a FRESH opId (idempotency would otherwise just hand back the SAME cached
    // 'kept' result for a repeated opId, never re-checking), mirrors a human simply
    // clicking Delete again — exactly what this situation calls for.
    let result;
    for (let attempt = 1; attempt <= 20; attempt++) {
      result = await quarantine.confirmDeleteQuarantine(backend, repo, entry.id, { opId: `op-confirm-${attempt}`, agentId: 'human', actor: 'human' });
      if (result.deleted || !/cannot establish/.test(result.reason ?? '')) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(result.deleted, true, `expected a real delete — got ${JSON.stringify(result)}`);
    assert.ok(!fs.existsSync(entry.path), 'the quarantined directory must actually be gone from disk after a real confirmed delete');
  } finally {
    selectEsm.cleanup();
    quarantineEsm.cleanup();
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
});
