'use strict';

const assert = require('node:assert/strict');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');

const E = loadTs('src/main/teamlink/envelope.ts');
const D = loadTs('src/main/teamlink/delivery.ts');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const features = new Set(['envelope-v1']);
const origin = randomUUID();
const peer = randomUUID();

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't702-c2-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function envelope(seq, overrides = {}) {
  const correlation = randomUUID();
  return E.signEnvelope({
    team_protocol: 1, message_id: randomUUID(), seq, type: 'task_response',
    origin_team: origin, destination_team: peer, project: 'msp-company', timestamp: 1,
    correlation_id: correlation, parent_task_id: null, features: ['envelope-v1'],
    provenance: {
      workflow_id: randomUUID(), hop_count: 0, generation: 0, created_at: 1,
      budget: { tokens: 10, usd: 1, wall_ms: 100, bytes: 1000 }, operator_policy: {}
    },
    payload: {
      correlation_id: correlation, summary: 'fixture result', status: 'done',
      actual_remote_spend: { tokens: 1, usd: 0.1, wall_ms: 10 },
      verification: {}, artifacts: []
    },
    ...overrides
  }, privateKeyPem, features);
}

test('C2: sender sequence survives restart and each peer drains in ascending FIFO order', async (t) => {
  const root = tempRoot(t);
  let store = new D.TeamDeliveryStore(root, () => 0);
  assert.equal(store.nextSequence(), 1);
  store = new D.TeamDeliveryStore(root, () => 0);
  assert.equal(store.nextSequence(), 2, 'restart must not reset sender sequence to 1');
  store.enqueue(envelope(2));
  store.enqueue(envelope(1));
  const sent = [];
  await store.drainPeer(peer, true, async (message) => { sent.push(message.seq); return { kind: 'acked' }; });
  assert.deepEqual(sent, [1, 2]);
  assert.deepEqual(store.snapshot().outbox.map((item) => item.status), ['acked', 'acked']);
  assert.throws(() => store.enqueue(envelope(2)), /sequence already used/);
});

test('C2: ack loss and receiver restart deliver once through persisted dedupe', async (t) => {
  const senderRoot = tempRoot(t);
  const receiverRoot = tempRoot(t);
  let now = 0;
  const sender = new D.TeamDeliveryStore(senderRoot, () => now);
  let receiver = new D.TeamDeliveryStore(receiverRoot, () => now);
  const message = envelope(sender.nextSequence());
  sender.enqueue(message);
  let deliveries = 0;
  await sender.drainPeer(peer, true, async (wire) => {
    const received = receiver.receive(wire);
    if (!received.duplicate) deliveries += 1;
    return { kind: 'no-ack', error: 'fixture killed before ack persisted' };
  });
  receiver = new D.TeamDeliveryStore(receiverRoot, () => now); // receiver restart
  now = 30_000;
  await sender.drainPeer(peer, true, async (wire) => {
    const received = receiver.receive(wire);
    if (!received.duplicate) deliveries += 1;
    return { kind: 'acked' };
  });
  assert.equal(deliveries, 1);
  assert.equal(receiver.snapshot().dedupe.length, 1);
  assert.equal(sender.snapshot().outbox[0].status, 'acked');
});

test('C2: simulated clock applies 30s/5m/30m retries then surfaces failure', async (t) => {
  const root = tempRoot(t);
  let now = 0;
  const store = new D.TeamDeliveryStore(root, () => now);
  store.enqueue(envelope(store.nextSequence()));
  let sends = 0;
  const miss = async () => { sends += 1; return { kind: 'no-ack', error: 'lost' }; };
  await store.drainPeer(peer, true, miss); // initial
  assert.equal(store.snapshot().outbox[0].nextAttemptAt, 30_000);
  await store.drainPeer(peer, true, miss); // too early
  assert.equal(sends, 1);
  now = 30_000; await store.drainPeer(peer, true, miss); // retry 1
  assert.equal(store.snapshot().outbox[0].nextAttemptAt, 330_000);
  now = 330_000; await store.drainPeer(peer, true, miss); // retry 2
  assert.equal(store.snapshot().outbox[0].nextAttemptAt, 2_130_000);
  now = 2_130_000; await store.drainPeer(peer, true, miss); // retry 3
  assert.equal(sends, 4);
  assert.equal(store.snapshot().outbox[0].status, 'surfaced-failed');
  assert.equal(store.snapshot().outbox[0].lastError, 'lost');
});

