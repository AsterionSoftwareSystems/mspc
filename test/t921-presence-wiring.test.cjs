'use strict';

/**
 * t-921 — the WIRING of the presence beat, not just the rules it calls.
 *
 * This is the fourth time this class has cost me a gate (t-890's producer gap, t-898's, t-916 TIP
 * 1's): the card's value lives in a handler, the tests exercise the pure functions the handler
 * calls, and the handler itself is unpinned. `t916g/j/k` and `t921-sweep-beat` pin where to look,
 * when to ask, how to knock and what an answer means. NONE of them would notice if the beat never
 * recorded a sighting, swept with the emergency stop on, or believed a bare open port.
 *
 * So this file slices the real `runPresenceBeat`, `runTeamSweep` and `teamHandshakeAt` out of
 * index.ts and runs them with the module scope they expect (createIndexContext, t-778).
 *
 * WHAT IS FAKED AND WHAT IS NOT, stated because it is the limit of what these cases prove: the
 * TRANSPORT is faked — `requestHandshake` (gateway.ts, whose own signature verification is pinned
 * by its tests) and the TCP connect inside the real `probeAll`. Everything that decides — the
 * schedule, the gates, who counts as present, what becomes a candidate — is the product's.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
const SELF = 'self-team';
const PEER = 'peer-1';

/** The three real function declarations, by name, as source text. */
function slice(names) {
  const sf = ts.createSourceFile('index.ts', SOURCE, ts.ScriptTarget.Latest, true);
  const found = new Map();
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) {
      found.set(node.name.text, node.getText(sf));
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  for (const name of names) assert.ok(found.has(name), `${name} must still be a top-level function in index.ts`);
  return names.map((n) => found.get(n)).join('\n\n');
}

const BEAT_SOURCE = slice(['teamHandshakeAt', 'runTeamSweep', 'runPresenceBeat']);

const heartbeat = loadTs('src/main/teamlink/heartbeat.ts');
const scanPlan = loadTs('src/main/teamlink/scanPlan.ts');
const probe = loadTs('src/main/teamlink/probe.ts');
const sweepBeat = loadTs('src/main/teamlink/sweepBeat.ts');

function peerRecord(over = {}) {
  return { team_id: PEER, codename: 'Graceful Chili', host_name: 'winbox', os: 'win', fingerprint: 'FP1',
    role: 'normal', pubkey: 'PK1', pairedAt: 1, last_seen: 1,
    addresses: [{ host: '192.168.10.196', port: 53318, learned: 'discovery', ts: 1 }],
    orchestrationConsent: true, ...over };
}

/**
 * Mount the sliced beat.
 *
 * `handshakes` is the fake far side: host -> the signed reply that address answers with, or null
 * for "nothing there". `open` is the set of hosts whose TCP connect succeeds, which is what the
 * real `probeAll` is driven with — so "answers a connect" and "answers a handshake" stay two
 * different facts, which is the whole point of the two stages.
 */
