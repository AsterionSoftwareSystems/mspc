'use strict';

/**
 * t-813: the hive's routing commit (HiveManager.commitSync / HiveCommitter.run, both driven by
 * hive.ts's commit()) used to `git add -A` the WHOLE hive working tree on every message/task/register
 * event. On 2026-09-23 that swept an agent's in-progress edits to bin/update-mspc.sh into 5
 * unattributed "hive: routed N message(s)" commits before the agent could commit them on their own
 * branch (t-812's own report) — the router has no gate, no review, and no way to say "this commit is
 * my feature", because its content ends up mixed with unrelated state files in the same commit.
 *
 * Fix: `add -A` now excludes bin/, release/, doctrine/ (all three: executable code or hand-authored
 * reference material) via git pathspec magic, shared between the sync path (hive.ts) and the async
 * path (hiveCommitter.ts) as one constant (HIVE_COMMIT_EXCLUDED_PATHS) so the two can never drift
 * apart. A local change under one of those three is left staged-not; its presence is reported ONCE
 * (not once per commit cycle) via a {kind:'commit-excluded', paths:[...]} log line, deduped against
 * the last-reported set so a long-lived dirty bin/ does not spam log.jsonl.
 *
 * R1 of this fix also excluded PROTOCOL.md/COMMANDS.md (the app rewrites both on every hive open).
 * Jim's gate note (measured on the real floor: both are already tracked, and the regeneration is
 * byte-identical day to day) led god to REVERT that part: excluding them would only matter the day
 * their content actually changes, and auto-committing that real change is correct, not something to
 * silence. So the excluded/reported set is exactly `bin/`, `release/`, `doctrine/` — nothing else —
 * and PROTOCOL.md/COMMANDS.md behave exactly as before this card: staged and committed like any other
 * state file.
 *
 * Real HiveManager, real git, in a temp home (the t-731 S0 pattern) covers the SYNC path
 * (commitSync, makeHive() below). Jim's t-813 gate (R1) caught that this alone is not enough: since
 * 0.4.652, index.ts opts the packaged app into 'async' commitMode (HiveCommitter.run is the one that
 * actually runs in production), and the ONLY coverage that path had was t731-s1-committer.test.cjs's
 * fake-clock harness, which pins the CALL SEQUENCE (now includes 'status') but never the pathspec or
 * what is actually left untracked — reverting run()'s own `add -A` line left every existing test
 * green. The "─── async path" section below closes that with a REAL HiveCommitter (the t-731 S1
 * integration pattern: real git, no HiveManager needed since HiveCommitter has no Electron
 * dependency) and its own removal-red control on run()'s line specifically. The pure path-list/parsing
 * helpers are also unit-tested directly, with no git at all.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const HIVE_TS = path.join(ROOT, 'src/main/hive.ts');
const HIVE = loadTs('src/main/hive.ts');
const HC = loadTs('src/main/hiveCommitter.ts');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 't813-'));

/** A manager over a temp home; CTH_TEST_CONFIG_DIR keeps hive scaffolding away from Electron's app
 *  object. `M` is the hive module to build it from: the real one, or a mutant (see loadMutant). No
 *  async committer is wired up here, so mgr.commit() always takes the SYNC path (commitSync) — the
 *  same pattern t731-s0-commit-timing.test.cjs uses. */
function makeHive(M = HIVE) {
  const home = tmpDir();
  process.env.CTH_TEST_CONFIG_DIR = tmpDir();
  const mgr = new M.HiveManager(() => home);
  return { mgr, root: path.join(home, 'hive') };
}

function resolveFile(dir, request) {
  const base = path.resolve(dir, request);
  for (const c of [base, `${base}.ts`, path.join(base, 'index.ts')]) if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  throw new Error(`cannot resolve ${request} from ${dir}`);
}

/** hive.ts with `edits` applied to its SOURCE text — same removal-red mechanism as t731-s0's own
 *  loadMutant: every anchor must match EXACTLY once, or it throws naming the anchor. */
