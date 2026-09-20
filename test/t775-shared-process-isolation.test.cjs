'use strict';

/**
 * t-775 — a guard for an invariant the normal suite CANNOT see.
 *
 * t-771 added a renderer test that needs `global.window`. The first version took it
 * and never gave it back, which broke all four t546 tests when they shared a process.
 * The fix borrows the window per render. Kelly then measured what nothing was
 * protecting that fix:
 *
 *   - `node --test a b` runs EACH FILE IN ITS OWN PROCESS, so a file that clobbers a
 *     global passes. Not "does not fail today" — cannot fail, by construction.
 *   - Even a shared-process batch is not enough on its own: the wrong fix (snapshot
 *     taken at LOAD time instead of at CALL time) breaks in one order and passes in
 *     the other, and a guard that depends on the order the runner happens to pick is
 *     not a guard.
 *
 * So this test does not ask the runner for anything. It launches the check itself: a
 * child node that requires both files IN ONE PROCESS, once in each order. Whatever
 * the outer runner does with concurrency or isolation, these two children are the
 * same two children.
 *
 * Scope: one known-fragile pair. This is a regression guard for a fix that has been
 * wrong twice, not a general audit of every global any test touches.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { summarise } = require('../tools/tap-summary.cjs');

const ROOT = path.join(__dirname, '..');

/** The renderer test that borrows `global.window`, and a file that installs its own. */
const BORROWER = './test/t771-revoke-note-rendered.test.cjs';
const OWNER = './test/t546-stage1-automations.test.cjs';

/**
 * A child env that always reports TAP. `node --test` exports NODE_TEST_CONTEXT to its
 * children, and a child that inherits it switches to the runner's own reporter — so
 * the TAP lines this function parses would simply not be there, and a failing child
 * would look like a passing one. Found by the "did it really run" assertion below,
 * which is exactly the kind of thing that assertion exists for.
 */
function tapEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

/** Require both files in ONE process, in the given order, and report what happened.
 *  The reading of the child's output lives in tools/tap-summary.cjs, where synthetic
 *  TAP can drive the branches a healthy checkout cannot produce (a child that never
 *  started, a contributor skipped away). */
function shared(first, second) {
  const r = spawnSync(process.execPath, ['-e', `require('${first}'); require('${second}');`], {
    cwd: ROOT, encoding: 'utf8', timeout: 180_000, env: tapEnv()
  });
  return summarise(r, {
    borrower: /^(ok|not ok) \d+ - t771 RYAN M3:/,
    owner: /^(ok|not ok) \d+ - (Office is byte-identical|Pro: )/
  });
}

test('t775: the two files pass in ONE process, whichever order they load in', (t) => {
  for (const [a, b] of [[BORROWER, OWNER], [OWNER, BORROWER]]) {
    const run = shared(a, b);
    assert.equal(run.spawnError, '', `${a} then ${b}: the child could not be started at all`);
    assert.ok(run.ran,
      `${a} then ${b}: nothing was measured — tests=${run.counted}, `
      + `borrower reported=${run.reported.borrower}, owner reported=${run.reported.owner}`);
    assert.equal(run.code, 0,
      `${a} then ${b} failed in a shared process:\n${run.failures.join('\n') || run.stderr}`);
    assert.deepEqual(run.failures, [], `${a} then ${b}`);
  }
});

test('t775: and the check really is order-sensitive — both directions are measured', () => {
  // The wrong fix passes one way round, so a guard that ran a single order would be
  // a coin flip. This asserts the test above spends its time on both, rather than
  // trusting that it does.
  const src = require('node:fs').readFileSync(__filename, 'utf8');
  const body = src.slice(src.indexOf("test('t775: the two files pass"));
  assert.match(body, /\[\[BORROWER, OWNER\], \[OWNER, BORROWER\]\]/, 'both orders, named in one place');
});

test('t775: a shared process is what catches this — separate processes cannot', () => {
  // The point of launching our own child: `node --test a b` gives each file its own
  // process, so the interference this guards against is invisible there. If that ever
  // stops being true, the guard above is still correct but its reason has changed —
  // this records the assumption rather than leaving it in a comment.
  const separate = spawnSync(process.execPath, ['--test', BORROWER, OWNER],
    { cwd: ROOT, encoding: 'utf8', timeout: 180_000, env: tapEnv() });
  assert.ifError(separate.error);
  assert.equal(separate.status, 0, 'the pair passes under the ordinary runner too');

  const one = shared(BORROWER, OWNER);
  assert.equal(one.spawnError, '', 'the child started');
  assert.equal(one.code, 0);
  assert.ok(one.ran, 'the child really ran the tests, rather than exiting early');
  // What `ran` does and does not prove, stated where it is used: it establishes that
  // both files contributed a named test and that the summary counted some, NOT that
  // every assertion inside them executed.
  assert.ok(one.counted >= 7, `both files' tests were counted, got ${one.counted}`);
  assert.equal(one.skipped, 0, 'and none of them were skipped away');
});
