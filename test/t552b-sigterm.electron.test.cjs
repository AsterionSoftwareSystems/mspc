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
const { ELECTRON_PROBE_MS, headlessWorksOnce, spawnHeadlessElectron } = require('./fixtures/t2063-headless-preflight.cjs');

if (process.platform === 'win32') {
  test('t552b: POSIX-only — Windows delivers no SIGTERM/SIGHUP/SIGINT, so nothing to register', () => {
    assert.ok(true);
  });
} else {
  const electronBin = require('electron');
  assert.strictEqual(typeof electronBin, 'string', 'electron package should export the binary path');
  const fixture = path.join(__dirname, 'fixtures', 't552b-sigterm-main.cjs');

  // t-2063: :1 (what this file used to default DISPLAY to) is the human's own
  // live desktop, not a floor Xvfb — see test/fixtures/t2063-headless-preflight.cjs's
  // module doc. Every test below checks this ONCE (memoized) and skips cleanly, with the
  // real reason, rather than ever falling back to a real display.
  // t-2063 (Jim): headless now actually works (Ozone + SwiftShader + the frame:false shim) —
  // `electron: true` probes it the SAME way attemptFixture below launches it.
  const preflight = () => headlessWorksOnce(electronBin, [fixture, '--mode=fixed', '--no-sandbox'], {
    probeMs: ELECTRON_PROBE_MS, // t-2122: a launch budget, shared; 12s timed out under suite load
    readyPattern: /READY pty=/,
    electron: true
  });

  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

  // t-567 (Stanley's diagnosis, kelly-mtyi68ku / kevin-mtwyqtsq): a SECOND flake mode,
  // independent of the ptyAliveAtHang race 6cb0a54 removed. The old code used ONE
  // `budgetMs` timer covering BOTH "wait for the Electron process to reach READY" and
  // "wait for it to react to the signal" — started the instant the child was spawned.
  // Under machine load (a full-suite run, or just another agent's concurrent heavy job —
  // measured: this reproduces even running this file ALONE, not only under this file's
  // own suite-mates), real Electron can take longer than that shared budget just to boot;
  // READY never arrives, the signal is never sent, and the run still fell through to the
  // hang branch — asserting the HANG CLAIM (`before-quit: preventDefault + prompt`)
  // against a fixture that was never actually signalled. That is a false failure of the
  // wrong claim, not a real hang.
  //
  // Fix: two independent phases with two independent timers. Phase 1 waits for READY on
  // its own generous `readyTimeoutMs` (launch is a one-time OS/Electron cost, not part of
  // the signal-handling claim, so it gets real headroom); only once READY is seen does the
  // signal get sent and does phase 2's `budgetMs` hang-detection window start. If READY
  // never arrives, that is reported as `neverReady: true` — a distinct, honestly-labelled
  // environment/launch problem — instead of being silently folded into `hung: true`.
  // t-552c (evidence: kevin-mtwyqtsq's loaded full-suite runs and Stanley's
  // independent measurement, 2026-09-14 — failing subtests timed out at exactly
  // ~25.5s with EMPTY captured output, i.e. a true launch stall, not a partial
  // boot; Kelly saw 0 failures in 5 runs, Stanley 2-of-3, Kevin 2-in-1-pass —
  // consistent with launch starvation that bites only once this session's 3
  // heavy build/suite slots are ALL busy, never when the machine is otherwise
  // idle). 25s was generous for a lightly-loaded machine but not for Electron
  // booting under 3-way heavy contention. Two independent hardenings, per god's
  // t-552c dispatch, neither weakening the actual signal-handling claim (both
  // only affect whether phase 1 — reaching READY — succeeds before phase 2's
  // hang-detection budget is even allowed to start):
  //   1. readyTimeoutMs raised to 75s (god's suggested 60-90s range).
  //   2. ONE relaunch attempt if READY is still never reached — a genuinely
  //      starved launch is not "reject this run's claim", it is "try booting
  //      again"; only the neverReady path retries, never the hang/exit-code
  //      assertions the tests actually pin, so a real hang still fails first try.
  function attemptFixture({ mode, signal, budgetMs, readyTimeoutMs }) {
    return new Promise((resolve) => {
      const ptyFile = path.join(os.tmpdir(), `t552b-${mode}-${process.pid}-${Math.random().toString(36).slice(2)}.txt`);
      // t-2063 G3: spawnHeadlessElectron (never a direct launch) is the one place allowed to build this env
      const child = spawnHeadlessElectron(electronBin, [fixture, `--mode=${mode}`, `--pty-file=${ptyFile}`, '--no-sandbox']);

      let out = '';
      let signalled = false;
      let settled = false;
      let hangTimer = null;

      const readPty = () => { try { return parseInt(fs.readFileSync(ptyFile, 'utf8'), 10); } catch { return null; } };
      const cleanup = (pid) => { if (pid && alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } try { fs.unlinkSync(ptyFile); } catch { /* gone */ } };
      const settle = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(readyTimer);
        clearTimeout(hangTimer);
        resolve(result);
      };

      // Phase 1: the fixture must reach READY within readyTimeoutMs, or this is a
      // launch/environment problem — reported as such, not as the hang under test.
      const readyTimer = setTimeout(() => {
        const ptyPid = readPty();
        try { child.kill('SIGKILL'); } catch { /* gone */ }
        setTimeout(() => { cleanup(ptyPid); settle({ neverReady: true, hung: false, code: null, out }); }, 400);
      }, readyTimeoutMs);

      const onData = (d) => {
        out += d;
        if (!signalled && /READY pty=/.test(out)) {
          signalled = true;
          clearTimeout(readyTimer);
          setTimeout(() => {
            try { child.kill(signal); } catch { /* already gone */ }
            // Phase 2: the signal is sent — NOW the hang-detection budget starts.
            hangTimer = setTimeout(() => {
              // Still running after the budget → it HUNG. Record the PTY's liveness at
              // the hang (a broken teardown leaves it alive), then reap everything.
              const ptyPid = readPty();
              const ptyAliveAtHang = ptyPid ? alive(ptyPid) : false;
              try { child.kill('SIGKILL'); } catch { /* gone */ }
              setTimeout(() => { cleanup(ptyPid); settle({ hung: true, code: null, out, ptyPid, ptyAliveAtHang }); }, 400);
            }, budgetMs);
          }, 300);
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);

      child.on('exit', (code) => {
        if (settled) return;
        // Let the OS finish reaping the PTY the fixture's teardown just killed.
        setTimeout(() => {
          const ptyPid = readPty();
          const ptyAliveAfter = ptyPid ? alive(ptyPid) : false;
          cleanup(ptyPid);
          settle({ hung: false, code, out, ptyPid, ptyAliveAfter });
        }, 400);
      });
    });
  }

  async function runFixture({ mode, signal, budgetMs, readyTimeoutMs = 75_000 }) {
    const first = await attemptFixture({ mode, signal, budgetMs, readyTimeoutMs });
    if (!first.neverReady) return first; // a real result (hung or exited) — no retry, ever
    return attemptFixture({ mode, signal, budgetMs, readyTimeoutMs }); // one relaunch, launch-starvation only
  }

  test('t552b: SIGTERM with a live PTY runs the orderly teardown — clean exit 0, no prompt, PTY reaped', async (t) => {
    const pre = await preflight();
    if (!pre.ok) return t.skip(`headless not confirmed working (t-2063): ${pre.reason}`);
    const r = await runFixture({ mode: 'fixed', signal: 'SIGTERM', budgetMs: 15_000 });
    assert.ok(!r.neverReady, `fixture never reached READY (environment/launch problem, not the claim under test); output:\n${r.out}`);
    assert.ok(!r.hung, `fixed mode hung on SIGTERM (should tear down); output:\n${r.out}`);
    assert.strictEqual(r.code, 0, `expected clean exit 0; got ${r.code}; output:\n${r.out}`);
    assert.ok(/onQuit\(SIGTERM\)/.test(r.out), `installQuitSignals onQuit never fired; output:\n${r.out}`);
    assert.ok(r.ptyPid, `fixture never reported a PTY pid; output:\n${r.out}`);
    assert.strictEqual(r.ptyAliveAfter, false, `the PTY survived the quit (pid ${r.ptyPid}); output:\n${r.out}`);
  });

  test('t552b NEGATIVE CONTROL: registering at module top level (t-552 first cut) hangs on SIGTERM — the late registration is load-bearing', async (t) => {
    const pre = await preflight();
    if (!pre.ok) return t.skip(`headless not confirmed working (t-2063): ${pre.reason}`);
    const r = await runFixture({ mode: 'broken', signal: 'SIGTERM', budgetMs: 6_000 });
    assert.ok(!r.neverReady, `fixture never reached READY (environment/launch problem, not the hang claim under test); output:\n${r.out}`);
    // t-567 (god's decision, on kevin-mtwyqtsq's 10x data): the MANDATORY invariant is
    // narrower than it used to be. What the negative control must prove is that without
    // the fix, the signal never reaches Node's orderly teardown and the app doesn't exit —
    // that's exactly `r.hung` + "onQuit never ran". Both are deterministic: `r.hung` is
    // "still running after the budget" (a fact, not a log-text guess) and `onQuit` only
    // ever gets logged by installQuitSignals' own handler, which broken mode's top-level
    // registration cannot reach (Chromium's own SIGTERM handler overwrote it, so Node
    // never saw the signal at all).
    assert.ok(r.hung, `broken mode should hang (Chromium eats the signal, before-quit prompts) but it exited code ${r.code}; output:\n${r.out}`);
    assert.ok(!/onQuit\(SIGTERM\)/.test(r.out), `broken mode should NOT have run onQuit (Node never saw the signal); output:\n${r.out}`);
    // NOT asserted (dropped by t-567 — this line used to be the mandatory assertion at
    // :119, the flake mode 6cb0a54 didn't reach): whether the fixture ever got as far as
    // before-quit's live-PTY prompt. A 10x-alone measurement (2026-09-13) showed the app
    // can genuinely stall BEFORE before-quit fires at all — SIGTERM handed to Chromium's
    // own internal quit path can itself never progress that far within the budget, with
    // no other load on the machine.
    // So this line is not a reliable invariant of "the fix is missing" — only of interest
    // when it happens to show up. Also NOT asserted (6cb0a54): whether the PTY is still
    // alive at the hang, for the same reason (Chromium can HUP it while tearing down before
    // the prompt re-parks the app "hung"). Both stay in the log as color, never a gate.
    console.log(`  (info, not asserted) reached before-quit's live-PTY prompt: ${/before-quit: preventDefault \+ prompt/.test(r.out)}`);
  });
}
