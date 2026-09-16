// t-651: the Phase-1 pairing/trust state machine (D5's "both screens confirm" ritual).
// Every test here proves the "carry R1 forward" instruction structurally: readyToTrust/
// finalizeTrust require BOTH confirmedByMe AND a verified peer disclosure, and neither a
// handshake alone nor a peer's disclosure alone (in either arrival order) is ever enough.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const P = loadTs('src/main/teamlink/pairing.ts');

function announce(overrides = {}) {
  return {
    v: 1, app: 'mspc-teams', team_id: 'team-a', codename: 'Brave Calculator',
    os: 'linux', fingerprint: 'fp-a', port: 53318, team_protocol: 1, ...overrides
  };
}

function handshake(overrides = {}) {
  return { team_id: 'team-a', pubkey: 'PUB-A', fingerprint: 'fp-a', sig: 'sig-a', ...overrides };
}

function confirmRecord(overrides = {}) {
  return {
    kind: 'confirm', team_id: 'team-a', team_name: 'Scranton', host_name: 'Inspiron',
    mspc_version: '0.4.650', team_protocol: 1, capabilities: [], role: 'normal',
    pubkey: 'PUB-A', fingerprint: 'fp-a', port: 53318, sig: 'sig-confirm-a', ...overrides
  };
}

test('onAnnounce/listCandidates: a fresh announce is listed, and ages out after CANDIDATE_STALE_MS', () => {
  const state = new P.PairingState();
  state.onAnnounce(announce(), '192.168.1.10');
  const now = Date.now();
  assert.equal(state.listCandidates(now).length, 1);
  assert.equal(state.listCandidates(now + 90_001)[0], undefined, 'a candidate silent for 90s+ must age out');
  assert.equal(state.listCandidates(now + 89_000).length, 1, 'must not age out one ms early');
});

test('ignore: removes the candidate and pending entry, and suppresses future announces', () => {
  const state = new P.PairingState();
  state.onAnnounce(announce(), '192.168.1.10');
  state.recordHandshake(handshake(), '192.168.1.10', 53318);
  state.ignore('team-a');
  assert.equal(state.listCandidates().length, 0);
  assert.equal(state.getPending('team-a'), undefined);
  state.onAnnounce(announce(), '192.168.1.10'); // re-announce after Ignore
  assert.equal(state.listCandidates().length, 0, 'an ignored team_id must not resurface from a later announce');
});

test('a NEW handshake for an ignored team_id supersedes the Ignore (operator explicitly re-engaged)', () => {
  const state = new P.PairingState();
  state.ignore('team-a');
  const row = state.recordHandshake(handshake(), '192.168.1.10', 53318);
  assert.equal(row.confirmedByMe, false);
  state.onAnnounce(announce(), '192.168.1.10');
  assert.equal(state.listCandidates().length, 1, 'a fresh handshake must lift a stale Ignore');
});

test('recordHandshake is idempotent and never sets confirmedByMe on its own', () => {
  const state = new P.PairingState();
  const a = state.recordHandshake(handshake(), '192.168.1.10', 53318, 'Brave Calculator', 'linux');
  assert.equal(a.confirmedByMe, false);
  const b = state.recordHandshake(handshake(), '192.168.1.10', 53318);
  assert.equal(b.confirmedByMe, false);
  assert.equal(state.listPending().length, 1, 'the same team_id must not duplicate the pending list');
});

test('a handshake carrying a DIFFERENT fingerprint for the same team_id resets confirmedByMe (no stale trust carry-over)', () => {
  const state = new P.PairingState();
  state.recordHandshake(handshake({ fingerprint: 'fp-a' }), '192.168.1.10', 53318);
  state.confirmLocally('team-a');
  assert.equal(state.getPending('team-a').confirmedByMe, true);
  // A re-handshake with a changed key (e.g. the peer reinstalled) must not inherit the old confirm.
  const after = state.recordHandshake(handshake({ fingerprint: 'fp-a-NEW', pubkey: 'PUB-A-NEW' }), '192.168.1.10', 53318);
  assert.equal(after.confirmedByMe, false, 'a fingerprint change must clear any prior local confirm');
});

test('an INBOUND pending row (no codename yet) is hydrated from a matching announce (angela nit 1)', () => {
  const state = new P.PairingState();
  // Inbound handshake carries no codename/os at all (the wire shape can't) — simulates the
  // peer having called US first, before we ever saw their announce.
  state.recordHandshake(handshake({ fingerprint: 'fp-a' }), '192.168.1.10', 53318);
  assert.equal(state.getPending('team-a').codename, undefined);
  state.onAnnounce(announce({ fingerprint: 'fp-a', codename: 'Brave Calculator', os: 'linux' }), '192.168.1.10');
  const row = state.getPending('team-a');
  assert.equal(row.codename, 'Brave Calculator');
  assert.equal(row.os, 'linux');
});

test('an announce with a DIFFERENT fingerprint never hydrates a pending row (cosmetic hydration, not a trust decision)', () => {
  const state = new P.PairingState();
  state.recordHandshake(handshake({ fingerprint: 'fp-a' }), '192.168.1.10', 53318);
  state.onAnnounce(announce({ team_id: 'team-a', fingerprint: 'fp-DIFFERENT', codename: 'Quiet Printer' }), '192.168.1.10');
  assert.equal(state.getPending('team-a').codename, undefined);
});

