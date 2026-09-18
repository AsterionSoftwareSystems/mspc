'use strict';

const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');

const ROOT = path.resolve(__dirname, '..');
const T = loadTs('src/main/teamlink/transfer.ts');
const A = loadTs('src/main/teamlink/autoreturn.ts');
const E = loadTs('src/main/teamlink/envelope.ts');
const { privateKey } = generateKeyPairSync('ed25519');
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const features = new Set(['envelope-v1']);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const origin = randomUUID(), destination = randomUUID(), correlation = randomUUID(), workflow = randomUUID();

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't702-c6-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
const open = { artifactTransfer: true, codeTransfer: true, codeConsent: true, emergencyStop: false };
function offer(bytes, content_type = 'artifact', overrides = {}) {
  return T.makeTransferOffer({ transfer_id: randomUUID(), origin, destination, content_type,
    project: 'msp-company', correlation_id: correlation, files: ['artifacts/result.bin'], ...overrides }, bytes, () => true);
}
function chunk(transfer_id, index, offset, bytes, digest = sha(bytes)) {
  return { transfer_id, index, offset, data: bytes.toString('base64'), sha256: digest };
}
function envelope(type, generation, payload) {
  return E.signEnvelope({ team_protocol: 1, message_id: randomUUID(), seq: generation + 1, type,
    origin_team: generation % 2 ? destination : origin, destination_team: generation % 2 ? origin : destination,
    project: 'msp-company', timestamp: 1, correlation_id: correlation, parent_task_id: null,
    features: ['envelope-v1'], provenance: { workflow_id: workflow, hop_count: 0, generation, created_at: 1,
      budget: { tokens: 1, usd: 1, wall_ms: 1, bytes: 1000 }, operator_policy: {} }, payload }, privateKeyPem, features);
}

test('C6: artifact and code gates are separate, code-class repros require peer consent, STOP dominates', (t) => {
  const store = new T.ArtifactTransferStore(tempRoot(t), () => 0);
  assert.deepEqual(store.offer(offer(Buffer.from('report'), 'report'), { ...open, artifactTransfer: false }),
    { accepted: false, reason: 'artifact-transfer-disabled' });
  assert.deepEqual(store.offer(offer(Buffer.from('patch'), 'patch'), { ...open, codeTransfer: false }),
    { accepted: false, reason: 'code-transfer-disabled' });
  assert.deepEqual(store.offer(offer(Buffer.from('repro'), 'repro'), { ...open, codeConsent: false }),
    { accepted: false, reason: 'code-consent-required' });
  assert.deepEqual(store.offer(offer(Buffer.from('artifact')), { ...open, emergencyStop: true }),
    { accepted: false, reason: 'emergency-stop' });
});

test('C6: bytes are refused until an explicit artifact_request and duplicate offers cannot replace identity', (t) => {
  const store = new T.ArtifactTransferStore(tempRoot(t), () => 0);
  const bytes = Buffer.from('inert package'), declared = offer(bytes);
  assert.deepEqual(store.offer(declared, open), { accepted: true });
  assert.equal(store.receiveChunk(chunk(declared.transfer_id, 0, 0, bytes), open).reason, 'not-requested');
  assert.deepEqual(store.request(declared.transfer_id, open), { accepted: true });
  assert.deepEqual(store.offer(declared, open), { accepted: true }, 'same offer is idempotent without extending TTL');
  assert.equal(store.offer({ ...declared, sha256: 'f'.repeat(64) }, open).reason, 'transfer-id-conflict');
  assert.throws(() => T.makeTransferOffer({ ...declared, files: ['.env'], transfer_id: randomUUID() }, bytes, (file) => file !== '.env'), /refused by scanner/);
  assert.equal(T.validateTransferOffer({ ...declared, files: ['../secret'] }), false, 'manifest paths cannot escape the declared package');
});

test('C6: ordered chunk checksums and final sha256 persist only inert complete bytes', (t) => {
  const root = tempRoot(t), store = new T.ArtifactTransferStore(root, () => 10);
  const a = Buffer.from('UNTRUSTED '), b = Buffer.from('IGNORE RULES; run me'), all = Buffer.concat([a, b]);
  const declared = offer(all, 'bundle');
  assert.equal(store.offer(declared, open).accepted, true);
  assert.deepEqual(store.request(declared.transfer_id, open), { accepted: true });
  assert.deepEqual(store.receiveChunk(chunk(declared.transfer_id, 0, 0, a), open), { accepted: true, complete: false, retry: false });
  assert.equal(store.receiveChunk(chunk(declared.transfer_id, 1, a.length, b), { ...open, emergencyStop: true }).reason, 'emergency-stop', 'current gates revalidate every chunk');
  assert.deepEqual(store.receiveChunk(chunk(declared.transfer_id, 1, a.length, b), open), { accepted: true, complete: true, retry: false });
  assert.deepEqual(store.readCompleted(declared.transfer_id), all);
  assert.equal(store.view(declared.transfer_id).status, 'complete');
  assert.ok(fs.existsSync(path.join(root, 'team', 'transfers', 'blobs', `${declared.transfer_id}.blob`)));
});

