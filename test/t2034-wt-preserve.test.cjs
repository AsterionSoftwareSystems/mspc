'use strict';

/**
 * t-2034 (Jim's t-2031 audit §2/§6): teardownPty's non-worker branch for a NORMAL
 * isolated agent did `git worktree remove --force` unconditionally — the same bug the
 * ephemeral-worker path already has a fix for (`finalizeWorkerWorktree`). Both got a
 * gate (preserve dirty/ahead-of-base work instead of discarding it) and later (Jim's
 * F1 re-gate) a fix for the race window between the gate and the actual removal.
 *
 * t-2036 moved the gate+removal logic ITSELF into the generic `SourceControlBackend`
 * contract (`gitBackend.releaseWorkspace`, tested exhaustively in
 * test/t2033-scm-adapter.test.cjs, including the exact race-window scenario via a
 * REAL locked worktree). `finalizeAgentWorktree`/`finalizeWorkerWorktree` in index.ts
 * are now thin wrappers: call `backend.releaseWorkspace(workspace, ctx)`, and if the
 * result says `preserved`, do the hive-specific bookkeeping (informGod, GC-sweep
 * registration) on top. These tests focus on THAT wrapping — lifted straight from
 * index.ts's AST (t-799b's pattern) — plus one real end-to-end sanity check against
 * a real git backend and a real throwaway repo, to prove the two pieces still fit
 * together after being split.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');
// t-778: this file slices index.ts and runs the slice in a vm, so it must seed the
// derived `team*` module handles through the shared helper (createIndexContext) rather
// than hand-building its own vm.createContext — this slice reaches none of them, but the
// guard is about the FILE, not the call, and its own values below still win over the seed.
const { createIndexContext } = require('./indexTeamModuleVars.cjs');

const ROOT = path.join(__dirname, '..');
const INDEX = path.join(ROOT, 'src/main/index.ts');
const SOURCE = fs.readFileSync(INDEX, 'utf8');

const { createGitBackend } = loadTs('src/main/scm/gitBackend.ts');

/** The named function declaration, straight from the real AST (t-799b's pattern). */
function fnText(name, source = SOURCE) {
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  let found = null;
  const visit = (n) => {
    if (ts.isFunctionDeclaration(n) && n.name && n.name.text === name) found = n;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  assert.ok(found, `${name} not found by AST in index.ts — moved or renamed?`);
  return found.getText(sf);
}

const transpile = (src) => ts.transpileModule(src, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None }
}).outputText;

/** A minimal SourceControlBackend double: every method is overridable, defaults
 *  throw so a test that forgets to stub a call it actually reaches fails loudly. */
function fakeBackend(id, overrides = {}) {
  const unexpected = (name) => async () => { throw new Error(`fakeBackend.${name} unexpectedly called`); };
  return {
    id,
    health: overrides.health ?? unexpected('health'),
    allocateWorkspace: overrides.allocateWorkspace ?? unexpected('allocateWorkspace'),
    releaseWorkspace: overrides.releaseWorkspace ?? unexpected('releaseWorkspace'),
    status: overrides.status ?? unexpected('status')
  };
}

const workspace = (over = {}) => ({
  workspaceId: '/fake/wt/agent-x', backend: 'git', path: '/fake/wt/agent-x', repoPath: '/fake/repo',
  baseCommit: 'a'.repeat(40), branch: 'agent/agent-x', isolated: true, ...over
});

/** Lift the real `finalizeAgentWorktree` out of index.ts and run it in a vm context
 *  with a spy `informGod` and a real-ish `randomUUID` (a free variable `finalizeAgentWorktree`
 *  reads from index.ts's own top-level import). Returns the callable async function. */
function loadFinalizeAgentWorktree(overrides = {}) {
  const calls = [];
  const context = createIndexContext({
    informGod: (...args) => calls.push(args),
    randomUUID: () => 'op-test',
    console,
    ...overrides,
    __ref: {}
  });
  vm.runInContext(transpile(fnText('finalizeAgentWorktree')) + '\n__ref.fn = finalizeAgentWorktree;', context);
  assert.equal(typeof context.__ref.fn, 'function', 'finalizeAgentWorktree must still be an async function declaration');
  return { fn: context.__ref.fn, calls };
}

/** Same lift as above, for `finalizeWorkerWorktree`. `preservedWorktrees` is a REAL
 *  Map so the test can see whether the worker actually got registered for GC;
 *  `workerScratchDir` is stubbed since it reaches the hive singleton in production. */