function loadMutant(edits) {
  let src = fs.readFileSync(HIVE_TS, 'utf8');
  for (const [from, to] of edits) {
    const n = src.split(from).length - 1;
    assert.equal(n, 1, `mutation anchor must match exactly once (matched ${n}): ${from.slice(0, 70)}`);
    src = src.replace(from, () => to);
  }
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, strict: true, esModuleInterop: true },
    fileName: HIVE_TS
  });
  const mod = { exports: {} };
  const req = (r) => {
    if (r.startsWith('.')) return loadTs(path.relative(ROOT, resolveFile(path.dirname(HIVE_TS), r)));
    if (r.startsWith('@shared/')) return loadTs(path.relative(ROOT, resolveFile(path.join(ROOT, 'src/shared'), r.slice('@shared/'.length))));
    return require(r);
  };
  new Function('module', 'exports', 'require', '__filename', '__dirname', out.outputText)(mod, mod.exports, req, HIVE_TS, path.dirname(HIVE_TS));
  return mod.exports;
}

const card = (id) => ({ id, title: 'a card', status: 'todo', detail: '', createdAt: new Date().toISOString() });
const events = (root, kind) =>
  fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8').split('\n').filter(Boolean)
    .map((l) => JSON.parse(l)).filter((e) => e.kind === kind);
const tracked = (root, p) => spawnSync('git', ['ls-files', '--', p], { cwd: root, encoding: 'utf8' }).stdout.trim();
const write = (root, rel, contents = 'x') => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), contents); };

// ─── pure helpers: no git, no HiveManager ──────────────────────────────────────────────────────────

test('t-813: HIVE_COMMIT_EXCLUDED_PATHS names exactly bin/, release/, doctrine/ — no more, no less', () => {
  assert.deepEqual([...HC.HIVE_COMMIT_EXCLUDED_PATHS].sort(), ['bin', 'doctrine', 'release']);
});

test('t-813: addAllPathspec() stages everything except those three paths, via git pathspec exclude magic', () => {
  assert.deepEqual(HC.addAllPathspec(), ['.', ':(exclude)bin', ':(exclude)release', ':(exclude)doctrine']);
});

test('t-813: excludedDirtyTopLevel parses porcelain status into the distinct DIRTY top-level names, sorted — the same list as staging, no narrower subset', () => {
  assert.deepEqual(HC.excludedDirtyTopLevel(' M bin/update-mspc.sh\n?? release/new.sh\n M doctrine/locks.md\n M tasks.json\n'), ['bin', 'doctrine', 'release']);
  assert.deepEqual(HC.excludedDirtyTopLevel(''), []);
  assert.deepEqual(HC.excludedDirtyTopLevel(' M board.md\n?? research/report.md\n M PROTOCOL.md\n'), [],
    'a change outside the excluded list names nothing — PROTOCOL.md/COMMANDS.md are ordinary state now, not excluded at all');
});

// ─── the real fix: sync path (commitSync), real git, real HiveManager ──────────────────────────────

test('t-813: a routing commit stages ordinary hive state but leaves bin/, release/, doctrine/ untouched', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-1')]); // seeds the hive (hive: init) with a real commit already
  write(root, 'bin/my-own-script.sh', '#!/usr/bin/env bash\necho hi\n'); // an agent's own bin/ WIP, t-812's own shape
  write(root, 'release/land.sh', '#!/usr/bin/env bash\n');
  write(root, 'doctrine/locks.md', '# locks\n');
  write(root, 'board.md', '# board\nsomething an agent wrote\n');
  mgr.commit('hive: test scope');

  for (const p of ['bin/my-own-script.sh', 'release/land.sh', 'doctrine/locks.md']) {
    assert.equal(tracked(root, p), '', `${p} must NOT be tracked by the router's commit`);
    assert.ok(fs.existsSync(path.join(root, p)), `${p} is still on disk — nothing was deleted, only left unstaged`);
  }
  // board.md IS ordinary state and must land.
  const showBoard = spawnSync('git', ['show', 'HEAD:board.md'], { cwd: root, encoding: 'utf8' });
  assert.equal(showBoard.status, 0);
  assert.match(showBoard.stdout, /something an agent wrote/, 'board.md — real state — is committed as before');
});

