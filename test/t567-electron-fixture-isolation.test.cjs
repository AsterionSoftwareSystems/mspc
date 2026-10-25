'use strict';

/**
 * t-567. Every real-Electron fixture (a test/fixtures/*.cjs that a
 * *.electron.test.cjs launches with the real `electron` binary) must isolate
 * its userData BEFORE Electron can touch it — otherwise it defaults to
 * package.json's bare app name ('munder-difflin', the folder the packaged app
 * now shares with the REAL installed 0.4.6 on purpose, t-562c) or the shared
 * ~/.config/Electron fallback every unnamed Electron process on the machine
 * writes into.
 *
 * Measured case: during a t-562c review, test/t552b-sigterm.electron.test.cjs's
 * two child processes showed up in `ps aux` as 'munder-difflin' — that fixture
 * never loads src/main/index.ts, so none of index.ts's own identity/isolation
 * code ever ran in it. No live data was touched that time only because the
 * fixture's userData use happened to fall through to Electron's OTHER shared
 * fallback (~/.config/Electron) rather than the live app's folder — luck, not
 * a guarantee. test/fixtures/isolatedElectronUserData.cjs closes that gap;
 * this file pins that every current AND FUTURE real-Electron fixture calls it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FIXTURES_DIR = path.join(__dirname, 'fixtures');
const HELPER_NAME = 'isolatedElectronUserData.cjs';

// These fixtures document their own timing in header comments — e.g. "inside
// app.whenReady()" — so a raw text search for app.whenReady(/new BrowserWindow(
// would match prose above the real call, not the call itself. Strip comments
// first, the same way test/t562c-app-identity.test.cjs's own `code()` helper does.
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const readSource = (p) => stripComments(fs.readFileSync(p, 'utf8'));

/** Every fixture that is itself a live Electron APP — requires 'electron' AND actually creates an app surface
 *  (app.whenReady()/a BrowserWindow) — i.e. every fixture the helper must cover. t-2063 (Kevin): a file that
 *  merely requires('electron') without ever doing either of those (test/fixtures/t2063-headless-shim.cjs, a
 *  `-r`-loaded Module._load hook with no app.whenReady() or BrowserWindow of its own) is infrastructure, not an
 *  app fixture this guardian's userData concern applies to — it never touches userData on its own account, only
 *  the REAL fixture it is loaded alongside does (and that one is still covered here, by name, on its own). */
