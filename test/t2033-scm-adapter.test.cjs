'use strict';

/**
 * t-2033 — the SCM adapter (Jim's t-2031 ASTRAL/MSPC audit, §4): src/main/scm/{types,
 * gitBackend,select}.ts. `gitBackend` wraps git.ts's EXISTING functions with zero
 * behaviour change; `select()` picks a backend ONCE per workspace and never silently
 * invents a fallback the way t-2016/t-2029 both had to fix elsewhere.
 *
 * All of this runs against REAL throwaway git repos — no app, no window, no mocked
 * git.ts. `astral` mode is exercised against the GENUINE absence of the real package
 * (`astral-scm`, t-2032) from this repo's node_modules (nothing to stub: `import('astral-scm')`
 * really does reject here), plus a tiny real fixture module mirroring its real export
 * shape (a class `AstralBackend`) — loaded via a real dynamic import by its absolute
 * path — a plain path, not a `file://` URL: this harness's `ts.transpileModule`
 * compiles `import()` down to `require()`, which does not understand file:// URLs,
 * and a plain absolute path is exactly what both `require()` and the real runtime's
 * native `import()` accept identically) to prove the "astral resolves and is
 * healthy" path actually works, not just that it always falls back.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { createGitBackend } = loadTs('src/main/scm/gitBackend.ts');
const { selectBackend } = loadTs('src/main/scm/select.ts');
const { ScmError, SCM_CONTRACT_VERSION } = loadTs('src/main/scm/types.ts');
const { resolveRev, agentBranchFor, addWorktree } = loadTs('src/main/git.ts');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const ctx = (over = {}) => ({ opId: 'op-1', agentId: 'agent-x', actor: 'agent', ...over });

function makeRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 't2033-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  return repo;
}

function withRepo(fn) {
  const repo = makeRepo();
  const wtRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't2033-wt-'));
  return Promise.resolve(fn(repo, wtRoot)).finally(() => {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(wtRoot, { recursive: true, force: true });
  });
}

// ── gitBackend: health() ─────────────────────────────────────────────────────────

test('t-2033: git backend health() reports a real repo as compatible, with every capability false', () => withRepo(async (repo) => {
  const backend = createGitBackend();
  const h = await backend.health(repo);
  assert.equal(backend.id, 'git');
  assert.equal(h.backend, 'git');
  assert.equal(h.ok, true);
  assert.equal(h.contractVersion, SCM_CONTRACT_VERSION);
  assert.equal(h.repo.isRepo, true);
  assert.equal(h.repo.compatible, true);
  assert.deepEqual(h.repo.reasons, []);
  assert.deepEqual(h.capabilities, { checkpoints: false, cuts: false, provenance: false, publish: false });
}));

test('t-2033: git backend health() reports a non-repo directory as incompatible, with a reason', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2033-notrepo-'));
  try {
    const h = await createGitBackend().health(dir);
    assert.equal(h.repo.isRepo, false);
    assert.equal(h.repo.compatible, false);
    assert.ok(h.repo.reasons.length > 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── gitBackend: allocateWorkspace ────────────────────────────────────────────────

test('t-2033: allocateWorkspace(isolate:false) returns the repo itself, with a real resolved base commit OID', () => withRepo(async (repo) => {
  const backend = createGitBackend();
  const ws = await backend.allocateWorkspace({ repoPath: repo, isolate: false, slug: 'agent-x' }, ctx());
  assert.equal(ws.isolated, false);
  assert.equal(ws.path, repo);
  assert.equal(ws.workspaceId, repo);
  const realHead = await resolveRev(repo, 'HEAD');
  assert.equal(ws.baseCommit, realHead);
  assert.match(ws.baseCommit, /^[0-9a-f]{40}$/, 'baseCommit must be the resolved OID, never a branch name');
}));

test('t-2033: allocateWorkspace(isolate:true) creates a REAL worktree, same branch-naming as addWorktree today', () => withRepo(async (repo, wtRoot) => {
  const backend = createGitBackend({ worktreesRoot: wtRoot });
  const ws = await backend.allocateWorkspace({ repoPath: repo, isolate: true, slug: 'agent-x' }, ctx());
  assert.equal(ws.isolated, true);
  assert.ok(fs.existsSync(ws.path), 'the worktree must really exist on disk');
  assert.equal(ws.branch, agentBranchFor(ws.path), 'must report the exact branch name addWorktree itself would pick');
  assert.equal(git(ws.path, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), ws.branch, 'the worktree must actually be checked out on that branch');
  const realHead = await resolveRev(repo, 'HEAD');
  assert.equal(ws.baseCommit, realHead);
}));

test("t-2033 (Kelly's gate, N4): when addWorktree falls back to checking out the base branch directly (agent/<slug> already exists), ws.branch reports what's REALLY checked out, not the intended name", () => withRepo(async (repo, wtRoot) => {
  // A base ref that is NOT checked out anywhere else, so addWorktree's fallback
  // (`worktree add <path> <baseBranch>`, no -b) succeeds by checking it out
  // directly rather than failing with "already used by worktree".
  git(repo, 'branch', 'rel');
  const slug = 'agent-x';
  const wtPath = path.join(wtRoot, slug);
  // Pre-create the branch addWorktree would have wanted for a FRESH allocation,
  // forcing it down the fallback path on the real call below.
  git(repo, 'worktree', 'add', path.join(wtRoot, 'throwaway'), '-b', agentBranchFor(wtPath), 'main');
  git(repo, 'worktree', 'remove', '--force', path.join(wtRoot, 'throwaway'));
  const backend = createGitBackend({ worktreesRoot: wtRoot });
  const ws = await backend.allocateWorkspace({ repoPath: repo, baseRef: 'rel', isolate: true, slug }, ctx());
  assert.equal(git(ws.path, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'rel', 'addWorktree really did fall back to checking out rel directly');
  assert.equal(ws.branch, 'rel', 'Workspace.branch must report reality (getBranch), not the agent/<slug> name that was never actually checked out');
}));

test('t-2033: allocateWorkspace(isolate:true) without a configured worktreesRoot is an actionable error, not a silent fallback', () => withRepo(async (repo) => {
  const backend = createGitBackend(); // no worktreesRoot
  await assert.rejects(
    backend.allocateWorkspace({ repoPath: repo, isolate: true, slug: 'agent-x' }, ctx()),
    (e) => e instanceof ScmError && e.code === 'internal' && /worktreesRoot/.test(e.message)
  );
}));

test('t-2033: allocateWorkspace refuses a slug that would escape worktreesRoot', () => withRepo(async (repo, wtRoot) => {
  const backend = createGitBackend({ worktreesRoot: wtRoot });
  await assert.rejects(
    backend.allocateWorkspace({ repoPath: repo, isolate: true, slug: '../../etc' }, ctx()),
    (e) => e instanceof ScmError && e.code === 'path-unsafe'
  );
}));

test('t-2033: allocateWorkspace on a non-repo path fails with not-a-repo, not a generic crash', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2033-notrepo2-'));
  try {
    await assert.rejects(
      createGitBackend().allocateWorkspace({ repoPath: dir, isolate: false, slug: 'x' }, ctx()),
      (e) => e instanceof ScmError && e.code === 'not-a-repo'
    );
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('t-2033/t-2036 N2: allocateWorkspace with an already-aborted signal refuses BEFORE creating anything, like ASTRAL\'s own adapter does', () => withRepo(async (repo, wtRoot) => {
  const controller = new AbortController();
  controller.abort();
  const backend = createGitBackend({ worktreesRoot: wtRoot });
  await assert.rejects(
    backend.allocateWorkspace({ repoPath: repo, isolate: true, slug: 'agent-x' }, ctx({ signal: controller.signal })),
    (e) => e instanceof ScmError && e.code === 'interrupted'
  );
  assert.equal(fs.existsSync(path.join(wtRoot, 'agent-x')), false, 'nothing must be created once the signal was already aborted');
}));

test('t-2033: every allocateWorkspace call logs exactly one kind:scm/op:allocate event, success or failure', () => withRepo(async (repo, wtRoot) => {
  const events = [];
  const backend = createGitBackend({ worktreesRoot: wtRoot, log: (e) => events.push(e) });
  await backend.allocateWorkspace({ repoPath: repo, isolate: true, slug: 'agent-x' }, ctx({ opId: 'op-a' }));
  assert.equal(events.length, 1);
  assert.deepEqual(
    { kind: events[0].kind, op: events[0].op, backend: events[0].backend, opId: events[0].opId, ok: events[0].ok },
    { kind: 'scm', op: 'allocate', backend: 'git', opId: 'op-a', ok: true }
  );
  events.length = 0;
  await assert.rejects(backend.allocateWorkspace({ repoPath: repo, isolate: true, slug: '../x' }, ctx({ opId: 'op-b' })));
  assert.equal(events.length, 1);
  assert.equal(events[0].ok, false);
  assert.equal(events[0].code, 'path-unsafe');
}));

// ── gitBackend: releaseWorkspace — the actual gate this stage is about ──────────

test('t-2033: releaseWorkspace preserves a DIRTY isolated workspace instead of discarding it', () => withRepo(async (repo, wtRoot) => {
  const backend = createGitBackend({ worktreesRoot: wtRoot });
  const ws = await backend.allocateWorkspace({ repoPath: repo, isolate: true, slug: 'agent-x' }, ctx());
  fs.writeFileSync(path.join(ws.path, 'wip.txt'), 'uncommitted');
  const r = await backend.releaseWorkspace(ws, ctx());
  assert.equal(r.removed, false);
  assert.equal(r.preserved, true);
  assert.ok(fs.existsSync(ws.path));
}));

test('t-2033: releaseWorkspace removes a CLEAN, integrated isolated workspace (no regression)', () => withRepo(async (repo, wtRoot) => {
  const backend = createGitBackend({ worktreesRoot: wtRoot });
  const ws = await backend.allocateWorkspace({ repoPath: repo, isolate: true, slug: 'agent-x' }, ctx());
  const r = await backend.releaseWorkspace(ws, ctx());
  assert.equal(r.removed, true);
  assert.equal(r.preserved, false);
  assert.equal(fs.existsSync(ws.path), false);
}));

test("t-2036 (Kelly's gate, F1): a commit that gets fast-forward merged into the LIVE base branch before teardown is removed, not preserved forever", () => withRepo(async (repo, wtRoot) => {
  // Kelly's exact probe shape: allocate, commit in the worktree, fast-forward
  // the agent's work into the base branch (as if a human/god merged it while the
  // agent was still running), THEN release. Gating against the frozen baseCommit
  // OID would still see "1 commit ahead of the OID from allocation time" forever,
  // since the OID never moves even once main absorbs exactly that commit — the
  // LIVE base branch is what must answer "is this integrated yet".
  const backend = createGitBackend({ worktreesRoot: wtRoot });
  const ws = await backend.allocateWorkspace({ repoPath: repo, isolate: true, slug: 'agent-x' }, ctx());
  assert.equal(ws.baseRef, 'main', 'allocateWorkspace must report the live base branch name alongside the frozen OID');
  fs.writeFileSync(path.join(ws.path, 'feature.txt'), 'done');
  git(ws.path, 'add', 'feature.txt');
  git(ws.path, 'commit', '-q', '-m', 'agent work');
  git(repo, 'merge', '--ff-only', ws.branch);
  const r = await backend.releaseWorkspace(ws, ctx());
  assert.equal(r.removed, true, 'the work is now integrated into the LIVE main — it must be reclaimed, not preserved forever');
  assert.equal(r.preserved, false);
  assert.equal(fs.existsSync(ws.path), false);
}));

test("t-2036 (Kelly's gate, F1): status() agrees — aheadOfBase is 0 against the LIVE base, even though it's 1 against the frozen baseCommit OID", () => withRepo(async (repo, wtRoot) => {
  const backend = createGitBackend({ worktreesRoot: wtRoot });
  const ws = await backend.allocateWorkspace({ repoPath: repo, isolate: true, slug: 'agent-x' }, ctx());
  fs.writeFileSync(path.join(ws.path, 'feature.txt'), 'done');
  git(ws.path, 'add', 'feature.txt');
  git(ws.path, 'commit', '-q', '-m', 'agent work');
  git(repo, 'merge', '--ff-only', ws.branch);
  const s = await backend.status(ws);
  assert.equal(s.aheadOfBase, 0, 'against the LIVE base branch, there is nothing left un-integrated');
  assert.equal(s.preserved, false);
}));

test('t-2033/t-2036: releaseWorkspace treats a removeWorktree REFUSAL as preserved, same as the gate itself saying keep (Jim\'s F1 principle, generalized into the backend)', () => withRepo(async (repo, wtRoot) => {
  const backend = createGitBackend({ worktreesRoot: wtRoot });
  const ws = await backend.allocateWorkspace({ repoPath: repo, isolate: true, slug: 'agent-x' }, ctx());
  // A clean-but-LOCKED worktree: the gate (git status --porcelain) reports clean,
  // but `git worktree remove` (no --force) refuses anyway — a REAL, deterministic
  // stand-in for Jim's race-window scenario (something wrote in between), without
  // needing to mock git.ts.
  git(repo, 'worktree', 'lock', ws.path);
  const r = await backend.releaseWorkspace(ws, ctx());
  assert.equal(r.removed, false);
  assert.equal(r.preserved, true, 'a remove refusal must be reported as preserved, never as a silent no-op the caller might miss');
  assert.ok(fs.existsSync(ws.path), 'the worktree must survive the refusal');
  git(repo, 'worktree', 'unlock', ws.path);
}));

test('t-2033: releaseWorkspace is a no-op for a NON-isolated workspace — it must never touch the shared repoPath', () => withRepo(async (repo) => {
  const backend = createGitBackend();
  const ws = await backend.allocateWorkspace({ repoPath: repo, isolate: false, slug: 'agent-x' }, ctx());
  const r = await backend.releaseWorkspace(ws, ctx());
  assert.equal(r.removed, false);
  assert.equal(r.preserved, false);
  assert.ok(fs.existsSync(repo), 'the shared repo itself must still exist');
}));

test("t-2033 (Kelly's gate, K2): the !ws.isolated guard matters for real — a non-isolated repoPath pointing at a LINKED worktree must survive releaseWorkspace", () => withRepo(async (repo, wtRoot) => {
  // Kelly's point: the MAIN worktree can't be `git worktree remove`'d even with
  // --force, so a non-isolated test fixture rooted at the main repo can't tell
  // the guard apart from git's own refusal. A LINKED worktree (our own wt-kevin
  // is exactly this shape) has no such protection — if the `!ws.isolated` guard
  // were ever removed, a clean+integrated one would be genuinely deleted.
  const linkedPath = path.join(wtRoot, 'linked');
  const added = await addWorktree(repo, linkedPath, 'main');
  assert.ok(added.ok, `addWorktree must succeed: ${added.error}`);
  const backend = createGitBackend();
  const ws = { workspaceId: linkedPath, backend: 'git', path: linkedPath, repoPath: linkedPath, baseCommit: await resolveRev(linkedPath, 'HEAD'), isolated: false };
  const r = await backend.releaseWorkspace(ws, ctx());
  assert.equal(r.removed, false);
  assert.equal(r.preserved, false);
  assert.ok(fs.existsSync(linkedPath), 'a non-isolated linked worktree must survive — the guard is the ONLY thing stopping it from being deleted');
}));

// ── gitBackend: status() ─────────────────────────────────────────────────────────

test("t-2033 (Kelly's gate, K3): status() never reports preserved:true for a non-isolated workspace, even when the SAME dirty-tree gate would say keep for an isolated one", () => withRepo(async (repo) => {
  const backend = createGitBackend();
  fs.writeFileSync(path.join(repo, 'wip.txt'), 'uncommitted');
  const ws = await backend.allocateWorkspace({ repoPath: repo, isolate: false, slug: 'agent-x' }, ctx());
  const s = await backend.status(ws);
  assert.equal(s.dirty, true, 'the tree genuinely is dirty');
  assert.equal(s.preserved, false, 'a non-isolated workspace has no worktree of its own to preserve — dirty is not the same question');
}));

test('t-2033: status() reports aheadOfBase as null (not 0) when the query genuinely cannot answer', () => withRepo(async (repo, wtRoot) => {
  const backend = createGitBackend({ worktreesRoot: wtRoot });
  const ws = await backend.allocateWorkspace({ repoPath: repo, isolate: true, slug: 'agent-x' }, ctx());
  // Poison baseRef (what status() actually gates against now, per Kelly's F1 fix
  // — baseCommit alone is no longer enough since baseRef wins when present) so
  // the ahead-of-base rev-list query fails — status must say "unknown" (null),
  // never a bare 0 that would misleadingly read as "not ahead".
  const broken = { ...ws, baseCommit: '0'.repeat(40), baseRef: 'this-branch-does-not-exist' };
  const s = await backend.status(broken);
  assert.equal(s.aheadOfBase, null);
  assert.equal(s.preserved, true, 'an unknown ahead-count must fail safe to preserved:true');
}));

test('t-2033: status() reports a real ahead-of-base count and preserved:false on a clean, non-ahead workspace', () => withRepo(async (repo, wtRoot) => {
  const backend = createGitBackend({ worktreesRoot: wtRoot });
  const ws = await backend.allocateWorkspace({ repoPath: repo, isolate: true, slug: 'agent-x' }, ctx());
  const s = await backend.status(ws);
  assert.equal(s.dirty, false);
  assert.equal(s.aheadOfBase, 0);
  assert.equal(s.preserved, false);
  assert.deepEqual(s.pending, []);
}));

// ── select(): 'git' always resolves unchanged ───────────────────────────────────

test("t-2033: select('git', …) returns the git backend untouched — identical allocate/release behaviour to calling createGitBackend directly", () => withRepo(async (repo, wtRoot) => {
  const direct = createGitBackend({ worktreesRoot: wtRoot });
  const { backend, fallback } = await selectBackend('git', repo, { git: { worktreesRoot: wtRoot } });
  assert.equal(backend.id, 'git');
  assert.equal(fallback, undefined);
  const wsDirect = await direct.allocateWorkspace({ repoPath: repo, isolate: true, slug: 'a' }, ctx());
  const wsViaSelect = await backend.allocateWorkspace({ repoPath: repo, isolate: true, slug: 'b' }, ctx());
  assert.equal(wsDirect.backend, wsViaSelect.backend);
  assert.equal(wsDirect.isolated, wsViaSelect.isolated);
  assert.equal(wsDirect.baseCommit, wsViaSelect.baseCommit);
}));

// ── select(): 'auto'/'astral' against the GENUINE absence of astral-scm ────────

test("t-2033: select('auto', …) with astral genuinely not installed falls back to git, logged, never throws", () => withRepo(async (repo) => {
  const events = [];
  const { backend, mode, fallback } = await selectBackend('auto', repo, { log: (e) => events.push(e) });
  assert.equal(backend.id, 'git');
  assert.equal(mode, 'auto');
  assert.match(fallback, /astral unavailable/);
  // t-2131 (0.4.679): loadAstral now logs which ASTRAL it tried first (an 'astral-load' diagnostic), then select logs its
  // own scm event. Exactly one of each.
  const loads = events.filter((e) => e.event === 'astral-load');
  assert.equal(loads.length, 1);
  assert.equal(loads[0].module, 'astral-scm');
  const scm = events.filter((e) => e.kind === 'scm');
  assert.equal(scm.length, 1);
  assert.equal(events.length, 2, 'nothing else is logged');
  assert.deepEqual(
    { kind: scm[0].kind, op: scm[0].op, backend: scm[0].backend, mode: scm[0].mode, fallback: scm[0].fallback, ok: scm[0].ok },
    { kind: 'scm', op: 'select', backend: 'git', mode: 'auto', fallback: true, ok: true }
  );
  assert.match(scm[0].fallbackReason, /astral unavailable/);
}));

test("t-2033: select('astral', …) with astral genuinely not installed is an ACTIONABLE error — never silently becomes git", () => withRepo(async (repo) => {
  const events = [];
  await assert.rejects(
    selectBackend('astral', repo, { log: (e) => events.push(e) }),
    (e) => e instanceof ScmError && e.code === 'unavailable' && /astral unavailable/.test(e.message) && /astral-scm/.test(e.message)
  );
  assert.equal(events.filter((e) => e.event === 'astral-load').length, 1, "t-2131: loadAstral's diagnostic, once");
  const scm = events.filter((e) => e.kind === 'scm');
  assert.equal(scm.length, 1);
  assert.equal(events.length, 2, 'nothing else is logged');
  assert.equal(scm[0].ok, false);
  assert.equal(scm[0].backend, 'astral');
  assert.equal(scm[0].fallback, false, "'astral' mode never sets fallback — it either IS astral or it errors");
}));

// ── select(): a REAL (fixture) astral module, to prove the happy path isn't just theoretical ──

/** Mirrors the REAL astral-scm package's export shape (a class `AstralBackend`,
 *  constructed `new AstralBackend(storeDir)`) — not a factory function. Matched
 *  against ~/Escritorio/ASTRAL/src/index.ts's real export, t-2036. */
