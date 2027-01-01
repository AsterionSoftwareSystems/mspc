'use strict';

/**
 * t-633 self-tests for test/suite-lock-guard.test.cjs: spawn the guard
 * TARGETED with a controlled environment and pin all three of its behaviours —
 * refuse (and print how to run via heavy) with no marker, pass with the heavy
 * marker, pass with the explicit override. Targeted runs of the guard are
 * allowed by design, which is what makes these self-tests possible; the
 * full-suite run under heavy executes them like any other test.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const GUARD = path.join(__dirname, 'suite-lock-guard.test.cjs');

function runGuard(env) {
  return spawnSync(process.execPath, ['--test', GUARD], { env, encoding: 'utf8' });
}

const CLEAN = (() => {
  const env = { ...process.env };
  delete env.HEAVY_SUITE_LOCK_HELD;
  delete env.MSPC_ALLOW_UNLOCKED_SUITE;
  // node --test sets NODE_TEST_CONTEXT=child-v8 in the files it spawns; a real
  // standalone suite run never has it, and it makes a nested `node --test`
  // short-circuit (exit 0, zero tests) — strip all test-runner internals so the
  // child reproduces a genuine out-of-suite invocation.
  for (const key of Object.keys(env)) if (key.startsWith('NODE_TEST_')) delete env[key];
  return env;
})();

// The refusal case additionally needs CI stripped (t-2154): the guard now also accepts
// CI=true as an override (a hosted runner has no sibling suite to collide with), and this
// self-test itself runs IN CI, so CLEAN alone would leak that through and the child would
// pass instead of refusing — simulate a genuine local, non-CI, no-marker run instead.
const CLEAN_NO_CI = (() => {
  const env = { ...CLEAN };
  delete env.CI;
  return env;
})();

test('without the heavy marker the guard refuses and prints how to run via heavy', () => {
  const r = runGuard(CLEAN_NO_CI);
  assert.notEqual(r.status, 0, 'the guard must fail without the marker');
  assert.match(r.stdout + r.stderr, /hive\/bin\/heavy/);
  assert.match(r.stdout + r.stderr, /MSPC_ALLOW_UNLOCKED_SUITE=1/);
});

test('with HEAVY_SUITE_LOCK_HELD=1 the guard passes', () => {
  const r = runGuard({ ...CLEAN, HEAVY_SUITE_LOCK_HELD: '1' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('with MSPC_ALLOW_UNLOCKED_SUITE=1 the guard passes', () => {
  const r = runGuard({ ...CLEAN, MSPC_ALLOW_UNLOCKED_SUITE: '1' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('the guard stays wired into the full-suite entry', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(
    pkg.scripts['test:focused'],
    /test\/\*\.test\.cjs/,
    "npm run test:focused must keep running the test/*.test.cjs glob the guard lives in"
  );
  assert.equal(path.dirname(GUARD), __dirname, 'guard must sit directly in test/ so the glob catches it');
});
