'use strict';

/**
 * t-2063: the preflight's own decision logic, proven against REAL processes
 * with known, controlled behavior — no Electron needed to test the logic
 * itself (that's exactly the point: catch a hang/crash/compositor-socket
 * cheaply and generically, not by re-deriving Electron's own startup
 * sequence here).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { headlessEnv, headlessWorks, resetHeadlessPreflightMemoForTests, assertBuiltEnvIsPrivate } = require('./fixtures/t2063-headless-preflight.cjs');

test.beforeEach(() => resetHeadlessPreflightMemoForTests());

// t-2063 N3' (Kelly's review of c652abcb2): T2063_REQUIRE_HEADLESS=1 is harmless today (unset everywhere), but
// CI/heavy setting it globally (N3's whole point) would make 5 of this file's OWN failure-path tests throw
// instead of resolving {ok:false} as they expect -- they never asked for it, they inherited it from the
// ambient env. Cleared before and restored after every test in this file, not just the ones that explicitly
// set it themselves (those already save/restore their own copy, redundant with this but harmless).
let savedRequireHeadless;
test.beforeEach(() => { savedRequireHeadless = process.env.T2063_REQUIRE_HEADLESS; delete process.env.T2063_REQUIRE_HEADLESS; });
test.afterEach(() => { if (savedRequireHeadless === undefined) delete process.env.T2063_REQUIRE_HEADLESS; else process.env.T2063_REQUIRE_HEADLESS = savedRequireHeadless; });

test('t-2063: headlessEnv never carries DISPLAY/WAYLAND_DISPLAY, whatever process.env holds, and HOME/XDG_RUNTIME_DIR/DBUS_SESSION_BUS_ADDRESS are always fresh and private (Jim\'s proven recipe, not the real ones)', () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { DISPLAY: ':1', WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/user/1000', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus', HOME: '/home/the-real-human' });
    const env = headlessEnv();
    for (const k of ['DISPLAY', 'WAYLAND_DISPLAY']) {
      assert.ok(!(k in env), `${k} leaked into headlessEnv()`);
    }
    // t-2063 (Jim): no longer merely absent -- always present, but PRIVATE: never equal to the poisoned ambient
    // value above, and rooted under this OS's own temp dir (never a real runtime dir, home or bus path)
    const tmp = require('node:os').tmpdir();
    assert.ok(env.HOME && env.HOME.startsWith(tmp) && env.HOME !== process.env.HOME, `HOME is not private: ${env.HOME}`);
    assert.ok(env.XDG_RUNTIME_DIR && env.XDG_RUNTIME_DIR.startsWith(tmp) && env.XDG_RUNTIME_DIR !== '/run/user/1000', `XDG_RUNTIME_DIR is not private: ${env.XDG_RUNTIME_DIR}`);
    assert.ok(env.DBUS_SESSION_BUS_ADDRESS && env.DBUS_SESSION_BUS_ADDRESS.startsWith(`unix:path=${tmp}`), `DBUS_SESSION_BUS_ADDRESS is not private: ${env.DBUS_SESSION_BUS_ADDRESS}`);
    // t-2063 (Jim, H1-style): a real desktop session sets XDG_RUNTIME_DIR to mode 0700 -- so does
    // this one. NTFS has no POSIX mode bits, and XDG_RUNTIME_DIR is a Linux-desktop concept Windows
    // doesn't have anyway (t-2154).
    if (process.platform !== 'win32') {
      assert.equal(require('node:fs').statSync(env.XDG_RUNTIME_DIR).mode & 0o777, 0o700);
    }
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

// ---- t-2063 M1 (Kelly's review of d9aba2d99, required): assertBuiltEnvIsPrivate replaced G3's defence-in-depth
// check on the FINAL built env, but was never pinned directly -- a mutant that guts its body to a no-op
// (`return;`) survived every other test in this file (the real env it ever sees, via spawnHeadless, already
// passes it; nothing exercised a BAD one reaching it). Pinned directly here, against values it would actually
// see if something upstream regressed, not just the real ones it always sees today. ----

const TMP = require('node:os').tmpdir();
const realBuiltEnv = () => ({ PATH: '/x', HOME: `${TMP}/t2063-home-x`, XDG_RUNTIME_DIR: `${TMP}/t2063-rt-x`, DBUS_SESSION_BUS_ADDRESS: `unix:path=${TMP}/t2063-rt-x/no-bus` });

test('t-2063 M1: assertBuiltEnvIsPrivate passes for a genuinely private built env (the real headlessEnv() shape)', () => {
  assert.doesNotThrow(() => assertBuiltEnvIsPrivate(realBuiltEnv(), 'test'));
  assert.doesNotThrow(() => assertBuiltEnvIsPrivate(headlessEnv(), 'test'), 'the real headlessEnv() output must pass its own final check');
});

test('t-2063 M1: assertBuiltEnvIsPrivate throws when DISPLAY, WAYLAND_DISPLAY or XDG_SESSION_TYPE is present, whatever else is private', () => {
  assert.throws(() => assertBuiltEnvIsPrivate({ ...realBuiltEnv(), DISPLAY: ':1' }, 'test'), /refusing to let DISPLAY reach/);
  assert.throws(() => assertBuiltEnvIsPrivate({ ...realBuiltEnv(), WAYLAND_DISPLAY: 'wayland-0' }, 'test'), /refusing to let WAYLAND_DISPLAY reach/);
  assert.throws(() => assertBuiltEnvIsPrivate({ ...realBuiltEnv(), XDG_SESSION_TYPE: 'wayland' }, 'test'), /refusing to let XDG_SESSION_TYPE reach/);
});

test('t-2063 M1: assertBuiltEnvIsPrivate throws when XDG_RUNTIME_DIR is a REAL runtime dir (not rooted under the OS temp dir)', () => {
  assert.throws(() => assertBuiltEnvIsPrivate({ ...realBuiltEnv(), XDG_RUNTIME_DIR: '/run/user/1000' }, 'test'), /XDG_RUNTIME_DIR via test is not a private temp dir/);
});

test('t-2063 M1: assertBuiltEnvIsPrivate throws when DBUS_SESSION_BUS_ADDRESS points outside the OS temp dir', () => {
  assert.throws(() => assertBuiltEnvIsPrivate({ ...realBuiltEnv(), DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' }, 'test'), /DBUS_SESSION_BUS_ADDRESS via test is not the private dead bus/);
});

// headlessWorks() always appends --ozone-platform=headless, which the real
// Electron binary it targets tolerates as an unrecognized switch but plain
// `node` rejects as a fatal "bad option" — this probe script's own argv
// handling ignores anything past its one expected arg, the same way
// Electron ignores a switch it doesn't itself define.
const probeScript = path.join(__dirname, 'fixtures', 't2063-preflight-probe.cjs');

test('t-2063: a process that exits 0 quickly is a pass', async () => {
  const r = await headlessWorks(process.execPath, [probeScript, 'exit0'], { probeMs: 3000 });
  assert.equal(r.ok, true, r.reason);
});

test('t-2063: a process that exits non-zero is NOT a pass (the probe must not read "it ran" as "it worked")', async () => {
  const r = await headlessWorks(process.execPath, [probeScript, 'exit1'], { probeMs: 3000 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /crashed/);
});

// compositorSocketOf can never observe anything without /proc, so on win32 a still-running
// process always gets the "could not be ruled out" refusal instead of whatever else would
// otherwise happen — these three assert the OTHER reason string / ok value that only the
// real (Linux) compositor-socket path reaches (t-2154).
const WIN32_NO_PROC = process.platform === 'win32'
  ? 'compositorSocketOf always refuses without /proc on win32, masking the behavior under test'
  : false;

test('t-2063: a process that HANGS (no exit) within the probe window is NOT a pass, without expectRunning',
  { skip: WIN32_NO_PROC }, async () => {
  const r = await headlessWorks(process.execPath, [probeScript, 'hang'], { probeMs: 1500 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /no result within/);
});

test('t-2063 N3 (Kelly): T2063_REQUIRE_HEADLESS=1 turns a failed preflight into a THROW, not a quiet {ok:false} a caller could skip on',
  { skip: WIN32_NO_PROC }, async () => {
  const saved = process.env.T2063_REQUIRE_HEADLESS;
  process.env.T2063_REQUIRE_HEADLESS = '1';
  try {
    await assert.rejects(
      headlessWorks(process.execPath, [probeScript, 'hang'], { probeMs: 1500 }),
      /T2063_REQUIRE_HEADLESS=1.*no result within/
    );
  } finally {
    if (saved === undefined) delete process.env.T2063_REQUIRE_HEADLESS;
    else process.env.T2063_REQUIRE_HEADLESS = saved;
  }
});

test('t-2063 N3 (Kelly): unset (the default), the SAME failing preflight still resolves {ok:false} -- a genuine environment gap can still skip', async () => {
  assert.equal(process.env.T2063_REQUIRE_HEADLESS, undefined, 'a prior test left this set');
  const r = await headlessWorks(process.execPath, [probeScript, 'hang'], { probeMs: 1500 });
  assert.equal(r.ok, false);
});

test('t-2063: the SAME still-running process IS a pass when expectRunning:true (the real .electron.test.cjs shape)',
  { skip: WIN32_NO_PROC }, async () => {
  const r = await headlessWorks(process.execPath, [probeScript, 'hang'], { probeMs: 1500, expectRunning: true });
  assert.equal(r.ok, true, r.reason);
});

test('t-2063: readyPattern resolves ok:true as soon as it matches, without waiting for exit (a long-running fixture that never exits on its own)', async () => {
  const r = await headlessWorks(process.execPath, [probeScript, 'hang-and-print'], { probeMs: 8000, readyPattern: /PROBE-READY/ });
  assert.equal(r.ok, true, r.reason);
});

test('t-2063: readyPattern control — a pattern that never appears still fails (and does not fall through to expectRunning by accident)', async () => {
  const r = await headlessWorks(process.execPath, [probeScript, 'hang'], { probeMs: 1500, readyPattern: /NEVER-APPEARS/ });
  assert.equal(r.ok, false);
});

test('t-2063: headlessWorksOnce memoizes — a second call for the same bin does not re-probe', async () => {
  const { headlessWorksOnce } = require('./fixtures/t2063-headless-preflight.cjs');
  let calls = 0;
  const bin = path.join(require('node:os').tmpdir(), 't2063-fake-bin-does-not-exist');
  const first = headlessWorksOnce(bin, [], { probeMs: 500 });
  const second = headlessWorksOnce(bin, [], { probeMs: 500 });
  assert.equal(first, second, 'the same in-flight promise must be returned, not a new probe');
  await first;
});

// ---- G4 (Kelly's re-review, blocking): 3 mutants survived every test above. Each one here is aimed at the
// exact mutation she named, not at generic coverage. ----

const { spawnHeadless, checkNoCompositorSocket } = require('./fixtures/t2063-headless-preflight.cjs');

test('t-2063 G4: spawnHeadless throws when extraEnv carries a display variable (mutant: both assertNoDisplayVars calls removed)', () => {
  assert.throws(() => spawnHeadless(process.execPath, ['-e', '0'], { DISPLAY: ':9' }), /refusing to let DISPLAY reach/);
  assert.throws(() => spawnHeadless(process.execPath, ['-e', '0'], { WAYLAND_DISPLAY: 'wayland-9' }), /refusing to let WAYLAND_DISPLAY reach/);
});

test('t-2063 (Jim): spawnHeadless also throws when extraEnv tries to override XDG_RUNTIME_DIR/DBUS_SESSION_BUS_ADDRESS -- headlessEnv() alone owns the private pair', () => {
  assert.throws(() => spawnHeadless(process.execPath, ['-e', '0'], { XDG_RUNTIME_DIR: '/run/user/1000' }), /refusing to let XDG_RUNTIME_DIR reach/);
  assert.throws(() => spawnHeadless(process.execPath, ['-e', '0'], { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' }), /refusing to let DBUS_SESSION_BUS_ADDRESS reach/);
});

test('t-2063 (Jim): spawnHeadless throws when extraEnv tries to set XDG_SESSION_TYPE=wayland -- his proven Wayland-fallback trigger, never let through from any source', () => {
  assert.throws(() => spawnHeadless(process.execPath, ['-e', '0'], { XDG_SESSION_TYPE: 'wayland' }), /refusing to let XDG_SESSION_TYPE reach/);
});

test('t-2063 G4: spawnOpts.env can never override the safe env — the caller’s DISPLAY never reaches the child (mutant: `{ env, ...spawnOpts }` order)', async () => {
  const child = spawnHeadless(process.execPath, ['-e', "console.log('DISPLAY='+JSON.stringify(process.env.DISPLAY))"], {}, { env: { DISPLAY: ':9' } });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 0, `probe did not exit cleanly; output: ${out}`);
  assert.match(out, /DISPLAY=undefined/, `the caller's spawnOpts.env.DISPLAY must never win over spawnHeadless's own safe env; saw: ${out.trim()}`);
});

/** t-2063 N1: the cleanup itself is async (fs.rm, not fs.rmSync — a synchronous recursive removal on every
 *  child's exit measurably perturbed this module's OWN timing-sensitive probes under a heavier combined run,
 *  see the git history of this fix). So it does not land on any fixed schedule, especially under load — poll
 *  for it instead of asserting after one fixed delay (which was itself observed to occasionally still be too
 *  short under a heavy combined multi-file run). */
