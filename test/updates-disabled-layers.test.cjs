'use strict';

/**
 * The fork must never offer itself UPSTREAM's releases. An accepted install
 * unlinks the running AppImage before doing anything else, so a single accidental
 * update replaces this build with 0.5.2 and there is no runtime way back.
 *
 * That invariant is defended in three layers, and this test exercises all three:
 *   1. the updater never starts — no poll timer, no native updater, no feed;
 *   2. every user-triggered handler refuses, because the three buttons
 *      (checkNow / download / restartAndInstall) were NEVER gated by the
 *      `autoUpdate` config flag and could otherwise reach the network;
 *   3. `publish:` is gone from electron-builder.yml, so a fork build stamps no
 *      app-update.yml and electron-updater has no provider to resolve — the layer
 *      that survives someone editing updater.ts.
 *
 * HOW THIS RUNS WITHOUT ELECTRON: `electron` is replaced in the require cache
 * before the module loads. `app.getPath('userData')` is pointed at a throwaway
 * directory, so the real config directory of the running app is never touched —
 * updater.ts appends to `updater.log` inside userData and would otherwise write
 * into it.
 *
 * Layer 3 asserts on electron-builder.yml, which is DECLARATIVE CONFIG: there the
 * text is not a proxy for the wiring, it IS the wiring — electron-builder reads
 * this exact file. That is not the definition-pin this suite avoids.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'updates-disabled-'));

const handlers = new Map();
const electronStub = {
  // isPackaged TRUE on purpose: the guard below `UPDATES_DISABLED` in each
  // handler is `!app.isPackaged`. With a dev build the handlers would refuse for
  // the WRONG reason and the test would pass while proving nothing.
  app: { isPackaged: true, getPath: (name) => (name === 'userData' ? USER_DATA : USER_DATA) },
  ipcMain: { handle: (channel, fn) => { handlers.set(channel, fn); } },
  shell: { openExternal: () => Promise.resolve() }
};

const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true, children: [], paths: [], exports: electronStub
};

const loadTs = require('./load-ts.cjs');
const { initAutoUpdater } = loadTs('src/main/updater.ts');

initAutoUpdater(() => null);

const REFUSAL = /auto-update is disabled in this fork/;
const TRIGGERED = ['update:checkNow', 'update:download', 'update:restartAndInstall'];

/**
 * Every refusal is raced against a deadline instead of simply awaited.
 * `update:restartAndInstall` returns a promise that settles ONLY when the quit is
 * called off or the native updater reports failure — so if this invariant ever
 * broke, a bare `await` would HANG here rather than go red, and a hanging test is
 * barely better than one that cannot fail. The timer is unref'd so the green path
 * still exits immediately.
 */
function withDeadline(promise, ms = 2000) {
  return Promise.race([
    Promise.resolve(promise),
    new Promise((resolve) => { const t = setTimeout(() => resolve({ ok: 'DID_NOT_SETTLE' }), ms); t.unref?.(); })
  ]);
}

test('layer 2: the three user-triggered handlers refuse, on a PACKAGED build', async () => {
  assert.equal(electronStub.app.isPackaged, true, 'the dev-build guard must not be what refuses');
  for (const channel of TRIGGERED) {
    const fn = handlers.get(channel);
    assert.ok(fn, `${channel} must be registered`);
    const out = await withDeadline(fn({}));
    assert.equal(out.ok, false, `${channel} must refuse (got ${JSON.stringify(out)})`);
    assert.match(out.error, REFUSAL, `${channel} must name the reason, so nobody re-enables it by accident`);
    assert.doesNotMatch(out.error, /dev build/, `${channel} must refuse because updates are OFF, not because this is a dev build`);
  }
});

test('the IPC surface stays registered — the renderer must never call a missing handler', async () => {
  const current = handlers.get('update:current');
  assert.ok(current, 'update:current is registered even with updates off');
  assert.deepEqual(await current({}), { state: 'idle' }, 'and answers a fresh window');
});

test('layer 1: initAutoUpdater returns before starting anything, and says so on disk', () => {
  const log = fs.readFileSync(path.join(USER_DATA, 'updater.log'), 'utf8');
  assert.match(log, /auto-update disabled in this fork — not starting the updater/);
  // Nothing after that line: no feed request, no version check, no download.
  assert.doesNotMatch(log, /checking for updates|update available|download/i);
});

test('layer 3: electron-builder.yml stamps no update feed', () => {
  const yml = fs.readFileSync(path.join(__dirname, '..', 'electron-builder.yml'), 'utf8');
  const topLevelPublish = yml.split('\n').filter((line) => /^publish\s*:/.test(line));
  assert.deepEqual(topLevelPublish, [], 'a top-level publish: block would point the fork at a feed again');
  // Nested forms (mac:/win:/linux: publish) resolve just as well, so refuse those too.
  const nestedPublish = yml.split('\n').filter((line) => /^\s+publish\s*:/.test(line));
  assert.deepEqual(nestedPublish, [], 'no per-target publish either');
});

test.after(() => { fs.rmSync(USER_DATA, { recursive: true, force: true }); });
