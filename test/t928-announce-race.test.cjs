'use strict';

/**
 * t-928 — AN ANNOUNCE THAT ARRIVES WHILE WE ARE KNOCKING IS NEWER EVIDENCE THAN THE KNOCK.
 *
 * Ryan found this while gating t-924, and it is NOT the overlap that card fixed: it happens inside
 * ONE beat, with one generation, so neither the serialization guard nor the generation guards can see
 * it. Hold the heartbeat's handshake to a peer's OLD address; let Discovery's `onCandidate` record a
 * valid announce from its NEW address; then let the old handshake fail. The fold wrote `failures: 1`
 * over a peer it had just been told is present — and `failures === 1` nulls the sweep clock by
 * design, so one stale failure bought a 253-host sweep for a machine that had announced itself half a
 * second earlier.
 *
 * The failure is not wrong about the ADDRESS — nobody answered there. It is wrong about the PEER,
 * and the probe state is about the peer.
 *
 * The mount below is t-924's, with the sighting Map exposed: that Map is what production's
 * `onCandidate` writes to (the callback is a closure inside `startTeamLink`, so it cannot be sliced,
 * and Ryan's reproduction that DID compose it folds into this same write).
 *
 * ORIGINAL HEADER of the harness this file reuses:
 *
 * t-924 — ONE beat at a time, per layer.
 *
 * Found while closing t-921 R4 and reported then as waste: `setInterval` does not wait for an async
 * callback, and a beat can legitimately outlast its own 15 s interval (253 addresses per interface in
 * waves of 50 at 500 ms, plus a handshake wave per 8 reachable hosts at 2 s). The sweep half was
 * already protected by stamping its clock before it runs; the heartbeat was not, so the next tick
 * started a second beat on top of the first.
 *
 * IT WAS NOT ONLY WASTE, which is the part the first report got wrong: two beats probe the same
 * silent peer and each folds its own result into `teamProbeState` AFTER its own await. Success first,
 * failure second leaves `failures: 1` on a peer that just answered — and `failures === 1` nulls the
 * sweep clock on purpose, so the overlap buys a full extra /24 sweep. W6 measures that pair.
 *
 * The guard carries the layer GENERATION rather than being a bare boolean, because a beat from a
 * torn-down layer releasing the flag the current layer holds is the same class as t-921's H2/R2/R3 —
 * a value read before an await and acted on after it. W4 and W5 are that case.
 *
 * Real here: the sliced `runPresenceBeat`/`runPresenceBeatOnce`/`runTeamSweep`/`teamDialingAllowed`
 * from index.ts, the real `shouldProbe`/`applyProbe` schedule and the real `probeAll`. Faked: the
 * handshake transport and the socket, at t-921's two seams. The fixture states `peerComm: true`
 * rather than leaving it absent (t-926).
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
const NOW = 9_000_000;

function sliceFunctions(names) {
  const sf = ts.createSourceFile('index.ts', SOURCE, ts.ScriptTarget.Latest, true);
  const found = new Map();
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) found.set(node.name.text, node.getText(sf));
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  for (const name of names) assert.ok(found.has(name), `${name} must still be a top-level function in index.ts`);
  return names.map((n) => found.get(n)).join('\n\n');
}
const BEAT_SOURCE = sliceFunctions(['teamDialingAllowed', 'teamHandshakeAt', 'runTeamSweep',
  'runPresenceBeatOnce', 'runPresenceBeat']);

const heartbeat = loadTs('src/main/teamlink/heartbeat.ts');
const scanPlan = loadTs('src/main/teamlink/scanPlan.ts');
const probe = loadTs('src/main/teamlink/probe.ts');
const sweepBeat = loadTs('src/main/teamlink/sweepBeat.ts');

const peerRecord = (over = {}) => ({ team_id: PEER, codename: 'Graceful Chili', host_name: 'winbox',
  os: 'win', fingerprint: 'FP1', role: 'normal', pubkey: 'PK1', pairedAt: 1,
  last_seen: NOW - 10 * 60_000,
  addresses: [{ host: '192.168.10.196', port: 53318, learned: 'discovery', ts: 1 }],
  orchestrationConsent: true, ...over });
const answer = (over = {}) => ({ team_id: PEER, pubkey: 'PK1', fingerprint: 'FP1',
  codename: 'Graceful Chili', os: 'win', port: 53318, sig: 'SIG', ...over });

/**
 * Mount the beat with a handshake I can HOLD open, which is the only way to have two beats in flight
 * at once without real sockets: beat A parks inside its handshake, beat B is started, and what B did
 * (or refused to do) is the measurement.
 */