function astralFixturePath(dir, overrides = {}) {
  const file = path.join(dir, 'astral-fixture.cjs');
  const body = `
    class AstralBackend {
      constructor(storeDir, opts) { this.id = 'astral'; this.storeDir = storeDir; this.constructorOpts = opts; }
      async health(repoPath) {
        ${overrides.healthThrows ? "throw new Error('health exploded');" : ''}
        return {
          backend: 'astral', ok: ${overrides.ok !== false}, contractVersion: ${overrides.contractVersion ?? SCM_CONTRACT_VERSION},
          repo: { path: repoPath, isRepo: true, compatible: ${overrides.compatible !== false}, reasons: ${JSON.stringify(overrides.reasons ?? [])} },
          capabilities: { checkpoints: true, cuts: true, provenance: true, publish: false }${overrides.core ? `, core: ${JSON.stringify(overrides.core)}` : ''}
        };
      }
      async allocateWorkspace(req) {
        return { workspaceId: 'astral:' + req.slug, backend: 'astral', path: req.repoPath, repoPath: req.repoPath, baseCommit: 'deadbeef', isolated: req.isolate };
      }
      async releaseWorkspace() { return { removed: false, preserved: true, detail: 'fixture' }; }
      async status() { return { workspaceId: 'x', backend: 'astral', dirty: false, aheadOfBase: 0, preserved: false, pending: [] }; }
    }
    module.exports.AstralBackend = AstralBackend;
  `;
  fs.writeFileSync(file, body, 'utf8');
  return file;
}