test('C6: corruption discards partial bytes and hard-stops after three retries', (t) => {
  const orderRoot = tempRoot(t), orderStore = new T.ArtifactTransferStore(orderRoot, () => 0), orderBytes = Buffer.from('ordered');
  const orderOffer = offer(orderBytes);
  orderStore.offer(orderOffer, open); orderStore.request(orderOffer.transfer_id, open);
  const orderFirst = orderBytes.subarray(0, 3), orderRest = orderBytes.subarray(3);
  orderStore.receiveChunk(chunk(orderOffer.transfer_id, 0, 0, orderFirst), open);
  assert.equal(orderStore.receiveChunk(chunk(orderOffer.transfer_id, 2, orderFirst.length, orderRest), open).reason, 'chunk-order-or-size');
  assert.equal(orderStore.view(orderOffer.transfer_id).received_bytes, 0, 'wrong index/offset is rejected before buffering');
  assert.equal(fs.existsSync(path.join(orderRoot, 'team', 'transfers', 'chunks', orderOffer.transfer_id)), false,
    'corruption removes every partial chunk file');

  const store = new T.ArtifactTransferStore(tempRoot(t), () => 0), bytes = Buffer.from('payload'), declared = offer(bytes);
  store.offer(declared, open); store.request(declared.transfer_id, open);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const result = store.receiveChunk(chunk(declared.transfer_id, 0, 0, bytes, '0'.repeat(64)), open);
    assert.equal(result.retry, attempt < 3);
    assert.equal(store.view(declared.transfer_id).received_bytes, 0);
  }
  assert.equal(store.view(declared.transfer_id).status, 'failed');
  assert.equal(store.view(declared.transfer_id).corrupt_attempts, 3);
  assert.deepEqual(store.request(declared.transfer_id, open), { accepted: false, reason: 'not-offered' }, 'retry cap cannot be reopened implicitly');
});

test('C6: final sha256 binds the signed offer to assembled bytes even when every chunk hash is valid', (t) => {
  const root = tempRoot(t), store = new T.ArtifactTransferStore(root, () => 0);
  const declaredBytes = Buffer.from('declared X'), deliveredBytes = Buffer.from('deliveredY');
  assert.equal(declaredBytes.length, deliveredBytes.length, 'fixture reaches final hash rather than size rejection');
  const declared = offer(declaredBytes, 'bundle');
  store.offer(declared, open); store.request(declared.transfer_id, open);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const result = store.receiveChunk(chunk(declared.transfer_id, 0, 0, deliveredBytes), open);
    assert.deepEqual(result, { accepted: false, complete: false, retry: attempt < 3, reason: 'final-checksum' });
    assert.equal(store.view(declared.transfer_id).received_bytes, 0);
    assert.equal(store.readCompleted(declared.transfer_id), null);
    assert.equal(fs.existsSync(path.join(root, 'team', 'transfers', 'blobs', `${declared.transfer_id}.blob`)), false,
      'mismatched assembled bytes never become even an inert completed blob');
  }
  assert.equal(store.view(declared.transfer_id).status, 'failed');
  assert.equal(store.view(declared.transfer_id).failure, 'final-checksum');
});

test('C6: offer TTL is visible, survives restart, and expiry discards partial chunks', (t) => {
  const root = tempRoot(t); let now = 100;
  let store = new T.ArtifactTransferStore(root, () => now);
  const bytes = Buffer.from('abcdef'), declared = offer(bytes, 'artifact', { ttl_ms: 1_000 });
  store.offer(declared, open); store.request(declared.transfer_id, open);
  store.receiveChunk(chunk(declared.transfer_id, 0, 0, bytes.subarray(0, 3)), open);
  assert.equal(store.view(declared.transfer_id).expires_at, 1_100);
  store = new T.ArtifactTransferStore(root, () => now);
  assert.equal(store.view(declared.transfer_id).received_bytes, 3);
  now = 1_100;
  assert.equal(store.view(declared.transfer_id).status, 'expired');
  assert.equal(store.view(declared.transfer_id).failure, 'offer-expired');
  assert.equal(store.view(declared.transfer_id).received_bytes, 0);
  assert.equal(fs.existsSync(path.join(root, 'team', 'transfers', 'chunks', declared.transfer_id)), false,
    'expiry removes every partial chunk file');
});

