'use strict';

/**
 * t-797 R2 (Ryan H1/H2) — who is allowed to make this machine sign something.
 *
 * H1 was a security defect of my own making, and the reasoning error is worth stating plainly. I
 * passed `acceptedThisCorrelation: true` as a literal and justified it: "the card exists only
 * because the gate accepted, so its presence IS the evidence". That reasoning is about the WRITER
 * and forgets every other writer. tasks.json is edited by agents through the ordinary ledger tool,
 * so a FABRICATED origin marker on any card made this machine sign and transmit a `task_response`
 * for a request that was never received.
 *
 * These probes execute the real poller lifted out of index.ts, because the bug was never in the
 * predicate — it was in what production handed it.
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
// After t-776 R3 the authority for "did we accept this?" is the store the inbound GATE writes,
// not the meter. Two records of one fact is one more thing that can disagree.
const { AcceptedRequestStore, acceptedRequestsPath } = loadTs('src/main/teamlink/acceptedRequests.ts');
const { usageTokens } = loadTs('src/shared/usageTokens.ts');

/** Compile the real poller body with its collaborators injected. */
function productionPoller(w) {
  const fn = extract(SOURCE, 'async function pollRemoteTaskResponsesOnce(');
  // An IIFE that declares the real function and hands it back: a function DECLARATION cannot be
  // used as an expression, and rewriting it into one would be editing the code under test.
  const js = ts.transpileModule(`(function () { ${fn}\n return pollRemoteTaskResponsesOnce; })()`,
    { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None } }).outputText;
  // t-803 added the artifact step to this poller. It is ONE name on purpose — the step is a single
  // module function (`sendCandidateArtifact`) with its collaborators built outside the poller —
  // precisely because this harness re-creates the poller's scope from a fixed list, so every free
  // variable the product gains lands here as `X is not defined` (t-778). The default below returns
  // null, which is "this answer carries no artifacts": exactly the behaviour every assertion in
  // this file was written against, so t-797's cases are unchanged by t-803. The artifact path
  // itself is driven in t803-remote-artifact and t803-end-to-end, against real git and real C6.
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
    require('./load-ts.cjs')('src/main/teamlink/remoteTaskCard.ts').remoteTaskCardId,
    w.sendCandidateArtifact ?? (async () => null), () => ({}),
    require('./load-ts.cjs')('src/main/teamlink/remoteArtifact.ts').convergenceVerification);
}

const CORR = 'corr-1', ORIGIN = 'team-alpha';
const PROJECT = 'f'.repeat(40), BASE = 'a'.repeat(40);

const remoteCard = (over = {}) => ({
  id: `remote-${CORR}`, title: 'Port the parser', status: 'done', assignee: 'dwight',
  result: 'done it', teamTask: { correlationId: CORR, originTeam: ORIGIN, workflowId: 'wf-1',
    projectId: PROJECT, baseCommit: BASE }, ...over
});

function world(t, over = {}) {
  const state = { usage: over.usage ?? null };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't797-auth-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const meter = new RemoteTaskMeter(remoteTaskMeterPath(dir));
  const accepted = new AcceptedRequestStore(acceptedRequestsPath(dir));
  const sent = [];
  return {
    meter, accepted, sent, dir, state,
    hive: { enabled: () => true, appendLog: () => {}, tasks: () => ({ tasks: over.tasks ?? [remoteCard()] }) },
    readConfig: () => ({ teams: { enabled: true, peerComm: true, emergencyStop: false } }),
    usageProvider: { getAgentUsage: () => state.usage },
    requestEnvelope: async (_h, _p, envelope) => { sent.push(envelope); return over.reply ?? { kind: 'ack' }; },
    link: {
      ensureSelf: () => ({ team_id: 'self', role: 'normal' }),
      listPeers: () => ({ [ORIGIN]: { addresses: [{ host: '127.0.0.1', port: 1 }], pubkey: 'pk' } })
    },
    delivery: { nextSequence: () => 1 }
  };
}

/** Record the acceptance the way the inbound gate does — and mark the card materialized, since a
 *  card that was never written is not finished work however the ledger reads. */
/**
 * Record the acceptance the way the inbound gate does.
 *
 * `facts` carries the identity since R4: the response signs the workflow from THIS record, never
 * from the card, because a card field is editable by any agent on the floor.
 */
const accept = (w, over = {}) => {
  w.accepted.record(CORR, { originTeam: ORIGIN, digest: 'd1',
    ceiling: { tokens: 5000, usd: 2.5, wall_ms: 600_000 }, acceptedAt: 1, materialized: true,
    facts: { correlationId: CORR, originTeam: ORIGIN, workflowId: 'wf-1', projectId: PROJECT, baseCommit: BASE },
    ...over });
};

