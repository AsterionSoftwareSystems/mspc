'use strict';

/**
 * t-798 (god's delta) — the approve HANDLER, driven for real.
 *
 * The R2 fix added `if (!wasDispatched(...)) return {ok:false, ...}` to `teams:offloadDecision`,
 * and the tests that came with it exercised `wasDispatched` and `dispatchRefusalReason` as pure
 * helpers. god's removal-red found what that leaves open: he deleted the ENTIRE `if` block from
 * index.ts and all 40 tests stayed green. Nothing — not even a source regex — pinned the handler's
 * use of them. **A test that a helper behaves is not a test that the handler calls it.**
 *
 * It also found that the helper's premise was false. `offload.beforeDispatch` sets the proposal to
 * `queued` at the TOP of the seam, before signing, before `workflows.reserve`, before
 * `delivery.enqueue` (taskWire.ts). `wasDispatched` read `queued` as "durably enqueued", so every
 * refusal AFTER that point — most reachably a ceiling above the default $5 workflow cap — left the
 * proposal `queued` with an EMPTY outbox while approve answered `{ok:true}`. Measured by god:
 * `routed=false state=queued outbox=0 wasDispatched=true`.
 *
 * So this file drives the REAL handler, lifted from index.ts by AST, against the REAL
 * TeamOffloadStore, TeamWorkflowStore, TeamDeliveryStore and createTaskRouteExtension. The only
 * stand-ins are the ones that cannot exist outside Electron: config, peers, and a hive whose
 * `send` runs the route extension exactly as `hive.ts` does for a `michael@<team>` recipient.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const { randomUUID, generateKeyPairSync } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const root = path.resolve(__dirname, '..');
const INDEX_FILE = path.join(root, 'src/main/index.ts');

const { TeamOffloadStore, classifyOffload, proposalDigest } = loadTs('src/main/teamlink/offload.ts');
const { TeamDeliveryStore } = loadTs('src/main/teamlink/delivery.ts');
const { TeamWorkflowStore } = loadTs('src/main/teamlink/workflow.ts');
const { createTaskRouteExtension } = loadTs('src/main/teamlink/taskWire.ts');
const { teamTaskBody, dispatchRefusalReason, dispatchLanded } = loadTs('src/main/teamlink/offloadRequest.ts');

const { privateKey } = generateKeyPairSync('ed25519');
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 't798-handler-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

const FACTS = { has_credentials: false, has_human_qa: false, requires_local_paths: false, is_release_cut: false, result_verifiable: true };
// `validateUnsignedEnvelope` requires UUIDs for origin_team, destination_team, correlation_id and
// provenance.workflow_id — so a fixture with readable ids like 'wf-1' makes signEnvelope throw and
// the seam fail for a reason that has nothing to do with what is under test. Measured the hard way.
const WORKFLOW = randomUUID(), PEER = randomUUID(), SELF = randomUUID(), PROPOSAL = randomUUID();
/** usd is the knob: the default workflow cap is $5 (workflow.ts DEFAULT_CAP). */
const fields = (usd) => ({
  workflow_id: WORKFLOW, card_id: 't-1', destination_team_id: PEER, required_capabilities: ['typescript'],
  project_id: 'msp-company', base_commit: '83badb1', remote_budget_ceiling: { tokens: 1000, usd, wall_ms: 60_000 },
  deadline_ms: 600_000, card: { objective: 'Implement bounded parser', output: 'reviewed patch', tools: ['read'], boundaries: ['no credentials'] },
  verification: { acceptance_criteria: ['tests green'], expected_evidence: ['tap log'] }
});

/**
 * The REAL handler callback for `teams:offloadDecision`, found by its CHANNEL NAME rather than by a
 * declaration (it is an argument to `ipcMain.handle`), so a rename fails loudly instead of quietly
 * testing nothing. `mutate` is how the controls below delete the fix.
 */
function loadHandler(mutate) {
  const src = fs.readFileSync(INDEX_FILE, 'utf8');
  const sourceFile = ts.createSourceFile('index.ts', src, ts.ScriptTarget.Latest, true);
  let handler = null;
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'handle' && node.arguments.length >= 2
      && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'teams:offloadDecision') handler = node.arguments[1];
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  assert.ok(handler, "ipcMain.handle('teams:offloadDecision', ...) not found by AST — has the channel been renamed?");
  assert.ok(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler), 'the offloadDecision handler is expected to be a function');
  let text = `const offloadDecision = ${handler.getText(sourceFile)};`;
  if (mutate) text = mutate(text);
  const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function('teamOffload', 'teamLink', 'teamDelivery', 'teamWorkflows', 'hive', 'readConfig',
    'localMeasurable', 'broadcastTeamsChanged', 'teamTaskBody', 'dispatchRefusalReason', 'dispatchLanded',
    `${js};return offloadDecision;`);
}

