'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { SYSTEM_RESUME_NOTIFY_MS, describeSleepGap, sleepResumeMessage } = loadTs('src/shared/sleepGap.ts');

test('t2159 F2a: describeSleepGap picks the coarsest units that fit', () => {
  assert.equal(describeSleepGap(47_000), '47s');
  assert.equal(describeSleepGap(5 * 60_000), '5m');
  assert.equal(describeSleepGap(5 * 60_000 + 30_000), '5m 30s');
  assert.equal(describeSleepGap(2 * 3_600_000 + 31 * 60_000), '2h 31m');
  assert.equal(describeSleepGap(3 * 3_600_000), '3h');
});

test('t2159 F2a: sleepResumeMessage is the exact wording the assessment asked for', () => {
  assert.equal(
    sleepResumeMessage(2 * 3_600_000 + 31 * 60_000),
    'the machine slept 2h 31m; in-flight turns may have dropped'
  );
});

test('t2159 F2a: the notify threshold is a real "might have dropped a turn" gap, not a blip', () => {
  // A routine lock-screen/unlock round trip (seconds) must not cross it.
  assert.ok(SYSTEM_RESUME_NOTIFY_MS > 30_000);
  assert.equal(describeSleepGap(SYSTEM_RESUME_NOTIFY_MS - 1).includes('h'), false);
});