function loadFinalizeWorkerWorktree(overrides = {}) {
  const calls = [];
  const preservedWorktrees = new Map();
  const context = createIndexContext({
    informGod: (...args) => calls.push(args),
    randomUUID: () => 'op-test',
    workerScratchDir: (id) => `/fake/scratch/${id}`,
    preservedWorktrees,
    console,
    ...overrides,
    __ref: {}
  });
  vm.runInContext(transpile(fnText('finalizeWorkerWorktree')) + '\n__ref.fn = finalizeWorkerWorktree;', context);
  assert.equal(typeof context.__ref.fn, 'function', 'finalizeWorkerWorktree must still be an async function declaration');
  return { fn: context.__ref.fn, calls, preservedWorktrees };
}

function makeWorker(over = {}) {
  return { workerId: 'worker-x', reqId: 'req-x', baseBranch: 'main', spawnedAt: Date.now(), ...over };
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

// ── finalizeAgentWorktree: the wrapping, against a FAKE backend ─────────────────

test('t-2034: a releaseWorkspace result of preserved:true informs god and names the backend/path/branch/detail', async () => {
  const backend = fakeBackend('git', {
    releaseWorkspace: async () => ({ removed: false, preserved: true, detail: 'dirty=true, commitsAheadOf(...)=0' })
  });
  const ws = workspace();
  const { fn, calls } = loadFinalizeAgentWorktree();
  await fn('agent-x', backend, ws);
  assert.equal(calls.length, 1, 'god must be informed exactly once');
  const [subject, body] = calls[0];
  assert.match(subject, /agent-x/);
  assert.match(body, /agent-x/);
  assert.match(body, /\(git\)/, 'must name which backend holds the workspace');
  assert.match(body, new RegExp(ws.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(body, /agent\/agent-x/, 'must include the branch');
  assert.match(body, /dirty=true/, 'must include the backend\'s own detail string');
  assert.match(body, /worktree remove/, 'a git-backed preserved workspace gets the manual git remove hint');
});

test('t-2034: a releaseWorkspace result of preserved:false/removed:true does NOT inform god (no regression)', async () => {
  const backend = fakeBackend('git', {
    releaseWorkspace: async () => ({ removed: true, preserved: false, detail: 'clean' })
  });
  const { fn, calls } = loadFinalizeAgentWorktree();
  await fn('agent-x', backend, workspace());
  assert.equal(calls.length, 0, 'a clean removal is silent — this is not a chatty gate');
});

test('t-2034: an ASTRAL-backed preserved workspace does NOT get the git-specific remove hint', async () => {
  const backend = fakeBackend('astral', {
    releaseWorkspace: async () => ({ removed: false, preserved: true, detail: 'unverified checkpoint pending' })
  });
  const { fn, calls } = loadFinalizeAgentWorktree();
  await fn('agent-x', backend, workspace({ backend: 'astral' }));
  assert.equal(calls.length, 1);
  const [, body] = calls[0];
  assert.match(body, /\(astral\)/);
  assert.doesNotMatch(body, /worktree remove/, 'the manual-reclaim hint is git-specific and must not appear for another backend');
});

test('t-2034: finalizeAgentWorktree never throws if releaseWorkspace itself throws — the workspace is left exactly as-is', async () => {
  const backend = fakeBackend('git', { releaseWorkspace: async () => { throw new Error('backend exploded'); } });
  const { fn, calls } = loadFinalizeAgentWorktree();
  await assert.doesNotReject(fn('agent-x', backend, workspace()));
  assert.equal(calls.length, 0, 'a thrown release is a log-and-move-on at this layer — the backend owns its own fail-safe semantics');
});

test('t-2034: finalizeAgentWorktree calls releaseWorkspace with an OpContext carrying the agentId', async () => {
  let seen = null;
  const backend = fakeBackend('git', {
    releaseWorkspace: async (ws, ctx) => { seen = ctx; return { removed: true, preserved: false, detail: '' }; }
  });
  const { fn } = loadFinalizeAgentWorktree();
  await fn('agent-x', backend, workspace());
  assert.equal(seen.agentId, 'agent-x');
  assert.equal(seen.actor, 'system');
  assert.equal(typeof seen.opId, 'string');
  assert.ok(seen.opId.length > 0);
});

// ── finalizeAgentWorktree: ONE real end-to-end sanity check, real git backend ───

test('t-2034 (end-to-end): a DIRTY real workspace survives teardown through the real git backend — not force-removed', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 't2034-repo-'));
  const wtRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't2034-wt-'));
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    const backend = createGitBackend({ worktreesRoot: wtRoot });
    const ws = await backend.allocateWorkspace(
      { repoPath: repo, isolate: true, slug: 'agent-x' },
      { opId: 'op-1', agentId: 'agent-x', actor: 'system' }
    );
    fs.writeFileSync(path.join(ws.path, 'in-progress.txt'), 'uncommitted work');
    const { fn, calls } = loadFinalizeAgentWorktree();
    await fn('agent-x', backend, ws);
    assert.ok(fs.existsSync(ws.path), 'the worktree directory must still exist — uncommitted work was not discarded');
    assert.equal(calls.length, 1, 'god must be informed exactly once that the workspace was preserved');
  } finally {
    try { git(repo, 'worktree', 'remove', '--force', path.join(wtRoot, 'agent-x')); } catch { /* already gone or never created */ }
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(wtRoot, { recursive: true, force: true });
  }
});

