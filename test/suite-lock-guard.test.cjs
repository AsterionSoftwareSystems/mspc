'use strict';

/**
 * t-633: the full suite must run UNDER hive/bin/heavy. heavy takes the suite
 * lock first and, while it holds it, exports HEAVY_SUITE_LOCK_HELD=1
 * (hive/bin/heavy, Dwight's t-630 follow-up, live since 2026-09-15). This file
 * sits inside the full-suite glob (`node --test test/*.test.cjs`, which is also
 * what `npm run test:focused` runs), so a full-suite start WITHOUT the marker
 * fails right here — instead of colliding with another suite the runner never
 * serialized against (2026-09-15: three suites ran at once and the
 * Electron/SIGTERM tests fell over; t-630 put the lock in the tool, this card
 * closes the bypass of running the suite without the tool).
 *
 * Boundary, on purpose: targeted single-file runs (node --test test/one-file)
 * stay allowed without the marker — only the full suite is gated. Humans
 * override directly with MSPC_ALLOW_UNLOCKED_SUITE=1; a hosted CI runner has
 * no other suite to collide with, so it's exempted too (GitHub Actions, like
 * most CI providers, sets CI=true — t-2154).
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const VIA_HEAVY = process.env.HEAVY_SUITE_LOCK_HELD === '1';
const OVERRIDDEN = process.env.MSPC_ALLOW_UNLOCKED_SUITE === '1' || process.env.CI === 'true';

test('full suite runs under hive/bin/heavy (or the explicit override)', () => {
  assert.ok(
    VIA_HEAVY || OVERRIDDEN,
    'refusing to run the full suite outside hive/bin/heavy — no suite lock is held. ' +
      "Run it via: hive/bin/heavy 'node --test test/*.test.cjs' " +
      '(CI/humans may override with MSPC_ALLOW_UNLOCKED_SUITE=1)'
  );
});