test('hydration never overwrites a codename the outbound path already supplied', () => {
  const state = new P.PairingState();
  state.recordHandshake(handshake({ fingerprint: 'fp-a' }), '192.168.1.10', 53318, 'Outbound Name', 'linux');
  state.onAnnounce(announce({ fingerprint: 'fp-a', codename: 'Different Announce Name' }), '192.168.1.10');
  assert.equal(state.getPending('team-a').codename, 'Outbound Name');
});

test('confirmLocally on an unknown team_id returns null and creates nothing', () => {
  const state = new P.PairingState();
  assert.equal(state.confirmLocally('team-ghost'), null);
  assert.equal(state.listPending().length, 0);
});

test('recordPeerConfirm refuses a record with no matching pending entry', () => {
  const state = new P.PairingState();
  assert.equal(state.recordPeerConfirm(confirmRecord()), false);
});

test('recordPeerConfirm refuses a record whose fingerprint does not match what this operator was shown', () => {
  const state = new P.PairingState();
  state.recordHandshake(handshake({ fingerprint: 'fp-a' }), '192.168.1.10', 53318);
  const accepted = state.recordPeerConfirm(confirmRecord({ fingerprint: 'fp-DIFFERENT', pubkey: 'PUB-DIFFERENT' }));
  assert.equal(accepted, false);
  assert.equal(state.getPending('team-a').peerRecord, undefined);
});

test('readyToTrust is false with only confirmedByMe, false with only a peer record, true with both (order: me first)', () => {
  const state = new P.PairingState();
  state.recordHandshake(handshake(), '192.168.1.10', 53318);
  assert.equal(state.readyToTrust('team-a'), false);
  state.confirmLocally('team-a');
  assert.equal(state.readyToTrust('team-a'), false, 'my own confirm alone must never be enough');
  state.recordPeerConfirm(confirmRecord());
  assert.equal(state.readyToTrust('team-a'), true);
});

test('readyToTrust reaches true with the OPPOSITE arrival order (peer confirm first, then me)', () => {
  const state = new P.PairingState();
  state.recordHandshake(handshake(), '192.168.1.10', 53318);
  state.recordPeerConfirm(confirmRecord());
  assert.equal(state.readyToTrust('team-a'), false, 'the peer confirming first must never be enough by itself');
  state.confirmLocally('team-a');
  assert.equal(state.readyToTrust('team-a'), true);
});

test('finalizeTrust returns null (and pins nothing) until readyToTrust is true', () => {
  const state = new P.PairingState();
  state.recordHandshake(handshake(), '192.168.1.10', 53318);
  state.confirmLocally('team-a');
  assert.equal(state.finalizeTrust('team-a', 'discovery'), null);
});

test('finalizeTrust builds the correct TeamRecord and clears the pending entry (one-time ritual)', () => {
  const state = new P.PairingState();
  state.recordHandshake(handshake(), '192.168.1.10', 53318, 'Brave Calculator', 'linux');
  state.confirmLocally('team-a');
  state.recordPeerConfirm(confirmRecord());
  const trusted = state.finalizeTrust('team-a', 'discovery');
  assert.equal(trusted.team_id, 'team-a');
  assert.equal(trusted.team_name, 'Scranton');
  assert.equal(trusted.host_name, 'Inspiron');
  assert.equal(trusted.codename, 'Brave Calculator', 'the LAN codename is a display label we already had, not part of the disclosure');
  assert.equal(trusted.fingerprint, 'fp-a');
  assert.deepEqual(trusted.addresses, [{ host: '192.168.1.10', port: 53318, learned: 'discovery', ts: trusted.addresses[0].ts }]);
  assert.ok(trusted.pairedAt);
  assert.equal(state.getPending('team-a'), undefined, 'a finalized pairing must not linger as pending');
});

test('cancelPending removes the pending entry but does NOT block a future re-Trust (unlike ignore)', () => {
  const state = new P.PairingState();
  state.recordHandshake(handshake(), '192.168.1.10', 53318);
  state.confirmLocally('team-a');
  state.cancelPending('team-a');
  assert.equal(state.getPending('team-a'), undefined);
  const row = state.recordHandshake(handshake(), '192.168.1.10', 53318);
  assert.equal(row.confirmedByMe, false, 'a fresh attempt after Cancel must start clean');
  state.onAnnounce(announce(), '192.168.1.10');
  assert.equal(state.listCandidates().length, 1, 'Cancel must not suppress future discovery the way Ignore does');
});

test('a fully-separate team_id pairing in parallel does not interfere with another', () => {
  const state = new P.PairingState();
  state.recordHandshake(handshake({ team_id: 'team-a', fingerprint: 'fp-a' }), '192.168.1.10', 53318);
  state.recordHandshake(handshake({ team_id: 'team-b', fingerprint: 'fp-b', pubkey: 'PUB-B' }), '192.168.1.20', 53318);
  state.confirmLocally('team-a');
  assert.equal(state.readyToTrust('team-b'), false);
  assert.equal(state.getPending('team-b').confirmedByMe, false);
});
