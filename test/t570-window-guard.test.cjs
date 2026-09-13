'use strict';

/**
 * t-570 guard: unit tests for src/main/windowGuard.ts and the new exit-log
 * records, plus pins for how index.ts / pty.ts wire them. The real-Electron proof
 * (a crashed renderer reloaded, a destroyed window recreated with its agent alive
 * and its output delivered) is test/t570-window-guard.electron.test.cjs.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { createWindowGuard, DEFAULT_MAX_RECOVERIES, DEFAULT_WINDOW_MS } = loadTs('src/main/windowGuard.ts');
const { createExitLog } = loadTs('src/main/exitLog.ts');
const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

function clock() {
  let t = 1_000_000;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

test('t570 guard: an explicit quit and a floor with no agents tear down exactly as before; macOS does nothing', () => {
  const g = createWindowGuard();
  assert.deepEqual(g.onAllClosed({ platform: 'linux', allowQuit: true, livePtys: 3 }), { action: 'teardown', reason: 'explicit-quit', attempt: 0 });
  assert.deepEqual(g.onAllClosed({ platform: 'linux', allowQuit: false, livePtys: 0 }), { action: 'teardown', reason: 'no-agents', attempt: 0 });
  assert.deepEqual(g.onAllClosed({ platform: 'win32', allowQuit: false, livePtys: 0 }), { action: 'teardown', reason: 'no-agents', attempt: 0 });
  assert.deepEqual(g.onAllClosed({ platform: 'darwin', allowQuit: false, livePtys: 3 }), { action: 'none', reason: 'darwin', attempt: 0 });
  assert.equal(g.recentRecoveries(), 0, 'none of these spends the recovery budget');
});

test('t570 guard: the last window lost with live agents and no quit is RECREATED, up to the cap — then the guard asks', () => {
  const c = clock();
  const g = createWindowGuard({ now: c.now });
  const lost = () => g.onAllClosed({ platform: 'linux', allowQuit: false, livePtys: 2 });
  for (let i = 1; i <= DEFAULT_MAX_RECOVERIES; i++) {
    assert.deepEqual(lost(), { action: 'recreate', reason: 'window-lost-with-agents', attempt: i });
  }
  assert.deepEqual(lost(), { action: 'ask', reason: 'recovery-cap', attempt: DEFAULT_MAX_RECOVERIES });
  // the budget slides: once the window passes, recoveries are allowed again
  c.advance(DEFAULT_WINDOW_MS);
  assert.equal(lost().action, 'recreate');
});

test('t570 guard: a crashed renderer is reloaded; a clean exit or a quit in progress is left alone', () => {
  const g = createWindowGuard();
  assert.deepEqual(g.onRendererGone({ allowQuit: false, reason: 'crashed' }), { action: 'reload', reason: 'renderer-crashed', attempt: 1 });
  assert.equal(g.onRendererGone({ allowQuit: false, reason: 'oom' }).action, 'reload');
  assert.deepEqual(g.onRendererGone({ allowQuit: false, reason: 'clean-exit' }), { action: 'none', reason: 'clean-exit', attempt: 0 });
  assert.deepEqual(g.onRendererGone({ allowQuit: true, reason: 'crashed' }), { action: 'none', reason: 'quitting', attempt: 0 });
});

test('t570 guard: renderer reloads and window recreations share ONE budget, so a crash loop of either kind stops', () => {
  const g = createWindowGuard({ maxRecoveries: 3 });
  assert.equal(g.onRendererGone({ allowQuit: false, reason: 'crashed' }).action, 'reload');
  assert.equal(g.onRendererGone({ allowQuit: false, reason: 'crashed' }).action, 'reload');
  assert.equal(g.onAllClosed({ platform: 'linux', allowQuit: false, livePtys: 1 }).action, 'recreate');
  assert.equal(g.onRendererGone({ allowQuit: false, reason: 'crashed' }).action, 'ask');
  assert.equal(g.onAllClosed({ platform: 'linux', allowQuit: false, livePtys: 1 }).action, 'ask');
});

test('t570 guard NEGATIVE CONTROL: the pre-t-570 rule would have torn down the live floor this guard keeps', () => {
  const before = ({ platform }) => (platform !== 'darwin' ? 'teardown' : 'none'); // the old window-all-closed
  const state = { platform: 'linux', allowQuit: false, livePtys: 2 };
  assert.equal(before(state), 'teardown', 'the old handler killed every agent here');
  assert.equal(createWindowGuard().onAllClosed(state).action, 'recreate');
});

test('t570 exit log: window-all-closed, recoveries, the cap, unresponsive windows and the teardown caller are all recorded', () => {
  const out = [];
  const log = [];
  const x = createExitLog({ writeStdout: (l) => out.push(l), appendLog: (e) => log.push(e), ptyCount: () => 2 });
  x.windowAllClosed({ allowQuit: false, livePtys: 2, action: 'recreate', reason: 'window-lost-with-agents', lastLoss: 'primary:destroyed-without-close' });
  x.windowRecovery({ how: 'recreate', trigger: 'primary:destroyed-without-close', attempt: 1, adopted: 2 });
  x.windowRecovery({ how: 'reload', trigger: 'renderer-crashed', attempt: 2 });
  x.windowRecovery({ how: 'ask', trigger: 'window-lost', attempt: 3 });
  x.windowEvent('unresponsive', 'primary');
  x.setInitiator('window-all-closed');
  x.teardown(2, 'at Object.<anonymous> (index.ts:5812) token=hunter2hunter2');
  assert.deepEqual(log.map((e) => e.kind), [
    'window-all-closed', 'window-recovered', 'window-recovered', 'window-recovery-capped', 'window-unresponsive', 'teardown'
  ]);
  assert.deepEqual(log[0], { kind: 'window-all-closed', action: 'recreate', reason: 'window-lost-with-agents', allowQuit: false, ptys: 2, lastLoss: 'primary:destroyed-without-close' });
  assert.equal(log[1].adopted, 2);
  assert.equal(log[5].initiator, 'window-all-closed');
  assert.equal(log[5].ptys, 2);
  assert.ok(!JSON.stringify(log[5]).includes('hunter2hunter2'), 'the caller frame is redacted like any other logged text');
  assert.match(out[0], /window-all-closed action=recreate reason=window-lost-with-agents allowQuit=false ptys=2 lastLoss=primary:destroyed-without-close/);
  assert.match(out[3], /asking the user, agents kept/);
});

// ── how index.ts / pty.ts wire it ────────────────────────────────────────────

const idx = src('src/main/index.ts');
const block = (from) => {
  const a = idx.indexOf(from);
  assert.notEqual(a, -1, `missing: ${from}`);
  const rest = idx.slice(a);
  return rest.slice(0, rest.indexOf('\n});') + 4);
};

test('t570 guard pins: window-all-closed asks the guard, recreates or asks, and only its teardown branch quits', () => {
  const b = block("app.on('window-all-closed'");
  assert.match(b, /windowGuard\.onAllClosed\(\{ platform: process\.platform, allowQuit, livePtys \}\)/);
  assert.match(b, /exitLog\.windowAllClosed\(/);
  assert.match(b, /if \(d\.action === 'recreate'\) \{\s*\n\s*createWindow\(\);/);
  assert.match(b, /if \(d\.action === 'ask'\) \{[\s\S]*?askAfterRepeatedWindowLoss\(null\);\s*\n\s*return;/);
  assert.match(b, /if \(d\.action !== 'teardown'\) return;/);
  assert.match(b, /exitLog\.setInitiator\('window-all-closed'\);\s*\n\s*teardownAndQuit\(\);\s*\n\}\);$/, 'the teardown branch is the old one, unchanged');
  assert.equal((b.match(/teardownAndQuit\(\)/g) || []).length, 1, 'no other branch tears down');
});

test('t570 guard pins: past the cap the user is asked; only an explicit "Quit" answer tears the floor down', () => {
  const b = block('function askAfterRepeatedWindowLoss(');
  assert.match(b, /dialog\.showMessageBox\(/);
  assert.match(b, /if \(response === 1\) \{ exitLog\.setInitiator\('user', 'window-lost-quit'\); teardownAndQuit\(\); return; \}/);
  assert.equal((b.match(/teardownAndQuit\(\)/g) || []).length, 1);
  assert.match(b, /\.catch\(\(\) => \{[\s\S]*?createWindow\(\);/, 'a failed dialog brings a window back, never kills');
});

test('t570 guard pins: every window reloads a crashed renderer through the guard and logs unresponsive/responsive', () => {
  const cw = idx.slice(idx.indexOf('function createWindow('), idx.indexOf('function openFloor('));
  assert.match(cw, /win\.webContents\.on\('render-process-gone', \(_e, details\) => \{[\s\S]*?windowGuard\.onRendererGone\(\{ allowQuit, reason: details\.reason \}\)[\s\S]*?win\.webContents\.reload\(\);/);
  assert.match(cw, /win\.on\('unresponsive', \(\) => exitLog\.windowEvent\('unresponsive'/);
  assert.match(cw, /win\.on\('responsive', \(\) => exitLog\.windowEvent\('responsive'/);
  assert.match(cw, /if \(!isFloor\) ptyManager\.attachWebContents\(wc\);\s*\n[\s\S]*?if \(!isFloor\) lastAdopted = ptyManager\.adoptOrphans\(wc\);/);
  assert.match(cw, /lastWindowLoss = `\$\{isFloor \? 'floor' : 'primary'\}:\$\{how\}`;/);
});

test('t570 guard pins: teardownAndQuit logs who called it, right after it records its own initiator', () => {
  assert.match(idx, /exitLog\.setInitiator\('teardownAndQuit'\);[^\n]*\n\s*exitLog\.teardown\(ptyManager\.list\(\)\.length, callerFrame\(\)\);/);
  // the t-552 / t-554 pins on teardownAndQuit's first lines still hold
  assert.match(idx, /function teardownAndQuit\(\): void \{\s*allowQuit = true;\s*quitGuard\.markClosing\(\);/);
});

test('t570 guard pins: a closed primary releases its agents and the next primary adopts only ownerless or dead-owner sessions', () => {
  const pty = src('src/main/pty.ts');
  assert.match(pty, /releaseOwner\(wc: WebContents\): number \{[\s\S]*?if \(s\.owner === wc\) \{ s\.owner = null; n\+\+; \}/);
  assert.match(pty, /adoptOrphans\(wc: WebContents\): number \{[\s\S]*?if \(s\.owner === wc\) continue;\s*\n\s*if \(s\.owner === null \|\| s\.owner\.isDestroyed\(\)\) \{ s\.owner = wc; n\+\+; \}/);
  const cw = idx.slice(idx.indexOf('function createWindow('), idx.indexOf('function openFloor('));
  assert.match(cw, /win\.on\('closed', \(\) => \{\s*\n(\s*\/\/[^\n]*\n)*\s*if \(!isFloor\) ptyManager\.releaseOwner\(wc\);/, 'only the PRIMARY releases — a floor must still find its own agents to stop them');
});
