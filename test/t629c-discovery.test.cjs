// t-629c Phase 1 (D4, D13 tier 1): announce schema carries `codename` and NEVER `team_name`,
// `os` as the family enum only; self-ignore by team_id/fingerprint; a spoofed announce (known
// address, different fingerprint) is refused, never silently re-paired; offline after 3 missed
// intervals; the LAN interface is picked over docker/virbr/br- bridges (A5).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const loadTs = require('./load-ts.cjs');

const D = loadTs('src/main/teamlink/discovery.ts');

test('buildAnnounce carries exactly the pre-trust fields — codename, never team_name (F11)', () => {
  const a = D.buildAnnounce({ team_id: 't1', fingerprint: 'fp1', team_protocol: 1 }, 'Determined Stapler', 53318, 'linux');
  assert.deepEqual(a, { v: 1, app: 'mspc-teams', team_id: 't1', codename: 'Determined Stapler', os: 'linux', fingerprint: 'fp1', port: 53318, team_protocol: 1 });
  assert.equal('team_name' in a, false);
  assert.equal('host_name' in a, false);
  assert.equal('mspc_version' in a, false);
  assert.equal('capabilities' in a, false);
  assert.equal('role' in a, false);
});

test('parseAnnounce round-trips a well-formed announce', () => {
  const a = D.buildAnnounce({ team_id: 't1', fingerprint: 'fp1', team_protocol: 1 }, 'Determined Stapler', 53318, 'win');
  const parsed = D.parseAnnounce(Buffer.from(JSON.stringify(a)));
  assert.deepEqual(parsed, a);
});

test('parseAnnounce rejects malformed / wrong-schema / wrong-app / bad os payloads', () => {
  assert.equal(D.parseAnnounce(Buffer.from('not json')), null);
  assert.equal(D.parseAnnounce(Buffer.from(JSON.stringify({ v: 2, app: 'mspc-teams' }))), null);
  assert.equal(D.parseAnnounce(Buffer.from(JSON.stringify({ v: 1, app: 'other-app' }))), null);
  assert.equal(D.parseAnnounce(Buffer.from(JSON.stringify({
    v: 1, app: 'mspc-teams', team_id: 't1', codename: 'X', os: 'macos', fingerprint: 'fp', port: 1, team_protocol: 1
  }))), null, 'os must be linux|win only, never a third value');
  assert.equal(D.parseAnnounce(Buffer.from(JSON.stringify({
    v: 1, app: 'mspc-teams', team_id: 't1', codename: 'X', os: 'linux', team_name: 'Scranton', fingerprint: 'fp', port: 1, team_protocol: 1
  }))).team_name, undefined, 'an injected team_name field must never survive parsing into the typed Announce');
});

test('isSelfAnnounce: matches by team_id OR by fingerprint (either alone is enough to self-ignore)', () => {
  const a = D.buildAnnounce({ team_id: 'self-id', fingerprint: 'self-fp', team_protocol: 1 }, 'X', 1, 'linux');
  assert.equal(D.isSelfAnnounce(a, 'self-id', 'other-fp'), true);
  assert.equal(D.isSelfAnnounce(a, 'other-id', 'self-fp'), true);
  assert.equal(D.isSelfAnnounce(a, 'other-id', 'other-fp'), false);
});

test('evaluateAgainstKnownAddress: same address + same fingerprint is fine; same address + different fingerprint is spoofed (D4)', () => {
  const known = [{ host: '192.168.10.145', fingerprint: 'AAAA' }];
  assert.deepEqual(D.evaluateAgainstKnownAddress('192.168.10.145', 'AAAA', known), { spoofed: false });
  assert.deepEqual(D.evaluateAgainstKnownAddress('192.168.10.145', 'BBBB', known), { spoofed: true, matchedFingerprint: 'AAAA' });
  // A NEW address with a KNOWN fingerprint (the DHCP-move case, D4) is never flagged as spoofed —
  // that is "update addresses," a different code path than this refusal check.
  assert.deepEqual(D.evaluateAgainstKnownAddress('192.168.10.200', 'AAAA', known), { spoofed: false });
  // An address never seen before has nothing to contradict.
  assert.deepEqual(D.evaluateAgainstKnownAddress('10.0.0.1', 'ZZZZ', known), { spoofed: false });
});