/* ───────────────────────────── H1: the security one ───────────────────────────── */

test('t797-H1: THE CASE — a FABRICATED card marker does not make this machine sign anything', async (t) => {
  // No acceptance was ever recorded by the inbound gate. The card says otherwise, and any agent on
  // this floor can write that card. Before the fix, this transmitted a signed task_response for a
  // request that never arrived.
  const w = world(t);
  const poll = productionPoller(w);
  await poll(w.link, w.meter, w.delivery);
  assert.equal(w.sent.length, 0, 'authority comes from what the GATE admitted, not from a card field');
});

test('t797-H1: a card that names a DIFFERENT origin than the accepted request is refused', async (t) => {
  // Otherwise an editable field redirects an answer we owe one peer to a different peer.
  const w = world(t, { tasks: [remoteCard({ teamTask: { correlationId: CORR, originTeam: 'team-mallory',
    workflowId: 'wf-1', projectId: PROJECT, baseCommit: BASE } })] });
  accept(w);
  await productionPoller(w)(w.link, w.meter, w.delivery);
  assert.equal(w.sent.length, 0);
});

test('t797-H1 (positive control): a genuinely accepted request IS answered', async (t) => {
  // Without this, a poller that sent nothing ever would satisfy both assertions above.
  const w = world(t);
  accept(w);
  await productionPoller(w)(w.link, w.meter, w.delivery);
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].type, 'task_response');
  assert.equal(w.sent[0].correlation_id, CORR);
  assert.equal(w.sent[0].destination_team, ORIGIN);
});

/* ─────────────────────── H2: one answer, and the SAME answer ─────────────────────── */

test('t797-H2: a lost ACK retransmits the IDENTICAL answer, not a freshly measured one', async (t) => {
  // Two independently measured responses for one card are two different claims about the same
  // money. The bytes are built once and kept until the peer confirms.
  //
  // The world CHANGES between the two attempts — usage appears where there was none — because a
  // rebuild is only detectable when it would produce something different. My first version of this
  // test held the world still, so both builds agreed and a mutant that rebuilt every time survived
  // it. A duplicate-suppression test has to make the duplicate WANT to differ.
  const w = world(t, { reply: { kind: 'bounce', reason: 'nope' } });
  accept(w);
  const poll = productionPoller(w);
  await poll(w.link, w.meter, w.delivery);

  w.meter.noteStarted(CORR, { agentId: 'dwight', tokens: 100, usd: 1, startedAt: Date.now() - 1000 });
  w.state.usage = { input: 900, output: 0, cacheRead: 0, cacheCreation: 0, usd: 1.5 };
  await poll(w.link, w.meter, w.delivery);

  assert.equal(w.sent.length, 2, 'it retries, as it must');
  assert.deepEqual(w.sent[0].payload, w.sent[1].payload,
    'and the retry is the SAME answer, even though a fresh measurement was now available');
  assert.equal(w.sent[1].payload.verification.spend_basis, 'unmeasured',
    'the answer we already committed to stands; we do not revise a claim the peer may already hold');
});

test('t797-H2: once acknowledged, it is never sent again', async (t) => {
  const w = world(t);
  accept(w);
  const poll = productionPoller(w);
  await poll(w.link, w.meter, w.delivery);
  await poll(w.link, w.meter, w.delivery);
  assert.equal(w.sent.length, 1);
});

/* ───────────────────── H4/M3 through the real poller ───────────────────── */

test('t797-H4: an unmeasured card settles at the CEILING, through production', async (t) => {
  // No usage sample at all. Before the fix this sent {tokens: 0, usd: 0}, which settles the
  // requester's reservation at zero and hands back the entire ceiling as if the work were free.
  const w = world(t);
  accept(w);
  await productionPoller(w)(w.link, w.meter, w.delivery);
  assert.equal(w.sent[0].payload.actual_remote_spend.tokens, 5000);
  assert.equal(w.sent[0].payload.verification.spend_basis, 'unmeasured');
});

test('t797-M3: a card REASSIGNED after the baseline is unmeasured, not charged to one agent', async (t) => {
  // The baseline belongs to one agent; the card finished under another. Those two readings are not
  // two ends of one window, they are two different people's counters.
  const w = world(t, { usage: { input: 9_000, output: 0, cacheRead: 0, cacheCreation: 0, usd: 3 } });
  accept(w);
  w.meter.noteStarted(CORR, { agentId: 'someone-else', tokens: 100, usd: 1, startedAt: Date.now() - 1000 });
  await productionPoller(w)(w.link, w.meter, w.delivery);
  assert.equal(w.sent[0].payload.verification.spend_basis, 'unmeasured');
  assert.equal(w.sent[0].payload.actual_remote_spend.tokens, 5000, 'and it settles at the ceiling');
});