test("t-813: god's decision (Jim's gate note) — PROTOCOL.md/COMMANDS.md are NOT excluded: a real content change to either is auto-committed exactly as before this card", () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-1')]); // ensureHive wrote PROTOCOL.md/COMMANDS.md; the init commit already tracks them
  assert.notEqual(tracked(root, 'PROTOCOL.md'), '', 'precondition: already tracked, like on the real floor');
  assert.notEqual(tracked(root, 'COMMANDS.md'), '', 'precondition: already tracked, like on the real floor');
  fs.writeFileSync(path.join(root, 'PROTOCOL.md'), '# protocol v2 — a real template/god change\n');
  fs.writeFileSync(path.join(root, 'COMMANDS.md'), '# commands v2\n');
  mgr.commit('hive: protocol regenerated');
  const showProtocol = spawnSync('git', ['show', 'HEAD:PROTOCOL.md'], { cwd: root, encoding: 'utf8' });
  assert.equal(showProtocol.status, 0);
  assert.match(showProtocol.stdout, /v2/, 'the CHANGED content landed in HEAD — auto-commit is the correct behaviour god chose to keep');
  const showCommands = spawnSync('git', ['show', 'HEAD:COMMANDS.md'], { cwd: root, encoding: 'utf8' });
  assert.equal(showCommands.status, 0);
  assert.match(showCommands.stdout, /v2/);
});

test("t-813: bin/, release/ and doctrine/ are ALL reported (dedup, once per changed set) — god's call: a differently-regenerated bin/ shim must be visible, not swallowed forever", () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-1')]); // ensureHive's own bin/*-hook.cjs shims are untracked at this point (a fresh test hive) —
  // land them here exactly as a human would on the real floor (Jim's own measurement: already tracked there),
  // so this test's baseline is the STEADY STATE, not a fresh-hive artifact this test isn't about.
  spawnSync('git', ['add', '--', 'bin'], { cwd: root });
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'bin/ shims land like on the real floor'], { cwd: root });
  const base = events(root, 'commit-excluded').length; // >=1 already: ensureHive's own bin/ shims were dirty during 'hive: init'
  write(root, 'release/foo.sh', 'x');
  mgr.commit('hive: c1');
  let ex = events(root, 'commit-excluded').slice(base);
  assert.equal(ex.length, 1, 'first appearance (from this point on) is reported');
  assert.deepEqual(ex[0].paths, ['release']);
  assert.equal(ex[0].mode, 'sync');

  mgr.writeTasks([card('t-2')]); // another real commit; release/foo.sh is UNCHANGED, still dirty
  ex = events(root, 'commit-excluded').slice(base);
  assert.equal(ex.length, 1, 'the SAME dirty set is not reported again on a later commit');

  write(root, 'doctrine/new.md', 'x');
  write(root, 'bin/my-own-script.sh', 'x'); // bin/ IS reported now (god's decision) — the dirty SET grows to all three
  mgr.writeTasks([card('t-3')]);
  ex = events(root, 'commit-excluded').slice(base);
  assert.equal(ex.length, 2, 'a CHANGED dirty set is reported again');
  assert.deepEqual(ex[1].paths, ['bin', 'doctrine', 'release'], 'bin/ appears in the reported set, alongside release/ and doctrine/');

  // A human lands all three properly on their own — the tree goes clean under those paths.
  spawnSync('git', ['add', '--', 'bin', 'release', 'doctrine'], { cwd: root });
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'a human lands bin+release+doctrine'], { cwd: root });
  mgr.writeTasks([card('t-4')]);
  ex = events(root, 'commit-excluded').slice(base);
  assert.equal(ex.length, 2, 'clearing back to clean is silent — nothing new for a human to act on');
  assert.equal(tracked(root, 'release/foo.sh'), 'release/foo.sh', "the human's own commit DID land it — the exclusion only skips the router's own add, not a manual one");
});

// ─── removal-red: revert JUST the sync path's exclusion, prove the regression comes back ──────────

const ADD_LINE = "        const add = this.git(['add', '-A', '--', ...addAllPathspec()], root);";

test('t-813 control: reverting commitSync\'s add call to plain `add -A` re-sweeps bin/ into the router\'s commit (the 2026-09-23 bug, reproduced on demand)', () => {
  const M = loadMutant([[ADD_LINE, "        const add = this.git(['add', '-A'], root);"]]);
  const { mgr, root } = makeHive(M);
  mgr.writeTasks([card('t-1')]);
  write(root, 'bin/update-mspc.sh', 'x');
  mgr.commit('hive: test scope (mutant)');
  assert.notEqual(tracked(root, 'bin/update-mspc.sh'), '', 'WITHOUT the fix, bin/ is swept into the commit again — this control must go red to prove the fix is load-bearing');
});

// ─── async path: HiveCommitter.run() directly, real git — Jim's t-813 R1 finding ────────────────────
//
// Since 0.4.652 index.ts opts the packaged app into commitMode:'async' (t731-s1-async-commit.test.cjs
// pins this), so HiveCommitter.run() is what actually runs in production, not commitSync. HiveCommitter
// has no Electron/HiveManager dependency (hiveCommitter.ts docstring: "kept free of Electron... so it
// is unit-testable with a fake runner"), so it is driven directly here with a REAL runGit (execFile),
// no HiveManager needed — the same "real git, temp dir" idea as makeHive() above, one layer down.

const HCTS = path.join(ROOT, 'src/main/hiveCommitter.ts');
const { execFile } = require('node:child_process');

/** hiveCommitter.ts with `edits` applied to its SOURCE text — same removal-red mechanism as loadMutant
 *  above, one file over. hiveCommitter.ts has no relative imports of its own, so plain `require`
 *  suffices (no resolver needed). */
function loadCommitterMutant(edits) {
  let src = fs.readFileSync(HCTS, 'utf8');
  for (const [from, to] of edits) {
    const n = src.split(from).length - 1;
    assert.equal(n, 1, `mutation anchor must match exactly once (matched ${n}): ${from.slice(0, 70)}`);
    src = src.replace(from, () => to);
  }
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, strict: true, esModuleInterop: true },
    fileName: HCTS
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', '__filename', '__dirname', out.outputText)(mod, mod.exports, require, HCTS, path.dirname(HCTS));
  return mod.exports;
}

