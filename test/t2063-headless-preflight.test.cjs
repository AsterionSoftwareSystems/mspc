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
const { headlessEnv, headlessWorks, resetHeadlessPreflightMemoForTests } = require('./fixtures/t2063-headless-preflight.cjs');

test.beforeEach(() => resetHeadlessPreflightMemoForTests());

test('t-2063: headlessEnv never carries DISPLAY/WAYLAND_DISPLAY/XDG_RUNTIME_DIR/DBUS_SESSION_BUS_ADDRESS, whatever process.env holds', () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { DISPLAY: ':1', WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/user/1000', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' });
    const env = headlessEnv();
    for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']) {
      assert.ok(!(k in env), `${k} leaked into headlessEnv()`);
    }
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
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

test('t-2063: a process that HANGS (no exit) within the probe window is NOT a pass, without expectRunning', async () => {
  const r = await headlessWorks(process.execPath, [probeScript, 'hang'], { probeMs: 1500 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /no result within/);
});

test('t-2063: the SAME still-running process IS a pass when expectRunning:true (the real .electron.test.cjs shape)', async () => {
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

test('t-2063 G4: spawnOpts.env can never override the safe env — the caller’s DISPLAY never reaches the child (mutant: `{ env, ...spawnOpts }` order)', async () => {
  const child = spawnHeadless(process.execPath, ['-e', "console.log('DISPLAY='+JSON.stringify(process.env.DISPLAY))"], {}, { env: { DISPLAY: ':9' } });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 0, `probe did not exit cleanly; output: ${out}`);
  assert.match(out, /DISPLAY=undefined/, `the caller's spawnOpts.env.DISPLAY must never win over spawnHeadless's own safe env; saw: ${out.trim()}`);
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