test('C2: offline results wait indefinitely and durable stop never auto-resumes', async (t) => {
  const root = tempRoot(t);
  let now = 0;
  let store = new D.TeamDeliveryStore(root, () => now);
  store.enqueue(envelope(store.nextSequence()));
  let sends = 0;
  await store.drainPeer(peer, false, async () => { sends += 1; return { kind: 'acked' }; });
  assert.equal(store.snapshot().outbox[0].waiting, 'offline');
  now = 10 * 365 * 24 * 60 * 60 * 1000;
  store = new D.TeamDeliveryStore(root, () => now);
  assert.equal(store.snapshot().outbox[0].status, 'queued', 'offline result must not expire with age');
  store.setStopped(true);
  store = new D.TeamDeliveryStore(root, () => now);
  await store.drainPeer(peer, true, async () => { sends += 1; return { kind: 'acked' }; });
  assert.equal(sends, 0);
  assert.equal(store.isStopped(), true);
  store.setStopped(false); // only an explicit local action resumes
  await store.drainPeer(peer, true, async () => { sends += 1; return { kind: 'acked' }; });
  assert.equal(sends, 1);
});

test('C2: inbox stage markers restore unfinished work and never move backwards', (t) => {
  const root = tempRoot(t);
  let store = new D.TeamDeliveryStore(root, () => 0);
  const message = envelope(1);
  store.receive(message);
  store.advanceInbox(origin, message.message_id, 'classified');
  store = new D.TeamDeliveryStore(root, () => 0);
  assert.equal(store.pendingInbox()[0].stage, 'classified');
  assert.throws(() => store.advanceInbox(origin, message.message_id, 'persisted'), /cannot move backwards/);
  store.advanceInbox(origin, message.message_id, 'policy-checked');
  store.advanceInbox(origin, message.message_id, 'accepted');
  assert.deepEqual(store.pendingInbox(), []);
  assert.throws(() => store.advanceInbox(origin, message.message_id, 'rejected'), /terminal stage/);
});

test('C2: state swaps atomically and runtime state is gitignored in its own directory', (t) => {
  const root = tempRoot(t);
  const store = new D.TeamDeliveryStore(root, () => 123);
  store.nextSequence();
  const dir = path.join(root, 'team');
  assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), '*\n!.gitignore\n');
  assert.equal(fs.readdirSync(dir).some((name) => name.includes('.tmp-')), false);
  fs.writeFileSync(path.join(dir, 'delivery-state.json'), '{broken', 'utf8');
  const recovered = new D.TeamDeliveryStore(root, () => 456);
  assert.equal(recovered.snapshot().nextSeq, 1);
  assert.equal(fs.readdirSync(dir).some((name) => name === 'delivery-state.json.corrupt-456'), true);
});

test('C2: startup removes a crash-orphaned writer temp before future saves', (t) => {
  const root = tempRoot(t);
  const dir = path.join(root, 'team');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'delivery-state.json.tmp-999999'), '{incomplete', 'utf8');

  const store = new D.TeamDeliveryStore(root, () => 0);
  assert.equal(store.nextSequence(), 1);
  assert.equal(fs.readdirSync(dir).some((name) => name.startsWith('delivery-state.json.tmp-')), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'delivery-state.json'), 'utf8')).nextSeq, 2);
});

test('C2: a reentrant drain never resends an in-flight FIFO head', async (t) => {
  const root = tempRoot(t);
  const store = new D.TeamDeliveryStore(root, () => 0);
  store.enqueue(envelope(store.nextSequence()));
  store.enqueue(envelope(store.nextSequence()));
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let sends = 0;
  const first = store.drainPeer(peer, true, async () => {
    sends += 1;
    await held;
    return { kind: 'acked' };
  });
  await Promise.resolve();
  assert.equal(store.snapshot().outbox[0].status, 'sending');
  await store.drainPeer(peer, true, async () => { sends += 1; return { kind: 'acked' }; });
  assert.equal(sends, 1, 'second drain must neither resend the head nor overtake it with the tail');
  release();
  await first;
  assert.equal(store.snapshot().outbox[0].status, 'acked');
});

test('C2: restart repairs a crash-mid-send item for same-envelope retry', async (t) => {
  const root = tempRoot(t);
  let store = new D.TeamDeliveryStore(root, () => 10);
  const message = envelope(store.nextSequence());
  store.enqueue(message);
  const statePath = path.join(root, 'team', 'delivery-state.json');
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  state.outbox[0].status = 'sending';
  state.outbox[0].attempts = 1;
  fs.writeFileSync(statePath, JSON.stringify(state), 'utf8');

  store = new D.TeamDeliveryStore(root, () => 20);
  const repaired = store.snapshot().outbox[0];
  assert.equal(repaired.status, 'queued');
  assert.equal(repaired.nextAttemptAt, 20);
  let retriedId;
  await store.drainPeer(peer, true, async (wire) => { retriedId = wire.message_id; return { kind: 'acked' }; });
  assert.equal(retriedId, message.message_id);
  assert.equal(store.snapshot().outbox[0].status, 'acked');
});
