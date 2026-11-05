'use strict';

/**
 * t-2045 (angela's K2 follow-up to t-2041): MSPC's side of ASTRAL's workspace
 * quarantine — showing what's piling up, and a human-confirmed one-off delete.
 * Agreed with Stanley (2026-10-19) as astral-specific plumbing living on
 * `AstralBackend`/`Astral`, NOT the shared `SourceControlBackend` v1 contract.
 *
 * Reached by duck-typing. Stanley's half is on ASTRAL main now; the "not
 * supported yet" assertions below pin a build WITHOUT the methods (fakes), and
 * the real-build tests at the bottom measure the ASTRAL that MSPC SHIPS: the
 * vendored copy (tools/sync-astral-scm.cjs, stamped by VENDORED.json), never
 * another team's working tree (t-2107, god's decision).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
// t-2111: the pin, and the ONE comparison both the packaging check and this gate use.
const { readAstralPin } = require('../tools/sync-astral-scm.cjs');
const { checkVendoredStamp } = require('../tools/check-astral-pin.cjs');

// t-2107 Jim P1: no test here may open ASTRAL's REAL default store ($XDG_DATA_HOME/astral, i.e.
// ~/.local/share/astral): opening one migrates its schema and arms its lease. Every load below names a temp
// store, and this file-wide decoy catches any load that forgets to (node --test runs each file in its own
// process, so this env change stays in this file).
const XDG_DECOY = fs.mkdtempSync(path.join(os.tmpdir(), 't2045-xdg-decoy-'));
process.env.XDG_DATA_HOME = XDG_DECOY;
// Kelly P3: ASTRAL's default store prefers $ASTRAL_HOME over XDG_DATA_HOME, so an inherited ASTRAL_HOME would
// bypass the decoy above. Point it into the decoy as well.
process.env.ASTRAL_HOME = path.join(XDG_DECOY, 'astral-home');
process.on('exit', () => { try { fs.rmSync(XDG_DECOY, { recursive: true, force: true }); } catch { /* exiting */ } });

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

// ---- t-2107 (god's decision): every real-build test below measures the ASTRAL
// MSPC SHIPS — the vendored copy that tools/sync-astral-scm.cjs puts at
// node_modules/astral-scm with its VENDORED.json stamp (built from a COMMITTED
// ASTRAL sha) — not ~/Escritorio/ASTRAL/dist, another team's working tree whose
// build date decides nothing about what MSPC ships. Source resolution:
//   MSPC_TEST_ASTRAL_VENDORED_DIR set -> that directory, and it MUST be a
//     vendored copy: missing or unstamped FAILS, never skips (an explicit
//     request that degrades to "not tested" is the failure this exists to close);
//   otherwise -> what `astral-scm` resolves to from this repo, as select.ts's
//     import('astral-scm') does at run time.
// A repo whose astral-scm is the committed stub (or absent) has nothing shipped
// to measure: those tests SKIP, naming why and how to vendor. ----

const REPO_ROOT = path.join(__dirname, '..');
const VENDORED_ENV = process.env.MSPC_TEST_ASTRAL_VENDORED_DIR;

function naturalAstralDir() {
  try { return path.dirname(require.resolve('astral-scm/package.json', { paths: [REPO_ROOT] })); } catch { return null; }
}

