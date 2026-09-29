'use strict';

const assert = require('node:assert/strict');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');

const { TeamDeliveryStore } = loadTs('src/main/teamlink/delivery.ts');
const { createTaskRouteExtension, inboundTaskAllowed, inboundTaskBudgetAllowed, outboundTaskAllowed, parseTaskRouteMetadata, receiveTaskEnvelope, settleTaskResponse } = loadTs('src/main/teamlink/taskWire.ts');
const { TeamWorkflowStore } = loadTs('src/main/teamlink/workflow.ts');
const G = loadTs('src/main/teamlink/gateway.ts');
const T = loadTs('src/main/teamlink/teamlink.ts');
const ROOT = path.resolve(__dirname, '..');
const { privateKey } = generateKeyPairSync('ed25519');
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const features = new Set(['envelope-v1']);
const root = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't702-c9-wire-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

function message(task = {}) {
  return { id: randomUUID(), body: JSON.stringify({ team_task: {
    workflow_id: randomUUID(), correlation_id: randomUUID(), project_id: 'msp-company', base_commit: 'abc123',
    card: { objective: 'inspect', output: 'report', tools: [], boundaries: ['no network'] },
    required_capabilities: [], verification: { acceptance_criteria: ['passes'], expected_evidence: ['log'] },
    remote_budget_ceiling: { tokens: 10, usd: 1, wall_ms: 1000 }, deadline_ms: 1000, priority: 'normal', ...task
  } }) };
}

function deps(dir, overrides = {}) {
  return {
    delivery: new TeamDeliveryStore(dir, () => 100), workflows: new TeamWorkflowStore(dir),
    selfTeamId: () => randomUUID(), resolvePeer: () => randomUUID(), privateKey: () => privateKeyPem,
    features, now: () => 100, enabled: () => true, measurable: () => ({ tokens: true, usd: true }),
    beforeQueue: () => ({ proposal_id: 'approved', revision: 1, digest: 'a'.repeat(64) }), ...overrides
  };
}

test('C9: route adapter validates metadata then reserves, signs, and durably queues task_request', (t) => {
  const dir = root(t); const queuedPeers = []; const d = deps(dir, { onQueued: (peer) => queuedPeers.push(peer) }); const input = message();
  assert.ok(parseTaskRouteMetadata(input));
  assert.equal(createTaskRouteExtension(d)({ team: 'Scranton', message: input }), true);
  const queued = d.delivery.snapshot().outbox[0].envelope;
  assert.equal(queued.type, 'task_request');
  assert.equal(queued.payload.correlation_id, JSON.parse(input.body).team_task.correlation_id);
  assert.equal(d.workflows.snapshot(queued.provenance.workflow_id).reservations[queued.correlation_id].status, 'reserved');
  assert.deepEqual(queuedPeers, [queued.destination_team], 'durable enqueue must activate the peer drain');
});

test('C9: disabled, malformed, unmeasurable, and enqueue-failed routes fail closed', (t) => {
  const dir = root(t);
  assert.equal(createTaskRouteExtension(deps(dir, { enabled: () => false }))({ team: 'x', message: message() }), false);
  assert.equal(createTaskRouteExtension(deps(dir))({ team: 'x', message: { id: randomUUID(), body: '{}' } }), false);
  assert.equal(createTaskRouteExtension(deps(root(t), { measurable: () => ({ tokens: false, usd: true }) }))({ team: 'x', message: message() }), false);
  const failed = deps(root(t)); failed.delivery.enqueue = () => { throw new Error('disk full'); };
  const input = message(); assert.equal(createTaskRouteExtension(failed)({ team: 'x', message: input }), false);
  const task = JSON.parse(input.body).team_task;
  assert.equal(failed.workflows.snapshot(task.workflow_id).reservations[task.correlation_id].status, 'reserved');
});

test('C10: route refuses before reservation when exact approved proposal gate fails', (t) => {
  const dir = root(t); let gated = 0; const d = deps(dir, { beforeQueue: () => { gated += 1; return false; } });
  const input = message(), workflow = JSON.parse(input.body).team_task.workflow_id;
  assert.equal(createTaskRouteExtension(d)({ team: 'peer', message: input }), false);
  assert.equal(gated, 1); assert.equal(d.delivery.snapshot().outbox.length, 0); assert.equal(d.workflows.snapshot(workflow), null);
});

