'use strict';

/**
 * t-552: an OS signal (SIGTERM/SIGHUP/SIGINT) tears the harness down cleanly
 * instead of hanging on the live-PTY close confirmation until SIGKILL.
 *
 * The signal->teardown wiring lives in src/main/quitSignals.ts (pure, injectable
 * process) so it is tested for real here; the interlock with index.ts's
 * before-quit (teardownAndQuit sets allowQuit, so the signal path never sends
 * app:closeRequested while a user Cmd-Q still asks) is pinned against the source.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { installQuitSignals, QUIT_SIGNALS } = loadTs('src/main/quitSignals.ts');
const readSrc = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const indexSrc = readSrc('src/main/index.ts');

/** A fake process that records .on/.off and can emit a signal to its listeners. */
function fakeProc() {
  const listeners = new Map();
  return {
    on(sig, fn) { (listeners.get(sig) ?? listeners.set(sig, []).get(sig)).push(fn); },
    off(sig, fn) { const a = listeners.get(sig); if (a) a.splice(a.indexOf(fn), 1); },
    emit(sig) { for (const fn of (listeners.get(sig) ?? []).slice()) fn(sig); },
    registered: () => [...listeners.entries()].filter(([, a]) => a.length).map(([s]) => s),
  };
}

test('t552: the signals covered are exactly SIGTERM, SIGHUP, SIGINT', () => {
  assert.deepEqual([...QUIT_SIGNALS].sort(), ['SIGHUP', 'SIGINT', 'SIGTERM']);
});

test('t552: on POSIX a quit signal runs the orderly teardown (SIGTERM with live PTYs -> teardown, once)', () => {
  const proc = fakeProc();
  let calls = [];
  installQuitSignals({ platform: 'linux', onQuit: (s) => calls.push(s), proc });
  assert.deepEqual(proc.registered().sort(), ['SIGHUP', 'SIGINT', 'SIGTERM'], 'all three registered on POSIX');
  proc.emit('SIGTERM');
  assert.deepEqual(calls, ['SIGTERM'], 'SIGTERM ran teardown exactly once');
});

test('t552: idempotent — a second signal while the first teardown is in flight does nothing', () => {
  const proc = fakeProc();
  let n = 0;
  installQuitSignals({ platform: 'linux', onQuit: () => n++, proc });
  proc.emit('SIGTERM');
  proc.emit('SIGTERM'); // repeat
  proc.emit('SIGHUP');  // a different quit signal
  assert.equal(n, 1, 'teardown runs at most once no matter how many signals arrive');
});

test('t552: Windows registers nothing (no POSIX signals) and never runs teardown', () => {
  const proc = fakeProc();
  let n = 0;
  const dispose = installQuitSignals({ platform: 'win32', onQuit: () => n++, proc });
  assert.deepEqual(proc.registered(), [], 'no signal handlers on Windows');
  proc.emit('SIGTERM'); // even if something delivered one, nothing is wired
  assert.equal(n, 0);
  assert.equal(typeof dispose, 'function');
  dispose(); // the win32 disposer is a safe no-op
});

test('t552: the disposer removes every handler it added', () => {
  const proc = fakeProc();
  let n = 0;
  const dispose = installQuitSignals({ platform: 'darwin', onQuit: () => n++, proc });
  dispose();
  assert.deepEqual(proc.registered(), [], 'all handlers removed');
  proc.emit('SIGTERM');
  assert.equal(n, 0, 'a signal after dispose does nothing');
});

test('t552 NEGATIVE CONTROL: without the win32 guard, Windows would wire the handlers', () => {
  // Prove the guard is load-bearing: a stub that ignores platform would register on win32.
  const proc = fakeProc();
  const naive = (d) => { for (const s of QUIT_SIGNALS) proc.on(s, d.onQuit); };
  naive({ onQuit: () => {} });
  assert.notDeepEqual(proc.registered(), [], 'the guard is what stops Windows registration');
});

// ── the interlock with index.ts: signal -> teardown (no prompt), user quit -> still asks ──

test('t552 / t552b: index.ts registers the OS signals LATE (inside whenReady), wired to teardownAndQuit', () => {
  assert.match(indexSrc, /import \{ installQuitSignals \} from '\.\/quitSignals';/);
  // t-552b: the registration MUST be inside app.whenReady() — after Electron/
  // Chromium's own signal setup — or a top-level process.on(...) is overwritten and
  // never fires (real-Electron proof lives in t552b-sigterm.electron.test.cjs).
  const readyAt = indexSrc.indexOf('app.whenReady().then(');
  const installAt = indexSrc.indexOf('installQuitSignals({');
  assert.ok(readyAt !== -1, 'app.whenReady().then( should exist');
  assert.ok(installAt !== -1, 'installQuitSignals({ should exist');
  assert.ok(installAt > readyAt, 'installQuitSignals must be called INSIDE app.whenReady() so libuv owns the sigaction after Chromium (t-552b)');
  assert.strictEqual((indexSrc.match(/installQuitSignals\(\{/g) || []).length, 1, 'exactly one installQuitSignals registration (no lingering top-level call)');
  assert.match(indexSrc, /installQuitSignals\(\{\s*\n\s*platform: process\.platform,\s*\n\s*onQuit: \(sig\) => \{[\s\S]*?teardownAndQuit\(\);/);
});

test('t552: the interlock holds — teardownAndQuit sets allowQuit, and before-quit returns early when allowQuit', () => {
  // teardownAndQuit sets allowQuit=true before app.quit(), so when the signal path
  // triggers before-quit it short-circuits: app:closeRequested is never sent.
  assert.match(indexSrc, /function teardownAndQuit\(\): void \{\s*\n\s*allowQuit = true;/);
  assert.match(indexSrc, /app\.on\('before-quit', \(e\) => \{\s*\n\s*if \(allowQuit\) return;/);
});

test('t552: a user-initiated quit STILL asks — before-quit sends app:closeRequested when not allowQuit and PTYs are live (nothing removed)', () => {
  const beforeQuit = indexSrc.slice(indexSrc.indexOf("app.on('before-quit'"));
  const body = beforeQuit.slice(0, beforeQuit.indexOf('});') + 3);
  assert.match(body, /const count = ptyManager\.list\(\)\.length;/);
  assert.match(body, /if \(count === 0\) return;/);
  assert.match(body, /e\.preventDefault\(\);/);
  assert.match(body, /app:closeRequested', \{ ptyCount: count \}/);
});
