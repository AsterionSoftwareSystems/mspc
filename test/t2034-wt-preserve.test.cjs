'use strict';

/**
 * t-2034 (Jim's t-2031 audit §2/§6): teardownPty's non-worker branch for a NORMAL
 * isolated agent did `git worktree remove --force` unconditionally — the same bug the
 * ephemeral-worker path already has a fix for (`finalizeWorkerWorktree`, which gates on
 * `worktreeHasUnintegratedWork` and PRESERVES a dirty/ahead-of-base worktree instead of
 * discarding it). `finalizeAgentWorktree` is the normal-agent counterpart, wired into
 * teardownPty's else-branch in place of the bare `removeWorktree` call.
 *
 * These tests run the REAL `worktreeHasUnintegratedWork`/`removeWorktree`/`addWorktree`
 * from git.ts against real throwaway git repos — no app, no window — and the REAL
 * `finalizeAgentWorktree` body lifted straight from index.ts's AST (so a future edit to
 * the function is exercised here, not a hand-copied restatement of it). Only `informGod`
 * is a spy, since it would otherwise reach the hive's outbox.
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

const { addWorktree, removeWorktree, worktreeHasUnintegratedWork } = loadTs('src/main/git.ts');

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

/** Lift the real `finalizeAgentWorktree` out of index.ts and run it in a vm context
 *  wired to the REAL git.ts functions (or test doubles passed in `overrides`) plus a
 *  spy `informGod`. Returns the callable async function. */
function loadFinalizeAgentWorktree(overrides = {}) {
  const calls = [];
  const context = createIndexContext({
    worktreeHasUnintegratedWork,
    removeWorktree,
    informGod: (...args) => calls.push(args),
    console,
    ...overrides,
    __ref: {}
  });
  vm.runInContext(transpile(fnText('finalizeAgentWorktree')) + '\n__ref.fn = finalizeAgentWorktree;', context);
  assert.equal(typeof context.__ref.fn, 'function', 'finalizeAgentWorktree must still be an async function declaration');
  return { fn: context.__ref.fn, calls };
}

/** Same lift as above, for `finalizeWorkerWorktree` (Jim's re-gate, MK2: the worker
 *  path had the identical --force window and fix, but no behavioral test of its
 *  own — only `finalizeAgentWorktree` had one). `preservedWorktrees` is a REAL Map
 *  so the test can see whether the worker actually got registered for GC;
 *  `workerScratchDir` is stubbed since it reaches the hive singleton in production. */