/**
 * Production's `beforeQueue` (index.ts ~:5267), reproduced. It is defined inside `startTeamLink`'s
 * closure, so it cannot be lifted the way the handler is — and the premise it carries is the whole
 * point of this file, so the test below PINS that production still calls `offload.beforeDispatch`
 * here. If that ever stops being true, this copy is a lie and the source assertion says so.
 */
const beforeQueueLike = (offload, cfgEmergencyStop = false) => (task, peerId) => {
  const proposal = offload.snapshot(task.correlation_id);
  if (!proposal || proposal.destination_team_id !== peerId || proposal.workflow_id !== task.workflow_id) return null;
  const digest = proposalDigest({ workflow_id: task.workflow_id, card_id: proposal.card_id,
    destination_team_id: peerId, required_capabilities: task.required_capabilities, project_id: task.project_id,
    base_commit: task.base_commit, remote_budget_ceiling: task.remote_budget_ceiling, deadline_ms: task.deadline_ms,
    card: task.card, verification: task.verification }, proposal.revision);
  const decision = digest === proposal.digest && offload.beforeDispatch(proposal.proposal_id, digest,
    { emergency_stop: cfgEmergencyStop, permission_current: true, budget_available: true });
  return decision && decision.ok ? { proposal_id: proposal.proposal_id, revision: proposal.revision, digest } : null;
};

function world(t, { usd, mutate } = {}) {
  const dir = tmp(t);
  const offload = new TeamOffloadStore(dir, () => 1000);
  const delivery = new TeamDeliveryStore(dir, () => 1000);
  const workflows = new TeamWorkflowStore(dir);
  const log = [];
  const route = createTaskRouteExtension({
    delivery, workflows, selfTeamId: () => SELF, resolvePeer: (team) => team,
    privateKey: () => privateKeyPem, features: new Set(['envelope-v1']), now: () => 1000,
    enabled: () => true, measurable: () => ({ tokens: true, usd: true }),
    beforeQueue: beforeQueueLike(offload)
  });
  // hive.send, as hive.ts does it: a `michael@<team>` recipient goes through the route extension.
  const hive = {
    send: (partial) => {
      const msg = { id: randomUUID(), ...partial };
      const remote = /^michael@(.+)$/.exec(String(partial.to));
      if (remote) { try { route({ team: remote[1], message: Object.freeze({ ...msg }) }); } catch { /* hive.ts logs and continues */ } }
      return msg;
    },
    appendLog: (e) => { log.push(e); }
  };
  const fn = loadHandler(mutate)(
    offload, { listPeers: () => ({ [PEER]: { orchestrationConsent: true } }) }, delivery, workflows, hive,
    () => ({ teams: { emergencyStop: false, peerComm: true, remoteTaskOut: true } }),
    () => ({ tokens: true, usd: true }), () => {}, teamTaskBody, dispatchRefusalReason, dispatchLanded);

  const f = fields(usd);
  const classifier = classifyOffload(f, FACTS);
  assert.deepEqual(classifier, { ok: true }, 'fixture must be offloadable, or this tests nothing');
  const proposal = offload.propose(PROPOSAL, f, 'manual', 'requested', classifier);
  const approve = () => fn({}, { action: 'approve', proposal_id: PROPOSAL, revision: proposal.revision, digest: proposal.digest });
  return { approve, offload, delivery, workflows, log };
}

/* ─────────────────── THE CASE god measured: approved, refused, reported ok ─────────────────── */

test('t-798 handler: a ceiling above the workflow cap is NOT reported as dispatched', (t) => {
  // $10 against the default $5 cap. `beforeQueue` succeeds (so the proposal goes `queued`), then
  // `workflows.reserve` refuses and the seam returns false with nothing enqueued.
  const w = world(t, { usd: 10 });
  const result = w.approve();

  assert.equal(w.delivery.snapshot().outbox.length, 0, 'nothing left — this is the state under test');
  assert.equal(w.offload.snapshot(PROPOSAL).state, 'queued', 'and the proposal says `queued`, which is what fooled the old helper');
  assert.equal(result.ok, false, 'THE CASE: approve must not answer ok for work that never left');
  assert.equal(result.reason, 'budget-unavailable',
    'and it names the cap, not "unknown" — every switch the operator can see is correctly on');
  assert.match(String(result.error), /not dispatched/);
  assert.ok(w.log.some((e) => e.kind === 'team-offload-not-dispatched' && e.proposal_id === PROPOSAL),
    'the refusal is on the record, not only in the reply');
});

