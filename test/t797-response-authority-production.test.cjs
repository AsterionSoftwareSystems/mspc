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
  const names = ['hive', 'readConfig', 'usageProvider', 'usageTokens', 'taskResponseAllowed',
    'buildRemoteTaskResponse', 'settlementSpend', 'spendBetween', 'unsignedTaskResponse',
    'signTeamEnvelope', 'loadOrCreateTeamKey', 'app', 'requestEnvelope', 'teamLinkAbort',
    'teamLink', 'teamEnvelopeFeatures', 'randomTeamMessageId', 'teamAccepted'];
  const make = new Function(...names, `return ${js};`);
  return make(w.hive, w.readConfig, w.usageProvider, usageTokens, R.taskResponseAllowed,
    R.buildRemoteTaskResponse, R.settlementSpend, R.spendBetween, R.unsignedTaskResponse,
    (u) => ({ ...u, sig: 'signed' }), () => ({ privateKeyPem: 'k' }), { getPath: () => '/tmp' },
    w.requestEnvelope, { signal: undefined }, w.link, new Set(['envelope-v1']), () => 'm-1', w.accepted);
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
const accept = (w, over = {}) => {
  w.accepted.record(CORR, { originTeam: ORIGIN, digest: 'd1',
    ceiling: { tokens: 5000, usd: 2.5, wall_ms: 600_000 }, acceptedAt: 1, materialized: true, facts: {}, ...over });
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