test("t-2033: select('astral', …) uses a REAL healthy fixture backend when one resolves and reports healthy", () => withRepo(async (repo) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2033-fixture-'));
  try {
    const url = astralFixturePath(dir);
    const { backend, mode, fallback } = await selectBackend('astral', repo, { astralModule: url });
    assert.equal(backend.id, 'astral');
    assert.equal(mode, 'astral');
    assert.equal(fallback, undefined);
    const ws = await backend.allocateWorkspace({ repoPath: repo, isolate: false, slug: 'x' }, ctx());
    assert.equal(ws.backend, 'astral');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

// ── select(): t-2056 (MSPC packaging) — watchBinaryDir is forwarded to the
// AstralBackend constructor's second (opts) argument, verbatim, as the ONLY key ──

test("t-2056: select('astral', …) with watchBinaryDir forwards { watchBinaryDir } to the AstralBackend constructor", () => withRepo(async (repo) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2056-fixture-watch-'));
  try {
    const url = astralFixturePath(dir);
    const { backend } = await selectBackend('astral', repo, { astralModule: url, watchBinaryDir: '/some/prebuilds/dir' });
    assert.deepEqual(backend.constructorOpts, openOpts({ watchBinaryDir: '/some/prebuilds/dir' }));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

/** t-2062 S9: from 0.4.677 MSPC also asks for the PN-1 lock lease on every store it opens, on
 *  Linux (the option arms a NEW store; an existing one is armed by enableLockLease()). These
 *  tests keep their point — the constructor gets an exact object, never undefined and never a
 *  stray key — so the expectation gains that one key where it is real, and stays exact. */
const openOpts = (extra = {}) => (process.platform === 'linux' ? { ...extra, lockLease: true } : { ...extra });

test("t-2056: select('astral', …) with NO watchBinaryDir passes an EMPTY opts object — never undefined, never a stray key", () => withRepo(async (repo) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2056-fixture-nowatch-'));
  try {
    const url = astralFixturePath(dir);
    const { backend } = await selectBackend('astral', repo, { astralModule: url });
    assert.deepEqual(backend.constructorOpts, openOpts());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test("t-2056: select('auto', …) also forwards watchBinaryDir when it resolves to the astral backend", () => withRepo(async (repo) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2056-fixture-auto-watch-'));
  try {
    const url = astralFixturePath(dir);
    const { backend } = await selectBackend('auto', repo, { astralModule: url, watchBinaryDir: '/x/y/z' });
    assert.equal(backend.id, 'astral');
    assert.deepEqual(backend.constructorOpts, openOpts({ watchBinaryDir: '/x/y/z' }));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

// ── select(): t-2096 (ASTRAL's native core on by default) — coreBinaryDir is
// forwarded beside watchBinaryDir, and the select event names the core that runs ──

test("t-2096: select('astral', …) forwards coreBinaryDir (with watchBinaryDir, and alone) — nothing else", () => withRepo(async (repo) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2096-fixture-core-'));
  try {
    const url = astralFixturePath(dir);
    // t-2062 S9 (Oscar, landing rebase): on Linux every store is now opened with `lockLease: true`,
    // so the exhaustive comparison this test makes has one more key — on Linux only, because that
    // is where pid namespaces make the lease meaningful. The "nothing else" intent is KEPT, which is
    // the reason this is a deepEqual and not a subset check: anything unexpected still fails. S9's
    // own tests cover the lease itself; this one still says what t-2096 wrote it to say, which is
    // that select forwards the core dir and nothing arbitrary.
    const lease = process.platform === 'linux' ? { lockLease: true } : {};
    const both = await selectBackend('astral', repo, { astralModule: url, watchBinaryDir: '/w', coreBinaryDir: '/c' });
    assert.deepEqual(both.backend.constructorOpts, { watchBinaryDir: '/w', coreBinaryDir: '/c', ...lease });
    const alone = await selectBackend('auto', repo, { astralModule: url, coreBinaryDir: '/c' });
    assert.deepEqual(alone.backend.constructorOpts, { coreBinaryDir: '/c', ...lease });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test("t-2096: the select event names the core ASTRAL runs: native, or js WITH its reason; nothing when the backend does not say", () => withRepo(async (repo) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2096-fixture-corelog-'));
  try {
    const cases = [
      [{ kind: 'native', version: '0.1.0' }, { core: 'native' }],
      [{ kind: 'js', reason: "couldn't read the file" }, { core: 'js', coreReason: "couldn't read the file" }],
      [undefined, {}]
    ];
    for (const [i, [core, want]] of cases.entries()) {
      const sub = path.join(dir, String(i));
      fs.mkdirSync(sub);
      const url = astralFixturePath(sub, core ? { core } : {});
      const events = [];
      await selectBackend('astral', repo, { astralModule: url, log: (e) => events.push(e) });
      const ok = events.filter((e) => e.op === 'select' && e.ok);
      assert.equal(ok.length, 1);
      assert.deepEqual({ core: ok[0].core, coreReason: ok[0].coreReason }, { core: want.core, coreReason: want.coreReason }, JSON.stringify(core));
      if (!core) assert.equal('core' in ok[0], false, 'no stray key');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

// ── select(): Jim's first-pass suggestion — distinguish "genuinely not
// installed" from "loaded, but it's the empty vendor stub" in the reason text ──

test("t-2056: select('astral', …) against a module that loads fine but exports nothing matching AstralBackend reports a distinct reason, naming the stub/re-vendor fix", () => withRepo(async (repo) => {
  // A .cjs fixture, not astral-scm's REAL vendor/astral-scm-stub/index.js — that
  // file is ESM ("type":"module"), and this harness's ts.transpileModule compiles
  // `import()` down to `require()` (this file's own header comment), which cannot
  // require() an ESM file. The LOGIC under test — "loaded, but no AstralBackend/
  // default export" — is identical regardless of module format; only the shape of
  // THIS fixture needs to dodge the harness's own limitation, same as every other
  // fixture in this file already does by being .cjs rather than .mjs.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2056-fixture-empty-'));
  try {
    const file = path.join(dir, 'empty-fixture.cjs');
    fs.writeFileSync(file, 'module.exports = {};\n');
    await assert.rejects(
      selectBackend('astral', repo, { astralModule: file }),
      (e) => e instanceof ScmError && e.code === 'unavailable'
        && /loaded but exports no AstralBackend/.test(e.message)
        && /vendor stub/.test(e.message)
        && /vendor:astral/.test(e.message)
    );
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test("t-2056: select('astral', …) against a path with NOTHING there keeps the original, generic reason", () => withRepo(async (repo) => {
  await assert.rejects(
    selectBackend('astral', repo, { astralModule: path.join(os.tmpdir(), 't2056-truly-nothing-here.mjs') }),
    (e) => e instanceof ScmError && e.code === 'unavailable'
      && /package not found/.test(e.message)
      && !/vendor stub/.test(e.message)
  );
}));

test("t-2033 (Kelly's gate, K5): select('astral', …) with health() reporting ok:false must still be refused, even though version matches and compatible:true", () => withRepo(async (repo) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2033-fixture-k5-'));
  try {
    const modPath = astralFixturePath(dir, { ok: false });
    await assert.rejects(
      selectBackend('astral', repo, { astralModule: modPath }),
      (e) => e instanceof ScmError && e.code === 'incompatible' && /not ok/.test(e.message)
    );
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test("t-2033: select('astral', …) with a fixture that reports an INCOMPATIBLE repo throws incompatible, not a crash", () => withRepo(async (repo) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2033-fixture2-'));
  try {
    const url = astralFixturePath(dir, { compatible: false, reasons: ['sparse-checkout not supported'] });
    await assert.rejects(
      selectBackend('astral', repo, { astralModule: url }),
      (e) => e instanceof ScmError && e.code === 'incompatible' && /sparse-checkout/.test(e.message)
    );
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test("t-2033: select('astral', …) with a fixture reporting a MISMATCHED contract version throws contract-mismatch", () => withRepo(async (repo) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2033-fixture3-'));
  try {
    const url = astralFixturePath(dir, { contractVersion: SCM_CONTRACT_VERSION + 1 });
    await assert.rejects(
      selectBackend('astral', repo, { astralModule: url }),
      (e) => e instanceof ScmError && e.code === 'contract-mismatch'
    );
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test("t-2033: select('auto', …) with the SAME incompatible fixture falls back to git instead of throwing", () => withRepo(async (repo) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2033-fixture4-'));
  try {
    const url = astralFixturePath(dir, { compatible: false, reasons: ['no worktree support'] });
    const { backend, fallback } = await selectBackend('auto', repo, { astralModule: url });
    assert.equal(backend.id, 'git');
    assert.match(fallback, /no worktree support/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

// ── select(): N1 (angela's t-2033 review, closed in t-2036) — a THIRD-PARTY
// health() that throws instead of reporting must never crash select() itself. ──

test("t-2033/t-2036 N1: select('auto', …) with a fixture whose health() THROWS falls back to git instead of crashing", () => withRepo(async (repo) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2033-fixture5-'));
  try {
    const modPath = astralFixturePath(dir, { healthThrows: true });
    const { backend, fallback } = await selectBackend('auto', repo, { astralModule: modPath });
    assert.equal(backend.id, 'git');
    assert.match(fallback, /health\(\) threw/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test("t-2033/t-2036 N1: select('astral', …) with a fixture whose health() THROWS raises a ScmError, not the raw Error", () => withRepo(async (repo) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2033-fixture6-'));
  try {
    const modPath = astralFixturePath(dir, { healthThrows: true });
    await assert.rejects(
      selectBackend('astral', repo, { astralModule: modPath }),
      (e) => e instanceof ScmError && e.code === 'incompatible' && /health\(\) threw/.test(e.message)
    );
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

// ── config.ts / hive.ts wiring: the default backend, optional fields exist ────

// t-2062 S9 CHANGED THIS DELIBERATELY. It read "defaults to git (today's behaviour, unchanged)"
// from t-2033 until 0.4.677, when the human decided (2026-10-24, final): "677 ships with ASTRAL as
// the default, not Git. There is no Git-default 677." Git is not gone — `mode: 'git'` still
// selects it, and every git-backend test in this file still passes unchanged — but it is now the
// backend you ASK for rather than the one you get. A future edit back to 'git' has to argue with
// this test and with the comment in config.ts.
test('t-2062: HarnessConfig.sourceControl defaults to ASTRAL (0.4.677 onward)', () => {
  // config.ts pulls app.getPath('userData') from electron; outside Electron that
  // resolve gives a path string, so seed the cache with a temp userData dir — same
  // stub harness-home.test.cjs uses.
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 't2033-config-'));
  const electron = require.resolve('electron');
  const hadStub = Object.prototype.hasOwnProperty.call(require.cache, electron);
  const prevStub = require.cache[electron];
  require.cache[electron] = { id: electron, filename: electron, loaded: true, exports: { app: { getPath: () => userData } } };
  try {
    const { readConfig } = loadTs('src/main/config.ts');
    // No config.json under this fresh userData dir → DEFAULTS path.
    const cfg = readConfig();
    assert.deepEqual(cfg.sourceControl, { mode: 'astral' });
  } finally {
    if (hadStub) require.cache[electron] = prevStub; else delete require.cache[electron];
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test('t-2033: HiveTask carries an optional scm link, same shape as the contract (backend/mode/fallback/workspaceId/baseCommit)', () => {
  const task = {
    id: 't-x', title: 'x', status: 'doing', dependsOn: [], priority: 0, createdAt: new Date().toISOString(),
    scm: { backend: 'git', mode: 'auto', fallback: 'astral unavailable', workspaceId: '/tmp/x', baseCommit: 'a'.repeat(40) }
  };
  // Type-level contract only matters at compile time; this just pins the shape stays
  // assignable to a plain object literal so a future rename shows up as a diff here.
  assert.deepEqual(Object.keys(task.scm).sort(), ['backend', 'fallback', 'mode', 'workspaceId', 'baseCommit'].sort());
});
