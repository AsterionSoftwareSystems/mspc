'use strict';

/**
 * t-567. Every real-Electron fixture under test/fixtures/ (the ones a
 * *.electron.test.cjs launches with the real `electron` binary) must call
 * isolateFixtureUserData() FIRST — before app.whenReady() and before any
 * BrowserWindow, so nothing Electron creates (a session, Local Storage, GPU
 * cache, …) can land anywhere shared or live.
 *
 * Without this, Electron falls back to package.json's bare `name`
 * ('munder-difflin') the moment anything touches userData with no prior
 * app.setName() — that is the SAME folder the packaged app now shares with the
 * real, installed 0.4.6 on purpose (t-562c). A fixture that never calls
 * index.ts (so never runs t-562c's own isolation branch) would otherwise be
 * one stray write away from the live app's config, db or safeStorage secrets.
 * Measured case: test/t552b-sigterm.electron.test.cjs's two child processes
 * showed up in `ps aux` as 'munder-difflin' during a t-562c review, because
 * this call did not exist yet (no live data was touched only because that
 * fixture's actual userData use fell through to Electron's OTHER shared
 * fallback, ~/.config/Electron, not because anything here isolated it).
 *
 * Each fixture gets its own throwaway tmpdir (never a fixed name — two fixture
 * processes running at once, or two suite runs overlapping, must never share
 * one), removed on exit via a synchronous `process.on('exit', …)` handler so a
 * fixture that forgets its own cleanup can't leak disk across runs.
 */

const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * @param {string} label short, filesystem-safe tag for the calling fixture (e.g. 't552b').
 * @returns {string} the isolated userData directory (already the app's userData path).
 */
function isolateFixtureUserData(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mspc-fixture-${label}-`));
  app.setName(`mspc-fixture-${label}`);
  app.setPath('userData', dir);
  process.on('exit', () => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
  });
  return dir;
}

module.exports = { isolateFixtureUserData };