/* ─────────────────────────── the positive control ─────────────────────────── */

test('t-798 handler (control): an approval the seam TOOK is reported as dispatched', (t) => {
  // Without this, a handler that refused everything would satisfy the test above.
  const w = world(t, { usd: 1 });
  const result = w.approve();

  assert.equal(result.ok, true, result.ok ? '' : `${result.error}`);
  assert.equal(result.reason, undefined, 'a success carries no refusal reason');
  const outbox = w.delivery.snapshot().outbox;
  assert.equal(outbox.length, 1, 'the signed envelope is durably queued');
  assert.equal(outbox[0].envelope.correlation_id, PROPOSAL);
  assert.equal(outbox[0].envelope.type, 'task_request');
  assert.equal(w.workflows.snapshot(WORKFLOW).reservations[PROPOSAL].status, 'reserved');
  assert.ok(!w.log.some((e) => e.kind === 'team-offload-not-dispatched'), 'and nothing is logged as refused');
});

/* ─────────── the premise this file rests on, pinned in production source ─────────── */

test('t-798 handler: production still sets `queued` BEFORE the seam can refuse', () => {
  // `beforeQueueLike` above is a copy, and a copy can drift. What makes the case real is that
  // production's beforeQueue calls `offload.beforeDispatch` — the call that sets `queued` at the
  // top of the seam. If that moves, the copy is testing a world that no longer exists.
  const src = fs.readFileSync(INDEX_FILE, 'utf8');
  const at = src.indexOf('beforeQueue: (task, peerId) => {');
  assert.ok(at > 0, 'production beforeQueue not found — has it been renamed or moved?');
  assert.match(src.slice(at, at + 1200), /offload\.beforeDispatch\(/,
    'beforeQueue must still be the thing that flips the proposal to `queued`');
  // And the handler must still ask the OUTBOX rather than the state.
  assert.match(src, /dispatchLanded\(\{[\s\S]{0,200}outbox:/,
    'the approve handler must pass the delivery outbox to dispatchLanded');
});

/* ───────────────────────────── removal-red controls ───────────────────────────── */

test('t-798 handler REMOVAL-RED: deleting the not-dispatched block makes the refusal report ok', (t) => {
  // god deleted exactly this block and all 40 tests stayed green. It must not be possible again.
  const cut = (text) => {
    const at = text.indexOf('if (!dispatchLanded(');
    assert.ok(at > 0, 'the guard is not in the lifted handler — has it moved?');
    // Walk the `if (...)` condition to its matching close paren FIRST: the next `{` after
    // `if (!dispatchLanded(` is the argument OBJECT, and cutting from there leaves `approved`
    // dangling — a mutant that fails to build is not a control, it is a broken test.
    let i = text.indexOf('(', at), paren = 0;
    for (; i < text.length; i++) {
      if (text[i] === '(') paren++;
      else if (text[i] === ')') { paren--; if (paren === 0) { i++; break; } }
    }
    i = text.indexOf('{', i);
    let depth = 0, end = -1;
    for (; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    assert.ok(end > 0, 'could not brace-match the guard');
    return text.slice(0, at) + text.slice(end);
  };
  const w = world(t, { usd: 10, mutate: cut });
  const result = w.approve();
  assert.equal(w.delivery.snapshot().outbox.length, 0, 'the mutant changes only the REPORT, not the sending');
  assert.equal(result.ok, true, 'without the guard the handler answers ok for work that never left — the defect, on demand');
});

test('t-798 handler REMOVAL-RED: reading the STATE instead of the outbox resurrects the old premise', (t) => {
  // The narrower mutant: keep the guard, restore `wasDispatched`'s question. `queued` is truthy for
  // a refusal, so this is exactly the bug god measured — and it must be caught by behaviour, not by
  // the helper's own unit test.
  const w = world(t, { usd: 10, mutate: (text) => text.replace(
    /dispatchLanded\(\{[\s\S]*?\}\)/, "((p) => p.proposal !== null && p.proposal !== undefined && p.proposal.state !== 'approved')({ proposal: after })") });
  const result = w.approve();
  assert.equal(result.ok, true, 'the old state-based question calls a refused dispatch a success');
});