function probeAstral(dir) {
  const stampPath = dir ? path.join(dir, 'VENDORED.json') : null;
  if (!stampPath || !fs.existsSync(stampPath)) return { dir, stamp: null, entry: null };
  const stamp = JSON.parse(fs.readFileSync(stampPath, 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  return { dir, stamp, entry: path.join(dir, pkg.main || 'index.js') };
}

const NATURAL = probeAstral(naturalAstralDir()); // what import('astral-scm') finds from this repo
const SHIPPED = VENDORED_ENV ? probeAstral(path.resolve(VENDORED_ENV)) : NATURAL;
const SHIPPED_SKIP = SHIPPED.stamp || VENDORED_ENV
  ? false // vendored -> run; explicit env -> run and fail loudly below if it is not vendored
  : `astral-scm here is ${SHIPPED.dir ? `not a vendored build (${SHIPPED.dir} has no VENDORED.json — the committed stub)` : 'not installed'}; nothing shipped to measure. Run \`npm run vendor:astral\`, or set MSPC_TEST_ASTRAL_VENDORED_DIR to a vendored copy (that makes a bad path FAIL, not skip)`;

function requireShipped() {
  assert.ok(SHIPPED.stamp, `MSPC_TEST_ASTRAL_VENDORED_DIR=${VENDORED_ENV} is not a vendored astral-scm (no VENDORED.json)`);
  assert.equal(SHIPPED.stamp.dirty, false, `the vendored copy was built from a DIRTY ASTRAL tree (${JSON.stringify(SHIPPED.stamp)}) — it measures uncommitted code, not a sha`);
  assert.match(SHIPPED.stamp.astralSha, /^[0-9a-f]{40}$/, 'VENDORED.json must name the ASTRAL commit it was built from');
  // t-2111 (Jim's P2-2, god's decision): naming a sha is not the same as naming the RIGHT sha.
  // Everything above passes for a copy vendored from any commit, so this gate could "pass" while
  // measuring something the repo does not ship. vendor/astral-scm.pin says what it ships, and the
  // comparison lives in tools/check-astral-pin.cjs so the packaging check and this gate cannot
  // drift into two slightly different rules. requireRelease:false because what this measures is
  // WHICH COMMIT the copy is — a gate vendor run without MSPC_RELEASE_BUILD=1 is still the right
  // copy to measure, and that stricter question belongs to packaging.
  const pinned = checkVendoredStamp({ pin: readAstralPin(), stamp: SHIPPED.stamp, problem: null, requireRelease: false });
  assert.ok(pinned.ok, `the vendored astral-scm under test is not the one main pins: ${pinned.reason}`);
  return SHIPPED.entry;
}

// ---- loadQuarantineHandle with the DEFAULT MODULE name and an explicit temp
// store, as the IPC handler calls it (index.ts passes userData/astral, never
// the default store — Jim's P1). Its answer is decided by what this repo's
// astral-scm IS: the stub (or nothing) loads as "ASTRAL unavailable" -> null;
// a vendored build loads for real. Pinned both ways, so neither needs a skip. ----

test('loadQuarantineHandle (default module): null when astral-scm is the stub or absent, a real astral backend when it is vendored — never throws, never the default store', async () => {
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2045-default-store-'));
  let backend = null;
  try {
    backend = await loadQuarantineHandle({ astralStoreDir: storeDir });
    if (NATURAL.stamp) {
      assert.ok(backend, `astral-scm is vendored here (ASTRAL ${NATURAL.stamp.astralSha}) — the default load must find it`);
      assert.equal(backend.id, 'astral');
    } else {
      assert.equal(backend, null, `astral-scm here is ${NATURAL.dir ?? 'absent'}, not a vendored build — the default load must answer null`);
    }
  } finally {
    try { backend?.astral?.close?.(); } catch { /* closing a test store */ }
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
  assert.deepEqual(fs.readdirSync(XDG_DECOY), [], 'the default ASTRAL store (ASTRAL_HOME / XDG_DATA_HOME) must never be opened');
});

test('t-2045: against the SHIPPED (vendored) astral-scm, the methods exist, a fresh store lists nothing, and an unknown id in a real repo is NOT_FOUND — never "not supported"', { skip: SHIPPED_SKIP }, async () => {
  const entry = requireShipped();
  const { loadAsEsm } = require('./load-ts-esm.cjs');
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2045-astral-store-'));
  const repo = makeRepo();
  const esm = loadAsEsm('src/main/scm/astralQuarantine.ts');
  try {
    const real = await import(esm.path);
    const backend = await real.loadQuarantineHandle({ astralModule: entry, astralStoreDir: storeDir });
    assert.ok(backend, `the shipped package (ASTRAL ${SHIPPED.stamp.astralSha}) must load and construct`);
    assert.equal(backend.id, 'astral');
    assert.equal(typeof backend.confirmDeleteQuarantine, 'function', 'the shipped build carries confirmDeleteQuarantine');
    assert.equal(typeof backend.astral.listQuarantine, 'function', 'the shipped build carries listQuarantine');
    assert.deepEqual(await real.listQuarantine(backend), [], 'a fresh store has no quarantine entries');
    // Thrown, not deleted:false: the IPC handler (src/main/index.ts,
    // scm:quarantineConfirmDelete) wraps this call and turns the throw into
    // deleted:false, so the renderer never sees a rejection.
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

// ---- End to end against the SHIPPED quarantine methods (Jim's F2, as he and
// Stanley both asked for). Originally aimed at Stanley's WIP worktree
// (d829b23, /tmp/claude/wt-astral-q), which is gone, so it had been skipping;
// that half is on ASTRAL main and in the vendored copy now. Proves MSPC's
// wrapper genuinely lists and deletes a real quarantine entry, not just that it
// degrades gracefully when the methods don't exist. ----

const { execFileSync } = require('node:child_process');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

function makeRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 't2045-f2-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  return repo;
}

test("t-2045 F2: lists and human-confirms a REAL quarantine entry end to end against the SHIPPED (vendored) astral-scm", { skip: SHIPPED_SKIP }, async () => {
  const entryPath = requireShipped();
  const { loadAsEsm } = require('./load-ts-esm.cjs');
  const repo = makeRepo();
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 't2045-f2-store-'));
  const selectEsm = loadAsEsm('src/main/scm/select.ts');
  const quarantineEsm = loadAsEsm('src/main/scm/astralQuarantine.ts');
  try {
    const { selectBackend } = await import(selectEsm.path);
    const quarantine = await import(quarantineEsm.path);
    const { backend } = await selectBackend('astral', repo, { astralModule: entryPath, astralStoreDir: storeDir });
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