test('C9: authenticated task_response settles once by workflow and correlation', (t) => {
  const store = new TeamWorkflowStore(root(t)); const workflow = randomUUID(), correlation = randomUUID();
  store.reserve(workflow, correlation, { tokens: 10, usd: 1, wall_ms: 100 }, { tokens: true, usd: true });
  const envelope = { type: 'task_response', correlation_id: correlation, provenance: { workflow_id: workflow }, payload: { actual_remote_spend: { tokens: 3, usd: 0.2, wall_ms: 20 } } };
  assert.equal(settleTaskResponse(store, envelope).duplicate, false);
  assert.equal(settleTaskResponse(store, envelope).duplicate, true);
  assert.equal(store.snapshot(workflow).remote_spend.tokens, 3);
});

test('C9: rejected or late authenticated response is persisted before settlement and still debited', (t) => {
  const store = new TeamWorkflowStore(root(t)); const workflow = randomUUID(), correlation = randomUUID();
  store.reserve(workflow, correlation, { tokens: 10, usd: 1, wall_ms: 100 }, { tokens: true, usd: true });
  const order = [];
  const pipeline = { receive: () => { order.push('receive'); return { originTeam: 'peer', messageId: 'message', outcome: 'rejected', reason: 'late' }; } };
  const envelope = { type: 'task_response', correlation_id: correlation, provenance: { workflow_id: workflow }, payload: { actual_remote_spend: { tokens: 4, usd: 0.3, wall_ms: 25 } } };
  const result = receiveTaskEnvelope(pipeline, store, envelope); order.push('settled');
  assert.deepEqual(order, ['receive', 'settled']);
  assert.equal(result.decision.outcome, 'rejected');
  assert.equal(result.settlement.ok, true);
  assert.equal(store.snapshot(workflow).remote_spend.tokens, 4);
});

test('C9: bilateral role request and confirmation bind both team identities and exact action', () => {
  const requester = generateKeyPairSync('ed25519'), approver = generateKeyPairSync('ed25519');
  const requesterId = randomUUID(), approverId = randomUUID();
  const sign = (key) => (canonical) => require('node:crypto').sign(null, Buffer.from(canonical), key).toString('base64');
  const request = G.signRoleRequest(sign(requester.privateKey), requesterId, approverId);
  assert.equal(G.verifyRoleRequest(request, requester.publicKey.export({ type: 'spki', format: 'pem' })), true);
  assert.equal(G.verifyRoleRequest({ ...request, approver_team_id: randomUUID() }, requester.publicKey.export({ type: 'spki', format: 'pem' })), false);
  const confirmation = G.signRoleConfirmation(sign(approver.privateKey), approverId, requesterId);
  // t-776: same invariant — the wire proof IS the durable proof — now stated over role-proof-v2.
  // The wire record carries the lifetime fields, and its signature covers exactly the canonical the
  // store verifies against, so the two halves cannot drift into different ideas of a valid proof.
  const RP = require('./load-ts.cjs')('src/main/teamlink/roleProof.ts');
  assert.ok(confirmation.nonce && confirmation.issued_at && confirmation.expires_at, 'the wire proof carries its lifetime');
  const verdict = RP.verifyRoleConfirmation(
    { verify: (pk, canonical, sig) => require('node:crypto').verify(null, Buffer.from(canonical), pk, Buffer.from(sig, 'base64')) },
    { peerTeamId: approverId, peerPublicKey: approver.publicKey.export({ type: 'spki', format: 'pem' }),
      selfTeamId: requesterId, proof: confirmation, now: Date.now() });
  assert.equal(verdict.ok, true, 'wire proof verifies against the durable canonical');
});

test('C9: outbound policy behavior requires every STOP, consent, role, and measurement guard', () => {
  const good = { stopped: false, peerConsent: true, selfRole: 'orchestrator', measurable: { tokens: true, usd: true } };
  assert.equal(outboundTaskAllowed(good), true);
  assert.equal(outboundTaskAllowed({ ...good, stopped: true }), false);
  assert.equal(outboundTaskAllowed({ ...good, peerConsent: false }), false);
  assert.equal(outboundTaskAllowed({ ...good, selfRole: 'normal' }), false);
  assert.equal(outboundTaskAllowed({ ...good, measurable: { tokens: false, usd: true } }), false);
  assert.equal(outboundTaskAllowed({ ...good, measurable: { tokens: true, usd: false } }), false);
});

test('C9: inbound task budget behavior rejects a signed ceiling beyond its envelope budget', () => {
  const envelope = { type: 'task_request', provenance: { budget: { tokens: 10, usd: 1, wall_ms: 100, bytes: 1000 } },
    payload: { remote_budget_ceiling: { tokens: 10, usd: 1, wall_ms: 100 } } };
  assert.equal(inboundTaskBudgetAllowed(envelope), true);
  assert.equal(inboundTaskBudgetAllowed({ ...envelope, payload: { remote_budget_ceiling: { tokens: 11, usd: 1, wall_ms: 100 } } }), false);
});

