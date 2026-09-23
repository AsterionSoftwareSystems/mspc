'use strict';

/**
 * t-803 first-pass, B1 and S2 — the two things the module tests could not see.
 *
 * Both findings were about the WIRING, not the modules: `bundleCandidate` and
 * `importClaimedArtifacts` were each correct and each tested, while production handed one of them
 * the wrong facts and never called the other under test. So these probes lift the real code out of
 * index.ts and run it, the same technique t-776 and t-797 use on the same file — a reimplementation
 * would pass forever while production rotted, which is the failure this file exists to catch.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');

function extract(source, marker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `${marker} must be findable — if this throws the shape moved and the probe needs updating, not deleting`);
  let depth = 0;
  for (let j = source.indexOf('{', start + marker.length - 1); j < source.length; j++) {
    if (source[j] === '{') depth++;
    else if (source[j] === '}') { depth--; if (depth === 0) return source.slice(start, j + 1); }
  }
  throw new Error('unbalanced braces');
}

const R = loadTs('src/main/teamlink/remoteTaskResponse.ts');
const { RemoteTaskMeter, remoteTaskMeterPath } = loadTs('src/main/teamlink/remoteTaskMeter.ts');
const { AcceptedRequestStore, acceptedRequestsPath } = loadTs('src/main/teamlink/acceptedRequests.ts');
const { usageTokens } = loadTs('src/shared/usageTokens.ts');
const { convergenceVerification } = loadTs('src/main/teamlink/remoteArtifact.ts');

const CORR = 'corr-1', ORIGIN = 'team-alpha';
const PROJECT = 'f'.repeat(40), BASE = 'a'.repeat(40);

/* ─────────────────────────── B1: what B is told to bundle ─────────────────────────── */

/** The real poller, with `sendCandidateArtifact` captured so the probe can see what it was given. */
function pollerCapturing(w, captured) {
  const fn = extract(SOURCE, 'async function pollRemoteTaskResponsesOnce(');
  const js = ts.transpileModule(`(function () { ${fn}\n return pollRemoteTaskResponsesOnce; })()`,
    { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None } }).outputText;
  const names = ['hive', 'readConfig', 'usageProvider', 'usageTokens', 'taskResponseAllowed',
    'buildRemoteTaskResponse', 'settlementSpend', 'spendBetween', 'unsignedTaskResponse',
    'signTeamEnvelope', 'loadOrCreateTeamKey', 'app', 'requestEnvelope', 'teamLinkAbort',
    'teamLink', 'teamEnvelopeFeatures', 'randomTeamMessageId', 'teamAccepted', 'remoteTaskCardId',
    'sendCandidateArtifact', 'remoteArtifactDeps', 'convergenceVerification'];
  const make = new Function(...names, `return ${js};`);
  return make(w.hive, w.readConfig, w.usageProvider, usageTokens, R.taskResponseAllowed,
    R.buildRemoteTaskResponse, R.settlementSpend, R.spendBetween, R.unsignedTaskResponse,
    (u) => ({ ...u, sig: 'signed' }), () => ({ privateKeyPem: 'k' }), { getPath: () => '/tmp' },
    w.requestEnvelope, { signal: undefined }, w.link, new Set(['envelope-v1']), () => 'm-1', w.accepted,
    loadTs('src/main/teamlink/remoteTaskCard.ts').remoteTaskCardId,
    async (_deps, origin) => { captured.push(origin); return null; },
    (...args) => { captured.push({ deps: args }); return {}; },
    convergenceVerification);
}

function world(t, cardOver = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't803-wiring-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const card = { id: `remote-${CORR}`, title: 'Port the parser', status: 'done', assignee: 'dwight',
    result: 'done it',
    teamTask: { correlationId: CORR, originTeam: ORIGIN, workflowId: 'wf-1',
      projectId: PROJECT, baseCommit: BASE, ...cardOver } };
  return {
    accepted: new AcceptedRequestStore(acceptedRequestsPath(dir)),
    meter: new RemoteTaskMeter(remoteTaskMeterPath(dir)),
    hive: { enabled: () => true, appendLog: () => {}, tasks: () => ({ tasks: [card] }) },
    readConfig: () => ({ teams: { enabled: true, peerComm: true, emergencyStop: false } }),
    usageProvider: { getAgentUsage: () => null },
    requestEnvelope: async () => ({ kind: 'ack' }),
    link: { ensureSelf: () => ({ team_id: 'self', role: 'normal' }),
      listPeers: () => ({ [ORIGIN]: { addresses: [{ host: '127.0.0.1', port: 1 }], pubkey: 'pk', fingerprint: 'fp' } }) },
    delivery: { nextSequence: () => 1 }
  };
}

const accept = (w) => w.accepted.record(CORR, { originTeam: ORIGIN, digest: 'd1',
  ceiling: { tokens: 5000, usd: 2.5, wall_ms: 600_000 }, acceptedAt: 1, materialized: true,
  facts: { correlationId: CORR, originTeam: ORIGIN, workflowId: 'wf-1', projectId: PROJECT, baseCommit: BASE } });