/** A bare git repo with one commit and a tasks.json, ready for a HiveCommitter to run against. */
function makeGitRoot() {
  const root = path.join(tmpDir(), 'hive');
  fs.mkdirSync(root, { recursive: true });
  const id = ['-c', 'user.name=t813', '-c', 'user.email=t813@local'];
  spawnSync('git', ['init', '-q', '.'], { cwd: root });
  fs.writeFileSync(path.join(root, 'tasks.json'), '{"tasks":[]}');
  spawnSync('git', [...id, 'add', '-A'], { cwd: root });
  spawnSync('git', [...id, 'commit', '-q', '-m', 'init'], { cwd: root });
  return root;
}

/** Real CommitterDeps: git actually runs (execFile, LC_ALL=C — same as the production runGitAsync),
 *  fast timers so the debounce/expedite windows do not slow the test down. `log` collects events. */
function realDeps(root, log, over = {}) {
  return {
    root: () => root,
    // -c user.* (t-2154): mirrors runGitAsync's own git identity -- a CI runner has no global git
    // identity, which made the commit this exercises fail silently and exit 128 downstream.
    runGit: (args, cwd, timeoutMs) => new Promise((resolve) => {
      execFile('git', ['-c', 'commit.gpgsign=false', '-c', 'gc.autoDetach=false', '-c', 'user.name=Hive', '-c', 'user.email=hive@local', ...args], { cwd, timeout: timeoutMs, env: { ...process.env, LC_ALL: 'C' } }, (err, stdout, stderr) => {
        resolve({ ok: !err, out: stdout || '', err: stderr || '' });
      });
    }),
    clearStaleLock: () => {},
    log: (e) => log.push(e),
    ledgerExists: (r) => fs.existsSync(path.join(r, 'tasks.json')),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h),
    sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
    now: () => Date.now(),
    debounceMs: 5, expediteMs: 5, maxWaitMs: 20,
    ...over
  };
}
const excludedEvents = (log) => log.filter((e) => e.kind === 'commit-excluded');