test('t797-M3 (control): the SAME agent through the window is measured', async (t) => {
  const w = world(t, { usage: { input: 900, output: 0, cacheRead: 0, cacheCreation: 0, usd: 1.5 } });
  accept(w);
  w.meter.noteStarted(CORR, { agentId: 'dwight', tokens: 100, usd: 1, startedAt: Date.now() - 1000 });
  await productionPoller(w)(w.link, w.meter, w.delivery);
  assert.equal(w.sent[0].payload.verification.spend_basis, 'measured-window');
  assert.equal(w.sent[0].payload.actual_remote_spend.tokens, 800);
});

/* ═══════════ R2 round 2 (Ryan): durability, verbatim bytes, drift, overlap ═══════════ */

test('t797 R2b: nothing is SENT that is not on disk', async (t) => {
  // The R2 version sent first and saved after, so a failed save left a response the peer had seen
  // and this machine had no memory of — unanswerable after a restart, and the next attempt built a
  // DIFFERENT one.
  const w = world(t);
  accept(w);
  w.meter.rememberPending = () => false; // the disk refuses
  await productionPoller(w)(w.link, w.meter, w.delivery);
  assert.equal(w.sent.length, 0, 'not stored, not sent');
});

test('t797 R2b: a retry sends the SAME SIGNED ENVELOPE, not a reconstruction', async (t) => {
  // "Verbatim" was true of the payload and false of the envelope: each retry minted a new message
  // id, sequence and signature, so the peer received a different document every time and nothing
  // downstream could recognise them as one answer.
  const w = world(t, { reply: { kind: 'bounce', reason: 'nope' } });
  accept(w);
  const poll = productionPoller(w);
  await poll(w.link, w.meter, w.delivery);
  w.state.usage = { input: 900, output: 0, cacheRead: 0, cacheCreation: 0, usd: 1.5 };
  await poll(w.link, w.meter, w.delivery);

  assert.equal(w.sent.length, 2);
  assert.equal(w.sent[0].message_id, w.sent[1].message_id, 'the same document, not a new one');
  assert.equal(w.sent[0].seq, w.sent[1].seq);
  assert.deepEqual(w.sent[0], w.sent[1], 'byte-for-byte the same envelope');
});

test('t797 R2b: an ACK we could not RECORD resends the same bytes, never a new envelope', async (t) => {
  // The peer has the answer but this machine could not record the delivery. Minting a second
  // envelope would give the peer a different document for one piece of work.
  const w = world(t);
  accept(w);
  w.meter.noteResponded = () => false; // the disk refuses the mark
  const poll = productionPoller(w);
  await poll(w.link, w.meter, w.delivery);
  await poll(w.link, w.meter, w.delivery);
  assert.equal(w.sent.length, 2, 'it resends, because delivery was never durably recorded');
  assert.deepEqual(w.sent[0], w.sent[1], 'and it is the same document both times');
});

test('t797 R2b: A -> B -> A is UNMEASURED, even though it ends on the original agent', async (t) => {
  // Ryan (3). Comparing the baseline agent to the FINAL assignee passes here — the card came back
  // to A — while B's work happened inside the window and never entered A's counter. The result is
  // a number that is measured, plausible, and short.
  const w = world(t, { usage: { input: 900, output: 0, cacheRead: 0, cacheCreation: 0, usd: 1.5 },
    tasks: [remoteCard({ status: 'doing', assignee: 'dwight' })] });
  accept(w);
  const poll = productionPoller(w);

  await poll(w.link, w.meter, w.delivery);                    // baseline on A
  w.hive.tasks = () => ({ tasks: [remoteCard({ status: 'doing', assignee: 'pam' })] });
  await poll(w.link, w.meter, w.delivery);                    // drifts to B
  w.hive.tasks = () => ({ tasks: [remoteCard({ status: 'doing', assignee: 'dwight' })] });
  await poll(w.link, w.meter, w.delivery);                    // back to A
  w.hive.tasks = () => ({ tasks: [remoteCard()] });           // done, assignee dwight
  await poll(w.link, w.meter, w.delivery);

  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].payload.verification.spend_basis, 'unmeasured',
    'the window drifted through another agent, so its delta measures nothing');
  assert.equal(w.sent[0].payload.actual_remote_spend.tokens, 5000, 'and it settles at the ceiling');
});