function mount({ peers = { [PEER]: peerRecord() }, teams = {}, handshakes = {}, open = [],
  interfaces = [{ name: 'eth0', address: '192.168.10.5', netmask: '255.255.255.0' }],
  now = Date.now(), aborted = false, pinned = null, lastSweepMs = null, probes = {} } = {}) {
  const log = [];
  const announced = [];
  const addressed = [];
  const asked = [];
  const seen = new Map();
  const probeState = new Map(Object.entries(probes));
  const clock = { now };
  let broadcasts = 0;
  const link = {
    listPeers: () => peers,
    ensureSelf: () => ({ team_id: SELF, fingerprint: 'SELFFP', pubkey: 'SELFPK' }),
    markPeerAddress: (team_id, addr) => { addressed.push({ team_id, ...addr }); return true; },
    currentCodename: () => 'Loyal Teapot'
  };
  const context = createIndexContext({
    teamLink: link,
    teamPairing: { onAnnounce: (a, host) => announced.push({ team_id: a.team_id, host, announce: a }) },
    teamLinkGeneration: 1,
    teamLinkAbort: { signal: { aborted, addEventListener: () => {}, removeEventListener: () => {} } },
    teamPeerSeen: seen,
    teamProbeState: probeState,
    // Seeded like production does on a running layer: a sweep that has ALREADY happened is what
    // makes "the sweep ran again" a measurement rather than the first beat's default.
    teamLastSweepMs: lastSweepMs,
    currentTeamPort: 53318,
    // ── imports are the harness's job (t-778) ───────────────────────────────────────────────────
    readConfig: () => ({ teams }),
    broadcastTeamsChanged: () => { broadcasts += 1; },
    hive: { appendLog: (row) => log.push(row) },
    listTeamLanInterfaces: () => interfaces,
    planScan: scanPlan.planScan,
    SCAN_CONCURRENCY_PER_INTERFACE: scanPlan.SCAN_CONCURRENCY_PER_INTERFACE,
    SCAN_PROBE_TIMEOUT_MS: scanPlan.SCAN_PROBE_TIMEOUT_MS,
    // The REAL wave logic, with the socket faked at the one seam it was built to inject.
    probeAll: (targets, options) => probe.probeAll(targets, { ...options,
      connect: async (target) => open.includes(target.host) }),
    shouldProbe: heartbeat.shouldProbe,
    applyProbe: heartbeat.applyProbe,
    sweepDue: sweepBeat.sweepDue,
    peerProbeTarget: sweepBeat.peerProbeTarget,
    candidateFromHandshake: sweepBeat.candidateFromHandshake,
    HANDSHAKE_TIMEOUT_MS: sweepBeat.HANDSHAKE_TIMEOUT_MS,
    HANDSHAKE_CONCURRENCY: sweepBeat.HANDSHAKE_CONCURRENCY,
    PRESENCE_BEAT_MS: sweepBeat.PRESENCE_BEAT_MS,
    signOwnHandshake: (self) => ({ team_id: self.team_id, pubkey: self.pubkey, fingerprint: self.fingerprint, sig: 'OURS' }),
    pinnedIdentityConflict: () => pinned,
    requestHandshake: async (host, port) => {
      asked.push(`${host}:${port}`);
      const reply = handshakes[host];
      if (!reply) throw new Error('handshake reply failed verification');
      return reply;
    },
    // vm contexts have their own globals; the slice uses these.
    setTimeout, clearTimeout, AbortController, console,
    Date: { now: () => clock.now }
  });
  vm.runInContext(ts.transpileModule(BEAT_SOURCE, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
    + '\nglobalThis.__beat = runPresenceBeat; globalThis.__sweep = runTeamSweep;', context);
  return {
    beat: () => vm.runInContext('__beat()', context),
    sweep: () => vm.runInContext('__sweep()', context),
    log, announced, addressed, asked, seen, probeState, clock,
    /** What the slice wrote back, so "the sweep clock moved" can be read. */
    lastSweep: () => vm.runInContext('teamLastSweepMs', context),
    get broadcasts() { return broadcasts; }
  };
}

const answer = (over = {}) => ({ team_id: PEER, pubkey: 'PK1', fingerprint: 'FP1',
  codename: 'Graceful Chili', os: 'win', port: 53318, sig: 'SIG', ...over });
const NOW = 5_000_000;
/** A peer we have not heard from in long enough to be due a probe. */
const silent = (over = {}) => peerRecord({ last_seen: NOW - 10 * 60_000, ...over });

test('t921 (W1) THE FIX: a peer we cannot hear but CAN reach is recorded as present', async () => {
  // The operator's case: two Windows machines paired with the Linux box, reachable over TCP, and
  // both read "disconnected" because the only thing feeding presence was an announce neither got.
  const h = mount({ peers: { [PEER]: silent() }, now: NOW,
    handshakes: { '192.168.10.196': answer() }, teams: { discovery: false } });
  await h.beat();
  assert.equal(h.seen.get(PEER), NOW, 'the sighting is recorded against the beat\'s clock');
  assert.equal(h.broadcasts, 1, 'and the UI is told, or the dot stays grey with fresh evidence behind it');
  assert.deepEqual(h.asked, ['192.168.10.196:53318']);
});

test('t921 (W2) a peer heard inside the announce window is not probed at all', async () => {
  const h = mount({ peers: { [PEER]: peerRecord({ last_seen: NOW - 1_000 }) }, now: NOW,
    handshakes: { '192.168.10.196': answer() }, teams: { discovery: false } });
  await h.beat();
  assert.deepEqual(h.asked, [], 'multicast already answered this; asking again is pure cost on both machines');
  assert.equal(h.seen.get(PEER), undefined);
});

test('t921 (W3) THE PRINTER ON THE OLD IP: another team answering is NOT this peer', async () => {
  // A completed handshake from a DIFFERENT team_id at that address means the address moved on. If
  // presence came from "something answered", a peer that is off would read as present forever.
  const h = mount({ peers: { [PEER]: silent() }, now: NOW,
    handshakes: { '192.168.10.196': answer({ team_id: 'someone-else' }) }, teams: { discovery: false } });
  await h.beat();
  assert.equal(h.seen.get(PEER), undefined, 'no sighting for the peer we asked about');
  assert.equal(h.probeState.get(PEER).failures, 1, 'and it counts as a failed probe, so the backoff widens');
  assert.equal(h.broadcasts, 0);
});

test('t921 (W4) an address that answers nothing widens the backoff instead of throwing', async () => {
  const h = mount({ peers: { [PEER]: silent() }, now: NOW, handshakes: {}, teams: { discovery: false } });
  await h.beat();
  assert.equal(h.seen.get(PEER), undefined);
  // Field by field on purpose: the object is created inside the vm realm, so a structural compare
  // fails on the prototype rather than on anything this case is about.
  assert.equal(h.probeState.get(PEER).failures, 1);
  assert.equal(h.probeState.get(PEER).lastProbeMs, NOW);
  await h.beat();
  assert.equal(h.probeState.get(PEER).failures, 1, 'the second beat is inside the backoff, so it does not ask again');
});

test('t921 (W5) a peer with no address learned yet is skipped, not guessed at', async () => {
  const h = mount({ peers: { [PEER]: silent({ addresses: [] }) }, now: NOW, teams: { discovery: false } });
  await h.beat();
  assert.deepEqual(h.asked, []);
});

test('t921 (W6) the gates are read LIVE, and both stop the beat dead', async () => {
  for (const teams of [{ emergencyStop: true }, { peerComm: false }]) {
    const h = mount({ peers: { [PEER]: silent() }, now: NOW, handshakes: { '192.168.10.196': answer() },
      teams, open: ['192.168.10.23'] });
    await h.beat();
    assert.deepEqual(h.asked, [], `${JSON.stringify(teams)} must stop every knock, sweep included`);
    assert.equal(h.seen.get(PEER), undefined);
    assert.deepEqual(h.log, []);
  }
});

test('t921 (W7) THE SWEEP: only a host that answers a connect is asked who it is', async () => {
  // Two stages, two costs. 254 cheap connects nominate; the few that answer get a handshake.
  const h = mount({ peers: {}, now: NOW, open: ['192.168.10.23'],
    handshakes: { '192.168.10.23': answer({ team_id: 'found-1' }) }, teams: {} });
  await h.beat();
  assert.deepEqual(h.asked, ['192.168.10.23:53318'], 'exactly the reachable host, out of 253 planned');
  assert.equal(h.announced.length, 1, 'and a verified reply becomes a CANDIDATE');
  assert.equal(h.announced[0].team_id, 'found-1');
  assert.equal(h.announced[0].host, '192.168.10.23');
  assert.equal(h.addressed.length, 0, 'nothing is pinned for a machine we have not paired with');
});

test('t921 (W8) an open port that is NOT a peer becomes nothing at all', async () => {
  // Ryan's LocalSend finding: "an unrelated open TCP port is insufficient". A web server on 53318
  // answers the connect and fails the handshake, and must not appear as a machine to pair with.
  const h = mount({ peers: {}, now: NOW, open: ['192.168.10.23'], handshakes: {}, teams: {} });
  await h.beat();
  assert.deepEqual(h.announced, []);
  assert.equal(h.log.find((r) => r.kind === 'team-sweep').reachable, 1, 'it WAS reachable…');
  assert.equal(h.log.find((r) => r.kind === 'team-sweep').identified, 0, '…and it was not a peer');
});

test('t921 (W9) a swept host that is already a paired peer is a SIGHTING too', async () => {
  const h = mount({ peers: { [PEER]: silent({ addresses: [{ host: '10.0.0.9', port: 53318, ts: 1 }] }) },
    now: NOW, open: ['192.168.10.23'], handshakes: { '192.168.10.23': answer() }, teams: {} });
  await h.beat();
  assert.equal(h.seen.get(PEER), NOW, 'found at a NEW address, so this is how a peer that moved comes back');
  assert.deepEqual(h.addressed, [{ team_id: PEER, host: '192.168.10.23', port: 53318 }]);
  assert.ok(h.broadcasts >= 1);
});

test('t921 (W10) we never list ourselves, however we are reached', async () => {
  const h = mount({ peers: {}, now: NOW, open: ['192.168.10.7'],
    handshakes: { '192.168.10.7': answer({ team_id: SELF }) }, teams: {} });
  await h.beat();
  assert.deepEqual(h.announced, []);
});

test('t921 (W11) a pinned team_id answering with a different key is refused and named', async () => {
  const h = mount({ peers: {}, now: NOW, open: ['192.168.10.23'],
    handshakes: { '192.168.10.23': answer({ team_id: 'pinned-1', fingerprint: 'OTHER' }) },
    pinned: { team_id: 'pinned-1', fingerprint: 'FP-PINNED' }, teams: {} });
  await h.beat();
  assert.deepEqual(h.announced, [], 'finding a spoof by sweeping changes nothing about it being one');
  const row = h.log.find((r) => r.kind === 'team-identity-conflict');
  assert.ok(row, 'and it is logged like the multicast path logs it');
  assert.equal(row.receivedFingerprint, 'OTHER');
});

test('t921 (W12) discovery off stops the SWEEP and leaves the heartbeat running', async () => {
  // The distinction the card turns on: knocking on the door of a machine we already paired with is
  // not discovery. A peer we trust must not go dark because we stopped listening to multicast.
  const h = mount({ peers: { [PEER]: silent() }, now: NOW, open: ['192.168.10.23'],
    handshakes: { '192.168.10.196': answer(), '192.168.10.23': answer({ team_id: 'found-1' }) },
    teams: { discovery: false } });
  await h.beat();
  assert.deepEqual(h.asked, ['192.168.10.196:53318'], 'the peer, yes; the subnet, no');
  assert.deepEqual(h.announced, []);
  assert.equal(h.log.find((r) => r.kind === 'team-sweep'), undefined);
});

test('t921 (W13) the sweep writes ONE row, and says when a /24 is not the whole subnet', async () => {
  const h = mount({ peers: {}, now: NOW, teams: {},
    interfaces: [{ name: 'eth0', address: '10.1.2.5', netmask: '255.255.0.0' }] });
  await h.beat();
  const rows = h.log.filter((r) => r.kind === 'team-sweep');
  assert.equal(rows.length, 1, '254 probes are not 254 pieces of news');
  assert.equal(rows[0].partial, true, 'a /16 swept as a /24 must not report "nobody is there" as fact');
  assert.deepEqual(rows[0].interfaces, ['eth0']);
});

test('t921 (W14) a torn-down layer stops dialling', async () => {
  const h = mount({ peers: { [PEER]: silent() }, now: NOW, open: ['192.168.10.23'],
    handshakes: { '192.168.10.196': answer() }, teams: {}, aborted: true });
  await h.beat();
  assert.deepEqual(h.asked, [], 'an aborted layer must not keep asking the network questions');
});

/**
 * The claim that cannot be read off any single case: presence comes from an identity, never from an
 * open socket. Pinned against the source because this harness fakes the transport.
 */
test('t921 (W15) production feeds presence from the handshake, not from the connect', () => {
  const beat = SOURCE.slice(SOURCE.indexOf('async function runPresenceBeat'));
  const body = beat.slice(0, beat.indexOf('\nfunction '));
  assert.match(body, /teamHandshakeAt\(target\.host, target\.port, signal\)/,
    'the heartbeat must ask WHO answered');
  assert.match(body, /reply\.team_id === teamId/,
    'and record presence only when it is the peer it asked about');
  assert.ok(!/tcpConnect/.test(body), 'a bare connect must not be what marks a peer present');
});

/**
 * The layer boundary, pinned the way t711 pins the rest of it (by source, because `stopTeamLink`
 * runs on every config write and the thing being checked is an ordering, not a value).
 *
 * A timer left armed after the layer is gone keeps dialling the network for a generation that no
 * longer exists — the exact failure t-772 wrote the detach-then-close rule for.
 */
test('t921 (W16) the beat starts with the layer, and the layer takes it down with it', () => {
  const stop = SOURCE.slice(SOURCE.indexOf('function stopTeamLink'), SOURCE.indexOf('function teamsSnapshot'));
  assert.ok(stop.includes('teamPresenceTimer = null;'), 'the timer handle is DETACHED first');
  assert.ok(stop.includes('if (presenceTimer) clearInterval(presenceTimer)'), 'and cleared through the detached handle');
  assert.ok(stop.indexOf('teamPresenceTimer = null;') < stop.indexOf('clearInterval(presenceTimer)'),
    'presence first, then order — a missing detach must not pass on -1 < positive (t-772 R2)');
  // Per-layer memory: a backoff carried into a new layer makes its first beat claim it has already
  // been waiting, and a stale sweep clock skips the sweep the operator restarted the layer to get.
  assert.ok(stop.includes('teamProbeState = null;'));
  assert.ok(stop.includes('teamLastSweepMs = null;'));
  assert.ok(stop.includes('teamPresenceStart = null;'), 'and so is the first beat still waiting out its delay');
  assert.ok(stop.includes('clearTimeout(presenceStart)'), 'or it fires into a layer that is gone');
  const start = SOURCE.slice(SOURCE.indexOf('function startTeamLink'));
  assert.match(start, /teamPresenceTimer = setInterval\(beat, PRESENCE_BEAT_MS\)/, 'armed at layer start');
  // SCHEDULED, not called: startTeamLink runs on every config write, and a function that dials the
  // network as a side effect of being called is a function every caller has to know that about.
  // Measured: calling it inline reddened t704, whose vm slice of startTeamLink has no timers at all.
  assert.match(start, /teamPresenceStart = setTimeout\(beat, FIRST_BEAT_DELAY_MS\)/, 'first beat scheduled');
  // The closure that the timers call of course mentions the beat; what must NOT be there is a call
  // that runs it while `startTeamLink` is still on the stack.
  assert.ok(!/^\s*beat\(\);/m.test(start.slice(0, start.indexOf('onConfigWritten'))),
    'and the beat is never invoked inside startTeamLink itself');
});

test('t921 (W17) a peer that stopped answering makes the sweep due NOW', async () => {
  // How a peer that changed IP comes back when multicast is dropped in both directions: the old
  // address fails, and instead of waiting out the sweep's own five minutes the beat looks for them
  // in the same pass. The sweep clock starts RECENT here, so this measures the wake-up and not the
  // first-beat default.
  const moved = { host: '192.168.10.77', port: 53318 };
  const h = mount({ peers: { [PEER]: silent() }, now: NOW, lastSweepMs: NOW - 1_000,
    open: [moved.host], handshakes: { [moved.host]: answer() }, teams: {} });
  await h.beat();
  assert.deepEqual(h.asked, ['192.168.10.196:53318', `${moved.host}:53318`],
    'the stale address first, then the sweep that found the new one in the same beat');
  assert.equal(h.seen.get(PEER), NOW, 'and they are present again');
  assert.deepEqual(h.addressed, [{ team_id: PEER, host: moved.host, port: 53318 }], 'at the address that answered');
});

test('t921 (W18) ...but only on the FIRST failure: an off machine is not a sweep every beat', async () => {
  // A machine that is simply off fails every probe. If each failure woke the sweep, the cheap clock
  // would pay the expensive one's price forever — which is the reason the two were separated.
  const h = mount({ peers: { [PEER]: silent() }, now: NOW, lastSweepMs: NOW - 1_000,
    probes: { [PEER]: { failures: 3, lastProbeMs: NOW - 10 * 60_000 } },
    open: ['192.168.10.23'], handshakes: {}, teams: {} });
  await h.beat();
  assert.deepEqual(h.asked, ['192.168.10.196:53318'], 'it asked, it failed, and it did NOT sweep');
  assert.equal(h.probeState.get(PEER).failures, 4, 'the backoff keeps widening instead');
  assert.equal(h.lastSweep(), NOW - 1_000, 'the sweep clock is untouched');
  assert.equal(h.log.find((r) => r.kind === 'team-sweep'), undefined);
});

test('t921 (W19) the sweep records that it ran: the next beat does not sweep again', async () => {
  // Without this, the interval is decorative — the beat runs every 15 seconds and a sweep clock
  // that never advances turns each one into 254 connects per interface.
  const h = mount({ peers: {}, now: NOW, teams: {} });
  await h.beat();
  assert.equal(h.log.filter((r) => r.kind === 'team-sweep').length, 1, 'the first beat of a layer sweeps');
  assert.equal(h.lastSweep(), NOW, 'and says when');
  await h.beat();
  assert.equal(h.log.filter((r) => r.kind === 'team-sweep').length, 1, 'the next beat is inside the interval');
  h.clock.now = NOW + sweepBeat.SWEEP_INTERVAL_MS;
  await h.beat();
  assert.equal(h.log.filter((r) => r.kind === 'team-sweep').length, 2, 'and it sweeps again once the interval is out');
});