test('isOnline: exactly 3 missed 30s intervals (90s) marks offline (D4)', () => {
  const now = 1_000_000;
  assert.equal(D.isOnline(now - 89_000, now), true);
  assert.equal(D.isOnline(now - 90_000, now), false);
  assert.equal(D.OFFLINE_AFTER_MS, D.ANNOUNCE_INTERVAL_MS * 3);
});

test('pickLanInterface skips docker/virbr/br- bridges and picks a real non-internal IPv4 (A5)', () => {
  const fake = {
    lo: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    docker0: [{ family: 'IPv4', address: '172.17.0.1', internal: false }],
    virbr0: [{ family: 'IPv4', address: '192.168.122.1', internal: false }],
    'br-abcdef123456': [{ family: 'IPv4', address: '172.18.0.1', internal: false }],
    wlan0: [{ family: 'IPv4', address: '192.168.10.209', internal: false }]
  };
  assert.deepEqual(D.pickLanInterface(fake), { name: 'wlan0', address: '192.168.10.209' });
});

test('pickLanInterface returns null when nothing qualifies (offline / CI sandbox)', () => {
  const fake = { lo: [{ family: 'IPv4', address: '127.0.0.1', internal: true }] };
  assert.equal(D.pickLanInterface(fake), null);
});

test('Discovery over loopback: two instances announce via unicast to each other and each surfaces the other as a candidate, never itself', async (t) => {
  // Real multicast on loopback is flaky by design (the architecture doc's own tier-2 note), so
  // this proves the wire format + self-ignore + candidate surfacing end to end using direct
  // unicast sends between two ephemeral ports — the same `onCandidate`/self-ignore code path
  // real multicast delivery would drive, without depending on the host's multicast plumbing.
  const selfA = { team_id: 'team-a', fingerprint: 'fp-a', team_protocol: 1 };
  const selfB = { team_id: 'team-b', fingerprint: 'fp-b', team_protocol: 1 };
  const candidatesAtA = [];
  const candidatesAtB = [];

  const sockA = dgram.createSocket('udp4');
  const sockB = dgram.createSocket('udp4');
  t.after(() => { sockA.close(); sockB.close(); });

  await new Promise((resolve) => sockA.bind(0, '127.0.0.1', resolve));
  await new Promise((resolve) => sockB.bind(0, '127.0.0.1', resolve));
  const portA = sockA.address().port;
  const portB = sockB.address().port;

  sockA.on('message', (msg) => {
    const a = D.parseAnnounce(msg);
    if (a && !D.isSelfAnnounce(a, selfA.team_id, selfA.fingerprint)) candidatesAtA.push(a);
  });
  sockB.on('message', (msg) => {
    const a = D.parseAnnounce(msg);
    if (a && !D.isSelfAnnounce(a, selfB.team_id, selfB.fingerprint)) candidatesAtB.push(a);
  });

  const announceA = Buffer.from(JSON.stringify(D.buildAnnounce(selfA, 'Determined Stapler', portA, 'linux')));
  const announceB = Buffer.from(JSON.stringify(D.buildAnnounce(selfB, 'Steady Copier', portB, 'linux')));

  await new Promise((resolve) => sockA.send(announceA, portB, '127.0.0.1', resolve)); // A -> B
  await new Promise((resolve) => sockB.send(announceB, portA, '127.0.0.1', resolve)); // B -> A
  // Self-send: A also "hears" its own announce (loopback echo scenario) and must drop it.
  await new Promise((resolve) => sockA.send(announceA, portA, '127.0.0.1', resolve));

  // A fixed sleep here was flaky under load (a busy floor's other suites running concurrently
  // slow down loopback UDP delivery past a short fixed wait) — poll instead, with a generous
  // ceiling, so the test is exactly as fast as delivery actually is and never a coin flip.
  const deadline = Date.now() + 2000;
  while ((candidatesAtA.length < 1 || candidatesAtB.length < 1) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.equal(candidatesAtA.length, 1);
  assert.equal(candidatesAtA[0].team_id, 'team-b');
  assert.equal(candidatesAtB.length, 1);
  assert.equal(candidatesAtB[0].team_id, 'team-a');
});