test('C9: inbound production policy requires every live consent, role, base, and budget fact', () => {
  const good = { remoteTaskIn: true, stopped: false, peerConsent: true, peerRole: 'orchestrator', selfRole: 'normal', baseKnown: true, baseCompatible: true, budgetAllowed: true };
  assert.equal(inboundTaskAllowed(good), true, 'authorized positive control');
  for (const patch of [{ remoteTaskIn: false }, { stopped: true }, { peerConsent: false }, { peerRole: 'normal' },
    { selfRole: 'orchestrator' }, { baseKnown: false }, { baseCompatible: false }, { budgetAllowed: false }]) {
    assert.equal(inboundTaskAllowed({ ...good, ...patch }), false, JSON.stringify(patch));
  }
});

test('C9: ACK behavior requires receiver signature, matching id, and matching seq', () => {
  const keys = generateKeyPairSync('ed25519'); const envelope = { message_id: randomUUID(), seq: 7 };
  const unsigned = { kind: 'ack', message_id: envelope.message_id, seq: envelope.seq };
  const signed = (reply) => ({ ...reply, sig: require('node:crypto').sign(null, Buffer.from(G.envelopeReplyCanonical(reply)), keys.privateKey).toString('base64') });
  const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' });
  assert.equal(G.verifyEnvelopeReply(signed(unsigned), envelope, publicKey), true);
  assert.equal(G.verifyEnvelopeReply(unsigned, envelope, publicKey), false);
  assert.equal(G.verifyEnvelopeReply(signed({ ...unsigned, seq: 8 }), envelope, publicKey), false);
  assert.equal(G.verifyEnvelopeReply(signed({ ...unsigned, message_id: randomUUID() }), envelope, publicKey), false);
});

test('C9: ON behavior clears a durable stopped delivery store after restart', (t) => {
  const dir = root(t); let delivery = new TeamDeliveryStore(dir); delivery.setStopped(true);
  delivery = new TeamDeliveryStore(dir); assert.equal(delivery.isStopped(), true);
  delivery.setStopped(false); assert.equal(new TeamDeliveryStore(dir).isStopped(), false);
});