test('t-803 B1: the repo and base B bundles come from the ACCEPTED RECORD, not the editable card', async (t) => {
  // Any agent on this floor can edit `teamTask` through the ledger tool — the poller's own R4
  // comment says so about this exact object. With the card in charge, re-pointing it at another
  // REGISTERED repo made B bundle that repo's history and ship it to the peer; A refused the join,
  // but the bytes had already left. The signed identity was already taken from the durable record;
  // the artifact step was not.
  const w = world(t, { projectId: 'OTHER-REPO', baseCommit: 'b'.repeat(40) });
  accept(w);
  const captured = [];
  await pollerCapturing(w, captured)(w.link, w.meter, w.delivery);

  const origin = captured.find((c) => c && typeof c === 'object' && 'projectId' in c);
  assert.ok(origin, 'the artifact step ran');
  assert.equal(origin.projectId, PROJECT, 'the durable project, never the card\'s');
  assert.equal(origin.baseCommit, BASE, 'the durable base, never the card\'s');
  assert.equal(origin.correlationId, CORR);
});

test('t-803 B1 (control): an untampered card produces the same durable facts', async (t) => {
  // Without this, a poller that simply never ran the artifact step would satisfy the test above.
  const w = world(t);
  accept(w);
  const captured = [];
  await pollerCapturing(w, captured)(w.link, w.meter, w.delivery);
  const origin = captured.find((c) => c && typeof c === 'object' && 'projectId' in c);
  assert.ok(origin, 'the artifact step ran');
  assert.deepEqual({ projectId: origin.projectId, baseCommit: origin.baseCommit }, { projectId: PROJECT, baseCommit: BASE });
});

/* ─────────────────── S2: the A-side import really is called in production ─────────────────── */

/** The real `onEnvelope`, with the import captured. */
function envelopeHandler(w) {
  const js = ts.transpileModule(`(${extract(SOURCE, 'onEnvelope: (envelope) => {').replace(/^onEnvelope: /, '')})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None }
  }).outputText;
  const names = ['layerIsCurrent', 'teamPipeline', 'teamWorkflows', 'receiveTaskEnvelope', 'teamOffload',
    'teamTransfers', 'teamQuarantine', 'locallyImportedArtifacts', 'joinConvergence', 'teamConvergence',
    'remoteTaskFactsFrom', 'buildRemoteTaskCard', 'hive', 'teamAccepted', 'materializationDecision',
    'payloadDigest', 'materializeOwedCard', 'link', 'self', 'readConfig', 'teamStatus',
    'acceptInboundStatus', 'broadcastTeamsChanged', 'transferOfferFromEnvelope', 'transferChunkFromEnvelope',
    'app', 'join', 'writeFileSync', 'rmSync', 'importClaimedArtifacts'];
  const make = new Function(...names, `return ${js};`);
  return make(() => true, {}, {}, () => ({ settlement: { ok: true }, decision: { outcome: 'accepted' } }),
    { snapshot: () => w.proposal }, {}, {}, w.locallyImported, w.join, w.convergence,
    () => ({}), () => ({}), w.hive, { record: () => {} }, () => ({}), () => 'd',
    () => true, { listPeers: () => ({ [ORIGIN]: { fingerprint: 'fp' } }) }, { team_id: 'self' },
    () => ({ teams: { peerComm: true } }), null, () => ({ accepted: false }), () => {},
    () => null, () => null, { getPath: () => '/tmp' }, (...p) => p.join('/'), () => {}, () => {},
    w.importClaimed);
}

test('t-803 S2: production CALLS the quarantine import before asking whether the artifact is held', () => {
  // Removal-red for the call site itself: `importClaimedArtifacts` is a module function with its
  // own tests, but before this probe nothing proved index.ts ever called it — deleting the call
  // left the whole suite green, which is how an unreachable C11 looked correct for two cards.
  const order = [];
  const claimed = [{ transfer_id: 't-1', transfer_digest: 'a'.repeat(64), candidate_oid: 'b'.repeat(40) }];
  const w = {
    proposal: { destination_team_id: ORIGIN, proposal_id: CORR, project_id: PROJECT,
      base_commit: BASE, state: 'approved' },
    hive: { appendLog: () => {} },
    importClaimed: (_deps, identity, artifacts) => { order.push(['import', identity, artifacts]); return []; },
    locallyImported: () => { order.push(['local']); return new Map(); },
    join: () => { order.push(['join']); return { ok: false, reason: 'artifact-mismatch' }; },
    convergence: { record: () => order.push(['record']) }
  };

  envelopeHandler(w)({ type: 'task_response', origin_team: ORIGIN, destination_team: 'self',
    message_id: 'm-1', seq: 1, correlation_id: CORR, project: PROJECT,
    payload: { status: 'done', verification: {}, convergence: { base_oid: BASE, artifacts: claimed } } });

  assert.deepEqual(order.map((o) => o[0]), ['import', 'local', 'join'],
    'the import runs, and it runs BEFORE the local-holding question it exists to answer');
  // And it is given the DURABLE proposal identity, not anything from the wire.
  assert.deepEqual(order[0][1], { peer_team_id: ORIGIN, correlation_id: CORR, project_id: PROJECT, base_oid: BASE });
  assert.deepEqual(order[0][2], claimed);
});

test('t-803 S2: a response with no convergence block does not reach the import at all', () => {
  const order = [];
  const w = {
    proposal: { destination_team_id: ORIGIN, proposal_id: CORR, project_id: PROJECT, base_commit: BASE, state: 'approved' },
    hive: { appendLog: () => {} },
    importClaimed: () => { order.push(['import']); return []; },
    locallyImported: () => new Map(), join: () => ({ ok: false, reason: 'x' }), convergence: { record: () => {} }
  };
  envelopeHandler(w)({ type: 'task_response', origin_team: ORIGIN, destination_team: 'self',
    message_id: 'm-2', seq: 2, correlation_id: CORR, project: PROJECT,
    payload: { status: 'done', verification: {} } });
  assert.deepEqual(order, [], 'no claim, nothing imported — t-797\'s shipped response is unaffected');
});