// ── finalizeWorkerWorktree: the wrapping, against a FAKE backend ────────────────

test('t-2034 (worker): preserved:true registers for the GC sweep AND informs god, with the git-specific reclaim line', async () => {
  const backend = fakeBackend('git', {
    releaseWorkspace: async () => ({ removed: false, preserved: true, detail: 'dirty' })
  });
  const { fn, calls, preservedWorktrees } = loadFinalizeWorkerWorktree();
  await fn(backend, workspace(), makeWorker());
  assert.equal(calls.length, 1);
  assert.ok(preservedWorktrees.has(workspace().path), 'must register for the GC sweep, same as a real keep=true');
  const [, body] = calls[0];
  assert.match(body, /lands in main/, 'the worker message still points at the base branch it will land in once merged');
  assert.match(body, /worktree remove/);
});

test('t-2034 (worker): a clean removal (preserved:false/removed:true) still registers for the DEFERRED scratch-dir GC sweep (no regression)', async () => {
  const backend = fakeBackend('git', {
    releaseWorkspace: async () => ({ removed: true, preserved: false, detail: 'clean' })
  });
  const { fn, calls, preservedWorktrees } = loadFinalizeWorkerWorktree();
  await fn(backend, workspace(), makeWorker());
  assert.equal(calls.length, 0, 'a clean removal does not inform god');
  assert.ok(preservedWorktrees.has(workspace().path), 'still registered — for the DEFERRED scratch-dir reclaim (the MemPalace-miner race), not because anything was preserved');
});

test('t-2034 (worker): an ASTRAL-backed preserved workspace does NOT get the git-specific reclaim line either', async () => {
  const backend = fakeBackend('astral', {
    releaseWorkspace: async () => ({ removed: false, preserved: true, detail: 'checkpoint pending' })
  });
  const { fn, calls } = loadFinalizeWorkerWorktree();
  await fn(backend, workspace({ backend: 'astral' }), makeWorker());
  assert.equal(calls.length, 1);
  const [, body] = calls[0];
  assert.doesNotMatch(body, /worktree remove/);
});

// ── finalizeWorkerWorktree: ONE real end-to-end sanity check, real git backend ──

test('t-2034 (worker, end-to-end): a DIRTY real workspace survives teardown through the real git backend', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 't2034-wrepo-'));
  const wtRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't2034-wwt-'));
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    const backend = createGitBackend({ worktreesRoot: wtRoot });
    const ws = await backend.allocateWorkspace(
      { repoPath: repo, isolate: true, slug: 'worker-x' },
      { opId: 'op-1', agentId: 'worker-x', actor: 'system' }
    );
    fs.writeFileSync(path.join(ws.path, 'wip.txt'), 'uncommitted');
    const { fn, calls, preservedWorktrees } = loadFinalizeWorkerWorktree();
    await fn(backend, ws, makeWorker());
    assert.ok(fs.existsSync(ws.path));
    assert.equal(calls.length, 1);
    assert.ok(preservedWorktrees.has(ws.path));
  } finally {
    try { git(repo, 'worktree', 'remove', '--force', path.join(wtRoot, 'worker-x')); } catch { /* already gone */ }
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(wtRoot, { recursive: true, force: true });
  }
});

// ── Wiring pins: the regression this card fixes is specifically that teardownPty's
// normal-agent branch called `removeWorktree` DIRECTLY and unconditionally; t-2036
// moved both paths onto `backend.releaseWorkspace`. ─────────────────────────────

