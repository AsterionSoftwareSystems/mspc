'use strict';

/**
 * t-916 TIP 3b — presence for the peer we cannot hear but CAN reach.
 *
 * Two Windows machines paired with the Linux box and never saw each other: their announces left
 * (Mint logged 60,274) and never arrived, which is inbound UDP dropped while TCP works. TIP 1 fixed
 * presence for peers we can hear. This covers the other one.
 *
 * The rule these cases exist to hold: a heartbeat is evidence of REACHABILITY, never of trust.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  shouldProbe, applyProbe, heartbeatBackoffMs,
  HEARTBEAT_FRESH_MS, HEARTBEAT_BASE_MS, HEARTBEAT_MAX_MS, HEARTBEAT_TIMEOUT_MS
} = loadTs('src/main/teamlink/heartbeat.ts');
const { ANNOUNCE_INTERVAL_MS } = loadTs('src/main/teamlink/discovery.ts');

const NOW = 1_700_000_000_000;
const peer = (over = {}) => ({ team_id: 'p1', hasAddress: true, ...over });

test('t916j (1) a peer heard within the announce window is NOT probed', () => {
  // We already have the answer a probe would buy; asking again is pure cost on both machines.
  assert.deepEqual(shouldProbe([peer({ lastSeenMs: NOW - 1_000 })], NOW), []);
});

test('t916j (2) a peer gone quiet past the window IS probed — this is the Windows case', () => {
  assert.deepEqual(shouldProbe([peer({ lastSeenMs: NOW - HEARTBEAT_FRESH_MS - 1 })], NOW), ['p1']);
});

test('t916j (3) a peer never heard from at all is probed, provided we have an address', () => {
  assert.deepEqual(shouldProbe([peer()], NOW), ['p1']);
});

test('t916j (4) a peer with NO address is never probed — there is nothing to probe', () => {
  assert.deepEqual(shouldProbe([peer({ hasAddress: false })], NOW), []);
});

test('t916j (5) a peer probed a moment ago waits for its backoff', () => {
  assert.deepEqual(shouldProbe([peer({ lastProbeMs: NOW - 1_000 })], NOW), []);
});

test('t916j (6) the backoff doubles, so a briefly-asleep laptop is noticed quickly', () => {
  assert.equal(heartbeatBackoffMs(0), HEARTBEAT_BASE_MS);
  assert.equal(heartbeatBackoffMs(1), HEARTBEAT_BASE_MS * 2);
  assert.equal(heartbeatBackoffMs(2), HEARTBEAT_BASE_MS * 4);
});

test('t916j (7) ...and is CAPPED, so a machine that is simply off stays cheap', () => {
  assert.equal(heartbeatBackoffMs(50), HEARTBEAT_MAX_MS);
  assert.ok(HEARTBEAT_MAX_MS >= HEARTBEAT_BASE_MS);
});

test('t916j (8) a nonsense failure count does not produce a nonsense delay', () => {
  for (const bad of [-1, NaN, Infinity, undefined]) {
    const ms = heartbeatBackoffMs(bad);
    assert.ok(ms >= HEARTBEAT_BASE_MS && ms <= HEARTBEAT_MAX_MS, `${bad} -> ${ms}`);
  }
});

test('t916j (9) a SUCCESSFUL probe is presence — that is the entire point', () => {
  const out = applyProbe(peer({ failures: 3 }), true, NOW);
  assert.equal(out.seenAt, NOW, 'it feeds the same freshness the UI reads from announces');
  assert.equal(out.failures, 0, 'and clears the backoff');
});

test('t916j (10) a FAILED probe records no presence and widens the backoff', () => {
  const out = applyProbe(peer({ failures: 1 }), false, NOW);
  assert.equal(out.seenAt, null, 'a failed probe must never look like a sighting');
  assert.equal(out.failures, 2);
  assert.equal(out.lastProbeMs, NOW, 'but it still counts as an attempt, so we back off');
});

test('t916j (11) a recovered peer is probed promptly again, not after the old long wait', () => {
  const failed = applyProbe(peer({ failures: 5 }), false, NOW);
  assert.equal(heartbeatBackoffMs(failed.failures), HEARTBEAT_MAX_MS);
  const recovered = applyProbe(peer({ failures: failed.failures }), true, NOW);
  assert.equal(heartbeatBackoffMs(recovered.failures), HEARTBEAT_BASE_MS,
    'one success resets the whole ladder');
});

test('t916j (12) the freshness window is the announce beat, not a second invented number', () => {
  assert.equal(HEARTBEAT_FRESH_MS, ANNOUNCE_INTERVAL_MS,
    'a peer is "fresh" for exactly as long as one announce beat');
});

test('t916j (13) the probe timeout matches the sweep — same network, same expectation', () => {
  const { SCAN_PROBE_TIMEOUT_MS } = loadTs('src/main/teamlink/scanPlan.ts');
  assert.equal(HEARTBEAT_TIMEOUT_MS, SCAN_PROBE_TIMEOUT_MS);
});

test('t916j (14) only the peers HANDED IN are ever returned — a probe cannot invent a peer', () => {
  // The caller passes trusted peers only, so this can never resurrect an unpaired one. A heartbeat
  // is evidence of reachability, never of trust.
  const due = shouldProbe([peer({ team_id: 'a' }), peer({ team_id: 'b', hasAddress: false })], NOW);
  assert.deepEqual(due, ['a']);
});

test('t916j (15) several due peers are all returned — one answering does not excuse the rest', () => {
  // Same divergence as the sweep: finding SOMETHING is not finding everything.
  const due = shouldProbe([peer({ team_id: 'a' }), peer({ team_id: 'b' }), peer({ team_id: 'c' })], NOW);
  assert.deepEqual(due, ['a', 'b', 'c']);
});
