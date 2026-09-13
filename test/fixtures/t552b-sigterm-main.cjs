'use strict';
/**
 * Electron main fixture for test/t552b-sigterm.electron.test.cjs — runs INSIDE
 * real Electron on POSIX (real node-pty rebuilt for Electron's ABI).
 *
 * Mirrors src/main/index.ts's quit-adjacent handlers (before-quit's live-PTY
 * prompt; will-quit's bounded flush + app.exit(0); window-all-closed teardown)
 * and loads the REAL installQuitSignals from src/main/quitSignals.ts. It spawns a
 * live PTY, then waits for the outer test to send it a quit signal.
 *
 * The ONE variable is WHEN installQuitSignals is registered, via --mode:
 *   fixed  (t-552b): inside app.whenReady() — the sole SIGTERM/SIGHUP/SIGINT
 *          registration, installed AFTER Electron/Chromium's own signal setup, so
 *          libuv owns the sigaction and Node sees the signal → onQuit runs
 *          teardownAndQuit → allowQuit → before-quit short-circuits → clean exit.
 *   broken (t-552's first cut): at module top level, BEFORE Chromium — Chromium
 *          overwrites the handler, Node never sees the signal, so the quit falls
 *          through to before-quit's live-PTY prompt and hangs (nobody answers).
 *
 * The outer test asserts fixed → clean exit 0 with the PTY reaped, broken → hangs
 * (the negative control that proves the late registration is load-bearing).
 */
const { app, BrowserWindow } = require('electron');
const os = require('node:os');
const fs = require('node:fs');

// t-567: isolate BEFORE anything else touches userData (whenReady, the first
// BrowserWindow) — see test/fixtures/isolatedElectronUserData.cjs for why.
require('./isolatedElectronUserData.cjs').isolateFixtureUserData('t552b');

const mode = process.argv.find((a) => a.startsWith('--mode='))?.slice('--mode='.length) || 'fixed';
const ptyFile = process.argv.find((a) => a.startsWith('--pty-file='))?.slice('--pty-file='.length);
const log = (m) => { process.stdout.write(`[fixture:${mode}] ${m}\n`); };

const loadTs = require('../load-ts.cjs');
const { installQuitSignals } = loadTs('src/main/quitSignals.ts');

let allowQuit = false;
let ptyManager = null;

function teardownAndQuit() {
  allowQuit = true;
  try { ptyManager && ptyManager.killAll(); } catch (e) { log(`killAll threw: ${e}`); }
  app.quit();
}

function wireQuitSignals() {
  installQuitSignals({
    platform: process.platform,
    onQuit: (sig) => { log(`onQuit(${sig}) → teardownAndQuit`); teardownAndQuit(); }
  });
}

// The negative control registers BEFORE app is ready (module top level), exactly
// like t-552's first cut; the fix registers inside whenReady (below).
if (mode === 'broken') wireQuitSignals();

// Mirror src/main/index.ts before-quit: with live PTYs and no allowQuit, prompt
// (here: preventDefault + record that we WOULD prompt — nobody answers).
app.on('before-quit', (e) => {
  const count = ptyManager ? ptyManager.list().length : 0;
  if (allowQuit) return;
  if (count === 0) return;
  e.preventDefault();
  log(`before-quit: preventDefault + prompt (count=${count}) — nobody answers`);
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') teardownAndQuit(); });

// Mirror will-quit's bounded flush then hard exit.
let flushed = false;
app.on('will-quit', (e) => {
  if (flushed) return;
  flushed = true;
  e.preventDefault();
  const finish = () => app.exit(0);
  Promise.race([new Promise((r) => setTimeout(r, 200))]).then(finish, finish);
});

// Never hang the outer test past its own budget: if we're still alive well after
// a signal should have torn us down, exit non-zero so the assertion is decisive.
setTimeout(() => { log('hard timeout — still alive, exit 7'); app.exit(7); }, 25_000);

app.whenReady().then(async () => {
  if (mode !== 'broken') wireQuitSignals(); // the fix: late, sole registration

  const win = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false } });
  await win.loadURL('data:text/html,<html><body>t552b</body></html>');

  const { PtyManager } = loadTs('src/main/pty.ts');
  ptyManager = new PtyManager();
  const res = ptyManager.spawn({ id: 't552b', cwd: os.tmpdir(), command: '/bin/sh', args: ['-c', 'sleep 300'] });
  if (!res || res.ok === false) { log(`pty spawn failed: ${res && res.error}`); return app.exit(2); }
  const pid = ptyManager.list()[0]?.pid;
  if (!pid) { log('pty spawned but no pid'); return app.exit(2); }
  if (ptyFile) { try { fs.writeFileSync(ptyFile, String(pid)); } catch {} }

  log(`READY pty=${pid}`); // outer test waits for this, then sends the signal
}).catch((e) => { log(`whenReady threw: ${e?.stack || e}`); app.exit(3); });
