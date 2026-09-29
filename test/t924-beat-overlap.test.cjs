'use strict';

/**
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
// t-940 R1: `runPresenceBeatOnce` now calls `retryConfirmedPairings` (it finishes a pairing this
// operator already confirmed, through whichever direction works), so the slice has to carry it or
// the beat throws `retryConfirmedPairings is not defined`. That is the class this file's own header
// warns about: a rename or a new call inside a sliced function shows up as a red in every harness
// that slices it, never as a conflict.
const BEAT_SOURCE = sliceFunctions(['teamDialingAllowed', 'teamHandshakeAt', 'runTeamSweep',
  'retryConfirmedPairings', 'runPresenceBeatOnce', 'runPresenceBeat']);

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
  // t-924 W6b (Ryan): per-CALL outcomes for one address, so success-then-late-failure can be staged
  // rather than described — the release order of the parked handshakes is then the FOLD order.
  handshakeByCall = null } = {}) {
  const log = [];
  const asked = [];
  const clock = { now: NOW };
  let connects = 0;
  let broadcasts = 0;
  let listPeersCalls = 0;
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
    // t-940 R2: the beat asks this (an import, so the harness supplies it) before awaiting the
    // pairing retry — a beat with nothing to finish must not suspend before its first handshake.
    pendingAwaitingOurConfirm: loadTs('src/main/teamlink/pairing.ts').pendingAwaitingOurConfirm,
    // t-940 R1: the beat asks for pending pairings too; this fixture has none.
    teamPairing: { onAnnounce: () => {}, listPending: () => [] },
    teamLinkGeneration: 1,
    teamLinkAbort: { signal: { aborted: false, addEventListener: () => {}, removeEventListener: () => {} } },
    teamPeerSeen: new Map(),
    teamProbeState: new Map(),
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
    /** What the beat folded per peer: the backoff state the phantom failure would land in. */
    probeState: () => vm.runInContext('teamProbeState', context),
    /** The sweep clock — `null` means the next beat sweeps, which is what a phantom failure buys. */
    lastSweep: () => vm.runInContext('teamLastSweepMs', context),
    get connects() { return connects; },
    get broadcasts() { return broadcasts; },
    get listPeersCalls() { return listPeersCalls; },
    asked, log, clock
  };
}

const skipped = (h) => h.log.filter((r) => r.kind === 'team-beat-skipped');

test('t924 (W1) THE FIX: a tick that lands on a beat still running is dropped, not stacked', async () => {
  const h = mount();
  h.park();
  const first = h.beat();
  assert.equal(h.parked(), 1, 'the first beat is genuinely in flight, inside its handshake');
  assert.equal(h.asked.length, 1);
  await h.beat();                                  // the next `setInterval` tick
  assert.equal(h.asked.length, 1, 'the second beat asked nobody');
  assert.equal(h.connects, 0, 'and opened no socket');
  await h.release();
  await first;
});

test('t924 (W2) the dropped tick says so, with how long the beat it skipped has been running', async () => {
  // A skipped tick with no trace makes a slow sweep look like a beat that did nothing at all.
  const h = mount();
  h.park();
  const first = h.beat();
  h.advance(21_000);                               // the beat is now slower than its own interval
  await h.beat();
  assert.equal(skipped(h).length, 1);
  assert.equal(skipped(h)[0].elapsedMs, 21_000, 'the row carries the real age, not a flag');
  assert.match(skipped(h)[0].reason, /still running/);
  await h.release();
  await first;
});

test('t924 (W3) the guard RELEASES: the next tick after the beat finishes runs normally', async () => {
  // The failure mode of every in-flight flag: it never clears and the feature turns itself off.
  const h = mount();
  h.park();
  const first = h.beat();
  await h.beat();
  await h.release();
  await first;
  assert.equal(h.flag(), null, 'the beat released its own flag');
  h.advance(60_000);
  await h.beat();
  assert.equal(h.asked.length, 2, 'and the following tick probes again');
  assert.equal(skipped(h).length, 1, 'only the overlapping tick was ever skipped');
});

test('t924 (W4) a NEW LAYER is never blocked by the old layer\'s beat', async () => {
  // Teardown does not cancel an await that is already parked. If the flag were a bare boolean, the
  // old beat would still be holding it and the new layer's first beat — the one the operator
  // restarted Teams to get — would be dropped as an overlap.
  const h = mount();
  h.park();
  const first = h.beat();
  h.replaceLayer();
  await h.beat();
  assert.equal(h.asked.length, 2, 'the new layer\'s beat ran');
  assert.deepEqual(skipped(h), [], 'and nothing was reported as an overlap');
  await h.release();
  await first;
});

