'use strict';

const assert = require('node:assert/strict');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');

const { TeamDeliveryStore } = loadTs('src/main/teamlink/delivery.ts');
const { createTaskRouteExtension, parseTaskRouteMetadata, receiveTaskEnvelope, settleTaskResponse } = loadTs('src/main/teamlink/taskWire.ts');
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
    features, now: () => 100, enabled: () => true, measurable: () => ({ tokens: true, usd: true }), ...overrides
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
  assert.equal(G.roleConfirmationWireCanonical(confirmation.issuer_team_id, confirmation.target_team_id, confirmation.role),
    T.roleConfirmationCanonical(approverId, requesterId, 'orchestrator'), 'wire proof is exactly the durable TeamLink proof');
});

test('C9: production lifecycle actively registers route/delivery, receives responses, and runs connected role ceremony', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const gateway = fs.readFileSync(path.join(ROOT, 'src/main/teamlink/gateway.ts'), 'utf8');
  assert.match(source, /registerTeamRoutingExtension\(hive, teams\.peerComm === true && teams\.remoteTaskOut === true && teams\.emergencyStop !== true,[\s\S]*?createTaskRouteExtension/);
  assert.match(source, /onQueued: drain/);
  assert.match(source, /requestEnvelope\(address\.host, address\.port, envelope, peer\.pubkey, abort\.signal\)/);
  assert.match(source, /onEnvelope:[\s\S]*?receiveTaskEnvelope\(teamPipeline, teamWorkflows, envelope\)/);
  assert.match(gateway, /const envelope = verifyEnvelope\(parsed, deps\.envelopeKeys\(\), deps\.envelopeFeatures\);[\s\S]*?if \(!envelope\)[\s\S]*?deps\.onEnvelope\(envelope, remoteAddress\)/,
    'gateway must verify against pinned keys before the production receiver callback');
  assert.match(gateway, /signEnvelopeReply[\s\S]*?envelopeReplyCanonical[\s\S]*?verifyCanonical\(peerPublicKey/,
    'an unsigned matching id/seq cannot terminate durable delivery');
  assert.match(source, /delivery\.setStopped\(false\)/, 'ON explicitly restarts a store durably stopped by OFF');
  assert.match(source, /emergencyStop !== true && link\.ensureSelf\(\)\.role === 'orchestrator'/);
  assert.match(source, /p\.orchestrationConsent === true/);
  assert.match(source, /measurable: \(\) => \(\{ tokens: false, usd: false \}\)/, 'production fails closed until an actual per-task meter exists');
  assert.match(source, /onRoleRequest:[\s\S]*?peer\?\.orchestrationConsent !== true[\s\S]*?signRoleConfirmation/);
  assert.match(source, /ipcMain\.handle\('teams:setRole', async[\s\S]*?signRoleRequest[\s\S]*?requestRoleConfirmation[\s\S]*?recordPeerRoleConfirmation[\s\S]*?setSelfRole/);
  assert.doesNotMatch(source, /bilateral role ceremony is not active/);
});
