'use strict';
/**
 * Electron main fixture for test/t570-window-guard.electron.test.cjs — runs INSIDE
 * real Electron (real node-pty, real BrowserWindow, a real renderer crash).
 *
 * Mirrors src/main/index.ts's t-570 wiring (the window-all-closed guard, the
 * render-process-gone reload, the primary adopting orphaned PTYs) using the REAL
 * src/main/windowGuard.ts and the REAL PtyManager.adoptOrphans. It spawns one
 * agent-like PTY that prints continuously, owned by the first window, then drives
 * one scenario on itself and prints `RESULT {json}`:
 *   crash      forcefullyCrashRenderer → the renderer is reloaded, same window, PTY alive
 *   destroy    win.destroy() (a window lost without a user close) → window-all-closed →
 *              a new window; the PTY lives on and its output reaches the NEW window
 *   cap        maxRecoveries=1, destroy twice → the second loss ASKS (PTY still alive)
 *   user-quit  an explicit quit (allowQuit, as confirmClose sets it) then close →
 *              the same teardown as before t-570: PTY killed, exit 0
 *   unguarded  NEGATIVE CONTROL: the pre-t-570 handler (window-all-closed → teardown)
 *              on the same destroy → the agent is killed and the app quits
 */
const { app, BrowserWindow } = require('electron');
const os = require('node:os');

// t-567: isolate BEFORE anything else touches userData (whenReady, the first
// BrowserWindow) — see test/fixtures/isolatedElectronUserData.cjs for why.
require('./isolatedElectronUserData.cjs').isolateFixtureUserData('t570');

const mode = process.argv.find((a) => a.startsWith('--mode='))?.slice('--mode='.length) || 'crash';
const log = (m) => { process.stdout.write(`[fixture:${mode}] ${m}\n`); };
const result = (o) => { process.stdout.write(`RESULT ${JSON.stringify({ mode, ...o })}\n`); };
const alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };

const loadTs = require('../load-ts.cjs');
const { createWindowGuard } = loadTs('src/main/windowGuard.ts');
const guard = createWindowGuard({ maxRecoveries: mode === 'cap' ? 1 : 3 });

let allowQuit = false;
let ptyManager = null;
let pid = 0;
let recreated = 0;
const events = [];

function teardownAndQuit() {
  allowQuit = true;
  events.push('teardown');
  result({ events, ptyAliveAtTeardown: alive(pid) });
  try { ptyManager && ptyManager.killAll(); } catch (e) { log(`killAll threw: ${e}`); }
  app.quit();
}

function createWindow() {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
  const wc = win.webContents;
  if (ptyManager) events.push(`adopted:${ptyManager.adoptOrphans(wc)}`);
  wc.on('render-process-gone', (_e, details) => {
    events.push(`gone:${details.reason}`);
    const d = guard.onRendererGone({ allowQuit, reason: details.reason });
    events.push(`renderer:${d.action}`);
    if (d.action === 'reload' && !win.isDestroyed()) wc.reload();
  });
  // Mirror index.ts: a closed primary releases its agents for the next one to adopt.
  win.on('closed', () => { if (ptyManager) events.push(`released:${ptyManager.releaseOwner(wc)}`); });
  win.loadURL('data:text/html,<html><body>t570</body></html>');
  return win;
}

app.on('window-all-closed', () => {
  if (mode === 'unguarded') { events.push('all-closed:unguarded'); teardownAndQuit(); return; }
  const livePtys = ptyManager ? ptyManager.list().length : 0;
  const d = guard.onAllClosed({ platform: process.platform, allowQuit, livePtys });
  events.push(`all-closed:${d.action}:${d.reason}`);
  if (d.action === 'recreate') { onRecreated(createWindow()); return; }
  if (d.action === 'ask') {
    // index.ts shows a dialog here; the fixture reports instead — the point is that
    // the agent is still alive when the user is asked.
    result({ events, ptyAlive: alive(pid), windows: BrowserWindow.getAllWindows().length });
    try { ptyManager.killAll(); } catch { /* gone */ }
    app.exit(0);
    return;
  }
  if (d.action === 'teardown') teardownAndQuit();
});

let flushed = false;
app.on('will-quit', (e) => {
  if (flushed) return;
  flushed = true;
  e.preventDefault();
  setTimeout(() => app.exit(0), 150);
});

setTimeout(() => {
  log('hard timeout');
  try { ptyManager && ptyManager.killAll(); } catch { /* gone */ }
  app.exit(7);
}, 40_000);

function onRecreated(win2) {
  recreated++;
  if (mode === 'cap' && recreated === 1) {
    // lose the recreated window too: past the cap (1) the guard must ask
    win2.webContents.once('did-finish-load', () => setTimeout(() => win2.destroy(), 200));
    return;
  }
  // Does output from the surviving agent reach the NEW window? Spy on its sends.
  let got = false;
  const orig = win2.webContents.send.bind(win2.webContents);
  win2.webContents.send = (channel, ...args) => {
    if (channel === 'pty:data:t570') got = true;
    return orig(channel, ...args);
  };
  setTimeout(() => {
    result({ events, ptyAlive: alive(pid), windows: BrowserWindow.getAllWindows().length, newWindowGotOutput: got });
    try { ptyManager.killAll(); } catch { /* gone */ }
    app.exit(0);
  }, 1500);
}

app.whenReady().then(async () => {
  const win = createWindow();
  await new Promise((r) => win.webContents.once('did-finish-load', r));

  const { PtyManager } = loadTs('src/main/pty.ts');
  ptyManager = new PtyManager();
  const res = ptyManager.spawn(
    { id: 't570', cwd: os.tmpdir(), command: '/bin/sh', args: ['-c', 'while :; do echo tick; sleep 0.2; done'] },
    win.webContents // owned by the first window, like a spawn from the renderer
  );
  if (!res || res.ok === false) { log(`pty spawn failed: ${res && res.error}`); return app.exit(2); }
  pid = ptyManager.list()[0]?.pid;
  if (!pid) { log('pty spawned but no pid'); return app.exit(2); }
  log(`READY pty=${pid}`);

  if (mode === 'crash') {
    win.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        result({ events, ptyAlive: alive(pid), windows: BrowserWindow.getAllWindows().length, sameWindow: !win.isDestroyed() });
        try { ptyManager.killAll(); } catch { /* gone */ }
        app.exit(0);
      }, 300);
    });
    win.webContents.forcefullyCrashRenderer();
  } else if (mode === 'destroy' || mode === 'cap' || mode === 'unguarded') {
    win.destroy(); // a window lost WITHOUT a user close (no 'close' event)
  } else if (mode === 'user-quit') {
    allowQuit = true; // what confirmClose / Closing Time / a signal set before closing
    win.close();
  }
}).catch((e) => { log(`whenReady threw: ${e?.stack || e}`); app.exit(3); });
