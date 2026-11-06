'use strict';
/**
 * t-570 guard, in REAL Electron: losing the window must not take the agents with
 * it (t-569: both fork deaths and the live 0.4.6's were window-all-closed →
 * teardownAndQuit after the window was lost without a user close).
 *
 * Launches test/fixtures/t570-window-guard-main.cjs (real node-pty, real windows,
 * the real windowGuard.ts and PtyManager.adoptOrphans) once per scenario:
 *   crash      a renderer crash → reloaded in the same window, the PTY alive
 *   destroy    the window destroyed without a close → a new window, the PTY alive,
 *              and the PTY's output now reaches the NEW window (adopted)
 *   cap        a second loss past the cap → the guard asks; the PTY is still alive
 *   user-quit  an explicit quit → the same teardown as before t-570 (PTY killed)
 *   unguarded  NEGATIVE CONTROL: the pre-t-570 handler on the same destroy kills
 *              the agent — so the guard is what keeps it alive
 * POSIX-only (the agent is /bin/sh).
 *
 * t-2063 (Kelly N2): every window this file's fixture creates runs headless, which forces frame:false on it
 * (test/fixtures/t2063-headless-shim.cjs) regardless of what the fixture itself asks for — Electron 43 crashes
 * (PC=0x0) on a FRAMED window under headless Ozone, so there is currently no way to run this real-Electron
 * suite with a framed window at all. The assertions here (events, PTY liveness, window count, output routing)
 * never depend on the frame either way, so this is not a gap in what t-570's guard logic itself is checked
 * against — but production's own main window (src/main/index.ts) IS framed by default, and that framed path
 * is simply never exercised by this suite, headless or otherwise. A regression specific to a FRAMED window
 * would not be caught here.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { ELECTRON_PROBE_MS, headlessWorksOnce, spawnHeadlessElectron } = require('./fixtures/t2063-headless-preflight.cjs');

if (process.platform === 'win32') {
  test('t570 guard: POSIX-only fixture (the agent is /bin/sh)', () => { assert.ok(true); });
} else {
  const electronBin = require('electron');
  const fixture = path.join(__dirname, 'fixtures', 't570-window-guard-main.cjs');
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

  // t-2063: :1 (this file's old DISPLAY default) is the human's own live
  // desktop, not a floor Xvfb — see test/fixtures/t2063-headless-preflight.cjs's
  // module doc. Checked once (memoized), every test below skips cleanly with
  // the real reason rather than ever falling back to a real display.
  // t-2063 (Jim): headless now actually works (Ozone + SwiftShader + the frame:false shim) — `electron: true`
  // probes it the SAME way run() below launches it, so the preflight's verdict actually predicts that launch.
  const preflight = () => headlessWorksOnce(electronBin, [fixture, '--mode=crash', '--no-sandbox'], {
    probeMs: ELECTRON_PROBE_MS, // t-2122: a launch budget, shared; 12s timed out under suite load
    readyPattern: /READY pty=/,
    electron: true
  });

  function run(mode, timeoutMs = 45_000) {
    return new Promise((resolve) => {
      // t-2063 G3: spawnHeadlessElectron (never a direct launch) is the one place allowed to build this env
      const child = spawnHeadlessElectron(electronBin, [fixture, `--mode=${mode}`, '--no-sandbox']);
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
      child.on('exit', (code, signal) => {
        clearTimeout(timer);
        const pid = Number((out.match(/READY pty=(\d+)/) || [])[1]) || 0;
        const line = out.split('\n').find((l) => l.startsWith('RESULT '));
        let res = null;
        try { res = line ? JSON.parse(line.slice('RESULT '.length)) : null; } catch { res = null; }
        setTimeout(() => {
          const ptyAliveAfterExit = pid ? alive(pid) : false;
          if (pid && ptyAliveAfterExit) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
          resolve({ code, signal, out, pid, res, ptyAliveAfterExit });
        }, 400);
      });
    });
  }

  test('t570 guard: a renderer crash is reloaded in the same window and the agent lives on', async (t) => {
    const pre = await preflight();
    if (!pre.ok) return t.skip(`headless not confirmed working (t-2063): ${pre.reason}`);
    const r = await run('crash');
    assert.ok(r.res, `no RESULT; output:\n${r.out}`);
    assert.ok(r.res.events.some((e) => e.startsWith('gone:')), `no render-process-gone seen; output:\n${r.out}`);
    assert.ok(r.res.events.includes('renderer:reload'), `the renderer was not reloaded; output:\n${r.out}`);
    assert.strictEqual(r.res.ptyAlive, true, `the agent died with the renderer; output:\n${r.out}`);
    assert.strictEqual(r.res.windows, 1);
    assert.strictEqual(r.res.sameWindow, true);
    assert.strictEqual(r.code, 0, `fixture exit ${r.code}; output:\n${r.out}`);
  });

  test('t570 guard: a window lost without a user close is recreated, the agent lives on and its output reaches the new window', async (t) => {
    const pre = await preflight();
    if (!pre.ok) return t.skip(`headless not confirmed working (t-2063): ${pre.reason}`);
    const r = await run('destroy');
    assert.ok(r.res, `no RESULT; output:\n${r.out}`);
    assert.ok(r.res.events.includes('all-closed:recreate:window-lost-with-agents'), `not recreated; output:\n${r.out}`);
    assert.ok(r.res.events.includes('adopted:1'), `the new window did not adopt the orphaned agent; output:\n${r.out}`);
    assert.strictEqual(r.res.ptyAlive, true, `the agent was killed; output:\n${r.out}`);
    assert.strictEqual(r.res.windows, 1);
    assert.strictEqual(r.res.newWindowGotOutput, true, `the agent's output never reached the new window; output:\n${r.out}`);
    assert.ok(!r.res.events.includes('teardown'), 'no teardown');
  });

  test('t570 guard: past the recovery cap the guard asks — the agent is still alive, never a silent kill', async (t) => {
    const pre = await preflight();
    if (!pre.ok) return t.skip(`headless not confirmed working (t-2063): ${pre.reason}`);
    const r = await run('cap');
    assert.ok(r.res, `no RESULT; output:\n${r.out}`);
    const closed = r.res.events.filter((e) => e.startsWith('all-closed:'));
    assert.deepStrictEqual(closed, ['all-closed:recreate:window-lost-with-agents', 'all-closed:ask:recovery-cap'], `output:\n${r.out}`);
    assert.strictEqual(r.res.ptyAlive, true, `the agent was killed at the cap; output:\n${r.out}`);
    assert.ok(!r.res.events.includes('teardown'), 'no teardown without the user saying so');
  });

  test('t570 guard: an explicit quit tears down exactly as before — the agent is stopped and the app exits 0', async (t) => {
    const pre = await preflight();
    if (!pre.ok) return t.skip(`headless not confirmed working (t-2063): ${pre.reason}`);
    const r = await run('user-quit');
    assert.ok(r.res, `no RESULT; output:\n${r.out}`);
    assert.ok(r.res.events.includes('all-closed:teardown:explicit-quit'), `output:\n${r.out}`);
    assert.ok(r.res.events.includes('teardown'));
    assert.strictEqual(r.code, 0, `exit ${r.code}; output:\n${r.out}`);
    assert.strictEqual(r.ptyAliveAfterExit, false, `the agent survived an explicit quit; output:\n${r.out}`);
  });

  test('t570 guard NEGATIVE CONTROL: the pre-t-570 handler kills the agent on the same window loss', async (t) => {
    const pre = await preflight();
    if (!pre.ok) return t.skip(`headless not confirmed working (t-2063): ${pre.reason}`);
    const r = await run('unguarded');
    assert.ok(r.res, `no RESULT; output:\n${r.out}`);
    assert.ok(r.res.events.includes('all-closed:unguarded') && r.res.events.includes('teardown'), `output:\n${r.out}`);
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.ptyAliveAfterExit, false, 'without the guard the floor is torn down — the bug t-570 fixes');
  });
}
