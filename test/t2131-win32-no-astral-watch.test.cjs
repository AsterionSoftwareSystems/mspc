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

/** The module-load statements: the external capture and the win32 force, exactly as index.ts has them. */
function moduleLoadLines() {
  const i = SOURCE.indexOf('const ASTRAL_WATCH_SET_EXTERNALLY = process.env.ASTRAL_WATCH !== undefined;');
  assert.ok(i > 0);
  const j = SOURCE.indexOf("if (process.platform === 'win32') process.env.ASTRAL_WATCH = 'off';", i);
  assert.ok(j > i, 'the win32 force follows the external capture (so the capture still sees the real external value)');
  return SOURCE.slice(i, SOURCE.indexOf('\n', j) + 1);
}

function load(platform, env) {
  const vendored = path.join('/res', 'app.asar.unpacked', 'node_modules', 'astral-scm', 'native', 'watch', 'prebuilds');
  const context = createIndexContext({
    app: { isPackaged: true, getAppPath: () => '/unused' },
    process: { platform, resourcesPath: '/res', env: { ...env } },
    join: path.join,
    existsSync: (p) => p === vendored,
    __ref: {}
  });
  vm.runInContext(
    moduleLoadLines()
    + transpile(fnText('astralWatchBinaryDir')) + transpile(fnText('applyAstralWatchKillSwitch'))
    + '\n__ref.dir = astralWatchBinaryDir; __ref.kill = applyAstralWatchKillSwitch; __ref.env = process.env;',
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
});

test('t-2131: win32 — ASTRAL_WATCH=off at module load, before any applyAstralWatchKillSwitch call', () => {
  assert.equal(load('win32', {}).env.ASTRAL_WATCH, 'off');
});

test('t-2131: win32 — an external ASTRAL_WATCH=on is overridden at load', () => {
  assert.equal(load('win32', { ASTRAL_WATCH: 'on' }).env.ASTRAL_WATCH, 'off');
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
