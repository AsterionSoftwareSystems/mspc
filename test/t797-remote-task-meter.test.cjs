'use strict';

/**
 * t-797 — the baseline half of the spend meter.
 *
 * A window delta needs two readings and WHICH two is the whole question. Sampling at card creation
 * would measure everything the agent did while the card sat in `todo` waiting to be routed, and
 * report it as this card's spend — a number worse than `unmeasured`, because it looks like an
 * answer.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { RemoteTaskMeter, remoteTaskMeterPath } = loadTs('src/main/teamlink/remoteTaskMeter.ts');

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't797-meter-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const BASE = { agentId: 'dwight', tokens: 100, usd: 1, startedAt: 1_700_000_000_000 };

test('t797-meter: a baseline is remembered and survives a reload', () => {
  // It has to outlive a restart: a card can be in flight across one, and losing the baseline
  // silently turns a measured card into an unmeasured one.
  const dir = tmp({ after: () => {} });
  const file = remoteTaskMeterPath(dir);
  const m = new RemoteTaskMeter(file);
  m.noteStarted('corr-1', BASE);
  assert.deepEqual(new RemoteTaskMeter(file).baseline('corr-1'), BASE);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('t797-meter: re-baselining a card already in flight is IGNORED', (t) => {
  // The poller sees the same `doing` card on every tick. Taking a new baseline each time would
  // silently shorten the window and under-report the spend — and under-reporting is the direction
  // that costs the requester money.
  const m = new RemoteTaskMeter(remoteTaskMeterPath(tmp(t)));
  m.noteStarted('corr-1', BASE);
  m.noteStarted('corr-1', { ...BASE, tokens: 9_000, startedAt: BASE.startedAt + 600_000 });
  assert.deepEqual(m.baseline('corr-1'), BASE, 'the FIRST sighting is the window start');
});

test('t797-meter: a card never seen in doing has no baseline', (t) => {
  // The app restarted mid-card, or the poller was not running. The honest answer is "no reading",
  // which the spend path turns into basis 'unmeasured' rather than a fabricated zero.
  const m = new RemoteTaskMeter(remoteTaskMeterPath(tmp(t)));
  assert.equal(m.baseline('never-seen'), null);
});

test('t797-meter: responding is exactly-once, and survives a reload', (t) => {
  const file = remoteTaskMeterPath(tmp(t));
  const m = new RemoteTaskMeter(file);
  assert.equal(m.hasResponded('corr-1'), false);
  m.noteResponded('corr-1');
  assert.equal(m.hasResponded('corr-1'), true);
  assert.equal(new RemoteTaskMeter(file).hasResponded('corr-1'), true,
    'or a restart would send the peer a second answer to the same work');
});

test('t797-meter: answering closes the window', (t) => {
  // Keeping a spent baseline around invites a second response measured from a stale start.
  const m = new RemoteTaskMeter(remoteTaskMeterPath(tmp(t)));
  m.noteStarted('corr-1', BASE);
  m.noteResponded('corr-1');
  assert.equal(m.baseline('corr-1'), null);
});

test('t797-meter: an unreadable or corrupt meter loses MEASUREMENTS, never correctness', (t) => {
  // A meter that threw here would take the whole response path down with it — the machine would
  // stop answering its peers because it could not remember a token count.
  const dir = tmp(t);
  const file = remoteTaskMeterPath(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ this is not json');

  const m = new RemoteTaskMeter(file);
  assert.equal(m.baseline('corr-1'), null);
  assert.equal(m.hasResponded('corr-1'), false, 'a corrupt file must not claim work was answered');
  m.noteStarted('corr-1', BASE);
  assert.deepEqual(m.baseline('corr-1'), BASE, 'and it recovers into a usable state');
});

test('t797-meter: a baseline may record that the agent was UNMEASURABLE', (t) => {
  // A Codex worker has tokens but no cost basis (t-792 reports usd 0 for "unknown"). The baseline
  // carries nulls rather than zeros so spendBetween can tell the difference later.
  const m = new RemoteTaskMeter(remoteTaskMeterPath(tmp(t)));
  m.noteStarted('corr-2', { agentId: 'toby', tokens: 500, usd: null, startedAt: 1 });
  assert.equal(m.baseline('corr-2').usd, null, 'null is not 0');
});