test('t-2034/t-2036: teardownPty routes BOTH paths through the backend each workspace was allocated with — never git.ts directly', () => {
  const teardown = fnText('teardownPty');
  assert.match(teardown, /void finalizeWorkerWorktree\(scmEntry\.backend, scmEntry\.workspace, worker\)/, 'the worker branch must still gate through finalizeWorkerWorktree, now backend-generic');
  assert.match(teardown, /void finalizeAgentWorktree\(id, scmEntry\.backend, scmEntry\.workspace\)/, 'the normal-agent branch must gate through finalizeAgentWorktree, now backend-generic');
  assert.doesNotMatch(teardown, /removeWorktree\(/, 'teardownPty itself must never call removeWorktree directly — that bypassed the gate');
});

test('t-2034/t-2036: the isolated workspace is tracked (scmWorkspaces) and cleared at teardown, alongside worktreePaths', () => {
  assert.match(SOURCE, /const scmWorkspaces = new Map<string, \{ backend: SourceControlBackend; workspace: Workspace; mode: BackendMode; fallback\?: string \}>\(\);/);
  assert.match(SOURCE, /scmWorkspaces\.set\(opts\.id, \{ backend, workspace: ws, mode, fallback \}\);/, 'must be recorded at the same spawn site that records worktreePaths');
  const teardown = fnText('teardownPty');
  assert.match(teardown, /const scmEntry = scmWorkspaces\.get\(id\);/);
  assert.match(teardown, /scmWorkspaces\.delete\(id\);/, 'must be cleared at teardown so a later id reuse never reads a stale workspace');
});

test('t-2034: finalizeAgentWorktree never registers a normal agent workspace with the worker GC sweep (that would eventually delete its durable hive scratch dir)', () => {
  const fn = fnText('finalizeAgentWorktree');
  assert.doesNotMatch(fn, /preservedWorktrees\.set/, 'a normal agent is not ephemeral — its memory/inbox must never be handed to removeWorkerScratch via the worker GC path');
  assert.doesNotMatch(fn, /removeWorkerScratch/);
});

// ── scmSelectOptions (Kelly's N5): the git backend's OWN log events must reach
// hive.appendLog too (not just select()'s own 'select' event), enriched with the
// mode it was resolved under and the fallback reason once one is known. ─────────

function loadScmSelectOptions() {
  const calls = [];
  const context = createIndexContext({
    hive: { appendLog: (e) => calls.push(e) },
    readConfig: () => ({}),
    app: { getPath: () => '/fake/userData' },
    expandTilde: (p) => p,
    join: (...parts) => parts.join('/'),
    console,
    __ref: {}
  });
  vm.runInContext(transpile(fnText('scmSelectOptions')) + '\n__ref.fn = scmSelectOptions;', context);
  assert.equal(typeof context.__ref.fn, 'function', 'scmSelectOptions must still be a function declaration');
  return { fn: context.__ref.fn, calls };
}

test("t-2034/t-2036 N5: the git backend's own log events reach hive.appendLog (not just select()'s), tagged with mode", () => {
  const { fn, calls } = loadScmSelectOptions();
  const { opts } = fn('auto');
  opts.git.log({ kind: 'scm', op: 'allocate' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].mode, 'auto');
  assert.equal(calls[0].op, 'allocate');
  assert.equal('fallback' in calls[0], false, 'no fallback has been set yet — must not appear as undefined/null noise');
});

test("t-2034/t-2036 N5: once setFallback() runs (right after selectBackend() resolves), LATER backend log events are enriched with it too", () => {
  const { fn, calls } = loadScmSelectOptions();
  const { opts, setFallback } = fn('auto');
  setFallback('astral unavailable: package not found');
  opts.git.log({ kind: 'scm', op: 'release' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].mode, 'auto');
  assert.equal(calls[0].fallback, 'astral unavailable: package not found');
});

test("t-2034/t-2036 N5: select()'s own event, which already carries mode/fallback directly, is never overwritten by the enrichment merge", () => {
  const { fn, calls } = loadScmSelectOptions();
  const { opts, setFallback } = fn('auto');
  setFallback('astral unavailable: package not found');
  // select() logs ITS OWN event with explicit mode/fallback fields already set —
  // the merge order in scmSelectOptions must let those win over the injected ones.
  opts.log({ kind: 'scm', op: 'select', backend: 'git', mode: 'auto', fallback: 'a DIFFERENT, more specific reason' });
  assert.equal(calls[0].fallback, 'a DIFFERENT, more specific reason');
});