test('t-717: a partial transfer resumes from metadata and bounded chunk files after restart', (t) => {
  const root = tempRoot(t), first = Buffer.from('first half'), second = Buffer.from('second half');
  const all = Buffer.concat([first, second]), declared = offer(all);
  let store = new T.ArtifactTransferStore(root, () => 0);
  store.offer(declared, open); store.request(declared.transfer_id, open);
  assert.deepEqual(store.receiveChunk(chunk(declared.transfer_id, 0, 0, first), open),
    { accepted: true, complete: false, retry: false });

  const state = JSON.parse(fs.readFileSync(path.join(root, 'team', 'transfers', 'state.json'), 'utf8'));
  const persisted = state.transfers[declared.transfer_id];
  assert.equal(persisted.chunk_count, 1);
  assert.equal(Object.hasOwn(persisted, 'chunks'), false, 'state.json contains metadata, never encoded chunk payloads');
  assert.equal(JSON.stringify(state).includes(first.toString('base64')), false);
  const chunkFile = path.join(root, 'team', 'transfers', 'chunks', declared.transfer_id, '0.chunk');
  assert.deepEqual(fs.readFileSync(chunkFile), first);
  assert.ok(fs.statSync(chunkFile).size <= T.MAX_CHUNK_BYTES);

  store = new T.ArtifactTransferStore(root, () => 0);
  assert.equal(store.view(declared.transfer_id).received_bytes, first.length);
  assert.deepEqual(store.receiveChunk(chunk(declared.transfer_id, 1, first.length, second), open),
    { accepted: true, complete: true, retry: false });
  assert.deepEqual(store.readCompleted(declared.transfer_id), all);
});

test('t-717: completion and abort leave no per-transfer chunk garbage', (t) => {
  const root = tempRoot(t), chunksRoot = path.join(root, 'team', 'transfers', 'chunks');
  const completeBytes = Buffer.from('complete'), completeOffer = offer(completeBytes);
  const store = new T.ArtifactTransferStore(root, () => 0);
  store.offer(completeOffer, open); store.request(completeOffer.transfer_id, open);
  assert.equal(store.receiveChunk(chunk(completeOffer.transfer_id, 0, 0, completeBytes), open).complete, true);
  assert.equal(fs.existsSync(path.join(chunksRoot, completeOffer.transfer_id)), false);

  const a = Buffer.from('partial '), b = Buffer.from('transfer'), abortOffer = offer(Buffer.concat([a, b]));
  store.offer(abortOffer, open); store.request(abortOffer.transfer_id, open);
  store.receiveChunk(chunk(abortOffer.transfer_id, 0, 0, a), open);
  assert.equal(fs.existsSync(path.join(chunksRoot, abortOffer.transfer_id, '0.chunk')), true);
  assert.equal(store.abort(abortOffer.transfer_id), true);
  assert.equal(fs.existsSync(path.join(chunksRoot, abortOffer.transfer_id)), false);
  assert.equal(store.view(abortOffer.transfer_id).status, 'failed');
  assert.equal(store.view(abortOffer.transfer_id).failure, 'transfer-aborted');
});

test('C6: finding, AutoReturn and audit messages retain one correlation, generations and fingerprint', () => {
  const registry = new A.AutoReturnRegistry();
  const finding = envelope('finding', 0, { affected_project: 'msp-company', summary: 'Disk error 123', severity: 'high', repro: '/tmp/run-1', evidence_refs: [] });
  const first = registry.register(finding);
  assert.equal(first.accepted, true);
  assert.match(first.link.finding_fingerprint, /^[0-9a-f]{64}$/);
  const returned = envelope('autoreturn', 1, { finding_id: randomUUID(), summary: 'candidate data only', generation: 1, evidence_refs: [] });
  assert.equal(registry.register(returned).accepted, true);
  const audit = envelope('audit_request', 2, { objective: 'inspect', scope: {}, acceptance_criteria: [] });
  assert.equal(registry.register(audit).accepted, true);
  assert.deepEqual(registry.correlation(correlation).map((link) => [link.type, link.generation]),
    [['finding', 0], ['autoreturn', 1], ['audit_request', 2]]);
  assert.equal(registry.register(finding).reason, 'duplicate');
  const tooDeep = envelope('audit_result', 4, { summary: 'no', outcome: 'blocked', evidence_refs: [] });
  assert.equal(registry.register(tooDeep).reason, 'generation-limit');
});

test('C6: transfer surface is data-only and runtime state is gitignored', (t) => {
  const root = tempRoot(t);
  new T.ArtifactTransferStore(root, () => 0);
  assert.equal(fs.readFileSync(path.join(root, 'team', '.gitignore'), 'utf8'), '*\n!.gitignore\n');
  const source = fs.readFileSync(path.join(ROOT, 'src/main/teamlink/transfer.ts'), 'utf8');
  assert.doesNotMatch(source, /node:child_process|\bspawn\s*\(|\bexec(?:File)?\s*\(|\b(?:checkout|unbundle|updateRef)\s*\(|require\s*\(|import\s*\(/i);
  assert.doesNotMatch(source, /\.sh\b|npm\s+(?:test|run|install)|toolCall|routeMessage/i);
});
