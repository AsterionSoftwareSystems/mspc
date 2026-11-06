'use strict';

/**
 * t-2131 (0.4.679 P0): on Windows ASTRAL's watch.node crashes MSPC's MAIN process natively (EXCEPTION_ACCESS_VIOLATION
 * inside %TEMP%\astral-watch-verified-*\watch.node, before the first window: the human's PC on 0.4.678). On win32 MSPC
 * must never let it load: astralWatchBinaryDir() is undefined, and ASTRAL_WATCH=off (astral-scm's own process-wide
 * switch) is forced at module load and by every applyAstralWatchKillSwitch() call, over any setting or external value.
 * Lifted from index.ts by AST and run in a vm against a mocked `process` (t2056's pattern).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');

function fnText(name) {
  const sf = ts.createSourceFile('index.ts', SOURCE, ts.ScriptTarget.Latest, true);
  let found = null;
  const visit = (n) => {
    if (ts.isFunctionDeclaration(n) && n.name && n.name.text === name) found = n;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  assert.ok(found, `${name} not found in index.ts`);
  return found.getText(sf);
}
const transpile = (src) => ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;

const FORCE = "if (process.platform === 'win32') {\n  process.env.ASTRAL_NATIVE = 'off';\n  process.env.ASTRAL_WATCH = 'off';\n}\n";
/** The module-load statements, exactly as index.ts has them: the win32 force (right after the imports), then the capture. */
function moduleLoadLines() {
  const i = SOURCE.indexOf(FORCE);
  assert.ok(i > 0, 'the win32 force block');
  assert.equal(SOURCE.slice(0, i).match(/^(?:import|const|let|function|if|export)\b/gm).filter((k) => k !== 'import').length, 0,
    'nothing but imports runs before it');
  const c = 'const ASTRAL_WATCH_SET_EXTERNALLY = process.env.ASTRAL_WATCH !== undefined;\n';
  assert.ok(SOURCE.indexOf(c) > i);
  return FORCE + c;
}

function load(platform, env) {
  const vendored = path.join('/res', 'app.asar.unpacked', 'node_modules', 'astral-scm', 'native', 'watch', 'prebuilds');
  const context = createIndexContext({
    app: { isPackaged: true, getAppPath: () => '/unused' },
    process: { platform, resourcesPath: '/res', env: { ...env } },
    join: path.join,
    existsSync: (p) => p === vendored || p === vendored.replace(`${path.sep}watch${path.sep}`, `${path.sep}core${path.sep}`),
    __ref: {}
  });
  vm.runInContext(
    moduleLoadLines()
    + transpile(fnText('astralWatchBinaryDir')) + transpile(fnText('astralCoreBinaryDir')) + transpile(fnText('applyAstralWatchKillSwitch'))
    + '\n__ref.dir = astralWatchBinaryDir; __ref.core = astralCoreBinaryDir; __ref.kill = applyAstralWatchKillSwitch; __ref.env = process.env;',
    context
  );
  return { ...context.__ref, vendored };
}

test('t-2131: win32 — astralWatchBinaryDir() is undefined even with the prebuilds vendored', () => {
  assert.equal(load('win32', {}).dir(), undefined);
});

test('t-2131 control: linux with the prebuilds vendored still gets the directory', () => {
  const r = load('linux', {});
  assert.equal(r.dir(), r.vendored);
  assert.equal(r.env.ASTRAL_WATCH, undefined, 'nothing forced off outside Windows');
  assert.equal(r.env.ASTRAL_NATIVE, undefined);
  assert.ok(r.core(), 'linux keeps its native core dir');
});

test('t-2131: win32 — ASTRAL_NATIVE=off and ASTRAL_WATCH=off at module load (the crashing "watch.node" copy is core.node)', () => {
  const r = load('win32', {});
  assert.equal(r.env.ASTRAL_NATIVE, 'off');
  assert.equal(r.env.ASTRAL_WATCH, 'off');
  assert.equal(r.core(), undefined, 'no core dir either');
});

test('t-2131: win32 — external ASTRAL_NATIVE=1 / ASTRAL_WATCH=on are overridden at load', () => {
  const r = load('win32', { ASTRAL_NATIVE: '1', ASTRAL_WATCH: 'on' });
  assert.equal(r.env.ASTRAL_NATIVE, 'off');
  assert.equal(r.env.ASTRAL_WATCH, 'off');
});

// Kelly P2: the vendored astral-scm is not in every checkout's node_modules (t2045/t2036's convention). An explicit
// MSPC_TEST_ASTRAL_VENDORED_DIR always runs (a bad path FAILS); otherwise the natural copy, or a skip with the reason.
const VENDORED_ENV = process.env.MSPC_TEST_ASTRAL_VENDORED_DIR;
const ASTRAL_DIR = VENDORED_ENV ? path.resolve(VENDORED_ENV) : path.join(__dirname, '..', 'node_modules', 'astral-scm');
const ASTRAL_SKIP = VENDORED_ENV || fs.existsSync(path.join(ASTRAL_DIR, 'dist', 'core.js'))
  ? false
  : `astral-scm is not installed here (${ASTRAL_DIR}); run \`npm run vendor:astral\` or set MSPC_TEST_ASTRAL_VENDORED_DIR`;

test('t-2131: astral-scm reads exactly these values as off (its own NATIVE_OFF set and the watch check)', { skip: ASTRAL_SKIP }, () => {
  const core = fs.readFileSync(path.join(ASTRAL_DIR, 'dist', 'core.js'), 'utf8');
  assert.match(core, /NATIVE_OFF = new Set\(\[[^\]]*'off'/);
  assert.match(core, /if \(nativeMode\(\) === 'off'\)\s*return \{ \.\.\.jsCore/);
  const watch = fs.readFileSync(path.join(ASTRAL_DIR, 'dist', 'watch.js'), 'utf8');
  assert.match(watch, /process\.env\.ASTRAL_WATCH === 'off'/);
});

test('t-2131: win32 — applyAstralWatchKillSwitch(true / undefined) never clears or re-enables it', () => {
  for (const enabled of [true, undefined]) {
    const r = load('win32', {});
    delete r.env.ASTRAL_WATCH;
    r.kill(enabled);
    assert.equal(r.env.ASTRAL_WATCH, 'off', `watchEnabled=${enabled}`);
  }
});

test('t-2131 control: linux — applyAstralWatchKillSwitch(true) still clears an MSPC-owned off (t-2056 unchanged)', () => {
  const r = load('linux', {});
  r.env.ASTRAL_WATCH = 'off';
  r.kill(true);
  assert.equal(r.env.ASTRAL_WATCH, undefined);
});
