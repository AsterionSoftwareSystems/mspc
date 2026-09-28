'use strict';

/**
 * t-921 — the decisions the presence beat makes before it touches a socket.
 *
 * The one that could be silently wrong is not the schedule (t916j pins that) nor the sockets
 * (t916k): it is what an ANSWER means. A completed TCP connect says something is listening; a
 * verified handshake says who. Ryan measured LocalSend requiring the second before believing a
 * host (t-917), and this file pins the refusals that follow from it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  sweepDue, peerProbeTarget, candidateFromHandshake,
  PRESENCE_BEAT_MS, SWEEP_INTERVAL_MS, HANDSHAKE_TIMEOUT_MS, HANDSHAKE_CONCURRENCY, PROTOCOL_UNDISCLOSED
} = loadTs('src/main/teamlink/sweepBeat.ts');

const SELF = 'self-team';
const reply = (over = {}) => ({ team_id: 'peer-1', pubkey: 'PK', fingerprint: 'FP',
  codename: 'Graceful Chili', os: 'win', port: 53318, sig: 'SIG', ...over });

test('t921 (B1) the first sweep of a layer is due at once; then it waits out the interval', () => {
  // `null` is "never swept in this layer". An operator who just enabled Teams to find another
  // machine must not wait for a second clock before anything is looked for.
  assert.equal(sweepDue(null, 0), true);
  assert.equal(sweepDue(1_000, 1_000 + SWEEP_INTERVAL_MS - 1), false);
  assert.equal(sweepDue(1_000, 1_000 + SWEEP_INTERVAL_MS), true);
});

test('t921 (B2) the two clocks are deliberately different costs', () => {
  // One connect per silent peer every beat, 254 per interface per sweep. If these ever collapse
  // into one number, the cheap thing starts paying the expensive thing's price.
  assert.ok(PRESENCE_BEAT_MS < SWEEP_INTERVAL_MS);
  assert.ok(HANDSHAKE_TIMEOUT_MS < PRESENCE_BEAT_MS, 'a handshake must not outlive the beat that asked for it');
  assert.ok(HANDSHAKE_CONCURRENCY > 0);
});

test('t921 (B3) the address to knock on is the one learned most RECENTLY', () => {
  // A peer that moved has both addresses on its record and the old one may answer as something
  // else entirely, so recency decides — never array order.
  const peer = { addresses: [
    { host: '192.168.10.196', port: 53318, ts: 10 },
    { host: '192.168.10.23', port: 53318, ts: 99 }
  ] };
  assert.deepEqual(peerProbeTarget(peer), { host: '192.168.10.23', port: 53318, ts: 99 });
});

test('t921 (B4) no usable address is null, not a guess', () => {
  for (const peer of [undefined, {}, { addresses: [] }, { addresses: [{ host: '', port: 1 }] },
    { addresses: [{ host: 'h', port: 0 }] }, { addresses: [{ host: 'h' }] }, { addresses: [null] }]) {
    assert.equal(peerProbeTarget(peer), null, `${JSON.stringify(peer)} has nothing to probe`);
  }
});

test('t921 (B5) a verified reply becomes the announce the discovery path already handles', () => {
  const verdict = candidateFromHandshake({ reply: reply(), host: '192.168.10.23', port: 53318, selfTeamId: SELF });
  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.announce, { v: 1, app: 'mspc-teams', team_id: 'peer-1', codename: 'Graceful Chili',
    os: 'win', fingerprint: 'FP', port: 53318, team_protocol: PROTOCOL_UNDISCLOSED });
});

test('t921 (B6) THE ONE RESULT THAT IS NEVER USEFUL: ourselves', () => {
  // Our own gateway answers on every interface we listen on, and a sweep can reach us by an address
  // planScan did not know was ours (an alias, a second NIC on the same wire).
  const verdict = candidateFromHandshake({ reply: reply({ team_id: SELF }), host: '192.168.10.5', port: 53318, selfTeamId: SELF });
  assert.deepEqual(verdict, { ok: false, reason: 'self' });
});

test('t921 (B7) a reply that does not say who it is is refused, not renamed', () => {
  // A build old enough to answer without a codename or an os (0.4.653) would otherwise be listed
  // under a name this machine invented, and the pairing dialog prints both verbatim. Those peers
  // are still reachable by multicast and by Pair-by-address, where the name comes from them.
  assert.deepEqual(candidateFromHandshake({ reply: reply({ codename: undefined }), host: 'h', port: 1, selfTeamId: SELF }),
    { ok: false, reason: 'anonymous' });
  assert.deepEqual(candidateFromHandshake({ reply: reply({ os: undefined }), host: 'h', port: 1, selfTeamId: SELF }),
    { ok: false, reason: 'anonymous' });
  assert.deepEqual(candidateFromHandshake({ reply: reply({ os: 'solaris' }), host: 'h', port: 1, selfTeamId: SELF }),
    { ok: false, reason: 'anonymous' }, 'and an os we cannot render is not silently kept');
});

test('t921 (B8) an incomplete identity is refused before anything else', () => {
  for (const broken of [{ team_id: '' }, { team_id: '   ' }, { fingerprint: '' }, { pubkey: '' }]) {
    assert.deepEqual(candidateFromHandshake({ reply: reply(broken), host: 'h', port: 1, selfTeamId: SELF }),
      { ok: false, reason: 'incomplete' }, `${JSON.stringify(broken)} cannot become a candidate`);
  }
  assert.deepEqual(candidateFromHandshake({ reply: null, host: 'h', port: 1, selfTeamId: SELF }),
    { ok: false, reason: 'incomplete' }, 'and no reply at all is the same refusal, not a throw');
});

test('t921 (B9) the callback port is the peer\'s own, falling back to the one that answered', () => {
  const said = candidateFromHandshake({ reply: reply({ port: 61000 }), host: 'h', port: 53318, selfTeamId: SELF });
  assert.equal(said.announce.port, 61000, 'a peer on a non-default port must be callable there');
  for (const missing of [undefined, 0, -1, 'x']) {
    const verdict = candidateFromHandshake({ reply: reply({ port: missing }), host: 'h', port: 53318, selfTeamId: SELF });
    assert.equal(verdict.announce.port, 53318, `port ${missing} falls back to the answering port`);
  }
});

test('t921 (B10) a swept candidate says its protocol is UNDISCLOSED rather than guessing one', () => {
  // The handshake carries no protocol version. Zero records the absence; inventing 1 would be a
  // fact nobody stated, and a candidate's team_protocol is exactly the kind of field something
  // later starts to trust.
  assert.equal(PROTOCOL_UNDISCLOSED, 0);
  assert.equal(candidateFromHandshake({ reply: reply(), host: 'h', port: 1, selfTeamId: SELF }).announce.team_protocol, 0);
});

/**
 * t-921 R1 (Ryan's H1) — the pinned KEY, not just the pinned name.
 *
 * `gateway.ts` verifies that whoever signed a handshake owns the key INSIDE it. Ryan generated two
 * real Ed25519 keypairs, signed with the second while keeping the first's `team_id`, and the
 * heartbeat recorded the pinned peer as present. The sweep already refused the same bytes because
 * it goes through `pinnedIdentityConflict`; the heartbeat compared the name only.
 */