test('C9: production lifecycle actively registers route/delivery, receives responses, and runs connected role ceremony', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const gateway = fs.readFileSync(path.join(ROOT, 'src/main/teamlink/gateway.ts'), 'utf8');
  // t-916 2k-b: re-pinned to t-916 2i (Ryan's R2). Installing the extension needs only peerComm
  // and no emergency stop, read LIVE, so a plain message is not refused as "work off"; the
  // remoteTaskOut guarantee this line used to hold moved into the task path's own `enabled`,
  // pinned right below so it cannot be lost with the registration change.
  // t-940: the same two switches, in the same order, moved into the named predicate that is
  // registered — because the decision is now asked PER ROUTE instead of once at layer start. It had
  // to become live: t-940 stopped rebuilding the layer on config writes that move no socket (the
  // rebuild was destroying the gateway socket that still had a pairing confirm to answer), and a
  // boolean read at start would then never see the grant a completed pairing writes.
  assert.match(source, /registerTeamRoutingExtension\(hive, routingPermitted,\s*createTaskRouteExtension\(/);
  const gate = source.slice(source.indexOf('const routingPermitted'));
  assert.match(gate.slice(0, gate.indexOf('};')), /peerComm === true[\s\S]*emergencyStop !== true/,
    'and it is still those two switches, read live, that decide');
  const taskExtension = source.slice(source.indexOf('createTaskRouteExtension({'), source.indexOf('onQueued: drain', source.indexOf('createTaskRouteExtension({')));
  assert.ok(taskExtension.length > 0, 'the task route extension call must still be found');
  assert.match(taskExtension, /enabled: \(\) => \{[^}]*?cfg\?\.peerComm === true && cfg\.remoteTaskOut === true && outboundTaskAllowed\(/,
    'sending WORK to a peer still requires remoteTaskOut, inside the task path');
  assert.match(source, /onQueued: drain/);
  assert.match(source, /requestEnvelope\(address\.host, address\.port, envelope, livePeer\.pubkey, abort\.signal\)/);
  assert.match(source, /onEnvelope:[\s\S]*?receiveTaskEnvelope\(teamPipeline, teamWorkflows, envelope\)/);
  assert.match(gateway, /const envelope = verifyEnvelope\(parsed, deps\.envelopeKeys\(\), deps\.envelopeFeatures\);[\s\S]*?if \(!envelope\)[\s\S]*?deps\.onEnvelope\(envelope, remoteAddress\)/,
    'gateway must verify against pinned keys before the production receiver callback');
  assert.match(gateway, /signEnvelopeReply[\s\S]*?envelopeReplyCanonical[\s\S]*?verifyCanonical\(peerPublicKey/,
    'an unsigned matching id/seq cannot terminate durable delivery');
  assert.match(source, /delivery\.setStopped\(false\)/, 'ON explicitly restarts a store durably stopped by OFF');
  // t-776 REPLACED this assertion, deliberately, and it is the most important control on the card.
  // It used to pin `baseKnown: false, baseCompatible: false` as LITERALS — the C10 inbound-dark
  // posture — with the note "until real repository/base authority is wired and reviewed". t-776 is
  // that wiring (design approved by god before any code), so the literal is gone.
  //
  // What replaces it must hold the same guarantee for the new shape, so the posture cannot quietly
  // become "inbound is on": the two facts must come from the REAL verifier, and must never be
  // hardcoded true. Inbound is now dark because the OPERATOR's switches are off by default —
  // enabled + peerComm + remoteTaskIn + per-peer consent + the role pairing — not because of a
  // constant. t776-base-verify.test.cjs holds that operator posture directly against the predicate.
  assert.match(source, /inboundTaskAllowed\(\{ remoteTaskIn: cfg\?\.remoteTaskIn === true,[\s\S]*?baseKnown: base\.baseKnown, baseCompatible: base\.baseCompatible, budgetAllowed: inboundTaskBudgetAllowed\(envelope\) \}\)/,
    'inbound base facts must come from the real verifier, never from a literal');
  // The whole ternary, so the branches cannot be swapped: a task_request goes through the REAL
  // git-backed verifier, and the only path with hardcoded-true facts is the one for envelopes that
  // carry no base at all (a task_response). An earlier version of this assertion just forbade
  // `baseKnown: true` anywhere and fired on that legitimate else-branch — the guard has to name
  // WHICH branch, or it bans the correct code along with the wrong code.
  assert.match(source, /const base = envelope\.type === 'task_request'\s*\?\s*baseFactsFor\(\{ git: realGit \}[\s\S]*?:\s*\{ baseKnown: true, baseCompatible: true, refusal: null \};/,
    'a task_request is verified for real; only a non-task envelope skips the base check');
  assert.match(source, /outboundTaskAllowed\(\{ stopped: cfg\.emergencyStop === true,[\s\S]*?selfRole: link\.ensureSelf\(\)\.role/);
  assert.match(source, /p\.orchestrationConsent === true/);
  // C9 pinned `measurable: () => ({ tokens: false, usd: false })` with the reason "production
  // fails closed UNTIL AN ACTUAL PER-TASK METER EXISTS". t-797 built that meter
  // (`measurableFrom`, derived from a real usage sample) and t-798 wires it, so the condition the
  // guard named has been met and the literal would now be the wrong thing to pin.
  //
  // What C9 was protecting is NOT the constant — it is that this seam must never claim
  // measurability it did not measure. That survives here, sharpened: the wiring must go through
  // the sampled helper, and a hardcoded `true` in either field is banned outright. `false,false`
  // is no longer required, but nothing may assert a capability without a sample behind it.
  assert.match(source, /measurable: localMeasurable/, 'the seam is wired to the sampled meter, not to a literal');
  // R2 (Jim N1): the aggregate is now the LIVE one — archived agents excluded, stale readings
  // excluded — so the seam cannot be opened by a long-dead agent's leftover transcript.
  assert.match(source, /function localMeasurable\(\)[\s\S]*?liveMachineMeasurable\([\s\S]*?usageProvider\.getAgentUsage/,
    'the sample comes from this machine\'s real usage provider, through the live aggregate');
  assert.match(source, /archived: agent\?\.archived === true/, 'archived agents do not vouch for this machine');
  assert.match(source, /sample\.costBasis !== 'none' \? sample\.usd : null/,
    'no cost basis is NULL, never zero — a Codex zero means unknown, not free (t-797)');
  assert.doesNotMatch(source, /measurable: \(\) => \(\{ tokens: true/, 'measurability is never declared');
  assert.doesNotMatch(source, /measurable = \{ tokens: true/, 'measurability is never declared');
  assert.match(source, /onRoleRequest:[\s\S]*?peer\?\.orchestrationConsent !== true[\s\S]*?signRoleConfirmation/);
  assert.match(source, /ipcMain\.handle\('teams:setRole', async[\s\S]*?signRoleRequest[\s\S]*?requestRoleConfirmation[\s\S]*?recordPeerRoleConfirmation[\s\S]*?setSelfRole/);
  assert.doesNotMatch(source, /bilateral role ceremony is not active/);
});
