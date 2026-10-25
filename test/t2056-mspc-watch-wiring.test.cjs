'use strict';

/**
 * t-2056 (MSPC packaging, Kevin) — the MSPC-side wiring for astral-watch:
 *   1. astralWatchBinaryDir() — packaged vs dev path resolution, and "nothing
 *      vendored" (the default, every build today) resolving to undefined
 *      rather than a nonexistent path ASTRAL would have to fail on instead.
 *   2. scmSelectOptions() — cfg.sourceControl.watchEnabled === false must
 *      suppress watchBinaryDir regardless of what astralWatchBinaryDir()
 *      itself would return (the explicit kill switch, independent of whether
 *      a build happens to have one vendored).
 *   3. The real isolate block in spawnAgentCore — maybeRecoverAstralAfterCrash
 *      runs exactly once, after selectBackend() resolves and BEFORE the first
 *      allocateWorkspace() of this process reaches the backend (ordering
 *      matters: that first allocate is itself a mutating ASTRAL call that
 *      would otherwise clear the crash marker before this ever got to look).
 *
 * index.ts cannot be `require`d outside Electron, so (t-562j's pattern, same
 * as t2034/t2042/t2036) these are lifted straight from its own AST and run in
 * a vm/AsyncFunction against mocked free variables.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');

const ROOT = path.join(__dirname, '..');
const INDEX = path.join(ROOT, 'src/main/index.ts');
const SOURCE = fs.readFileSync(INDEX, 'utf8');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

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

// ── astralWatchBinaryDir() ───────────────────────────────────────────────────────

function loadAstralWatchBinaryDir({ isPackaged, resourcesPath, appPath, existingDirs }) {
  const context = createIndexContext({
    app: { isPackaged, getAppPath: () => appPath },
    process: { resourcesPath },
    join: path.join,
    existsSync: (p) => existingDirs.has(p),
    __ref: {}
  });
  vm.runInContext(transpile(fnText('astralWatchBinaryDir')) + '\n__ref.fn = astralWatchBinaryDir;', context);
  assert.equal(typeof context.__ref.fn, 'function');
  return context.__ref.fn;
}

test('t-2056: astralWatchBinaryDir() — packaged, vendored: resourcesPath/app.asar.unpacked/node_modules/astral-scm/native/watch/prebuilds', () => {
  const expected = path.join('/res', 'app.asar.unpacked', 'node_modules', 'astral-scm', 'native', 'watch', 'prebuilds');
  const fn = loadAstralWatchBinaryDir({ isPackaged: true, resourcesPath: '/res', appPath: '/unused', existingDirs: new Set([expected]) });
  assert.equal(fn(), expected);
});

test('t-2056: astralWatchBinaryDir() — packaged, NOTHING vendored (every build today): undefined, not a nonexistent path', () => {
  const fn = loadAstralWatchBinaryDir({ isPackaged: true, resourcesPath: '/res', appPath: '/unused', existingDirs: new Set() });
  assert.equal(fn(), undefined);
});

test('t-2056: astralWatchBinaryDir() — dev, vendored: appPath/node_modules/astral-scm/native/watch/prebuilds (no asar at all)', () => {
  const expected = path.join('/app', 'node_modules', 'astral-scm', 'native', 'watch', 'prebuilds');
  const fn = loadAstralWatchBinaryDir({ isPackaged: false, resourcesPath: '/unused', appPath: '/app', existingDirs: new Set([expected]) });
  assert.equal(fn(), expected);
});

test('t-2056: astralWatchBinaryDir() — dev, nothing vendored: undefined', () => {
  const fn = loadAstralWatchBinaryDir({ isPackaged: false, resourcesPath: '/unused', appPath: '/app', existingDirs: new Set() });
  assert.equal(fn(), undefined);
});

// ── applyAstralWatchKillSwitch() — Stanley's "map the MSPC setting to it" ───────

function loadApplyAstralWatchKillSwitch(externallySet) {
  const context = createIndexContext({
    process: { env: { ...(externallySet !== undefined ? { ASTRAL_WATCH: externallySet } : {}) } },
    __ref: {}
  });
  vm.runInContext(
    `const ASTRAL_WATCH_SET_EXTERNALLY = process.env.ASTRAL_WATCH !== undefined;\n`
    + transpile(fnText('applyAstralWatchKillSwitch'))
    + '\n__ref.fn = applyAstralWatchKillSwitch; __ref.env = process.env;',
    context
  );
  return { fn: context.__ref.fn, env: context.__ref.env };
}

test('t-2056: applyAstralWatchKillSwitch(false) sets ASTRAL_WATCH=off when nothing external was set', () => {
  const { fn, env } = loadApplyAstralWatchKillSwitch(undefined);
  fn(false);
  assert.equal(env.ASTRAL_WATCH, 'off');
});

test('t-2056: applyAstralWatchKillSwitch(true) / (undefined) clears ASTRAL_WATCH when nothing external was set', () => {
  for (const watchEnabled of [true, undefined]) {
    const { fn, env } = loadApplyAstralWatchKillSwitch(undefined);
    fn(watchEnabled);
    assert.equal('ASTRAL_WATCH' in env, false, `watchEnabled=${watchEnabled}`);
  }
});

test('t-2056: a live toggle within the SAME process — off then back on — sets then clears the var MSPC itself owns', () => {
  const { fn, env } = loadApplyAstralWatchKillSwitch(undefined);
  fn(false);
  assert.equal(env.ASTRAL_WATCH, 'off');
  fn(true);
  assert.equal('ASTRAL_WATCH' in env, false);
});

test("t-2056: an EXTERNALLY-set ASTRAL_WATCH is NEVER touched, in either direction (operator's override always wins)", () => {
  const { fn, env } = loadApplyAstralWatchKillSwitch('on-purpose-value');
  fn(false);
  assert.equal(env.ASTRAL_WATCH, 'on-purpose-value', 'config disabling the watcher must not override an explicit external value');
  fn(true);
  assert.equal(env.ASTRAL_WATCH, 'on-purpose-value', 'config enabling it must not clear an explicit external value either');
});

// ── scmSelectOptions(): watchEnabled kill switch ─────────────────────────────────

function loadScmSelectOptionsForWatch(configOverrides, watchBinaryDirReturn) {
  const context = createIndexContext({
    hive: { appendLog: () => {} },
    readConfig: () => configOverrides,
    app: { getPath: () => '/fake/userData' },
    expandTilde: (p) => p,
    join: path.join,
    astralWatchBinaryDir: () => watchBinaryDirReturn,
    astralCoreBinaryDir: () => '/vendored/core-prebuilds', // t-2096
    // t-2056: a no-op stand-in — this helper's own job is watchBinaryDir, not the
    // env-var kill switch (that's applyAstralWatchKillSwitch's own test above).
    applyAstralWatchKillSwitch: () => {},
    console,
    __ref: {}
  });
  vm.runInContext(transpile(fnText('scmSelectOptions')) + '\n__ref.fn = scmSelectOptions;', context);
  return context.__ref.fn;
}

test("t-2056: scmSelectOptions() forwards astralWatchBinaryDir()'s result as watchBinaryDir by default", () => {
  const fn = loadScmSelectOptionsForWatch({}, '/vendored/prebuilds');
  const { opts } = fn('auto', '/fake/origCwd');
  assert.equal(opts.watchBinaryDir, '/vendored/prebuilds');
  assert.equal(opts.coreBinaryDir, '/vendored/core-prebuilds', 't-2096: and astralCoreBinaryDir()\'s as coreBinaryDir');
});

test("t-2056: scmSelectOptions() with sourceControl.watchEnabled === false NEVER sets watchBinaryDir, even though a build vendored one", () => {
  const fn = loadScmSelectOptionsForWatch({ sourceControl: { mode: 'astral', watchEnabled: false } }, '/vendored/prebuilds');
  const { opts } = fn('astral', '/fake/origCwd');
  assert.equal(opts.watchBinaryDir, undefined);
});

test("t-2056: scmSelectOptions() with sourceControl present but watchEnabled UNSET still resolves the dir (default stays on)", () => {
  const fn = loadScmSelectOptionsForWatch({ sourceControl: { mode: 'astral' } }, '/vendored/prebuilds');
  const { opts } = fn('astral', '/fake/origCwd');
  assert.equal(opts.watchBinaryDir, '/vendored/prebuilds');
});

// ── The real isolate block: maybeRecoverAstralAfterCrash ordering ───────────────

function sliceIsolateBlock(src) {
  const anchor = 'if (opts.isolate === true) {';
  const start = src.indexOf(anchor);
  assert.ok(start >= 0);
  let depth = 0;
  for (let j = src.indexOf('{', start); j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(start, j + 1);
  }
  throw new Error('unbalanced isolate block');
}

const BLOCK_SRC = sliceIsolateBlock(SOURCE);

function runIsolateBlockWithSucceedingBackend() {
  const calls = [];
  const opts = { isolate: true, cwd: '/shared/cwd', id: 'agent-1', hive: { id: 'agent-1' } };
  const isRepo = async () => true;
  const readConfig = () => ({ sourceControl: { mode: 'astral' } });
  const scmSelectOptions = () => ({ opts: { astralStoreDir: '/fake/astral-store', log: () => {} }, setFallback: () => {} });
  const backend = { id: 'astral', allocateWorkspace: async (req) => { calls.push(['allocateWorkspace', req.slug]); return { path: '/ws/path' }; } };
  const selectBackend = async () => { calls.push(['selectBackend']); return { backend, fallback: undefined }; };
  const randomUUID = () => 'uuid';
  const maybeRecoverAstralAfterCrash = async (b, repoPath, storeDir) => {
    calls.push(['maybeRecoverAstralAfterCrash', b.id, repoPath, storeDir]);
  };
  // t-2062 S9: the block gained a second once-per-store call beside the recovery one. This harness
  // evals the REAL block with a fixed set of bindings, so a new call needs its own or the block
  // dies at a ReferenceError — which reads, confusingly, as "allocateWorkspace stopped running".
  const maybeMigrateAstralStore = async (b, storeDir) => {
    calls.push(['maybeMigrateAstralStore', b.id, storeDir]);
  };
  const worktreePaths = new Map();
  const scmWorkspaces = new Map();
  const hive = { registry: () => ({ agents: {} }), markDegraded: () => {} };
  const mainT = () => '';
  const scmAstralUnavailableCard = () => '';
  const analytics = { track: () => {} };
  const syncKeepAwake = () => {};
  class ScmNoRepoCwd extends Error {}

  const fn = new AsyncFunction(
    'opts', 'isRepo', 'readConfig', 'scmSelectOptions', 'selectBackend', 'randomUUID',
    'worktreePaths', 'scmWorkspaces', 'hive', 'mainT', 'scmAstralUnavailableCard', 'analytics', 'syncKeepAwake', 'provider', 'ScmNoRepoCwd',
    'maybeRecoverAstralAfterCrash', 'maybeMigrateAstralStore',
    `${BLOCK_SRC}\nreturn undefined;`
  );
  return fn(
    opts, isRepo, readConfig, scmSelectOptions, selectBackend, randomUUID,
    worktreePaths, scmWorkspaces, hive, mainT, scmAstralUnavailableCard, analytics, syncKeepAwake, 'claude', ScmNoRepoCwd,
    maybeRecoverAstralAfterCrash, maybeMigrateAstralStore
  ).then(() => ({ calls, opts, worktreePaths }));
}

test('t-2056: the real isolate block calls maybeRecoverAstralAfterCrash AFTER selectBackend and BEFORE allocateWorkspace, with (backend, origCwd, astralStoreDir)', async () => {
  const { calls } = await runIsolateBlockWithSucceedingBackend();
  const names = calls.map((c) => c[0]);
  // t-2062 S9 inserted the store migration between the recovery and the allocate, deliberately:
  // both are once-per-store and both must happen before this process's first MUTATING call, which
  // allocateWorkspace leads to. The order is the assertion, not an incidental.
  assert.deepEqual(names,
    ['selectBackend', 'maybeRecoverAstralAfterCrash', 'maybeMigrateAstralStore', 'allocateWorkspace']);
  const migrateCall = calls.find((c) => c[0] === 'maybeMigrateAstralStore');
  assert.equal(migrateCall[1], 'astral');
  assert.equal(migrateCall[2], '/fake/astral-store', 'the store dir, same one the recovery gets');
  const recoverCall = calls.find((c) => c[0] === 'maybeRecoverAstralAfterCrash');
  assert.equal(recoverCall[1], 'astral');
  assert.equal(recoverCall[2], '/shared/cwd', 'repoPath passed must be origCwd — the UN-isolated shared cwd, not the eventual workspace path');
  assert.equal(recoverCall[3], '/fake/astral-store');
});

test('t-2056: adding the maybeRecoverAstralAfterCrash call does not otherwise change the isolate block — allocateWorkspace still runs and opts.cwd/scmWorkspaces still get set', async () => {
  const { calls, opts, worktreePaths } = await runIsolateBlockWithSucceedingBackend();
  assert.ok(calls.some((c) => c[0] === 'allocateWorkspace'), 'allocateWorkspace must still run after the new call — never short-circuited by it');
  assert.equal(opts.cwd, '/ws/path', 'opts.cwd must still end up as the workspace path');
  assert.equal(worktreePaths.get('agent-1'), '/ws/path');
});