const { replyIsPinnedPeer, isIdentityConflict } = loadTs('src/main/teamlink/sweepBeat.ts');
const pinnedPeer = (over = {}) => ({ team_id: 'peer-1', fingerprint: 'FP', pubkey: 'PK', ...over });

test('t921 (B11) the pinned peer, the pinned fingerprint and the pinned key all have to match', () => {
  assert.deepEqual(replyIsPinnedPeer(reply(), pinnedPeer(), 'peer-1'), { ok: true });
});

test('t921 (B12) THE SPOOF: this peer\'s team_id signed with another key is refused', () => {
  // Internally consistent and verifiable — and not the machine we paired with.
  assert.deepEqual(replyIsPinnedPeer(reply({ fingerprint: 'OTHER', pubkey: 'OTHERPK' }), pinnedPeer(), 'peer-1'),
    { ok: false, reason: 'fingerprint' });
  assert.deepEqual(replyIsPinnedPeer(reply({ pubkey: 'OTHERPK' }), pinnedPeer(), 'peer-1'),
    { ok: false, reason: 'key' }, 'the same fingerprint with a different key is refused too');
});

test('t921 (B13) another team answering that address is a different refusal, on purpose', () => {
  // The printer-on-the-old-IP case: a failed probe, not news. Only the same-id-wrong-key case earns
  // the conflict row, or the row that means "someone is impersonating a machine you trust" would be
  // buried under every stale DHCP lease on the network.
  assert.deepEqual(replyIsPinnedPeer(reply({ team_id: 'someone-else' }), pinnedPeer(), 'peer-1'),
    { ok: false, reason: 'team' });
  assert.equal(isIdentityConflict('team'), false);
  assert.equal(isIdentityConflict('fingerprint'), true);
  assert.equal(isIdentityConflict('key'), true);
  assert.equal(isIdentityConflict('unpinned'), false, 'an unpaired peer is not a spoof either');
});

test('t921 (B14) a peer we do not trust cannot be resurrected by whatever answers its old address', () => {
  for (const pinned of [undefined, {}, pinnedPeer({ fingerprint: '' }), pinnedPeer({ pubkey: '   ' })]) {
    assert.deepEqual(replyIsPinnedPeer(reply(), pinned, 'peer-1'), { ok: false, reason: 'unpinned' },
      'no pinned record, no presence — unpairing has to actually mean something');
  }
});

test('t921 (B15) no reply, or a nameless one, is a plain failure', () => {
  assert.deepEqual(replyIsPinnedPeer(null, pinnedPeer(), 'peer-1'), { ok: false, reason: 'team' });
  assert.deepEqual(replyIsPinnedPeer(reply({ team_id: '  ' }), pinnedPeer(), 'peer-1'), { ok: false, reason: 'team' });
});
