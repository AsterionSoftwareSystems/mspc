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