function loadFinalizeWorkerWorktree(overrides = {}) {
  const calls = [];
  const preservedWorktrees = new Map();
  const context = createIndexContext({
    worktreeHasUnintegratedWork,
    removeWorktree,
    informGod: (...args) => calls.push(args),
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

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

/** A real repo + a real isolated worktree on it, via the real addWorktree. */
async function makeRepoWithWorktree() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 't2034-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  const wtRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't2034-wt-'));
  const wtPath = path.join(wtRoot, 'agent-x');
  const added = await addWorktree(repo, wtPath, 'main');
  assert.ok(added.ok, `addWorktree must succeed: ${added.error}`);
  return { repo, wtRoot, wtPath };
}

function cleanup(repo, wtRoot, wtPath) {
  // Best-effort: the worktree may already be gone (that's the point of half these tests).
  try { git(repo, 'worktree', 'remove', '--force', wtPath); } catch { /* already removed */ }
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(wtRoot, { recursive: true, force: true });
}

test('t-2034: a DIRTY (untracked file) agent worktree survives teardown — not force-removed', async () => {
  const { repo, wtRoot, wtPath } = await makeRepoWithWorktree();
  try {
    fs.writeFileSync(path.join(wtPath, 'in-progress.txt'), 'uncommitted work');
    const { fn, calls } = loadFinalizeAgentWorktree();
    await fn('agent-x', wtPath, repo, 'main');
    assert.ok(fs.existsSync(wtPath), 'the worktree directory must still exist — uncommitted work was not discarded');
    assert.equal(calls.length, 1, 'god must be informed exactly once that the worktree was preserved');
    const [subject, body] = calls[0];
    assert.match(subject, /agent-x/);
    assert.match(body, /agent-x/);
    assert.match(body, new RegExp(wtPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  } finally { cleanup(repo, wtRoot, wtPath); }
});

test('t-2034: a worktree with COMMITS AHEAD OF BASE survives teardown even with a clean tree', async () => {
  const { repo, wtRoot, wtPath } = await makeRepoWithWorktree();
  try {
    fs.writeFileSync(path.join(wtPath, 'feature.txt'), 'done');
    git(wtPath, 'add', 'feature.txt');
    git(wtPath, 'commit', '-q', '-m', 'unintegrated feature commit');
    const { fn, calls } = loadFinalizeAgentWorktree();
    await fn('agent-x', wtPath, repo, 'main');
    assert.ok(fs.existsSync(wtPath), 'a clean tree with un-integrated commits must still be preserved');
    assert.equal(calls.length, 1, 'god must be informed once');
  } finally { cleanup(repo, wtRoot, wtPath); }
});

test('t-2034: a CLEAN, fully-integrated agent worktree IS removed on teardown (no regression)', async () => {
  const { repo, wtRoot, wtPath } = await makeRepoWithWorktree();
  try {
    const { fn, calls } = loadFinalizeAgentWorktree();
    await fn('agent-x', wtPath, repo, 'main');
    assert.equal(fs.existsSync(wtPath), false, 'a clean, non-ahead worktree must still be removed — this is not a no-op gate');
    assert.equal(calls.length, 0, 'god is not informed when nothing was preserved');
  } finally { cleanup(repo, wtRoot, wtPath); }
});

test('t-2034 F1 (Jim\'s gate): a race-window write AFTER a false "clean" gate still survives — removeWorktree must not use --force', async () => {
  const { repo, wtRoot, wtPath } = await makeRepoWithWorktree();
  try {
    // Simulates exactly the window Jim measured: teardownPty's gate runs, reports
    // clean (the real worktree WAS clean a moment ago) — but something (the agent,
    // or a child it spawned) writes into the worktree between the gate check and
    // the remove call, because kill() is not synchronous with the process actually
    // stopping. The fake gate below reports "clean" no matter what; only a REAL,
    // un-forced `git worktree remove` protects this agent's work now.
    fs.writeFileSync(path.join(wtPath, 'written-after-gate.txt'), 'raced in after the gate said clean');
    const fakeGate = async () => ({ keep: false, detail: 'fake: reported clean', branch: 'agent/agent-x' });
    const { fn, calls } = loadFinalizeAgentWorktree({ worktreeHasUnintegratedWork: fakeGate });
    await fn('agent-x', wtPath, repo, 'main');
    assert.ok(fs.existsSync(wtPath), 'git itself must refuse the remove and the worktree must survive — a false "clean" gate must not be the only line of defense');
    assert.equal(calls.length, 1, 'god must still be informed, exactly as the keep=true path informs');
  } finally { cleanup(repo, wtRoot, wtPath); }
});

test('t-2034: when worktreeHasUnintegratedWork itself fails (fail-safe), the worktree is preserved', async () => {
  const { repo, wtRoot, wtPath } = await makeRepoWithWorktree();
  try {
    // git.ts's own gate already fails safe (ahead unknown → keep) when a query can't
    // run; a bogus base branch makes rev-list fail, exercising that path end to end.
    const { fn, calls } = loadFinalizeAgentWorktree();
    await fn('agent-x', wtPath, repo, 'this-branch-does-not-exist');
    assert.ok(fs.existsSync(wtPath), 'an unresolvable base branch must fail safe to PRESERVE, never to remove');
    assert.equal(calls.length, 1);
  } finally { cleanup(repo, wtRoot, wtPath); }
});

test('t-2034 F1: if removeWorktree itself refuses on a SAFE-looking path, it does not throw — and now DOES inform god (same as keep)', async () => {
  const { repo, wtRoot, wtPath } = await makeRepoWithWorktree();
  try {
    const { fn, calls } = loadFinalizeAgentWorktree({
      removeWorktree: async () => ({ ok: false, error: 'boom' })
    });
    await assert.doesNotReject(fn('agent-x', wtPath, repo, 'main'));
    // Jim's F1: a removeWorktree refusal on the gate's "safe" path is exactly the
    // race-window case the gate cannot see — it must be treated as "unintegrated
    // work found", not silently swallowed. Before the fix this asserted calls.length
    // === 0 (log-and-move-on); that was the bug.
    assert.equal(calls.length, 1, 'a removeWorktree refusal must preserve + inform god, same as the gate itself saying keep');
    const [subject, body] = calls[0];
    assert.match(subject, /agent-x/);
    assert.match(body, /boom/);
  } finally { cleanup(repo, wtRoot, wtPath); }
});

function makeWorker(over = {}) {
  return { workerId: 'worker-x', reqId: 'req-x', baseBranch: 'main', spawnedAt: Date.now(), ...over };
}

// ── Jim's re-gate, MK2: the worker path has the identical fix, but had no
// behavioral test of its own (only finalizeAgentWorktree did) — closing that gap. ──

test('t-2034 F1 (worker path, Jim\'s MK2): a race-window write AFTER a false "clean" gate still survives for a WORKER too', async () => {
  const { repo, wtRoot, wtPath } = await makeRepoWithWorktree();
  try {
    fs.writeFileSync(path.join(wtPath, 'written-after-gate.txt'), 'raced in after the gate said clean');
    const fakeGate = async () => ({ keep: false, detail: 'fake: reported clean', branch: 'agent/agent-x' });
    const { fn, calls, preservedWorktrees } = loadFinalizeWorkerWorktree({ worktreeHasUnintegratedWork: fakeGate });
    await fn(wtPath, repo, makeWorker());
    assert.ok(fs.existsSync(wtPath), 'git itself must refuse the remove and the worker worktree must survive');
    assert.equal(calls.length, 1, 'god must be informed, exactly as the keep=true path informs');
    assert.ok(preservedWorktrees.has(wtPath), 'a refused remove must register for the GC sweep, same as a real keep=true');
  } finally { cleanup(repo, wtRoot, wtPath); }
});

test('t-2034 F1 (worker path): if removeWorktree itself refuses on a SAFE-looking path, it preserves + registers for GC, same as keep', async () => {
  const { repo, wtRoot, wtPath } = await makeRepoWithWorktree();
  try {
    const { fn, calls, preservedWorktrees } = loadFinalizeWorkerWorktree({
      removeWorktree: async () => ({ ok: false, error: 'boom' })
    });
    await assert.doesNotReject(fn(wtPath, repo, makeWorker()));
    assert.equal(calls.length, 1, 'a removeWorktree refusal must preserve + inform god for a worker too');
    assert.ok(preservedWorktrees.has(wtPath));
  } finally { cleanup(repo, wtRoot, wtPath); }
});

test('t-2034: a worker worktree that IS cleanly removed still gets registered for the DEFERRED scratch-dir GC sweep (no regression)', async () => {
  const { repo, wtRoot, wtPath } = await makeRepoWithWorktree();
  try {
    const { fn, calls, preservedWorktrees } = loadFinalizeWorkerWorktree();
    await fn(wtPath, repo, makeWorker());
    assert.equal(fs.existsSync(wtPath), false, 'a clean, non-ahead worktree must still be removed');
    assert.equal(calls.length, 0, 'a clean removal does not inform god');
    assert.ok(preservedWorktrees.has(wtPath), 'still registered — for the DEFERRED scratch-dir reclaim, not because anything was preserved');
  } finally { cleanup(repo, wtRoot, wtPath); }
});

// ── Wiring pins: the regression this card fixes is specifically that teardownPty's
// normal-agent branch called `removeWorktree` DIRECTLY and unconditionally. ─────────────
test('t-2034: teardownPty routes the worker path through finalizeWorkerWorktree and the normal-agent path through finalizeAgentWorktree — not a bare removeWorktree', () => {
  const teardown = fnText('teardownPty');
  assert.match(teardown, /void finalizeWorkerWorktree\(wtPath, origCwd, worker\)/, 'the worker branch must still gate through finalizeWorkerWorktree');
  assert.match(teardown, /void finalizeAgentWorktree\(id, wtPath, origCwd, baseBranch\)/, 'the normal-agent branch must gate through finalizeAgentWorktree, not call removeWorktree directly');
  assert.doesNotMatch(
    teardown.replace(/void finalizeAgentWorktree\(id, wtPath, origCwd, baseBranch\);/, ''),
    /removeWorktree\(/,
    'teardownPty itself must not call removeWorktree directly anymore — that bypassed the gate'
  );
});

test('t-2034: the worktree base branch is tracked at spawn and cleared at teardown, alongside worktreePaths/worktreeOrigins', () => {
  assert.match(SOURCE, /const worktreeBaseBranches = new Map<string, string>\(\);/);
  assert.match(SOURCE, /worktreeBaseBranches\.set\(opts\.id, baseBranch\);/, 'must be recorded at the same spawn site that records worktreePaths/worktreeOrigins');
  const teardown = fnText('teardownPty');
  assert.match(teardown, /const baseBranch = worktreeBaseBranches\.get\(id\) \?\? 'main';/);
  assert.match(teardown, /worktreeBaseBranches\.delete\(id\);/, 'must be cleared at teardown so a later id reuse never reads a stale branch');
});

test('t-2034: finalizeAgentWorktree never registers a normal agent worktree with the worker GC sweep (that would eventually delete its durable hive scratch dir)', () => {
  const fn = fnText('finalizeAgentWorktree');
  assert.doesNotMatch(fn, /preservedWorktrees\.set/, 'a normal agent is not ephemeral — its memory/inbox must never be handed to removeWorkerScratch via the worker GC path');
  assert.doesNotMatch(fn, /removeWorkerScratch/);
});
