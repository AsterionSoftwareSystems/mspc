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
 *
 * AND THE FILE MUST FAIL, NOT HANG. With UPDATES_DISABLED flipped the assertions
 * below go red and the updater really starts, leaving two un-unref'd timers
 * (updater.ts:586 `setTimeout(tick, 30_000)` and :587 `setInterval(tick, 6h)`)
 * that keep the process alive forever. `npm run test:focused` is a single
 * `node --test test/*.test.cjs`, so the child that never finishes takes the
 * WHOLE suite with it: measured, `timeout 45` exits 124 with the four subtests
 * printed and not one `# tests` / `# pass` / `# fail` line. The symptom an
 * operator sees is "CI is slow", not "the updater is back on" — a regression
 * that hides behind an infrastructure complaint. So this file captures what the
 * module schedules, asserts layer 1 by that EFFECT, and clears it on the way out.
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
  // getVersion is load-bearing, and its absence is how this file went blind.
  // Without it the first-run block in initAutoUpdater throws a TypeError that
  // its own catch swallows as "post-update check failed" — so the upstream
  // release fetch (layer 4 below) never ran HERE, and this suite passed green
  // while the fork asked GitHub for upstream's release on every fresh install.
  // The door was found by running the fork, not by this test. Now it is here.
  app: { isPackaged: true, getVersion: () => '0.4.646', getPath: (name) => (name === 'userData' ? USER_DATA : USER_DATA) },
  ipcMain: { handle: (channel, fn) => { handlers.set(channel, fn); } },
  shell: { openExternal: () => Promise.resolve() }
};

const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true, children: [], paths: [], exports: electronStub
};

// Every timer scheduled from here on is recorded. It has to be installed BEFORE
// the module loads: initAutoUpdater schedules its poll timers inside an async
// IIFE, AFTER an await, so they appear ~175ms later (measured) and a wrap that is
// restored synchronously around the call sees nothing at all.
const scheduled = [];
const realSetTimeout = global.setTimeout;
const realSetInterval = global.setInterval;
global.setTimeout = (fn, delay, ...rest) => {
  const handle = realSetTimeout(fn, delay, ...rest);
  scheduled.push({ handle, delay: Number(delay) || 0 });
  return handle;
};
global.setInterval = (fn, delay, ...rest) => {
  const handle = realSetInterval(fn, delay, ...rest);
  scheduled.push({ handle, delay: Number(delay) || 0 });
  return handle;
};
function releaseTimerCapture() {
  global.setTimeout = realSetTimeout;
  global.setInterval = realSetInterval;
}
/** The updater's own timers are 30s and 6h. Only timers at least this long are
 *  ever inspected or cleared, so a short-lived timer the test runner happens to
 *  create while the capture is installed is never touched. */
const LONG_LIVED_MS = 10_000;
const longLived = () => scheduled.filter((s) => s.delay >= LONG_LIVED_MS);

// Every outbound HTTPS request is recorded and NONE is ever answered. The fake
// request never calls back, so nothing is left waiting on a network reply that
// will not come — the hang this file already had once (t-413). updater.ts reads
// `request` off node:https at call time, so patching the property is enough.
const httpsCalls = [];
const https = require('node:https');
const realHttpsRequest = https.request;
https.request = (opts) => {
  httpsCalls.push(`${opts && opts.hostname}${opts && opts.path}`);
  const req = { on() { return req; }, end() {}, destroy() {}, setTimeout() { return req; } };
  return req;
};

// A window that records every status the updater pushes to it.
const sent = [];
const fakeWindow = { send: (_channel, status) => { sent.push(status); } };

const loadTs = require('./load-ts.cjs');
const { initAutoUpdater } = loadTs('src/main/updater.ts');

initAutoUpdater(() => fakeWindow);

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
  // This used to assert { state: 'idle' } — and was only true because the
  // harness crashed the first-run path before it could emit anything. On a
  // fresh install the last known status is the release drop, and a window that
  // loads late must get THAT, not a blank.
  const cur = await current({});
  assert.equal(cur.state, 'just-updated', 'a late window must get the first-run status');
  assert.equal(cur.version, '0.4.646');
});

