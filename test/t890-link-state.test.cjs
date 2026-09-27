'use strict';

/**
 * t-890 — the peer indicator must answer the question the operator is actually asking.
 *
 * The old dot was `last_seen` freshness alone, so on god's measured machines it was GREEN while
 * `peerComm=false` blocked every exchange. These cases pin the four ways a link can be blocked
 * apart from each other, and pin the two causes that produce the SAME unknown-recipient symptom
 * (local peerComm vs this peer's orchestration consent) to DIFFERENT states.
 */

const assert = require('node:assert/strict');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');

const {
  peerLinkState, linkStateKey, linkStateColor, PEER_OFFLINE_AFTER_MS
} = loadTs('src/renderer/src/teams/linkState.ts');

const NOW = 1_700_000_000_000;
const OPEN = { peerComm: true, emergencyStop: false };
const FRESH = { last_seen: NOW - 1_000, orchestrationConsent: true };

test('t-890 (1) everything open and heard recently is the ONLY talking state', () => {
  const v = peerLinkState(FRESH, OPEN, NOW);
  assert.equal(v.state, 'talking');
  assert.equal(v.blocking, null);
  assert.equal(v.online, true);
});

test('t-890 (2) peerComm off is comm-off and blames THIS machine — the measured root cause', () => {
  const v = peerLinkState(FRESH, { ...OPEN, peerComm: false }, NOW);
  assert.equal(v.state, 'comm-off');
  assert.equal(v.blocking, 'local');
});

test('t-890 (3) a peer we can HEAR but cannot talk to is not green', () => {
  const v = peerLinkState(FRESH, { ...OPEN, peerComm: false }, NOW);
  assert.equal(v.online, true, 'the announce IS fresh — that half was never wrong');
  assert.notEqual(linkStateColor(v.state), linkStateColor('talking'));
});

test('t-890 (4) no orchestration consent is its OWN state, not comm-off', () => {
  const v = peerLinkState({ ...FRESH, orchestrationConsent: false }, OPEN, NOW);
  assert.equal(v.state, 'no-consent');
  assert.equal(v.blocking, 'peer');
  assert.notEqual(v.state, 'comm-off', 'same symptom upstream, different fix — must differ here');
});

test('t-890 (5) emergency stop outranks peerComm: the switch that refuses FIRST is the one named', () => {
  const v = peerLinkState(FRESH, { peerComm: false, emergencyStop: true }, NOW);
  assert.equal(v.state, 'emergency-stop');
});

test('t-890 (6) allowed but unheard past the window is silent, blamed on the network', () => {
  const v = peerLinkState({ ...FRESH, last_seen: NOW - PEER_OFFLINE_AFTER_MS - 1 }, OPEN, NOW);
  assert.equal(v.state, 'silent');
  assert.equal(v.blocking, 'network');
  assert.equal(v.online, false);
});

test('t-890 (7) a peer never heard from at all is silent, not talking', () => {
  const v = peerLinkState({ orchestrationConsent: true }, OPEN, NOW);
  assert.equal(v.state, 'silent');
  assert.equal(v.online, false);
});

test('t-890 (8) the offline window is exclusive at the boundary, and 1ms inside still counts', () => {
  assert.equal(peerLinkState({ ...FRESH, last_seen: NOW - PEER_OFFLINE_AFTER_MS }, OPEN, NOW).online, false);
  assert.equal(peerLinkState({ ...FRESH, last_seen: NOW - PEER_OFFLINE_AFTER_MS + 1 }, OPEN, NOW).online, true);
});

test('t-890 (9) a LOCAL block is reported even while the peer is also out of earshot', () => {
  const v = peerLinkState({ last_seen: NOW - 10 * PEER_OFFLINE_AFTER_MS, orchestrationConsent: true },
    { ...OPEN, peerComm: false }, NOW);
  assert.equal(v.state, 'comm-off', 'the switch the operator can fix is the one named');
  assert.equal(v.online, false, 'and the half they cannot fix is NOT hidden by it');
});

test('t-890 (10) every state has its own copy key — no two states share a sentence', () => {
  const states = ['talking', 'emergency-stop', 'comm-off', 'no-consent', 'silent'];
  const keys = states.map(linkStateKey);
  assert.equal(new Set(keys).size, states.length);
  for (const k of keys) assert.match(k, /^teams\.link/);
});

test('t-890 (11) the renderer copy of OFFLINE_AFTER_MS matches main, or this file is lying', () => {
  const { OFFLINE_AFTER_MS } = loadTs('src/main/teamlink/discovery.ts');
  assert.equal(PEER_OFFLINE_AFTER_MS, OFFLINE_AFTER_MS,
    'duplicated across the process boundary on purpose — pinned so a drift is loud');
});

/**
 * Added after a mutant survived: swapping the peerComm and consent checks changed nothing any
 * case could see, because no case had BOTH off. The module's header claims an order — "the switch
 * that refuses FIRST is the one named" — so the order has to be pinned, not just asserted in prose.
 * peerComm wins because it is machine-wide: it explains why EVERY peer is blocked, while consent
 * explains only this one, and the operator who flips peerComm learns the most per action.
 */
test('t-890 (12) with BOTH the local switch and consent off, the machine-wide one is named', () => {
  const v = peerLinkState({ ...FRESH, orchestrationConsent: false },
    { peerComm: false, emergencyStop: false }, NOW);
  assert.equal(v.state, 'comm-off');
  assert.equal(v.blocking, 'local');
});