function mount({ peers = { [PEER]: peerRecord() }, teams = { peerComm: true, discovery: false },
  open = [], handshakes = { '192.168.10.196': answer() }, lastSweepMs = NOW, failOnListPeers = false,
  probes = {},
  // t-924 W6b (Ryan): per-CALL outcomes for one address, so success-then-late-failure can be staged
  // rather than described — the release order of the parked handshakes is then the FOLD order.
  handshakeByCall = null } = {}) {
  const log = [];
  const asked = [];
  const clock = { now: NOW };
  let connects = 0;
  let broadcasts = 0;
  let listPeersCalls = 0;
  const seen = new Map();
  /** Resolvers for the handshakes currently parked, oldest first. */
  const parkedResolvers = [];
  /** How many of the next handshakes to park. */
  let holds = 0;
  const context = createIndexContext({
    teamLink: {
      listPeers: () => {
        listPeersCalls += 1;
        if (failOnListPeers) throw new Error('teams.json is unreadable');
        return { ...peers };
      },
      ensureSelf: () => ({ team_id: SELF, fingerprint: 'SELFFP', pubkey: 'SELFPK' }),
      markPeerAddress: () => true,
      currentCodename: () => 'Loyal Teapot'
    },
    teamPairing: { onAnnounce: () => {} },
    teamLinkGeneration: 1,
    teamLinkAbort: { signal: { aborted: false, addEventListener: () => {}, removeEventListener: () => {} } },
    teamPeerSeen: seen,
    teamProbeState: new Map(Object.entries(probes)),
    teamLastSweepMs: lastSweepMs,
    currentTeamPort: 53318,
    readConfig: () => ({ teams }),
    broadcastTeamsChanged: () => { broadcasts += 1; },
    hive: { appendLog: (row) => log.push(row) },
    listTeamLanInterfaces: () => [{ name: 'eth0', address: '192.168.10.5', netmask: '255.255.255.0' }],
    planScan: scanPlan.planScan,
    SCAN_CONCURRENCY_PER_INTERFACE: scanPlan.SCAN_CONCURRENCY_PER_INTERFACE,
    SCAN_PROBE_TIMEOUT_MS: scanPlan.SCAN_PROBE_TIMEOUT_MS,
    probeAll: (targets, options) => probe.probeAll(targets, { ...options,
      connect: async (target) => { connects += 1; return open.includes(target.host); } }),
    shouldProbe: heartbeat.shouldProbe,
    applyProbe: heartbeat.applyProbe,
    HEARTBEAT_FRESH_MS: heartbeat.HEARTBEAT_FRESH_MS,
    sweepDue: sweepBeat.sweepDue,
    replyIsPinnedPeer: sweepBeat.replyIsPinnedPeer,
    isIdentityConflict: sweepBeat.isIdentityConflict,
    peerProbeTarget: sweepBeat.peerProbeTarget,
    candidateFromHandshake: sweepBeat.candidateFromHandshake,
    HANDSHAKE_TIMEOUT_MS: sweepBeat.HANDSHAKE_TIMEOUT_MS,
    HANDSHAKE_CONCURRENCY: sweepBeat.HANDSHAKE_CONCURRENCY,
    PRESENCE_BEAT_MS: sweepBeat.PRESENCE_BEAT_MS,
    signOwnHandshake: (self) => ({ team_id: self.team_id, pubkey: self.pubkey, fingerprint: self.fingerprint, sig: 'OURS' }),
    pinnedIdentityConflict: () => null,
    requestHandshake: async (host, port) => {
      asked.push(`${host}:${port}`);
      const call = asked.length;
      const reply = handshakeByCall ? handshakeByCall[call - 1] : handshakes[host];
      if (holds > 0) {
        holds -= 1;
        await new Promise((resolve) => { parkedResolvers.push(resolve); });
      }
      if (!reply) throw new Error('handshake reply failed verification');
      return reply;
    },
    setTimeout, clearTimeout, AbortController, console,
    Date: { now: () => clock.now }
  });
  vm.runInContext(`${ts.transpileModule(BEAT_SOURCE, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText}
    globalThis.__beat = runPresenceBeat;`, context);
  return {
    beat: () => vm.runInContext('__beat()', context),
    /** Park the next `n` handshakes, so the beats holding them stay in flight. */
    park: (n = 1) => { holds += n; },
    /** Let the OLDEST parked handshake go, and give the queue a turn so that beat can finish. */
    release: async () => { parkedResolvers.shift()?.(); await new Promise((r) => setTimeout(r, 0)); },
    parked: () => parkedResolvers.length,
    replaceLayer: () => vm.runInContext('teamLinkGeneration = teamLinkGeneration + 1', context),
    flag: () => vm.runInContext('teamBeatRunning', context),
    advance: (ms) => { clock.now += ms; },
    /** What the beat folded per peer: the backoff state a stale failure would land in. */
    probeState: () => vm.runInContext('teamProbeState', context),
    /**
     * t-928: the seam Discovery's `onCandidate` writes to when an announce arrives. Production puts
     * the sighting in this exact Map from the callback that `startTeamLink` installs (a closure, so
     * it cannot be sliced); driving the Map is driving what that callback does, and Ryan's own
     * reproduction — which DID compose the real callback — folds into the same write.
     */
    announce: (at) => seen.set(PEER, at),
    seen: () => seen.get(PEER),
    /** The sweep clock — `null` means the next beat sweeps, which is what a phantom failure buys. */
    lastSweep: () => vm.runInContext('teamLastSweepMs', context),
    get connects() { return connects; },
    get broadcasts() { return broadcasts; },
    get listPeersCalls() { return listPeersCalls; },
    asked, log, clock
  };
}