async function pollUntil(check, { timeoutMs = 2000, stepMs = 25 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (check()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

test('t-2063 N1 (Kelly): spawnHeadless removes its two private temp dirs once the child exits -- never leaks them', async () => {
  const fs = require('node:fs');
  const child = spawnHeadless(process.execPath, ['-e', "console.log(process.env.HOME+'|'+process.env.XDG_RUNTIME_DIR)"]);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  await new Promise((resolve) => child.on('exit', resolve));
  const [home, rt] = out.trim().split('|');
  assert.ok(home && rt, `did not capture the dirs the child saw; output: ${JSON.stringify(out)}`);
  const gone = await pollUntil(() => !fs.existsSync(home) && !fs.existsSync(rt));
  assert.ok(gone, `not removed within 2s: HOME exists=${fs.existsSync(home)} (${home}), XDG_RUNTIME_DIR exists=${fs.existsSync(rt)} (${rt})`);
});

test("t-2063 N1 (Kelly): a spawn that never starts at all (bad bin) still does not leak the two dirs ('error', not 'exit', fires)", async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const before = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('t2063-rt-') || f.startsWith('t2063-home-'));
  const badBin = require('node:path').join(os.tmpdir(), 't2063-no-such-binary-does-not-exist');
  const child = spawnHeadless(badBin, []);
  await new Promise((resolve) => { child.once('error', resolve); child.once('exit', resolve); });
  const newOnes = () => fs.readdirSync(os.tmpdir()).filter((f) => (f.startsWith('t2063-rt-') || f.startsWith('t2063-home-')) && !before.includes(f));
  const clean = await pollUntil(() => newOnes().length === 0);
  assert.ok(clean, `a failed spawn left new dirs behind after 2s: ${JSON.stringify(newOnes())}`);
});

test('t-2063 G4: checkNoCompositorSocket refuses on a live pid whose /proc is unreadable — never reads null as safe (mutant: `!socket` in place of `socket === false`)', () => {
  // A pid that does not exist: compositorSocketOf returns null (cannot prove). exitCode/signalCode both null
  // (the fake "child" was never actually started) means this must be read as "still running, cannot verify" —
  // a refusal — not as 'exited' and not as 'safe'. `!socket` (true for null) would wrongly return 'safe' here;
  // `socket === false` (false for null) correctly falls through to the refusal.
  const fakeChild = { pid: 999999999, exitCode: null, signalCode: null };
  const result = checkNoCompositorSocket(fakeChild, '');
  assert.notEqual(result, 'safe', 'a null compositor-socket result on a still-running pid must never be treated as safe');
  assert.notEqual(result, 'exited');
  assert.equal(result.ok, false);
});

// ---- t-2063 (Jim, 2026-10-24): the headless Ozone + SwiftShader + shim recipe, wired into spawnHeadless ----

const { withHeadlessElectronFlags, spawnHeadlessElectron } = require('./fixtures/t2063-headless-preflight.cjs');

test("t-2063 (Jim): withHeadlessElectronFlags puts -r <shim> and every Ozone flag BEFORE the app's script path (Node's -r must precede it, or it reads as an argument TO the script instead of a Node flag)", () => {
  const args = withHeadlessElectronFlags(['/path/to/fixture.cjs', '--mode=x']);
  const scriptAt = args.indexOf('/path/to/fixture.cjs');
  assert.ok(scriptAt > 0, 'the script path must still be present, after everything this function prepends');
  assert.ok(args.slice(0, scriptAt).includes('--ozone-platform=headless'));
  assert.ok(args.slice(0, scriptAt).includes('--use-angle=swiftshader'));
  assert.ok(args.slice(0, scriptAt).includes('--enable-unsafe-swiftshader'));
  assert.ok(args.slice(0, scriptAt).includes('--ozone-override-screen-size=1280,800'));
  const rAt = args.indexOf('-r');
  assert.ok(rAt >= 0 && rAt < scriptAt, '-r must come before the script path');
  assert.match(args[rAt + 1], /t2063-headless-shim\.cjs$/, 'the shim path immediately follows -r');
  assert.deepStrictEqual(args.slice(scriptAt), ['/path/to/fixture.cjs', '--mode=x'], "the caller's own args are untouched, in order, after everything this prepends");
});

test('t-2063 (Jim): a REAL Electron, launched via spawnHeadlessElectron, boots the shim and exits 0 — the actual end-to-end proof that plain node cannot stand in for (require(\'electron\') is just a path string there)', async () => {
  const electronBin = require('electron');
  const smoke = path.join(__dirname, 'fixtures', 't2063-electron-smoke.cjs');
  const child = spawnHeadlessElectron(electronBin, [smoke, '--no-sandbox']);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 15_000);
    child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
  });
  assert.match(out, /t2063 headless shim: active/, `the shim never loaded; output:\n${out}`);
  assert.match(out, /T2063-SMOKE /, `no result at all; output:\n${out}`);
  // Jim's own finding: a FRAMED window (frame:true, asked for explicitly by the fixture) crashes Electron
  // (PC=0x0) under headless Ozone with no shim active -- a clean exit 0 here, for exactly that request, IS the
  // observable proof the shim intercepted it (frame state itself is not otherwise queryable afterwards).
  assert.equal(code, 0, `fixture did not exit cleanly (see HEADLESS_OZONE_FLAGS/shim wiring); output:\n${out}`);
});

