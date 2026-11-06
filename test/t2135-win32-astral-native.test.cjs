'use strict';

/**
 * t-2135: ASTRAL 1bc181e (t-2132) binds napi_* to the host process on win32, so the native core no longer crashes MSPC
 * on Windows, and 0.4.679's forced ASTRAL_NATIVE=off / ASTRAL_WATCH=off (t-2131) is removed. Pinned here:
 *   - on win32, astralWatchBinaryDir()/astralCoreBinaryDir() hand ASTRAL the vendored prebuilds, as on Linux;
 *   - nothing in MSPC's main process assigns ASTRAL_NATIVE (no platform force, no override of a user's value);
 *   - a user-set ASTRAL_NATIVE=off / ASTRAL_WATCH=off is still honoured: MSPC leaves the first alone, and the
 *     ASTRAL_WATCH kill switch never touches an externally-set value (t-2056), on win32 exactly as on Linux;
 *   - astral-scm itself still treats those values as off (its NATIVE_OFF set and the watch check).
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

const CAPTURE = 'const ASTRAL_WATCH_SET_EXTERNALLY = process.env.ASTRAL_WATCH !== undefined;\n';

function load(platform, env) {
  const watch = path.join('/res', 'app.asar.unpacked', 'node_modules', 'astral-scm', 'native', 'watch', 'prebuilds');
  const core = path.join('/res', 'app.asar.unpacked', 'node_modules', 'astral-scm', 'native', 'core', 'prebuilds');
  const context = createIndexContext({
    app: { isPackaged: true, getAppPath: () => '/unused' },
    process: { platform, resourcesPath: '/res', env: { ...env } },
    join: path.join,
    existsSync: (p) => p === watch || p === core,
    __ref: {}
  });
  assert.ok(SOURCE.includes(CAPTURE), 'the external-ASTRAL_WATCH capture is still at module load');
  vm.runInContext(
    CAPTURE + transpile(fnText('astralWatchBinaryDir')) + transpile(fnText('astralCoreBinaryDir')) + transpile(fnText('applyAstralWatchKillSwitch'))
    + '\n__ref.dir = astralWatchBinaryDir; __ref.core = astralCoreBinaryDir; __ref.kill = applyAstralWatchKillSwitch; __ref.env = process.env;',
    context
  );
  return { ...context.__ref, watchPath: watch, corePath: core };
}

test('t-2135: on win32 the vendored watch and core prebuilds are handed to ASTRAL, exactly as on linux', () => {
  for (const platform of ['win32', 'linux']) {
    const r = load(platform, {});
    assert.equal(r.dir(), r.watchPath, `${platform} watch dir`);
    assert.equal(r.core(), r.corePath, `${platform} core dir`);
  }
});

test('t-2135: nothing in the main process assigns ASTRAL_NATIVE (no win32 force, no override of a user value)', () => {
  const main = path.join(__dirname, '..', 'src', 'main');
  const hits = [];
  for (const f of fs.readdirSync(main, { recursive: true })) {
    if (!/\.ts$/.test(f)) continue;
    const src = fs.readFileSync(path.join(main, f), 'utf8');
    if (/process\.env\.ASTRAL_NATIVE\s*(\?\?|\|\|)?=(?!=)/.test(src) || /process\.env\[['"]ASTRAL_NATIVE['"]\]\s*=(?!=)/.test(src)) hits.push(f);
  }
  assert.deepEqual(hits, []);
  assert.doesNotMatch(SOURCE, /process\.platform === 'win32'\)? ?\{?\s*process\.env\.ASTRAL_WATCH = 'off'/, 'no win32 watch force either');
});

test('t-2135: win32 — a user-set ASTRAL_NATIVE=off / ASTRAL_WATCH=off is honoured (the kill switch never touches an external value)', () => {
  const r = load('win32', { ASTRAL_NATIVE: 'off', ASTRAL_WATCH: 'off' });
  r.kill(true);
  assert.equal(r.env.ASTRAL_WATCH, 'off', 'external ASTRAL_WATCH survives watchEnabled=true');
  assert.equal(r.env.ASTRAL_NATIVE, 'off', 'external ASTRAL_NATIVE untouched');
});

test('t-2135: win32 — with nothing external, the kill switch maps the MSPC setting both ways, as on linux (t-2056)', () => {
  for (const platform of ['win32', 'linux']) {
    const r = load(platform, {});
    assert.equal(r.env.ASTRAL_WATCH, undefined, `${platform}: nothing forced at load`);
    assert.equal(r.env.ASTRAL_NATIVE, undefined, `${platform}: nothing forced at load`);
    r.kill(false);
    assert.equal(r.env.ASTRAL_WATCH, 'off', `${platform}: watchEnabled=false -> off`);
    r.kill(true);
    assert.equal(r.env.ASTRAL_WATCH, undefined, `${platform}: watchEnabled=true clears MSPC's own off`);
  }
});

// The vendored astral-scm is not in every checkout's node_modules (t2045/t2036's convention, Kelly P2 on t-2131). An
// explicit MSPC_TEST_ASTRAL_VENDORED_DIR always runs (a bad path FAILS); otherwise the natural copy, or a skip.
const VENDORED_ENV = process.env.MSPC_TEST_ASTRAL_VENDORED_DIR;
const ASTRAL_DIR = VENDORED_ENV ? path.resolve(VENDORED_ENV) : path.join(__dirname, '..', 'node_modules', 'astral-scm');
const ASTRAL_SKIP = VENDORED_ENV || fs.existsSync(path.join(ASTRAL_DIR, 'dist', 'core.js'))
  ? false
  : `astral-scm is not installed here (${ASTRAL_DIR}); run \`npm run vendor:astral\` or set MSPC_TEST_ASTRAL_VENDORED_DIR`;

test('t-2135: astral-scm still reads a user ASTRAL_NATIVE=off / ASTRAL_WATCH=off as off (the override stays real)', { skip: ASTRAL_SKIP }, () => {
  const core = fs.readFileSync(path.join(ASTRAL_DIR, 'dist', 'core.js'), 'utf8');
  assert.match(core, /NATIVE_OFF = new Set\(\[[^\]]*'off'/);
  assert.match(core, /if \(nativeMode\(\) === 'off'\)\s*return \{ \.\.\.jsCore/);
  const watch = fs.readFileSync(path.join(ASTRAL_DIR, 'dist', 'watch.js'), 'utf8');
  assert.match(watch, /process\.env\.ASTRAL_WATCH === 'off'/);
});