test('t924 (W5) ...and the old beat finishing does not release the NEW layer\'s flag', async () => {
  // The t-921 H2 class one level up: a value read before an await, acted on after it. Here the write
  // IS the release, so BOTH beats have to be in flight at once for the case to mean anything — with
  // only the old one parked the new one would have finished and cleared the flag itself, and the
  // assertion would pass over an empty room.
  const h = mount();
  h.park(2);
  const first = h.beat();                          // layer 1, parked inside its handshake
  h.replaceLayer();
  const second = h.beat();                         // layer 2, also parked
  assert.equal(h.parked(), 2, 'two beats are genuinely in flight, one per layer');
  assert.equal(h.flag()?.generation, 2, 'the flag belongs to the new layer');
  await h.release();                               // the OLD beat finishes
  await first;
  assert.equal(h.flag()?.generation, 2,
    'and it did not clear the flag the new layer\'s beat is holding');
  await h.release();
  await second;
  assert.equal(h.flag(), null, 'the owner releases it when IT finishes');
});

test('t924 (W6) WHAT OVERLAP COST: two beats probing one peer could leave failures:1 on a success', async () => {
  // Not just wasted connects. Each beat folds its own result after its own await, so success-then-
  // failure ends with `failures: 1` — and `failures === 1` nulls the sweep clock by design, buying a
  // whole extra /24 sweep for a peer that had just answered. With the guard there is one probe, one
  // fold, and no phantom failure: measured as zero second probes and a sweep clock left alone.
  const h = mount({ lastSweepMs: NOW });
  h.park();
  const first = h.beat();
  await h.beat();
  await h.release();
  await first;
  assert.equal(h.asked.length, 1, 'the peer was asked once, so there is one result to fold');
  assert.equal(h.connects, 0, 'and no sweep was woken by a failure that never happened');
});

test('t924 (W7) a beat that THROWS still releases the flag', async () => {
  // `finally`, not a trailing assignment: an unreadable teams.json must not wedge presence until the
  // next Teams restart.
  const h = mount({ failOnListPeers: true });
  await assert.rejects(() => h.beat(), /unreadable/);
  assert.equal(h.flag(), null);
});

/**
 * Does `stopTeamLink` actually ASSIGN null to this handle? Asked of the AST, not of the text.
 *
 * Kelly's advisory on t-924, and she is right: the first version of W8 matched
 * `/teamBeatRunning\s*=\s*null/` against the function's SOURCE, and a regex cannot tell code from a
 * comment — so commenting the line out left the case green. That is the same class I closed twice in
 * the same week (t-922's hand-rolled scanner, t-926's guard that saw only direct comparisons), and it
 * got into my own harness: pinning code by TEXT measures the presence of characters, not of
 * behaviour. Comments are not in the AST, so this cannot be fooled the same way.
 *
 * WHAT IT PROVES AND WHAT IT DOES NOT (Ryan mapped the edges rather than assuming them): it is a
 * SUBTREE pin. It answers "does `stopTeamLink` contain this assignment", not "does it RUN" — an
 * assignment inside an uncalled nested function would satisfy it, and a reset moved OUT into a helper
 * that `stopTeamLink` calls would read as absent. Both are honest limits of a wiring pin; the
 * behaviour itself is measured by W4 and W5, which drive two layers through the real beat.
 *
 * `source` is a parameter so the NEGATIVE control can drive this very function instead of a second
 * copy of the walk — his advisory, and he is right: a hand-written twin of the detector is the same
 * mistake this file just fixed, one level down.
 */
function assignsNullInTeardown(name, source = SOURCE) {
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  let fn = null;
  const findFn = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'stopTeamLink') fn = node;
    ts.forEachChild(node, findFn);
  };
  ts.forEachChild(sf, findFn);
  assert.ok(fn, 'stopTeamLink must still be a top-level function');
  let found = false;
  const visit = (node) => {
    if (ts.isBinaryExpression(node)
      && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && ts.isIdentifier(node.left) && node.left.text === name
      && node.right.kind === ts.SyntaxKind.NullKeyword) found = true;
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(fn, visit);
  return found;
}

test('t924 (W8) the teardown clears the flag (wiring pin, read from the AST)', () => {
  // A source-level pin, and labelled as one: `stopTeamLink` detaches a dozen handles and mounting it
  // here would measure the mount. What matters is that the reset is IN the teardown, next to the
  // other per-layer beat state, so a future handle added to that block keeps this company.
  assert.equal(assignsNullInTeardown('teamBeatRunning'), true,
    'the teardown has to drop the beat flag with the rest');
  assert.equal(assignsNullInTeardown('teamLastSweepMs'), true,
    'and it still drops the sweep clock it sits beside');
});