test('t-2063 (Jim) NEGATIVE CONTROL: the SAME frame:true window, headless, WITHOUT the shim, crashes Electron (PC=0x0) — proving the shim (not the Ozone/SwiftShader flags alone) is what the real tests need',
  // The shim patches a Linux/Ozone-specific headless-rendering crash; Windows uses a
  // different GPU backend entirely (no Ozone/X11), so there is no equivalent crash to
  // prove a negative against (t-2154).
  { skip: process.platform === 'win32' ? 'the Ozone/X11 headless crash this proves a negative against is Linux-only' : false },
  async () => {
  const electronBin = require('electron');
  const smoke = path.join(__dirname, 'fixtures', 't2063-electron-smoke.cjs');
  // spawnHeadless (never spawnHeadlessElectron): the Ozone/SwiftShader flags, the private env, but NO -r <shim>
  const { HEADLESS_OZONE_FLAGS, spawnHeadless: spawnPlain } = require('./fixtures/t2063-headless-preflight.cjs');
  const child = spawnPlain(electronBin, [...HEADLESS_OZONE_FLAGS, smoke, '--no-sandbox']);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const { code, signal } = await new Promise((resolve) => {
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 15_000);
    child.on('exit', (c, s) => { clearTimeout(timer); resolve({ code: c, signal: s }); });
  });
  assert.ok(!out.includes('t2063 headless shim: active'), 'the shim must genuinely not have loaded in this control');
  assert.ok(signal === 'SIGSEGV' || (code !== 0 && code !== null), `expected a crash without the shim, got code=${code} signal=${signal}; output:\n${out}`);
});
