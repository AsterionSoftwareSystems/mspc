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

// t-921 R3: `teamDialingAllowed` is sliced too, not stubbed — whether the gate is asked again after
// each await is precisely what the new cases measure, so the real reader has to be the one running.
// t-924 added the one-beat-at-a-time wrapper, so the body of the beat is `runPresenceBeatOnce` and
// `runPresenceBeat` is the guard that calls it. BOTH are sliced: dropping the wrapper would test a
// beat the product no longer calls directly, and dropping the body would leave the wrapper calling
// an undefined function.
// t-940 R1: `runPresenceBeatOnce` now calls `retryConfirmedPairings` (it finishes a pairing this
// operator already confirmed, through whichever direction works), so the slice has to carry it or
// the beat throws `retryConfirmedPairings is not defined`. That is the class this file's own header
// warns about: a rename or a new call inside a sliced function shows up as a red in every harness
// that slices it, never as a conflict.
const BEAT_SOURCE = slice(['teamDialingAllowed', 'teamHandshakeAt', 'runTeamSweep',
  'retryConfirmedPairings', 'runPresenceBeatOnce', 'runPresenceBeat']);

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
function mount({ peers = { [PEER]: peerRecord() }, teams: teamsOverride = {}, handshakes = {}, open = [],
  interfaces = [{ name: 'eth0', address: '192.168.10.5', netmask: '255.255.255.0' }],
  now = Date.now(), aborted = false, pinned = null, lastSweepMs = null, probes = {} } = {}) {
  // t-926: the fixture STATES the consent it relies on. `peerComm` reached this harness absent, and
  // the dialing gate used to read absent as "yes" — so 23 of these cases were measuring a beat that
  // had never been given permission, and they all went red the moment the gate was made fail-closed
  // like every other reader of the key. Production never sees it absent (`readConfig` merges
  // DEFAULT_TEAMS_CONFIG, t-629c), so a fixture that leaves it out describes a config that cannot
  // happen. A case that wants the switch off — or absent — says so in its own `teams`.
  const teams = { peerComm: true, ...teamsOverride };
  const log = [];
  const announced = [];
  const addressed = [];
  const asked = [];
  const seen = new Map();
  const probeState = new Map(Object.entries(probes));
  const clock = { now };
  /** Set by `replaceLayerDuringHandshake`: runs inside the in-flight handshake and forces its answer. */
  let handshakeHook = null;
  /** Set by `duringHandshake`: runs inside the in-flight handshake; the reply is resolved normally.
   *  `duringHandshakeHost` aims it at ONE address, because the beat may knock twice (the peer's own
   *  address, then a swept one) and which handshake the unpair lands in is the whole question. */
  let duringHandshakeHook = null;
  let duringHandshakeHost = null;
  let newSeen = null;
  let newProbes = null;
  /** How many sockets the sweep actually opened, and a hook to act from inside one. */
  let connects = 0;
  let connectHook = null;
  let broadcasts = 0;
  const link = {
    // A fresh object per call, because the real one re-reads the store from disk every time
    // (teamlink.ts `listPeers`). Handing out one shared object made a CAPTURED reference see later
    // deletions, so "the caller kept a stale list" could not be measured here at all — the same
    // class of fixture flaw as the three Ryan found in R1.
    listPeers: () => ({ ...peers }),
    ensureSelf: () => ({ team_id: SELF, fingerprint: 'SELFFP', pubkey: 'SELFPK' }),
    markPeerAddress: (team_id, addr) => { addressed.push({ team_id, ...addr }); return true; },
    currentCodename: () => 'Loyal Teapot'
  };
  const context = createIndexContext({
    teamLink: link,
    // t-940 R2: the beat asks this (an import, so the harness supplies it) before awaiting the
    // pairing retry — a beat with nothing to finish must not suspend before its first handshake.
    pendingAwaitingOurConfirm: loadTs('src/main/teamlink/pairing.ts').pendingAwaitingOurConfirm,
    // t-940 R1: the beat asks for pending pairings too; this fixture has none.
    teamPairing: { onAnnounce: (a, host) => announced.push({ team_id: a.team_id, host, announce: a }),
      listPending: () => [] },
    teamLinkGeneration: 1,
    teamLinkAbort: { signal: { aborted, addEventListener: () => {}, removeEventListener: () => {} } },
    teamPeerSeen: seen,
    teamProbeState: probeState,
    // Seeded like production does on a running layer: a sweep that has ALREADY happened is what
    // makes "the sweep ran again" a measurement rather than the first beat's default.
    teamLastSweepMs: lastSweepMs,
    currentTeamPort: 53318,
    // ── imports are the harness's job (t-778) ───────────────────────────────────────────────────
    // A live read, not a snapshot: `teams` is mutated by `flipGate` below, which is how an operator
    // pressing the emergency stop in the middle of a beat looks from in here.
    readConfig: () => ({ teams }),
    broadcastTeamsChanged: () => { broadcasts += 1; },
    hive: { appendLog: (row) => log.push(row) },
    listTeamLanInterfaces: () => interfaces,
    planScan: scanPlan.planScan,
    SCAN_CONCURRENCY_PER_INTERFACE: scanPlan.SCAN_CONCURRENCY_PER_INTERFACE,
    SCAN_PROBE_TIMEOUT_MS: scanPlan.SCAN_PROBE_TIMEOUT_MS,
    // The REAL wave logic, with the socket faked at the one seam it was built to inject.
    probeAll: (targets, options) => probe.probeAll(targets, { ...options,
      connect: async (target) => {
        connects += 1;
        if (connectHook) connectHook(target, connects);
        return open.includes(target.host);
      } }),
    shouldProbe: heartbeat.shouldProbe,
    applyProbe: heartbeat.applyProbe,
    sweepDue: sweepBeat.sweepDue,
    // t-921 R1: the pinned-identity rule and the freshness window the reconcile reads. Imports are
    // the harness's job (t-778) — a derived null seed would turn each of these into 'not a function'.
    replyIsPinnedPeer: sweepBeat.replyIsPinnedPeer,
    isIdentityConflict: sweepBeat.isIdentityConflict,
    HEARTBEAT_FRESH_MS: heartbeat.HEARTBEAT_FRESH_MS,
    peerProbeTarget: sweepBeat.peerProbeTarget,
    candidateFromHandshake: sweepBeat.candidateFromHandshake,
    HANDSHAKE_TIMEOUT_MS: sweepBeat.HANDSHAKE_TIMEOUT_MS,
    HANDSHAKE_CONCURRENCY: sweepBeat.HANDSHAKE_CONCURRENCY,
    PRESENCE_BEAT_MS: sweepBeat.PRESENCE_BEAT_MS,
    signOwnHandshake: (self) => ({ team_id: self.team_id, pubkey: self.pubkey, fingerprint: self.fingerprint, sig: 'OURS' }),
    pinnedIdentityConflict: () => pinned,
    requestHandshake: async (host, port) => {
      asked.push(`${host}:${port}`);
      if (duringHandshakeHook && (duringHandshakeHost === null || duringHandshakeHost === host)) {
        const fn = duringHandshakeHook;
        duringHandshakeHook = null;         // one in-flight event, as in the measured incident
        fn();
      }
      if (handshakeHook) {
        const forced = handshakeHook();
        handshakeHook = null;
        if (!forced) throw new Error('handshake request aborted');
        return forced;
      }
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
    /**
     * Replace the layer WHILE a handshake is in flight — exactly what teardown does, in the window
     * Ryan found: bump the generation, swap the link, hand the beat brand-new maps and a fresh sweep
     * clock. The old beat then resumes holding nothing but module globals that now belong to
     * somebody else.
     */
    /** Run something in the middle of the next in-flight handshake, and answer it normally. */
    duringHandshake: (fn, atHost = null) => { duringHandshakeHook = fn; duringHandshakeHost = atHost; },
    onConnect: (fn) => { connectHook = fn; },
    get connects() { return connects; },
    /** The operator flips a switch. No layer restart: config writes do not replace the layer. */
    flipGate: (next) => { Object.assign(teams, next); },
    /** The operator unpairs. No layer restart — that is the whole point of Ryan's residual. */
    unpair: (teamId) => { delete peers[teamId]; },
    replaceLayerDuringHandshake: (resolveWith) => {
      handshakeHook = () => {
        vm.runInContext('teamLinkGeneration = teamLinkGeneration + 1', context);
        vm.runInContext('teamPeerSeen = new Map(); teamProbeState = new Map()', context);
        vm.runInContext(`teamLastSweepMs = ${lastSweepMs}`, context);
        newSeen = vm.runInContext('teamPeerSeen', context);
        newProbes = vm.runInContext('teamProbeState', context);
        return resolveWith;
      };
    },
    /** The record moves on: what `link.listPeers()` answers from here on. */
    movePeer: (address) => { peers[PEER] = { ...peers[PEER], addresses: [{ ...address, ts: 2 }] }; },
    setReachable: (hosts) => { open.length = 0; open.push(...hosts); },
    setHandshakes: (next) => { for (const k of Object.keys(handshakes)) delete handshakes[k];
      Object.assign(handshakes, next); },
    log, announced, addressed, asked, clock,
    // After a replacement these must be the NEW layer's maps: the whole question in H2 is whether
    // the old beat wrote into them.
    get seen() { return newSeen ?? seen; },
    get probeState() { return newProbes ?? probeState; },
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
  // t-921 R1 (H1): "the peer it asked about" is not enough — it has to be the PINNED key. Ryan
  // signed a reply with a second real keypair, kept the peer's team_id, and this path recorded a
  // sighting. The comparison now goes through the same rule the sweep uses.
  assert.match(body, /replyIsPinnedPeer\(reply, pinned, teamId\)/,
    'and record presence only for the peer AND the key the operator pinned');
  // t-921 R2: against the CURRENT pin, not the copy read before the handshake. An unpair does not
  // restart the layer, so nothing else in this loop can notice it.
  assert.match(body, /const pinned = link\.listPeers\(\)\[teamId\];\s*\n\s*if \(!pinned\)/,
    'the trust is re-read after the await, and a peer that is gone is skipped');
  // Ordering by index rather than by one regex: what H2 is about is that the guard sits BETWEEN the
  // suspension and the first read of layer state, and a distance-limited pattern would fail for the
  // length of a comment instead of for the thing it guards.
  const suspend = body.indexOf('await teamHandshakeAt');
  const guard = body.indexOf('if (!stillCurrent()) return;', suspend);
  const fold = body.indexOf('replyIsPinnedPeer', suspend);
  assert.ok(suspend > 0 && guard > suspend && guard < fold,
    'the post-await generation guard must come before anything is read or folded (H2)');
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

/**
 * t-921 R1 — the three gaps Ryan measured on b05e8f0d5, each driven through the real beat.
 *
 * All three were invisible to the nineteen cases above, and each for a different reason worth
 * remembering: H1 because every fixture reply carried the pinned key, H2 because no fixture ever
 * replaced the layer WHILE a handshake was in flight, and M3 because no fixture moved the same peer
 * twice.
 */
test('t921 (W20) H1 THE SPOOF: this peer\'s team_id signed with another key is not presence', async () => {
  const h = mount({ peers: { [PEER]: silent() }, now: NOW, teams: { discovery: false },
    handshakes: { '192.168.10.196': answer({ fingerprint: 'OTHERFP', pubkey: 'OTHERPK' }) } });
  await h.beat();
  assert.equal(h.seen.get(PEER), undefined, 'a verifiable signature by the WRONG key is not a sighting');
  assert.equal(h.broadcasts, 0);
  assert.equal(h.probeState.get(PEER).failures, 1, 'it is a failed probe, and the backoff widens');
  const row = h.log.find((r) => r.kind === 'team-identity-conflict');
  assert.ok(row, 'and someone impersonating a machine we trust is named, as on the multicast path');
  assert.equal(row.receivedFingerprint, 'OTHERFP');
  assert.equal(row.expectedFingerprint, 'FP1');
});

test('t921 (W21) H1 control: the PINNED key is still a sighting, and a stranger is still quiet', async () => {
  const ok = mount({ peers: { [PEER]: silent() }, now: NOW, teams: { discovery: false },
    handshakes: { '192.168.10.196': answer() } });
  await ok.beat();
  assert.equal(ok.seen.get(PEER), NOW, 'the pinned key, the pinned fingerprint: present');
  // And the printer case stays the quiet failure it was: no conflict row for a stale DHCP lease, or
  // the row that means "impersonation" would be buried under every one of them.
  const stranger = mount({ peers: { [PEER]: silent() }, now: NOW, teams: { discovery: false },
    handshakes: { '192.168.10.196': answer({ team_id: 'someone-else' }) } });
  await stranger.beat();
  assert.equal(stranger.log.find((r) => r.kind === 'team-identity-conflict'), undefined);
  assert.equal(stranger.probeState.get(PEER).failures, 1);
});

/** The layer is replaced WHILE the handshake is in flight — both directions Ryan reproduced. */
function racing({ resolveWith }) {
  const h = mount({ peers: { [PEER]: silent() }, now: NOW, lastSweepMs: NOW - 1_000, teams: {} });
  h.replaceLayerDuringHandshake(resolveWith);
  return h;
}

test('t921 (W22) H2: a beat that resumes into a REPLACED layer writes nothing (failure path)', async () => {
  const h = racing({ resolveWith: null });
  await h.beat();
  assert.equal(h.probeState.size, 0, 'no failure entry in the new layer\'s map');
  assert.equal(h.seen.size, 0);
  assert.equal(h.lastSweep(), NOW - 1_000, 'and the new layer\'s sweep clock is untouched');
  assert.equal(h.broadcasts, 0);
});

test('t921 (W23) H2: ...and a reply that arrives after the swap is not presence either', async () => {
  const h = racing({ resolveWith: answer() });
  await h.beat();
  assert.equal(h.seen.size, 0, 'presence belongs to the layer that asked, and that layer is gone');
  assert.equal(h.probeState.size, 0);
  assert.equal(h.lastSweep(), NOW - 1_000);
});

test('t921 (W24) M3: a sweep that FINDS them ends the run of failures, so a second move recovers', async () => {
  // Ryan's scenario end to end: fail at the old address, find them by sweeping, then move again.
  const h = mount({ peers: { [PEER]: silent() }, now: NOW, lastSweepMs: NOW - 1_000,
    open: ['192.168.10.77'], handshakes: { '192.168.10.77': answer() }, teams: {} });
  await h.beat();
  assert.equal(h.addressed.at(-1).host, '192.168.10.77', 'found at the new address');
  assert.equal(h.probeState.get(PEER), undefined, 'and the failure count is cleared, not left at 1');

  // Second move: the peer's record now points at .77, which stops answering; .88 is where they are.
  h.movePeer({ host: '192.168.10.77', port: 53318 });
  h.clock.now = NOW + 60_001;
  h.setReachable(['192.168.10.88']);
  h.setHandshakes({ '192.168.10.88': answer() });
  await h.beat();
  assert.equal(h.addressed.at(-1).host, '192.168.10.88',
    'the second move recovers on the same rule — before the fix this waited out the five-minute clock');
  assert.equal(h.log.filter((r) => r.kind === 'team-sweep').length, 2);
});

test('t921 (W25) M3: a peer we HEAR again clears its stale failures, without touching W18\'s', async () => {
  // The announce half. The backoff counts failures SINCE we last heard them, so a peer that came
  // back on its own must not keep a count from before — while a peer that is simply absent keeps
  // widening, which is what W18 pins.
  const heard = mount({ peers: { [PEER]: peerRecord({ last_seen: NOW - 1_000 }) }, now: NOW,
    probes: { [PEER]: { failures: 4, lastProbeMs: NOW - 10 * 60_000 } }, teams: { discovery: false } });
  await heard.beat();
  assert.equal(heard.probeState.get(PEER), undefined, 'heard inside the announce window: the count is stale');
  const absent = mount({ peers: { [PEER]: silent() }, now: NOW, teams: { discovery: false },
    probes: { [PEER]: { failures: 4, lastProbeMs: NOW - 10 * 60_000 } }, handshakes: {} });
  await absent.beat();
  assert.equal(absent.probeState.get(PEER).failures, 5, 'still absent: the backoff keeps widening');
});

/**
 * t-921 R2 (Ryan's residual) — trust read BEFORE a handshake is not trust.
 *
 * Measured by him with the real `TeamLink` store and the real `unpairRequest`: unpair while the
 * handshake is in flight and the pin is gone from disk, yet the beat recorded a sighting and
 * broadcast it. The generation guard cannot catch this — unpairing does not restart the layer —
 * and `replyIsPinnedPeer` was right all along: the CALLER handed it a stale record.
 */
test('t921 (W26) unpaired while the handshake was in flight: no sighting, no state', async () => {
  const h = mount({ peers: { [PEER]: silent() }, now: NOW, teams: { discovery: false },
    // A backoff already on the books, or "it leaves no state behind" would be true by accident.
    probes: { [PEER]: { failures: 2, lastProbeMs: NOW - 10 * 60_000 } },
    handshakes: { '192.168.10.196': answer() } });
  h.duringHandshake(() => h.unpair(PEER));
  await h.beat();
  assert.equal(h.seen.get(PEER), undefined, 'a machine we no longer trust cannot be present');
  assert.equal(h.broadcasts, 0);
  assert.equal(h.probeState.get(PEER), undefined, 'and it leaves no backoff behind for a peer that is gone');
  assert.equal(h.log.find((r) => r.kind === 'team-identity-conflict'), undefined,
    'nor is it a spoof: there is simply nothing pinned to compare against');
});

test('t921 (W27) ...and the same during a SWEEP: a candidate again, never a peer again', async () => {
  const h = mount({ peers: { [PEER]: silent({ addresses: [{ host: '10.0.0.9', port: 53318, ts: 1 }] }) },
    now: NOW, open: ['192.168.10.23'], handshakes: { '192.168.10.23': answer() }, teams: {} });
  // The heartbeat's own knock fails (nothing at 10.0.0.9) and the sweep finds them at .23. The
  // unpair lands INSIDE the sweep's handshake — after `runTeamSweep` has read its own peer list,
  // which is the only window where the sweep can act on a stale one.
  h.duringHandshake(() => h.unpair(PEER), '192.168.10.23');
  await h.beat();
  assert.equal(h.seen.get(PEER), undefined, 'not a sighting of a trusted peer');
  assert.deepEqual(h.addressed, [], 'and no address is pinned for a machine that is not pinned');
  assert.equal(h.announced.length, 1, 'it IS offered as a candidate again, which is what discovery is for');
  assert.equal(h.announced[0].team_id, PEER);
});

/**
 * t-921 R3 (mine, found auditing my own diff for the class Ryan kept finding) — the GATES were read
 * once at the top of the beat and then acted on across every await.
 *
 * Same shape as H2 and R2 one level up: a decision read before a suspension is not the decision the
 * operator is making. And this is the switch whose entire meaning is "stop talking to other machines
 * NOW" — a beat with several silent peers spends seconds handshaking, and the sweep is 254 connects
 * per interface after that.
 */
test('t921 (W28) an emergency stop pressed mid-beat stops the NEXT handshake', async () => {
  const quiet = { addresses: [{ host: '192.168.10.196', port: 53318, ts: 1 }] };
  const h = mount({ now: NOW, teams: { discovery: false }, handshakes: {},
    peers: { [PEER]: silent(), 'peer-2': silent({ team_id: 'peer-2', ...quiet }) } });
  h.duringHandshake(() => h.flipGate({ emergencyStop: true }));
  await h.beat();
  assert.equal(h.asked.length, 1, 'one knock was already in flight; the second must not happen');
  assert.equal(h.seen.size, 0);
});

test('t921 (W29) ...and it stops the SWEEP, which is the expensive half', async () => {
  const h = mount({ peers: { [PEER]: silent() }, now: NOW, teams: {}, handshakes: {},
    open: ['192.168.10.23'] });
  h.duringHandshake(() => h.flipGate({ emergencyStop: true }));
  await h.beat();
  assert.deepEqual(h.asked, ['192.168.10.196:53318'], 'the peer knock, and then nothing');
  assert.equal(h.log.find((r) => r.kind === 'team-sweep'), undefined, 'no sweep was even started');
  assert.deepEqual(h.announced, []);
});

test('t921 (W30) peerComm off mid-beat is the same statement in calmer words', async () => {
  const h = mount({ peers: { [PEER]: silent() }, now: NOW, teams: {}, handshakes: {},
    open: ['192.168.10.23'] });
  h.duringHandshake(() => h.flipGate({ peerComm: false }));
  await h.beat();
  assert.equal(h.log.find((r) => r.kind === 'team-sweep'), undefined);
});

test('t921 (W31) the sweep stops DIALLING mid-flight, not after finishing its 254 hosts', async () => {
  // `probeAll` polls the signal between waves, so the gate has to be inside it. Without this the
  // operator's stop lands after every connect the sweep had planned.
  const h = mount({ peers: {}, now: NOW, teams: {}, open: [] });
  h.onConnect((target, count) => { if (count === 1) h.flipGate({ emergencyStop: true }); });
  await h.beat();
  assert.ok(h.connects < 60, `the sweep abandoned its waves (${h.connects} connects, 253 planned)`);
});

test('t921 (W32) with the stop on, the beat does nothing at all — not even bookkeeping', async () => {
  // The top-of-beat gate, made distinguishable from the ones inside the loops: with the stop on this
  // must not even reconcile a stale failure count. "Off" means off, and frozen state is also what an
  // operator inspecting a stopped layer expects to find.
  const h = mount({ peers: { [PEER]: peerRecord({ last_seen: NOW - 1_000 }) }, now: NOW,
    probes: { [PEER]: { failures: 4, lastProbeMs: NOW - 10 * 60_000 } },
    teams: { emergencyStop: true } });
  await h.beat();
  assert.equal(h.probeState.get(PEER).failures, 4, 'the count is left exactly as it was');
  assert.deepEqual(h.asked, []);
});

test('t921 (W33) a stop during the first handshake wave cancels the waves after it', async () => {
  // The sweep handshakes in waves of HANDSHAKE_CONCURRENCY. Twenty reachable hosts is three waves,
  // and the gate belongs between them as much as between the connects.
  const hosts = Array.from({ length: 20 }, (_, i) => `192.168.10.${30 + i}`);
  const h = mount({ peers: {}, now: NOW, teams: {}, open: hosts,
    handshakes: Object.fromEntries(hosts.map((host, i) => [host, answer({ team_id: `found-${i}` })])) });
  h.duringHandshake(() => h.flipGate({ emergencyStop: true }));
  await h.beat();
  assert.ok(h.asked.length <= sweepBeat.HANDSHAKE_CONCURRENCY,
    `one wave at most, got ${h.asked.length} of ${hosts.length}`);
  assert.ok(h.announced.length <= sweepBeat.HANDSHAKE_CONCURRENCY);
});

/**
 * t-921 R4 — Ryan's boundary, and god's decision on it: STOPPING IS STOPPING for the work already in
 * flight too. The socket that was open when the operator pressed the stop may finish — we cannot
 * un-send it — but its RESULT is discarded.
 *
 * R3 made the gates live, which stopped the next DIAL. Ryan then measured what the dial that was
 * ALREADY in flight still did: a stop during a heartbeat wrote `failures: 1` and stamped the sweep
 * clock, and a stop during a handshake wave still applied the eight candidates that came back.
 */
test('t921 (W34) a stop DURING a heartbeat leaves no failure, no presence, no clock', async () => {
  const h = mount({ peers: { [PEER]: silent() }, now: NOW, lastSweepMs: NOW - 1_000, teams: {},
    handshakes: { '192.168.10.196': answer() }, open: ['192.168.10.23'] });
  h.duringHandshake(() => h.flipGate({ emergencyStop: true }));
  await h.beat();
  assert.equal(h.asked.length, 1, 'the knock that was in flight finished; nothing else was dialled');
  assert.equal(h.probeState.get(PEER), undefined, 'and its result is DISCARDED: no failure recorded');
  assert.equal(h.seen.size, 0, 'nor presence, even though this reply was the pinned peer');
  assert.equal(h.lastSweep(), NOW - 1_000,
    'and the sweep clock is untouched — stamping it would claim a sweep that never ran');
  assert.equal(h.broadcasts, 0);
});

test('t921 (W35) a stop DURING a handshake wave applies none of the replies that come back', async () => {
  const hosts = Array.from({ length: 6 }, (_, i) => `192.168.10.${40 + i}`);
  const h = mount({ peers: {}, now: NOW, teams: {}, open: hosts,
    handshakes: Object.fromEntries(hosts.map((host, i) => [host, answer({ team_id: `found-${i}` })])) });
  // The stop lands inside the FIRST handshake of the only wave, so all six were in flight.
  h.duringHandshake(() => h.flipGate({ emergencyStop: true }), hosts[0]);
  await h.beat();
  assert.ok(h.asked.length >= 1, 'the wave was in flight and finished');
  assert.deepEqual(h.announced, [], 'and not one of its replies became a candidate');
  // The row is still written, and it SAYS it was cut short. "6 reachable, 0 identified" on its own
  // would read as "six open ports, none of them a peer", which is not what happened.
  const row = h.log.find((r) => r.kind === 'team-sweep');
  assert.equal(row.interrupted, 'stopped');
  assert.equal(row.identified, 0);
  assert.equal(row.sighted, 0);
});

test('t921 (W36) control: with nothing stopped, the same two paths still do their work', async () => {
  // The guards must not have turned the feature off. Same two shapes, no stop.
  const beat = mount({ peers: { [PEER]: silent() }, now: NOW, lastSweepMs: NOW - 1_000, teams: {},
    handshakes: { '192.168.10.196': answer() } });
  await beat.beat();
  assert.equal(beat.seen.get(PEER), NOW, 'the heartbeat still records presence');
  const sweep = mount({ peers: {}, now: NOW, teams: {}, open: ['192.168.10.41'],
    handshakes: { '192.168.10.41': answer({ team_id: 'found-1' }) } });
  await sweep.beat();
  assert.equal(sweep.announced.length, 1, 'and the sweep still produces candidates');
  assert.equal(sweep.lastSweep(), NOW, 'and stamps its clock when it really ran');
  assert.equal(sweep.log.find((r) => r.kind === 'team-sweep').interrupted, null,
    'a sweep that finished says so by not claiming an interruption');
});

test('t926 (W37) a beat with peerComm ABSENT does not dial at all', async () => {
  // t-926, at the level the operator meets it. The gate used to read an absent `peerComm` as "yes",
  // so a machine whose config never mentioned the switch handshaked its peers and swept the subnet;
  // the sidebar meanwhile was told peerComm was off, because the snapshot has always read `=== true`.
  // Explicit `undefined` beats the harness's own seed, which is the only way to express "the key is
  // not there" now that the fixture states its consent.
  const h = mount({ peers: { [PEER]: silent() }, now: NOW, open: ['192.168.10.41'],
    handshakes: { '192.168.10.196': answer(), '192.168.10.41': answer({ team_id: 'found-1' }) },
    teams: { peerComm: undefined } });
  await h.beat();
  assert.deepEqual(h.asked, [], 'no handshake is attempted, on either clock');
  assert.equal(h.connects, 0, 'and not one socket is opened for the sweep');
  assert.equal(h.seen.get(PEER), undefined, 'nothing is recorded as present');
  assert.equal(h.announced.length, 0, 'and nothing becomes a candidate');
  assert.equal(h.broadcasts, 0);
});
