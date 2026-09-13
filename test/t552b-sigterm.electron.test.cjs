'use strict';
/**
 * t-552b — a real-Electron regression test: an OS quit signal (SIGTERM) to the
 * main process tears the harness down cleanly instead of hanging on the live-PTY
 * close prompt until SIGKILL.
 *
 * t-552 wired process.on('SIGTERM') → teardownAndQuit but registered it at module
 * top level; in real Electron 43 on Linux, Electron/Chromium installs its own
 * signal handler that turns SIGTERM into an internal app.quit() and NEVER delivers
 * the signal to Node, so the handler never fired and `kill -TERM` hung on
 * before-quit's live-PTY prompt (restart #33). The unit test (t552-quit-signals)
 * injected a fake `process` and so could not see this. t-552b registers the
 * signals LATE — inside app.whenReady(), the sole registration after Chromium's
 * setup — so libuv owns the sigaction and Node sees the signal.
 *
 * This launches the REAL Electron binary with test/fixtures/t552b-sigterm-main.cjs
 * (which mirrors index.ts's quit handlers, loads the real installQuitSignals, and
 * spawns a real PTY) in two modes and pins the discrimination:
 *   fixed  → SIGTERM → clean exit 0, PTY reaped (the DONE requirement).
 *   broken → SIGTERM → hangs (nobody answers the prompt) — the negative control
 *            proving the late registration is load-bearing.
 *
 * POSIX-only by nature (Windows has no these signals; installQuitSignals registers
 * nothing there). Signals are delivered to the main process, so node-pty is the
 * real Electron-ABI build — hence a real-Electron launch, not plain Node.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { spawn } = require('node:child_process');

if (process.platform === 'win32') {
  test('t552b: POSIX-only — Windows delivers no SIGTERM/SIGHUP/SIGINT, so nothing to register', () => {
    assert.ok(true);
  });
} else {
  const electronBin = require('electron');
  assert.strictEqual(typeof electronBin, 'string', 'electron package should export the binary path');
  const fixture = path.join(__dirname, 'fixtures', 't552b-sigterm-main.cjs');

  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

  // Launch the fixture, wait for READY, send `signal`, and observe up to budgetMs.
  // Always reaps the Electron tree and the PTY so a run never strands processes.
  function runFixture({ mode, signal, budgetMs }) {
    return new Promise((resolve) => {
      const ptyFile = path.join(os.tmpdir(), `t552b-${mode}-${process.pid}-${Math.random().toString(36).slice(2)}.txt`);
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE; // launch as Electron, not as Node
      env.DISPLAY = env.DISPLAY || ':1';
      const child = spawn(electronBin, [fixture, `--mode=${mode}`, `--pty-file=${ptyFile}`, '--no-sandbox', '--disable-gpu'],
        { env, stdio: ['ignore', 'pipe', 'pipe'] });

      let out = '';
      let signalled = false;
      let settled = false;

      const readPty = () => { try { return parseInt(fs.readFileSync(ptyFile, 'utf8'), 10); } catch { return null; } };
      const cleanup = (pid) => { if (pid && alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } try { fs.unlinkSync(ptyFile); } catch { /* gone */ } };

      const onData = (d) => {
        out += d;
        if (!signalled && /READY pty=/.test(out)) {
          signalled = true;
          setTimeout(() => { try { child.kill(signal); } catch { /* already gone */ } }, 300);
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);

      const budget = setTimeout(() => {
        if (settled) return;
        settled = true;
        // Still running after the budget → it HUNG. Record the PTY's liveness at
        // the hang (a broken teardown leaves it alive), then reap everything.
        const ptyPid = readPty();
        const ptyAliveAtHang = ptyPid ? alive(ptyPid) : false;
        try { child.kill('SIGKILL'); } catch { /* gone */ }
        setTimeout(() => { cleanup(ptyPid); resolve({ hung: true, code: null, out, ptyPid, ptyAliveAtHang }); }, 400);
      }, budgetMs);

      child.on('exit', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(budget);
        // Let the OS finish reaping the PTY the fixture's teardown just killed.
        setTimeout(() => {
          const ptyPid = readPty();
          const ptyAliveAfter = ptyPid ? alive(ptyPid) : false;
          cleanup(ptyPid);
          resolve({ hung: false, code, out, ptyPid, ptyAliveAfter });
        }, 400);
      });
    });
  }

  test('t552b: SIGTERM with a live PTY runs the orderly teardown — clean exit 0, no prompt, PTY reaped', async () => {
    const r = await runFixture({ mode: 'fixed', signal: 'SIGTERM', budgetMs: 15_000 });
    assert.ok(!r.hung, `fixed mode hung on SIGTERM (should tear down); output:\n${r.out}`);
    assert.strictEqual(r.code, 0, `expected clean exit 0; got ${r.code}; output:\n${r.out}`);
    assert.ok(/onQuit\(SIGTERM\)/.test(r.out), `installQuitSignals onQuit never fired; output:\n${r.out}`);
    assert.ok(r.ptyPid, `fixture never reported a PTY pid; output:\n${r.out}`);
    assert.strictEqual(r.ptyAliveAfter, false, `the PTY survived the quit (pid ${r.ptyPid}); output:\n${r.out}`);
  });

  test('t552b NEGATIVE CONTROL: registering at module top level (t-552 first cut) hangs on SIGTERM — the late registration is load-bearing', async () => {
    const r = await runFixture({ mode: 'broken', signal: 'SIGTERM', budgetMs: 6_000 });
    assert.ok(r.hung, `broken mode should hang (Chromium eats the signal, before-quit prompts) but it exited code ${r.code}; output:\n${r.out}`);
    // NOT asserted (would flake): whether the PTY is still alive at the hang. In
    // broken mode SIGTERM still reaches Chromium's quit path (app.quit → before-quit),
    // and Chromium can begin tearing subsystems down — HUP-ing the PTY — before the
    // before-quit preventDefault re-parks the app "hung". So the PTY's survival at the
    // 6s mark is a timing race (worse under load), independent of the claim. `r.hung`
    // + no onQuit + the before-quit prompt below prove the negative control fully:
    // the top-level registration never ran the teardown, so the quit hangs on the
    // live-PTY prompt. (r.ptyAliveAtHang is still returned, for diagnostics only.)
    assert.ok(/before-quit: preventDefault \+ prompt/.test(r.out), `expected the fallthrough to before-quit's prompt; output:\n${r.out}`);
    assert.ok(!/onQuit\(SIGTERM\)/.test(r.out), `broken mode should NOT have run onQuit (Node never saw the signal); output:\n${r.out}`);
  });
}