test('t924 (W8b) ...and the pin cannot be satisfied by a COMMENT', () => {
  // The executable witness for Kelly's finding, so a green W8 means the assignment is there rather
  // than that the check cannot tell the difference. It drives the REAL helper with a fixture source —
  // Ryan's advisory on the first cut, where this case walked its own simplified copy of the AST. A
  // detector verified by a twin of itself is verified by nothing: the twin can agree while both are
  // wrong, which is exactly how the regex version passed for a card and a half.
  const commented = 'function stopTeamLink() { /* teamBeatRunning = null; */ }';
  assert.equal(assignsNullInTeardown('teamBeatRunning', commented), false,
    'a commented-out assignment is not an assignment');
  assert.match(commented, /teamBeatRunning\s*=\s*null/,
    'while the REGEX the first version used matches it happily — which is why this changed');
  // And the same helper says yes to the real thing, so the `false` above is the comment and not a
  // helper that answers no to everything.
  assert.equal(assignsNullInTeardown('teamBeatRunning', 'function stopTeamLink() { teamBeatRunning = null; }'), true,
    'a negative control needs a positive twin or it proves nothing');
  // The two fields the helper DISCRIMINATES by, each with its own negative. Both of these survived as
  // mutants until the cases existed: without the null check it accepts any assignment to the flag —
  // including the one that ARMS it — and without the name check it accepts any of the dozen other
  // handles the teardown nulls. (Mutating a detector is not the same as mutating an assertion: the
  // detector's discrimination is the thing W8 leans on, so it needs its own controls — t-922, t-926.)
  assert.equal(assignsNullInTeardown('teamBeatRunning',
    'function stopTeamLink() { teamBeatRunning = { generation: 1, startedMs: 0 }; }'), false,
    'arming the flag is not clearing it');
  assert.equal(assignsNullInTeardown('teamNeverDeclaredAnywhere'), false,
    'and a handle the teardown does not null must not read as nulled');
});
test('t924 (W6b) THE ORDERED CONTROL (Ryan): success folded first, late failure second', async () => {
  // W6 proved there is only one probe; it did not STAGE the ordering that makes a second probe
  // harmful, so it could not tell "one probe" apart from "two probes that happened to agree". Ryan is
  // right that the damaging sequence has to be built: BOTH beats read `shouldProbe` before either of
  // them folds — which is the only way both probe the same peer, since the first fold writes a
  // `lastProbeMs` the backoff would respect — then the SUCCESS folds first and the LATE FAILURE lands
  // on top of it. That is what leaves `failures: 1` on a peer that just answered, and `failures === 1`
  // nulls the sweep clock by design, so the next thing that happens is a full /24.
  //
  // Staged per call: call 1 answers, call 2 fails, both parked so the release order IS the fold order.
  // With the guard there is no second call at all. Removing the guard reproduces Ryan's numbers — 2
  // requests, `failures: 1`, 253 connects — which is what makes this case a measurement and not a
  // description.
  // Discovery ON here, unlike the other cases: the 253 connects are the LAST link in the chain and
  // a fixture with the sweep switched off would have hidden them (my other cases switch it off to
  // keep the heartbeat isolated, which is exactly how I under-reported this in t-921 R4).
  const h = mount({ handshakeByCall: [answer(), null], lastSweepMs: NOW, teams: { peerComm: true } });
  h.park(2);
  const first = h.beat();                       // call 1, parked before folding anything
  const second = h.beat();                      // the tick that used to become a second probe
  await h.release();                            // call 1 resolves: the SUCCESS folds first
  await first;
  await h.release();                            // call 2 resolves: the LATE FAILURE would fold second
  await second;
  // All four facts in one shape on purpose: node stops at the first failing assertion, and the whole
  // point of this control is that removing the guard shows the entire chain at once — 2 requests, the
  // phantom `failures: 1`, the sweep clock nulled by it, and the 253 connects that follow. The success
  // DOES leave `{ failures: 0, lastProbeMs }`; that is how the backoff knows it answered.
  assert.deepEqual({
    asked: h.asked.length,
    failures: h.probeState().get(PEER)?.failures,
    sweepClock: h.lastSweep(),
    connects: h.connects
  }, { asked: 1, failures: 0, sweepClock: NOW, connects: 0 },
  'one probe, no phantom failure, the sweep clock left alone and no /24 swept');
});
