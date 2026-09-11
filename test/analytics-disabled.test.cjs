'use strict';

/**
 * The fork sends no product analytics. That is a decision, not an accident, and
 * it is the sibling of UPDATES_DISABLED: if someone re-enables it by mistake, an
 * app that promised silence starts talking, and nobody finds out from the app.
 *
 * TWO THINGS ARE PINNED HERE, and the second only became true in this fork:
 *   1. NOTHING IS SENT — and the observable is stronger than "no network": with
 *      analytics off the module never mints an install identity at all, so the
 *      state dir stays EMPTY. No distinct id exists to send anything with.
 *   2. THE SDK IS NEVER LOADED. `posthog-node` used to be pulled in by a
 *      top-level require that outlived its own consumer — esbuild had already
 *      dead-coded the client away, and the require survived, so every boot read
 *      and parsed 2.6 MB for code that no longer existed in the build. The fix
 *      moved the load to the construction site, AFTER the guards. This test
 *      catches a regression of that by putting a recording stub in the require
 *      cache: if the module ever loads the SDK, the stub counts it.
 *
 * `analytics.ts` is deliberately free of any electron import (paths and version
 * arrive through init), which is exactly what makes this testable as plain Node.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Build-time defines, normally injected by electron-vite. Set to NON-EMPTY
// values on purpose: `!__POSTHOG_KEY__` is the guard directly below
// ANALYTICS_DISABLED, so an empty key would make the module go dark for the
// WRONG reason and this test would pass without proving anything.
globalThis.__POSTHOG_KEY__ = 'phc_test_key_not_a_real_project';
globalThis.__POSTHOG_HOST__ = 'https://analytics.invalid';

// Recording stub for the SDK. Loading it is the thing under test, so it must be
// in place before the module is loaded.
const constructions = [];
const posthogPath = require.resolve('posthog-node');
require.cache[posthogPath] = {
  id: posthogPath, filename: posthogPath, loaded: true, children: [], paths: [],
  exports: { PostHog: class { constructor(...args) { constructions.push(args); } capture() {} shutdown() {} } }
};

const loadTs = require('./load-ts.cjs');
const { Analytics } = loadTs('src/main/analytics.ts');

function boot(t) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'analytics-off-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const a = new Analytics();
  // enabled: true is the user saying YES to telemetry. The fork must still send
  // nothing — the build-level decision outranks the per-user setting.
  a.init({ enabled: true, stateDir, appVersion: '0.4.646' });
  return { a, stateDir };
}

test('init mints no install identity — the state dir is left empty', (t) => {
  const { stateDir } = boot(t);
  assert.deepEqual(fs.readdirSync(stateDir), [], 'no install id, no version stamp, nothing');
});

test('the posthog SDK is never loaded, let alone constructed', (t) => {
  boot(t);
  assert.deepEqual(constructions, [], 'no PostHog client may be built');
});

test('track() is inert for every event, even with the user opted IN', (t) => {
  const { a, stateDir } = boot(t);
  for (const event of ['app_launched', 'first_run', 'feature_used', 'update_applied']) {
    assert.doesNotThrow(() => a.track(event, { feature: 'hive' }), `${event} must be a silent no-op`);
  }
  a.setEnabled(true);
  a.track('app_launched');
  assert.deepEqual(constructions, [], 'still no client after tracking');
  assert.deepEqual(fs.readdirSync(stateDir), [], 'and still nothing written');
});

test('the decision does not depend on DO_NOT_TRACK being set', (t) => {
  const before = process.env.DO_NOT_TRACK;
  delete process.env.DO_NOT_TRACK;
  t.after(() => { if (before === undefined) delete process.env.DO_NOT_TRACK; else process.env.DO_NOT_TRACK = before; });
  const { stateDir } = boot(t);
  assert.deepEqual(fs.readdirSync(stateDir), [], 'silent because the fork decided so, not because of the environment');
  assert.deepEqual(constructions, []);
});