const NEWER = NOW + 120;

test('t928 (R1) THE FIX: an announce during the await discards the stale failure', async () => {
  // Ryan's measured sequence, in order: knock at the old address, hear them at the new one while the
  // knock is in flight, then have the knock fail.
  const h = mount({ handshakeByCall: [null], lastSweepMs: NOW, teams: { peerComm: true } });
  h.park(1);
  const beat = h.beat();
  assert.equal(h.parked(), 1, 'the handshake to the OLD address is genuinely in flight');
  h.announce(NEWER);                       // Discovery hears them at the new address
  await h.release();
  await beat;
  assert.deepEqual({
    failures: h.probeState().get(PEER)?.failures,
    seen: h.seen(),
    sweepClock: h.lastSweep(),
    connects: h.connects
  }, { failures: undefined, seen: NEWER, sweepClock: NOW, connects: 0 },
  'no failure state, the fresh sighting survives, the sweep clock is untouched and nothing was swept');
});

test('t928 (R2) CONTROL: with no announce in flight, a failed probe still counts and still wakes the sweep', async () => {
  // The half that must NOT change. t-921 built the first-failure bridge on purpose: a peer that
  // stops answering at the address we have is exactly who the sweep exists to re-find.
  const h = mount({ handshakeByCall: [null], lastSweepMs: NOW, teams: { peerComm: true, discovery: false } });
  h.park(1);
  const beat = h.beat();
  await h.release();
  await beat;
  assert.equal(h.probeState().get(PEER)?.failures, 1, 'the failure is recorded');
  assert.equal(h.lastSweep(), null, 'and it wakes the sweep, which is the t-921 bridge');
});