test('t797 R2b: the drift flag is STICKY — returning to the original agent does not heal it', (t) => {
  const w = world(t);
  w.meter.noteStarted(CORR, { agentId: 'dwight', tokens: 1, usd: 1, startedAt: 1 });
  w.meter.noteAssigneeDrift(CORR);
  assert.equal(w.meter.baseline(CORR).drifted, true);
  w.meter.noteAssigneeDrift(CORR);
  assert.equal(w.meter.baseline(CORR).drifted, true, 'and it survives a reload');
  assert.equal(new RemoteTaskMeter(remoteTaskMeterPath(w.dir)).baseline(CORR).drifted, true);
});

test('t797 R2b: THE OVERLAP GUARD, with two genuinely CONCURRENT polls', async (t) => {
  // Ryan: removing the re-entrancy guard survived 8/8 because my test only ever ran one poll at a
  // time. A guard against overlap has to be tested with an actual overlap — the 20s beat does not
  // wait for the previous tick, and each was free to build and send its own answer.
  const w = world(t);
  accept(w);
  let release;
  const gate = new Promise((r) => { release = r; });
  w.requestEnvelope = async (_h, _p, envelope) => { w.sent.push(envelope); await gate; return { kind: 'ack' }; };

  // The real entry point, which owns the guard — not the inner body.
  const fn = extract(SOURCE, 'async function pollRemoteTaskResponses(');
  const js = ts.transpileModule(
    `(function () { let remoteResponsePolling = false; ${fn}\n return { poll: pollRemoteTaskResponses, }; })()`,
    { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None } }).outputText;
  const built = new Function('teamLink', 'teamTaskMeter', 'teamDelivery', 'hive', 'pollRemoteTaskResponsesOnce',
    `return ${js};`)(w.link, w.meter, w.delivery, w.hive, productionPoller(w));

  const a = built.poll();
  const b = built.poll();            // fires while the first is still awaiting the network
  release();
  await Promise.all([a, b]);

  assert.equal(w.sent.length, 1, 'two overlapping ticks produce ONE answer');
});

/* ═══════════ R4 (Ryan): signed identity, corrupt history, and the real guard ═══════════ */

test('t797-R4 (a): an EDITED card cannot make this machine sign a workflow it never accepted', async (t) => {
  // The response took its workflow from `task.teamTask` — an ordinary card field any agent can
  // edit through the ledger tool — and SIGNED it. So an edited card put this machine's signature
  // on a workflow it had never accepted, and the requester's settlement then failed against a
  // workflow it had never heard of. The card may say what happened; it may not say whose work
  // it was.
  const w = world(t, { tasks: [remoteCard({ teamTask: { correlationId: CORR, originTeam: ORIGIN,
    workflowId: 'wf-FORGED', projectId: 'p-forged', baseCommit: 'b'.repeat(40) } })] });
  accept(w); // the durable record says wf-1 / PROJECT

  await productionPoller(w)(w.link, w.meter, w.delivery);

  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].provenance.workflow_id, 'wf-1',
    'the signed workflow is the ACCEPTED one, not the edited one');
  assert.equal(w.sent[0].project, PROJECT);
  assert.notEqual(w.sent[0].provenance.workflow_id, 'wf-FORGED');
});

test('t797-R4 (a): an acceptance record with no usable identity answers nothing', async (t) => {
  const w = world(t);
  accept(w, { facts: {} });
  await productionPoller(w)(w.link, w.meter, w.delivery);
  assert.equal(w.sent.length, 0, 'better silent than signing an identity we cannot vouch for');
});

test('t797-R4 (b): a CORRUPT history does not resend work already answered', async (t) => {
  // A corrupt meter loads as empty, and an empty `responded` list is indistinguishable from "we
  // have never answered anyone" — so after a corruption the machine re-answered work it had
  // already been ACKed for. An empty history is not evidence of nothing; it is the absence of
  // evidence.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't797-corrupt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(remoteTaskMeterPath(dir), '{ not json at all');
  const meter = new RemoteTaskMeter(remoteTaskMeterPath(dir));
  assert.equal(meter.healthy(), false, 'the meter knows its own history did not load');

  const w = world(t);
  accept(w);
  await productionPoller(w)(w.link, meter, w.delivery);
  assert.equal(w.sent.length, 0, 'nothing goes out until the history can be read again');
});

test('t797-R4 (b) control: a MISSING history is a genuine empty one, and answering proceeds', (t) => {
  // A file that does not exist yet is not damage — treating it as damage would mean a fresh
  // install could never answer anybody.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't797-fresh-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(new RemoteTaskMeter(remoteTaskMeterPath(dir)).healthy(), true);
});

