'use strict';

/**
 * t-2096 (ASTRAL's native core on by default, Stanley): astral-core's prebuilds
 * ship the way astral-watch's do (t-2056):
 *   1. asarUnpack names native/core/prebuilds ONLY — the loader and its sha256
 *      anchor (native/core/index.mjs, expected-sha256.generated.mjs) stay inside
 *      app.asar (Kelly's gate condition #1);
 *   2. each package keeps only the core it can load: linux-x64-gnu in the
 *      AppImage, win32-x64 in the Windows build, none on mac (no darwin target:
 *      ASTRAL runs its JS core there and says so);
 *   3. astralCoreBinaryDir() resolves the fixed packaged/dev path, or undefined
 *      when nothing was vendored, like astralWatchBinaryDir().
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const yaml = require('js-yaml');
const mm = require('minimatch');
const ts = require('typescript');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');

const match = typeof mm === 'function' ? mm : mm.minimatch;
const ROOT = path.join(__dirname, '..');
const CFG = yaml.load(fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8'));
const excludes = (patterns, file) => (patterns ?? [])
  .filter((p) => typeof p === 'string' && p.startsWith('!'))
  .some((p) => match(file, p.slice(1), { dot: true }));
const unpacked = (file) => CFG.asarUnpack.some((g) => match(file, g, { dot: true }));

const CORE = 'node_modules/astral-scm/native/core';
const LINUX_NODE = `${CORE}/prebuilds/linux-x64-gnu/core.node`;
const WIN_NODE = `${CORE}/prebuilds/win32-x64/core.node`;

test('t-2096: the core prebuilds are unpacked; the loader and its sha256 anchor are not (control: a glob over native/core/** → red)', () => {
  for (const f of [LINUX_NODE, WIN_NODE, `${CORE}/prebuilds/SHASUMS256.json`]) assert.ok(unpacked(f), `unpacked: ${f}`);
  for (const f of [`${CORE}/index.mjs`, `${CORE}/expected-sha256.generated.mjs`, `${CORE}/index.d.mts`]) assert.ok(!unpacked(f), `inside the asar: ${f}`);
});

test('t-2096: each package keeps only the core it loads: linux the linux-x64-gnu one, win the win32-x64 one, mac none', () => {
  const linux = CFG.linux?.files ?? CFG.files;
  const win = CFG.win?.files ?? CFG.files;
  const mac = CFG.mac?.files ?? CFG.files;
  assert.ok(!excludes(linux, LINUX_NODE), 'linux keeps its core');
  assert.ok(excludes(linux, WIN_NODE), 'linux drops the win32 core');
  assert.ok(!excludes(win, WIN_NODE), 'win keeps its core');
  assert.ok(excludes(win, LINUX_NODE), 'win drops the linux core');
  assert.ok(excludes(mac, LINUX_NODE) && excludes(mac, WIN_NODE), 'mac drops both (no darwin target: the JS core)');
  for (const f of [`${CORE}/index.mjs`, `${CORE}/expected-sha256.generated.mjs`]) {
    for (const [name, files] of [['linux', linux], ['win', win], ['mac', mac]]) assert.ok(!excludes(files, f), `${name} keeps the loader ${f}`);
  }
});

// ── astralCoreBinaryDir(), lifted from index.ts by AST (t2056-mspc-watch-wiring's pattern) ──

const SOURCE = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
function fnText(name) {
  const sf = ts.createSourceFile('index.ts', SOURCE, ts.ScriptTarget.Latest, true);
  let found = null;
  const visit = (n) => {
    if (ts.isFunctionDeclaration(n) && n.name && n.name.text === name) found = n;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  assert.ok(found, `${name} not found by AST in index.ts — moved or renamed?`);
  return found.getText(sf);
}
const transpile = (src) => ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;

function loadAstralCoreBinaryDir({ isPackaged, resourcesPath, appPath, existingDirs }) {
  const context = createIndexContext({
    app: { isPackaged, getAppPath: () => appPath },
    process: { resourcesPath },
    join: path.join,
    existsSync: (p) => existingDirs.has(p),
    __ref: {}
  });
  vm.runInContext(transpile(fnText('astralCoreBinaryDir')) + '\n__ref.fn = astralCoreBinaryDir;', context);
  return context.__ref.fn;
}

test('t-2096: astralCoreBinaryDir() — packaged: resourcesPath/app.asar.unpacked/…/native/core/prebuilds; dev: appPath/node_modules/…; nothing vendored: undefined', () => {
  const packaged = path.join('/res', 'app.asar.unpacked', 'node_modules', 'astral-scm', 'native', 'core', 'prebuilds');
  assert.equal(loadAstralCoreBinaryDir({ isPackaged: true, resourcesPath: '/res', appPath: '/unused', existingDirs: new Set([packaged]) })(), packaged);
  assert.equal(loadAstralCoreBinaryDir({ isPackaged: true, resourcesPath: '/res', appPath: '/unused', existingDirs: new Set() })(), undefined);
  const dev = path.join('/app', 'node_modules', 'astral-scm', 'native', 'core', 'prebuilds');
  assert.equal(loadAstralCoreBinaryDir({ isPackaged: false, resourcesPath: '/unused', appPath: '/app', existingDirs: new Set([dev]) })(), dev);
  assert.equal(loadAstralCoreBinaryDir({ isPackaged: false, resourcesPath: '/unused', appPath: '/app', existingDirs: new Set() })(), undefined);
});

test('t-2096: scmSelectOptions passes coreBinaryDir from astralCoreBinaryDir() only (never from cfg)', () => {
  const body = fnText('scmSelectOptions');
  assert.match(body, /coreBinaryDir: astralCoreBinaryDir\(\),/);
  assert.doesNotMatch(body, /coreBinaryDir: cfg/);
});
