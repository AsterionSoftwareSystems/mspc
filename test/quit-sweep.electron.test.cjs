'use strict';
/**
 * Regression test for TWO Windows quit bugs, exercised through the app's real
 * quit flow (see test/fixtures/quit-sweep-main.cjs for the full story):
 *
 * 1. The process-tree leak (276f782): PtyManager.killAll() deferred its
 *    `taskkill /T /F` backstop 4s on an unref'd timer, but the quit path exits
 *    the main process ~1.2s after killAll, so the sweep never ran and agent
 *    trees survived the app. Pre-fix, the recorded PIDs outlive Electron and
 *    the survivor assertion fails.
 * 2. The quit hang: in the real app, quitting teardownAndQuit-style with a
 *    window still open, plus will-quit's preventDefault-and-flush deferral,
 *    left Electron's internal is-quitting state wedged — a re-entrant
 *    app.quit() finisher was a silent no-op and the main process idled
 *    forever. The fix finishes with app.exit(0); the fixture runs that same
 *    flow and this test requires a clean exit 0 within the timeout. (The
 *    wedge itself only reproduces with the full app, so this guards the fixed
 *    pattern completing rather than red/green-reproducing the hang.)
 *
 * Both bugs live in the ELECTRON lifecycle (early exit killing unref'd timers;
 * quit state machine interleaving) and node-pty here is rebuilt for Electron's
 * ABI — so this test launches the real Electron binary with the fixture as its
 * main script, then asserts the fixture exited 0 and every recorded PID died.
 *
 * Self-contained — run with `node test/quit-sweep.electron.test.cjs` (mirrors
 * test/proc-kill.test.cjs). The win32 path uses no framework: it asserts and
 * throws. node:test appears for ONE reason, off win32, and t-722 is why: this
 * file is Windows-only by nature, and it used to bow out with process.exit(0),
 * which node counts as the file passing. It now registers a SKIP instead, so
 * the line says it did not run rather than claiming it ran and was fine.
 */

const assert = require('node:assert');
const test = require('node:test'); // t-722: only to REGISTER the non-win32 skip; the win32 path stays framework-free
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

// t-722: a REGISTERED SKIP, never process.exit(0). Exiting here left the FILE as the only unit node had to
// count, and a file that exits 0 having registered nothing is reported as `ok 1 - test/quit-sweep.electron.
// test.cjs` -- one PASS standing for assertions that never ran. That is worse than no guard at all: an absent
// guard is visibly absent, while a dead one occupies the place where a missing result would have been noticed,
// and it adds its +1 to the baseline we sign pairs against. A declared skip is information; a fabricated pass
// is disinformation. The skip reason names the platform so the line says WHY it did not run, not merely that
// it did not.
if (process.platform !== 'win32') {
  test(
    'quit-sweep: the synchronous quit sweep is Windows-only (POSIX quits HUP the group via pty closure)',
    { skip: `not win32 (this run: ${process.platform})` },
    () => {}
  );
  return; // CommonJS top-level return: nothing below applies off win32
}

// From plain Node (not inside Electron), the electron package exports the
// path to the Electron executable.
const electronBin = require('electron');
assert.strictEqual(typeof electronBin, 'string', 'expected electron package to export the binary path');

const fixture = path.join(__dirname, 'fixtures', 'quit-sweep-main.cjs');
const pidFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'quit-sweep-')), 'pids.json');

function isAlive(pid) {
  const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], { encoding: 'utf8' });
  return out.includes(`"${pid}"`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * spawn(electronBin, ...), retrying a transient EBUSY/EPERM on the binary itself: a
 * freshly-extracted Electron .exe can be briefly locked by Windows Defender's real-time
 * scan before its first run, well before anything in this repo's own code executes, so
 * this has nothing to do with the app under test (t-2155). require('electron') above
 * extracts a ~150MB binary synchronously on a cache miss, and scanning a file that size
 * can run well past a couple of seconds -- up to 12 tries, 2s apart (24s of backoff,
 * still far under this file's own 60s fixture timeout below).
 */
async function spawnElectronRetrying(args, opts, attempts = 12, delayMs = 2000) {
  for (let i = 1; ; i++) {
    // spawn() usually reports an OS-level failure asynchronously via 'error', but a try/catch
    // is still needed here: a first real run on Windows CI failed instantly (no observable
    // retry delay at all), consistent with this specific EBUSY surfacing as a SYNCHRONOUS throw
    // from spawn() itself on this runner rather than the documented async event.
    let settled;
    try {
      const child = spawn(electronBin, args, opts);
      settled = await new Promise((resolve) => {
        child.once('error', (err) => resolve({ ok: false, err }));
        child.once('spawn', () => resolve({ ok: true }));
      });
      if (settled.ok) return child;
    } catch (err) {
      settled = { ok: false, err };
    }
    const transient = settled.err && (settled.err.code === 'EBUSY' || settled.err.code === 'EPERM');
    if (!transient || i >= attempts) throw settled.err;
    await sleep(delayMs);
  }
}

(async () => {
  // t-2063: NOT switched to the Linux-shaped allowlist helper here on
  // purpose — this file only ever reaches this line on an ACTUAL win32
  // platform (the early return above), where DISPLAY/WAYLAND_DISPLAY do not
  // exist at all, so t-2063's actual concern does not apply; a generic
  // Linux allowlist (PATH/HOME/LANG/TMPDIR) could easily be missing a
  // Windows-specific variable (APPDATA, USERPROFILE, SystemRoot, TEMP, ...)
  // this launch or node-pty's own Windows ABI genuinely needs, with no way
  // for this agent to verify that on a machine that cannot run Windows.
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; // must launch as Electron, not as Node

  try {
    const child = await spawnElectronRetrying([fixture, `--pid-file=${pidFile}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
      windowsHide: true
    });
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });

    const exitCode = await new Promise((resolve) => {
      const timeout = setTimeout(() => {
        // Hung fixture: reap it (and anything it spawned) so the TEST never leaks.
        try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { timeout: 10_000 }); } catch { /* gone */ }
        resolve('timeout');
      }, 60_000);
      child.on('exit', (code) => { clearTimeout(timeout); resolve(code); });
    });

    assert.notStrictEqual(exitCode, 'timeout', `electron fixture hung; output:\n${output}`);
    assert.ok(fs.existsSync(pidFile), `fixture never wrote the pid file; output:\n${output}`);
    const recorded = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
    assert.ok(!recorded.error, `fixture bailed: ${recorded.error}; output:\n${output}`);
    assert.strictEqual(exitCode, 0, `electron exited ${exitCode}; output:\n${output}`);
    assert.ok(recorded.pids.length >= 2, `expected root+descendant, saw: ${recorded.pids.join(',')}`);

    await sleep(500); // let the OS finish reaping what taskkill force-killed
    const survivors = recorded.pids.filter(isAlive);
    if (survivors.length) {
      // Clean up the leak before failing, so a red run doesn't strand processes.
      for (const pid of survivors) {
        try { execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { timeout: 10_000 }); } catch { /* gone */ }
      }
      assert.fail(`process tree survived Electron quit — leaked PIDs: ${survivors.join(',')} of ${recorded.pids.join(',')}`);
    }
    console.log(`  ok  quit sweep reaped the whole tree inside Electron (pids: ${recorded.pids.join(',')})`);
  } catch (e) {
    console.error(`FAIL  ${e.message}`);
    process.exit(1);
  }
})();
