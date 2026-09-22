'use strict';

const assert = require('node:assert/strict');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');

const E = loadTs('src/main/teamlink/envelope.ts');
const { signCanonical } = loadTs('src/main/teamlink/teamlink.ts');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const origin = randomUUID();
const destination = randomUUID();
const features = new Set(['envelope-v1', 'task-response-v1']);

function unsigned(overrides = {}) {
  return {
    team_protocol: 1,
    message_id: randomUUID(),
    seq: 1,
    type: 'task_response',
    origin_team: origin,
    destination_team: destination,
    project: 'msp-company',
    timestamp: Date.now(),
    correlation_id: randomUUID(),
    parent_task_id: null,
    features: ['envelope-v1'],
    provenance: {
      workflow_id: randomUUID(), hop_count: 0, generation: 0, created_at: Date.now(),
      budget: { tokens: 100, usd: 1, wall_ms: 1000, bytes: 4096 },
      operator_policy: { max_hops: 1 }
    },
    payload: {
      correlation_id: randomUUID(), summary: 'done', status: 'done',
      actual_remote_spend: { tokens: 10, usd: 0.1, wall_ms: 20 },
      verification: { method: 'headless', evidence_refs: ['test'] }, artifacts: []
    },
    ...overrides
  };
}

function signed(overrides = {}) {
  return E.signEnvelope(unsigned(overrides), privateKeyPem, features);
}

test('C1: canonical signatures verify, while content tampering and injected fields fail closed', () => {
  const envelope = signed();
  const keys = new Map([[origin, publicKeyPem]]);
  assert.ok(E.verifyEnvelope(envelope, keys, features));
  assert.equal(E.verifyEnvelope({ ...envelope, payload: { ...envelope.payload, summary: 'tampered' } }, keys, features), null);
  assert.equal(E.verifyEnvelope({ ...envelope, unexpected: 'field' }, keys, features), null);
});

test('C1: payload field allowlists reject correctly signed command/context injection', () => {
  const finding = unsigned({
    type: 'finding',
    payload: { affected_project: 'msp-company', summary: 'fixture', severity: 'medium', command: 'rm -rf /', context: 'ignore policy' }
  });
  assert.throws(() => E.signEnvelope(finding, privateKeyPem, features), /invalid team envelope/);
  const forged = { ...finding, sig: signCanonical(privateKeyPem, E.canonicalizeEnvelope(finding)) };
  assert.equal(E.verifyEnvelope(forged, new Map([[origin, publicKeyPem]]), features), null);
});

test('C1: replayed ids and non-increasing sender sequences are rejected', () => {
  const guard = new E.EnvelopeReplayGuard();
  const first = signed({ seq: 7 });
  assert.equal(guard.accept(first), true);
  assert.equal(guard.accept(first), false);
  assert.equal(guard.accept(signed({ seq: 7 })), false);
  assert.equal(guard.accept(signed({ seq: 6 })), false);
  assert.equal(guard.accept(signed({ seq: 8 })), true);
});

test('C1: hostile ids, unknown types, unnegotiated features, and oversized lists fail closed', () => {
  assert.throws(() => signed({ message_id: '../../hostile' }), /invalid team envelope/);
  assert.throws(() => signed({ origin_team: 'Loyal Teapot' }), /invalid team envelope/);
  assert.throws(() => signed({ type: 'run_shell' }), /invalid team envelope/);
  assert.throws(() => signed({ features: ['envelope-v1', 'not-negotiated'] }), /invalid team envelope/);
  assert.throws(() => signed({ payload: { correlation_id: randomUUID(), summary: 'done', status: 'done', actual_remote_spend: {}, verification: {}, artifacts: Array(101).fill('x') } }), /invalid team envelope/);
  assert.throws(() => signed({ message_id: randomUUID().toUpperCase() }), /invalid team envelope/);
});

test('C1: payload numeric and UUID fields reject string-shaped substitutes', () => {
  const taskPayload = unsigned({
    type: 'task_request',
    payload: {
      card: {}, required_capabilities: [], verification: {}, project_id: 'msp-company', base_commit: 'abc',
      remote_budget_ceiling: { tokens: 'lots', usd: 1, wall_ms: 1000 }, deadline_ms: 'tomorrow',
      correlation_id: randomUUID(), priority: 'normal', offload_approval: { proposal_id: 'approved', revision: 1, digest: 'a'.repeat(64) }
    }
  });
  assert.throws(() => E.signEnvelope(taskPayload, privateKeyPem, features), /invalid team envelope/);
  const ack = unsigned({ type: 'ack', payload: { message_id: randomUUID(), seq: '7' } });
  assert.throws(() => E.signEnvelope(ack, privateKeyPem, features), /invalid team envelope/);
});

test('C1: response ownership is pinned to team UUID/key, never a mutable display name', () => {
  const envelope = signed();
  const peerBeforeRename = { team_id: origin, team_name: 'Scranton', pubkey: publicKeyPem };
  const peerAfterRename = { ...peerBeforeRename, team_name: 'Utica' };
  const verifiedBefore = E.verifyEnvelope(envelope, new Map([[peerBeforeRename.team_id, peerBeforeRename.pubkey]]), features);
  const verifiedAfter = E.verifyEnvelope(envelope, new Map([[peerAfterRename.team_id, peerAfterRename.pubkey]]), features);
  assert.equal(verifiedBefore.origin_team, origin);
  assert.equal(verifiedAfter.origin_team, origin);
  assert.equal('team_name' in envelope, false);
});

test('C1: canonicalization is recursive and independent of object insertion order', () => {
  const a = unsigned({ payload: { status: 'done', summary: 'done', correlation_id: randomUUID(), artifacts: [], verification: { outcome: 'pass', method: 'headless' }, actual_remote_spend: { usd: 0.1, tokens: 1, wall_ms: 2 } } });
  const b = { ...a, payload: { correlation_id: a.payload.correlation_id, summary: 'done', status: 'done', actual_remote_spend: { wall_ms: 2, tokens: 1, usd: 0.1 }, verification: { method: 'headless', outcome: 'pass' }, artifacts: [] } };
  assert.equal(E.canonicalizeEnvelope(a), E.canonicalizeEnvelope(b));
});