test('layer 1: initAutoUpdater returns before starting anything, and says so on disk', () => {
  const log = fs.readFileSync(path.join(USER_DATA, 'updater.log'), 'utf8');
  assert.match(log, /auto-update disabled in this fork — not starting the updater/);
});

test('layer 1, by its EFFECT: no poll timer is left running', async () => {
  // This replaces a word blacklist that could not fail. It forbade "update
  // available" / "update downloaded", but those are written from
  // `autoUpdater.on(...)` handlers (updater.ts:551, :559) that only fire when a
  // real feed answers — unreachable in this harness, so the assertion passed
  // whether the invariant held or not. What layer 1 actually promises is in the
  // code's own words: "no polling timer, no native updater setup, no feed
  // request". The timer is the half this can observe, so observe it.
  await new Promise((resolve) => realSetTimeout(resolve, 1000));
  releaseTimerCapture();
  assert.deepEqual(
    longLived().map((s) => s.delay),
    [],
    'a timer this long can only be the updater\'s poll loop — and it also prevents this process from ever exiting'
  );
});

test('layer 3: electron-builder.yml stamps no update feed', () => {
  const yml = fs.readFileSync(path.join(__dirname, '..', 'electron-builder.yml'), 'utf8');
  // This test used to assert the ABSENCE of any publish: line — the belief that
  // omitting the block meant no app-update.yml. t-432's first real package
  // REFUTED that: with no publish block, electron-builder derives a github feed
  // from package.json's `repository` and stamps app-update.yml pointing at
  // UPSTREAM anyway. The working layer 3 is an EXPLICIT `publish: null`
  // (verified by packaging: resources/ comes out with no app-update.yml), so
  // the invariant is now "exactly one publish line, and it is null".
  const topLevelPublish = yml.split('\n').filter((line) => /^publish\s*:/.test(line));
  assert.deepEqual(topLevelPublish, ['publish: null'], 'layer 3 is an explicit top-level `publish: null` — absent, electron-builder derives upstream\'s feed from package.json `repository`; any other value points the fork at a feed again');
  // Nested forms (mac:/win:/linux: publish) resolve just as well, so refuse those too.
  const nestedPublish = yml.split('\n').filter((line) => /^\s+publish\s*:/.test(line));
  assert.deepEqual(nestedPublish, [], 'no per-target publish either');
});

test('layer 4: a fresh install asks NOBODY for a release page — upstream least of all', () => {
  // The first-run "what's new" drop runs BEFORE the layer 1 return, so the
  // kill switch never covered it. With the fork's flag set it must not reach
  // api.github.com at all: that request always went to UPSTREAM's repo, for a
  // release tag this fork never publishes.
  assert.deepEqual(httpsCalls, [],
    'with UPDATES_DISABLED the first-run drop must not contact GitHub — it was asking '
    + 'upstream for a release tagged with the FORK\'s version, on every fresh install and upgrade');
});

test('layer 4 takes nothing away: the drop is still announced, just without notes', () => {
  // Not quitting anything: the fork showed exactly this after the upstream
  // lookup came back empty. Only the request is gone.
  const drop = sent.find((s) => s && s.state === 'just-updated');
  assert.ok(drop, 'the first-run drop must still be emitted');
  assert.equal(drop.version, '0.4.646');
  assert.equal(drop.notes, undefined, 'no notes — there is no feed of our own to read them from');
  const log = fs.readFileSync(path.join(USER_DATA, 'updater.log'), 'utf8');
  assert.match(log, /this fork does not contact upstream/, 'and the log says why, on disk');
  assert.doesNotMatch(log, /fetching its release page/);
});

test.after(() => {
  https.request = realHttpsRequest;
  // Clear the updater's timers even when the assertion above just failed: a red
  // that hangs is reported as a slow suite, not as a broken invariant.
  releaseTimerCapture();
  for (const { handle } of longLived()) { clearTimeout(handle); clearInterval(handle); }
  fs.rmSync(USER_DATA, { recursive: true, force: true });
});