test('t-813 (async, Jim R1a): a real HiveCommitter.run() stages ordinary state (including PROTOCOL.md/COMMANDS.md — no longer excluded) but leaves bin/, release/, doctrine/ untouched', async () => {
  const root = makeGitRoot();
  write(root, 'bin/my-own-script.sh', 'x');
  write(root, 'release/land.sh', 'x');
  write(root, 'doctrine/locks.md', 'x');
  fs.writeFileSync(path.join(root, 'PROTOCOL.md'), '# protocol\n');
  fs.writeFileSync(path.join(root, 'COMMANDS.md'), '# commands\n');
  write(root, 'board.md', 'something an agent wrote\n');
  const log = [];
  const committer = new HC.HiveCommitter(realDeps(root, log));
  committer.request('hive: async test scope');
  assert.equal(await committer.flush(15_000), true, 'the commit landed, not timed out');

  for (const p of ['bin/my-own-script.sh', 'release/land.sh', 'doctrine/locks.md']) {
    assert.equal(tracked(root, p), '', `${p} must NOT be tracked by the async router commit`);
    assert.ok(fs.existsSync(path.join(root, p)), `${p} is still on disk`);
  }
  for (const p of ['board.md', 'PROTOCOL.md', 'COMMANDS.md']) {
    const show = spawnSync('git', ['show', `HEAD:${p}`], { cwd: root, encoding: 'utf8' });
    assert.equal(show.status, 0, `${p} — ordinary state now, not excluded — is committed`);
  }
  const showBoard = spawnSync('git', ['show', 'HEAD:board.md'], { cwd: root, encoding: 'utf8' });
  assert.match(showBoard.stdout, /something an agent wrote/);
});

test("t-813 (async, Jim R1c): bin/, release/, doctrine/ are ALL dedup-logged the same way as the sync path — once per CHANGED set, silent while unchanged, silent when cleared", async () => {
  const root = makeGitRoot();
  const log = [];
  const committer = new HC.HiveCommitter(realDeps(root, log));

  write(root, 'release/foo.sh', 'x');
  committer.request('hive: c1');
  assert.equal(await committer.flush(15_000), true);
  let ex = excludedEvents(log);
  assert.equal(ex.length, 1, 'first appearance is reported');
  assert.deepEqual(ex[0].paths, ['release']);

  committer.request('hive: c2'); // release/foo.sh unchanged, still dirty
  assert.equal(await committer.flush(15_000), true);
  assert.equal(excludedEvents(log).length, 1, 'the SAME dirty set is not reported again');

  write(root, 'doctrine/new.md', 'x');
  write(root, 'bin/my-own-script.sh', 'x'); // the dirty SET changes — now all three
  committer.request('hive: c3');
  assert.equal(await committer.flush(15_000), true);
  ex = excludedEvents(log);
  assert.equal(ex.length, 2, 'a CHANGED dirty set is reported again');
  assert.deepEqual(ex[1].paths, ['bin', 'doctrine', 'release']);

  // A human lands all three properly on their own.
  spawnSync('git', ['add', '--', 'bin', 'release', 'doctrine'], { cwd: root });
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'a human lands bin+release+doctrine'], { cwd: root });
  committer.request('hive: c4');
  assert.equal(await committer.flush(15_000), true);
  assert.equal(excludedEvents(log).length, 2, 'clearing back to clean is silent');
  assert.equal(tracked(root, 'release/foo.sh'), 'release/foo.sh', "the human's own commit DID land it");
});

const ASYNC_ADD_LINE = "const add = await this.deps.runGit(['add', '-A', '--', ...addAllPathspec()], root, this.watchdogMs);";

test("t-813 control (async, Jim R1a/M1a): reverting run()'s OWN add call to plain `add -A` re-sweeps bin/ — the 2026-09-23 bug in the path that actually runs in production, reproduced on demand", async () => {
  const M = loadCommitterMutant([[ASYNC_ADD_LINE, "const add = await this.deps.runGit(['add', '-A'], root, this.watchdogMs);"]]);
  const root = makeGitRoot();
  write(root, 'bin/update-mspc.sh', 'x');
  const log = [];
  const committer = new M.HiveCommitter(realDeps(root, log));
  committer.request('hive: async mutant test');
  assert.equal(await committer.flush(15_000), true);
  assert.notEqual(tracked(root, 'bin/update-mspc.sh'), '',
    "WITHOUT the fix, the ASYNC path (the one that actually runs in production) also sweeps bin/ — this control must go red");
});