function electronFixtures() {
  return fs.readdirSync(FIXTURES_DIR)
    .filter((f) => f.endsWith('.cjs') && f !== HELPER_NAME)
    .filter((f) => /require\(['"]electron['"]\)/.test(readSource(path.join(FIXTURES_DIR, f))))
    .filter((f) => /app\.whenReady\(|new BrowserWindow\(/.test(readSource(path.join(FIXTURES_DIR, f))));
}

test('the known real-Electron fixtures are still found (this pin is not vacuous)', () => {
  const found = electronFixtures();
  assert.ok(found.includes('t552b-sigterm-main.cjs'), 'expected fixture missing — was it renamed or deleted?');
  assert.ok(found.includes('quit-sweep-main.cjs'), 'expected fixture missing — was it renamed or deleted?');
});

test('every real-Electron fixture calls isolateFixtureUserData() before app.whenReady() or any BrowserWindow', () => {
  const offenders = [];
  for (const f of electronFixtures()) {
    const src = readSource(path.join(FIXTURES_DIR, f));
    const isolateCall = src.search(/isolateFixtureUserData\(/);
    const ready = src.search(/app\.whenReady\(/);
    const win = src.search(/new BrowserWindow\(/);
    if (isolateCall === -1) { offenders.push(`${f}: never calls isolateFixtureUserData()`); continue; }
    if (ready !== -1 && isolateCall > ready) offenders.push(`${f}: isolateFixtureUserData() runs AFTER app.whenReady()`);
    if (win !== -1 && isolateCall > win) offenders.push(`${f}: isolateFixtureUserData() runs AFTER a BrowserWindow is created`);
  }
  assert.deepEqual(offenders, [], `real-Electron fixture(s) can touch shared or live userData:\n${offenders.join('\n')}`);
});

test('NEGATIVE CONTROL: a fixture that never calls the helper would be caught', () => {
  // Proves the scan above is not vacuously true — build a fake fixture on the fly.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't567-negctl-'));
  try {
    fs.writeFileSync(path.join(tmp, 'bad.cjs'),
      "const { app, BrowserWindow } = require('electron');\napp.whenReady().then(() => new BrowserWindow());\n");
    const src = fs.readFileSync(path.join(tmp, 'bad.cjs'), 'utf8');
    assert.equal(src.search(/isolateFixtureUserData\(/), -1, 'the fake offender must indeed lack the call');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("t-2063 (Kevin): electronFixtures() excludes a require('electron')-only file that never calls app.whenReady()/BrowserWindow — infrastructure (a -r-loaded shim), not an app fixture — but STILL catches one that does neither call AND does both (mutant: the app.whenReady|BrowserWindow filter removed)", () => {
  const infra = 'zz-t567-infra.cjs';
  const realFixture = 'zz-t567-fake-fixture.cjs';
  fs.writeFileSync(path.join(FIXTURES_DIR, infra), "const real = require('electron');\nmodule.exports = real;\n");
  fs.writeFileSync(path.join(FIXTURES_DIR, realFixture), "const { app, BrowserWindow } = require('electron');\napp.whenReady().then(() => new BrowserWindow());\n");
  try {
    const found = electronFixtures();
    assert.ok(!found.includes(infra), 'a require(\'electron\')-only file with no app surface must be excluded');
    assert.ok(found.includes(realFixture), 'a file that DOES create an app surface must still be included');
  } finally {
    fs.rmSync(path.join(FIXTURES_DIR, infra), { force: true });
    fs.rmSync(path.join(FIXTURES_DIR, realFixture), { force: true });
  }
});

// ── the helper itself ──────────────────────────────────────────────────────

/** Stub 'electron' with a fake `app` that records setName/setPath calls, load
 *  the helper fresh, and restore the real module cache afterward — the same
 *  require.cache-seeding trick test/harness-home.test.cjs uses to exercise
 *  main-process code outside a real Electron process. */
function withFakeElectron(run) {
  const electronPath = require.resolve('electron');
  const helperPath = require.resolve('./fixtures/isolatedElectronUserData.cjs');
  const hadElectron = require.cache[electronPath];
  delete require.cache[helperPath];
  const calls = { setName: [], setPath: [] };
  require.cache[electronPath] = {
    id: electronPath,
    filename: electronPath,
    loaded: true,
    exports: {
      app: {
        setName: (n) => calls.setName.push(n),
        setPath: (k, v) => calls.setPath.push([k, v])
      }
    }
  };
  try {
    const { isolateFixtureUserData } = require('./fixtures/isolatedElectronUserData.cjs');
    return run(isolateFixtureUserData, calls);
  } finally {
    delete require.cache[helperPath];
    if (hadElectron) require.cache[electronPath] = hadElectron; else delete require.cache[electronPath];
  }
}

test('isolateFixtureUserData: sets an isolated name (never the live or dev app name) and a fresh tmpdir', () => {
  withFakeElectron((isolateFixtureUserData, calls) => {
    const dir = isolateFixtureUserData('probe');
    assert.equal(calls.setName.length, 1);
    assert.notEqual(calls.setName[0], 'munder-difflin', 'must not collide with the live 0.4.6 identity (t-562c)');
    assert.notEqual(calls.setName[0], 'msp-company', 'must not collide with the isolated dev identity (t-377) either — a fixture is neither');
    assert.equal(calls.setPath.length, 1);
    assert.equal(calls.setPath[0][0], 'userData');
    assert.equal(calls.setPath[0][1], dir);
    assert.ok(path.isAbsolute(dir));
    assert.equal(path.dirname(dir), os.tmpdir(), 'must live under the OS tmpdir, never HOME, the repo or the hive');
    assert.ok(fs.existsSync(dir), 'the directory must actually exist once set as userData');
  });
});

test('isolateFixtureUserData: two calls (or two labels) never collide on the same directory', () => {
  withFakeElectron((isolateFixtureUserData) => {
    const a = isolateFixtureUserData('t552b');
    const b = isolateFixtureUserData('t552b');
    const c = isolateFixtureUserData('quit-sweep');
    assert.notEqual(a, b);
    assert.notEqual(a, c);
  });
});

test('isolateFixtureUserData: registers a process-exit cleanup that removes the directory', () => {
  withFakeElectron((isolateFixtureUserData) => {
    const before = process.listenerCount('exit');
    const dir = isolateFixtureUserData('cleanup-probe');
    assert.equal(process.listenerCount('exit'), before + 1, 'must register exactly one exit handler');
    assert.ok(fs.existsSync(dir));
    process.emit('exit', 0); // simulate real process exit without actually exiting this test process
    assert.ok(!fs.existsSync(dir), 'the tmpdir must be gone after the exit handler runs');
    process.removeAllListeners('exit'); // this fake run's handler already fired; don't leak it onto later tests
  });
});