test('t928 (R3) a SUCCESSFUL probe is unaffected by an announce arriving alongside it', async () => {
  // The guard is on the failure path only: a success already means they are present, and folding it
  // records the sighting the ordinary way.
  const h = mount({ handshakeByCall: [answer()], lastSweepMs: NOW, teams: { peerComm: true, discovery: false } });
  h.park(1);
  const beat = h.beat();
  h.announce(NEWER);
  await h.release();
  await beat;
  assert.equal(h.probeState().get(PEER)?.failures, 0, 'a success ends any run of failures');
  assert.ok(h.seen() >= NOW, 'and the sighting is recorded');
});

test('t928 (R4) a SPOOF is still reported, even when a newer announce arrives during the await', async () => {
  // The discard must not swallow the one signal that says somebody is impersonating a pinned peer.
  // The conflict row is written before the fold, and this pins that ordering rather than trusting it.
  const h = mount({ handshakeByCall: [answer({ pubkey: 'OTHER-KEY', fingerprint: 'FP1' })],
    lastSweepMs: NOW, teams: { peerComm: true, discovery: false } });
  h.park(1);
  const beat = h.beat();
  h.announce(NEWER);
  await h.release();
  await beat;
  const conflict = h.log.find((r) => r.kind === 'team-identity-conflict');
  assert.ok(conflict, 'the impersonation is logged');
  assert.equal(conflict.team_id, PEER);
  assert.equal(h.probeState().get(PEER), undefined, 'and the stale failure is still discarded');
});

test('t928 (R5) the equal-millisecond collision is UNREACHABLE here, and this is why', async () => {
  // Ryan raised equal-millisecond collisions and named a monotonic per-peer revision as the general
  // fix. I tried to pin a case for it and could not build one that is honest, which is the answer:
  // for THIS comparison the collision needs a peer whose previous sighting is in the same millisecond
  // as the new announce — and a peer heard in the current millisecond is inside the announce
  // freshness window, so `shouldProbe` never probes it and there is no fold to corrupt. The interlock
  // is what makes the millisecond comparison sufficient here, so the interlock is what gets pinned.
  //
  // It is NOT a general claim: if the freshness window ever drops near clock granularity, or another
  // caller folds a probe result outside `shouldProbe`, the revision counter comes back on the table.
  // A case that pinned a contrived same-millisecond scenario would have hidden that reasoning behind
  // a green tick.
  const h = mount({ handshakeByCall: [null], lastSweepMs: NOW, teams: { peerComm: true, discovery: false } });
  h.announce(NOW);                         // heard THIS millisecond
  await h.beat();
  assert.deepEqual(h.asked, [], 'a peer heard inside the freshness window is not probed at all');
  assert.equal(h.probeState().get(PEER), undefined, 'so nothing is folded and nothing can go stale');
  assert.equal(h.lastSweep(), NOW, 'and no failure exists to wake the sweep');
});

test('t928 (R6) the discard ENDS a run of failures, it does not just skip one', async () => {
  // A mutant survived until this case existed: with the `delete` removed, R1 stayed green, because a
  // peer on its FIRST probe has no state to leave behind. The case that tells the two apart is a peer
  // that has already failed twice — a laptop that was asleep — announcing itself from a new address
  // while we knock at the old one. Leaving `failures: 2` there keeps widening the backoff for a
  // machine we can hear; t-921 R1 already settled that finding them ENDS the run, and hearing them is
  // finding them.
  const h = mount({ handshakeByCall: [null], lastSweepMs: NOW, teams: { peerComm: true, discovery: false },
    probes: { [PEER]: { failures: 2, lastProbeMs: NOW - 5 * 60_000 } } });
  h.park(1);
  const beat = h.beat();
  h.announce(NEWER);
  await h.release();
  await beat;
  assert.equal(h.probeState().get(PEER), undefined,
    'the run of failures is over, not carried forward with one probe skipped');
});