test('t797-R4 (c): the MATERIALIZED guard, through the real inbound + poll path', async (t) => {
  // Ryan: removing this guard survived my 8/8 committed tests, because none of them drove the
  // real poller with a record whose card was still owed. A card that was accepted but never
  // written is not finished work, whatever status the ledger carries — answering it reports a
  // result for something nobody did.
  const w = world(t);
  accept(w, { materialized: false });
  await productionPoller(w)(w.link, w.meter, w.delivery);
  assert.equal(w.sent.length, 0, 'the card is still owed, so there is nothing to report');

  // The debt is paid; now the answer may go.
  w.accepted.markMaterialized(CORR);
  await productionPoller(w)(w.link, w.meter, w.delivery);
  assert.equal(w.sent.length, 1);
});

/* ═══════════ R4S (Jim): damage that parses, and a card picking its own work ═══════════ */

test('t797-R4S-1: a meter that PARSES but is not a v1 meter is damage, not an empty history', (t) => {
  // My health flag was dead code: the pre-existing early return for a malformed shape sat above
  // it and returned empty() without ever setting it. So only a JSON.parse THROW counted as
  // unreadable, and these all loaded as "healthy, and we have answered nobody".
  //
  // It is the same mistake one level in from the one the flag exists to fix: I separated "corrupt"
  // from "empty" and then let "malformed but parseable" quietly rejoin "empty".
  for (const contents of ['{}', '{"version":2}', 'null', '[]', '{"version":1}', '{"version":1,"baselines":null}']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't797-shape-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(remoteTaskMeterPath(dir), contents);
    assert.equal(new RemoteTaskMeter(remoteTaskMeterPath(dir)).healthy(), false,
      `${contents} is a file that exists and is not a v1 meter — that is damage`);
  }
});

test('t797-R4S-1: a VALID meter is healthy, and a missing one is a genuine empty history', (t) => {
  // The control on both sides: treat everything as damage and a fresh install could never answer.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't797-valid-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(new RemoteTaskMeter(remoteTaskMeterPath(dir)).healthy(), true, 'missing file');

  const meter = new RemoteTaskMeter(remoteTaskMeterPath(dir));
  meter.rememberPending('c-1', { message_id: 'm-1' });
  assert.equal(new RemoteTaskMeter(remoteTaskMeterPath(dir)).healthy(), true, 'a meter it wrote itself');
});

test('t797-R4S-1: a damaged history holds the poller, through production', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't797-hold-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(remoteTaskMeterPath(dir), '{"version":2}'); // parses fine, is not our meter
  const meter = new RemoteTaskMeter(remoteTaskMeterPath(dir));

  const w = world(t);
  accept(w);
  await productionPoller(w)(w.link, meter, w.delivery);
  assert.equal(w.sent.length, 0, 'nothing goes out until the history can be read again');
});

test('t797-R4S-2: THE CASE — another card carrying Y’s marker cannot hijack Y’s report', async (t) => {
  // The acceptance record is looked up by the card's own marker, so ANY local card carrying team
  // Y's marker — set to done — reported on Y's work. Closing "the card may not say we accepted
  // something" and "the card may not say whose work it was" still left "the card may not pick
  // which work it IS".
  // The id is shaped like a real remote card — `remote-<something-else>` — because that is what an
  // agent trying this would actually write. A mutant weakening the check to a `remote-` prefix
  // survived my first version of this test, which used an obviously-local id: I had tested that a
  // careless card is refused, not that a plausible one is.
  const hijack = remoteCard({ id: 'remote-some-other-correlation', title: 'some unrelated local work',
    result: 'whatever this agent decided to write' });
  const w = world(t, { tasks: [hijack] });
  accept(w);

  await productionPoller(w)(w.link, w.meter, w.delivery);
  assert.equal(w.sent.length, 0, 'the card id is the one part that cannot be re-pointed');
});

test('t797-R4S-2 (control): the card the correlation actually created IS answered', async (t) => {
  const w = world(t); // remoteCard() has id remote-<CORR> by construction
  accept(w);
  await productionPoller(w)(w.link, w.meter, w.delivery);
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].correlation_id, CORR);
});

test('t797-R4S-2: the hijack is refused even when the real card is done beside it', async (t) => {
  // The nastier shape: the genuine card exists and is finished, and a second card carries the same
  // marker. Exactly one answer must go out, and it must be the real card's.
  const w = world(t, { tasks: [remoteCard({ id: 'remote-some-other-correlation', result: 'hijacked text' }), remoteCard()] });
  accept(w);
  await productionPoller(w)(w.link, w.meter, w.delivery);
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].payload.summary, 'done it', 'the real card’s result, not the impostor’s');
});
