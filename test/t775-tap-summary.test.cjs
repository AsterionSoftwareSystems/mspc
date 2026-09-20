'use strict';

/**
 * t-775 — the branches that only fire when the environment misbehaves.
 *
 * The isolation guard reads a child's TAP to decide whether anything was MEASURED.
 * Two of its rules could not be pinned from the guard itself: "the child never
 * started" and "a contributor was skipped away" need a broken environment, and a
 * healthy checkout cannot produce one — mutating either rule left the suite green,
 * which is precisely the unverifiable-guard problem this card exists to fix.
 *
 * Synthetic TAP fixes that: the reader is a pure function of (spawn result), so the
 * broken cases can simply be written down. Ryan's EPERM case is one of them, taken
 * from his own measurement rather than imagined.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { summarise, executedLine } = require('../tools/tap-summary.cjs');

const CONTRIB = { borrower: /^(ok|not ok) \d+ - borrower:/, owner: /^(ok|not ok) \d+ - owner:/ };

const tap = (lines, { tests = 2, failed = 0, skipped = 0 } = {}) => [
  'TAP version 13', ...lines, `1..${tests}`,
  `# tests ${tests}`, `# pass ${tests - failed - skipped}`, `# fail ${failed}`, `# skipped ${skipped}`
].join('\n');

test('t775: a healthy run is measured (positive control)', () => {
  const r = summarise({ status: 0, stdout: tap(['ok 1 - borrower: renders', 'ok 2 - owner: byte-identical']) }, CONTRIB);
  assert.equal(r.ran, true);
  assert.equal(r.counted, 2);
  assert.deepEqual(r.failures, []);
  assert.deepEqual(r.reported, { borrower: true, owner: true });
});

test("t775: RYAN'S CASE — a spawn that never started is not a pass", () => {
  // Measured by Ryan under a restricted sandbox: status 0, empty stdout, and the
  // real cause only in `error`. Counting `not ok` lines would find none and call it
  // a success.
  const r = summarise({ status: 0, stdout: '', error: Object.assign(new Error('spawnSync EPERM'), { code: 'EPERM' }) }, CONTRIB);
  assert.equal(r.ran, false, 'nothing ran, so nothing may be claimed');
  assert.deepEqual(r.failures, [], 'and the empty failure list is exactly the trap');
  assert.match(r.spawnError, /EPERM/, 'the reason survives instead of becoming "no summary"');
});

test('t775: a child killed by a signal is not a pass either', () => {
  const r = summarise({ status: null, stdout: '', signal: 'SIGKILL' }, CONTRIB);
  assert.equal(r.ran, false);
  assert.match(r.spawnError, /SIGKILL/);
});

test('t775: a contributor whose tests were SKIPPED did not contribute', () => {
  // The shape that survived an earlier version of this guard: the name still appears
  // on an `ok` line, so "the name was printed" read as "the test ran".
  const r = summarise({ status: 0, stdout: tap([
    'ok 1 - borrower: renders # SKIP',
    'ok 2 - owner: byte-identical'
  ], { skipped: 1 }) }, CONTRIB);

  assert.equal(r.reported.borrower, false, 'a skipped test measured nothing');
  assert.equal(r.reported.owner, true);
  assert.equal(r.ran, false, 'so the pair was not really exercised');
  assert.equal(r.skipped, 1);
});

// NOTE on these two: both fixtures name BOTH contributors on purpose. An earlier
// version left them out, and then the contributor rule alone forced `ran: false` —
// which masked the count rules entirely and let mutations of them survive. A fixture
// has to fail for the reason under test, not for a second reason that happens to
// coincide.
test('t775: a summary that counts zero tests is not a pass', () => {
  const drifted = [
    'TAP version 13', 'ok 1 - borrower: renders', 'ok 2 - owner: byte-identical',
    '# tests 0', '# pass 0', '# fail 0', '# skipped 0'
  ].join('\n');
  const r = summarise({ status: 0, stdout: drifted }, CONTRIB);

  assert.deepEqual(r.reported, { borrower: true, owner: true }, 'both files did report');
  assert.equal(r.counted, 0);
  assert.equal(r.ran, false, '"# tests" being present says nothing on its own');
});

test('t775: a truncated run with no summary at all is not a pass', () => {
  const cut = 'TAP version 13\nok 1 - borrower: renders\nok 2 - owner: byte-identical\n';
  const r = summarise({ status: 0, stdout: cut }, CONTRIB);

  assert.deepEqual(r.reported, { borrower: true, owner: true }, 'both files did report');
  assert.equal(r.counted, null, 'but the run was cut off before it said how many');
  assert.equal(r.ran, false);
});

test('t775: real failures are still read out, with their names', () => {
  const r = summarise({ status: 1, stdout: tap([
    'not ok 1 - borrower: renders',
    'ok 2 - owner: byte-identical'
  ], { failed: 1 }) }, CONTRIB);
  assert.deepEqual(r.failures, ['borrower: renders']);
  assert.equal(r.ran, true, 'a failing run DID measure something — that is the difference');
});

test('t775: TODO counts as not executed, like SKIP', () => {
  assert.equal(executedLine('ok 1 - borrower: renders', CONTRIB.borrower), true);
  assert.equal(executedLine('ok 1 - borrower: renders # SKIP', CONTRIB.borrower), false);
  assert.equal(executedLine('ok 1 - borrower: renders # TODO later', CONTRIB.borrower), false);
  assert.equal(executedLine('ok 1 - somebody else: renders', CONTRIB.borrower), false);
});
