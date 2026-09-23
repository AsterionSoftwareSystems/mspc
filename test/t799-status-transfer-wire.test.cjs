'use strict';

const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');

const ROOT = path.resolve(__dirname, '..');
const E = loadTs('src/main/teamlink/envelope.ts');
const G = loadTs('src/main/teamlink/gateway.ts');
const S = loadTs('src/main/teamlink/status.ts');
const T = loadTs('src/main/teamlink/transfer.ts');
const W = loadTs('src/main/teamlink/statusTransferWire.ts');
const TL = loadTs('src/main/teamlink/teamlink.ts');

const origin = randomUUID(), destination = randomUUID(), correlation = randomUUID();
const keys = generateKeyPairSync('ed25519');
const privateKeyPem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });
const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
const features = new Set(['envelope-v1', S.STATUS_FEATURE]);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

function statusPayload(seq = 1) {
  return { snapshot_seq: seq, measured_at: 100,
    inventory: { agents: [{ agent_label: 'Toby', skills: ['code'], provider: 'codex', plan_tier: 'Unavailable',
      account_slot: 'slot-a', accepting: true }],
    accounts: [{ account_slot: 'slot-a', provider: 'codex', plan_tier: 'Unavailable', quota: { kind: 'unavailable' } }] },
    resources: { ram_free_pct: 50 }, projects: [] };
}

function offer(bytes) {
  return T.makeTransferOffer({ transfer_id: randomUUID(), origin, destination, content_type: 'artifact',
    project: 'project-root', correlation_id: correlation, files: ['artifact/result.bin'] }, bytes, () => true);
}

function signedReply(envelope, unsigned) {
  return { ...unsigned, sig: TL.signCanonical(privateKeyPem, G.envelopeReplyCanonical(unsigned)) };
}

test('t799 C5: signed status envelopes verify only against the pinned origin key and negotiated feature', () => {
  const envelope = W.makeStatusEnvelope({ originTeam: origin, destinationTeam: destination, seq: 1,
    privateKeyPem, payload: statusPayload() });
  assert.equal(E.verifyEnvelope(envelope, new Map([[origin, publicKeyPem]]), features)?.type, 'status');
  assert.equal(E.verifyEnvelope(envelope, new Map(), features), null);
  assert.equal(E.verifyEnvelope(envelope, new Map([[origin, publicKeyPem]]), new Set(['envelope-v1'])), null);
  const { sig: _sig, ...unsigned } = envelope;
  assert.equal(E.validateUnsignedEnvelope({ ...unsigned, features: ['envelope-v1'] }, features), false,
    'status cannot silently downgrade onto a generic envelope channel');
  assert.equal(S.validateStatusPayload(envelope.payload), true);
});

test('t799 C5: status sequence persists through TeamStatusStore and replay cannot refresh it', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't799-status-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new S.TeamStatusStore(root, () => 10);
  const first = W.makeStatusEnvelope({ originTeam: origin, destinationTeam: destination, seq: 7,
    privateKeyPem, payload: statusPayload(7) });
  assert.equal(store.accept(origin, first.payload), true);
  assert.equal(store.accept(origin, first.payload), false);
  assert.equal(store.view(origin).snapshot_seq, 7);
});

test('t799 M4: emergency STOP refuses inbound status before persistence', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't799-status-stop-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new S.TeamStatusStore(root, () => 10);
  assert.deepEqual(W.acceptInboundStatus(store, origin, statusPayload(8), true),
    { accepted: false, reason: 'emergency-stop' });
  assert.equal(store.view(origin), undefined, 'STOP must leave the durable status store unchanged');
  assert.deepEqual(W.acceptInboundStatus(store, origin, statusPayload(8), false), { accepted: true });
  assert.equal(store.view(origin).snapshot_seq, 8);
});

test('t799 C6: offer wire identity is derived from the signed envelope, never sender payload aliases', () => {
  const bytes = Buffer.from('inert artifact');
  const declared = offer(bytes);
  const envelope = W.makeArtifactOfferEnvelope({ originTeam: origin, destinationTeam: destination, seq: 2,
    privateKeyPem, offer: declared });
  assert.ok(E.verifyEnvelope(envelope, new Map([[origin, publicKeyPem]]), new Set(['envelope-v1'])));
  assert.deepEqual(W.transferOfferFromEnvelope(envelope), declared);
  assert.equal(W.transferOfferFromEnvelope({ ...envelope, project: 'other-project' }), null);
});

test('t799 C6: receiver explicit request reply is signed and bound to offer message plus transfer id', () => {
  const declared = offer(Buffer.from('artifact'));
  const envelope = W.makeArtifactOfferEnvelope({ originTeam: origin, destinationTeam: destination, seq: 3,
    privateKeyPem, offer: declared });
  const unsigned = { kind: 'artifact_request', message_id: envelope.message_id, transfer_id: declared.transfer_id };
  const reply = { ...unsigned, sig: TL.signCanonical(privateKeyPem, G.envelopeReplyCanonical(unsigned)) };
  assert.equal(G.verifyEnvelopeReply(reply, envelope, publicKeyPem), true);
  assert.equal(G.verifyEnvelopeReply({ ...reply, transfer_id: randomUUID() }, envelope, publicKeyPem), false);
  const wrong = { ...unsigned, transfer_id: randomUUID() };
  assert.equal(G.verifyEnvelopeReply({ ...wrong, sig: TL.signCanonical(privateKeyPem, G.envelopeReplyCanonical(wrong)) },
    envelope, publicKeyPem), false, 'even a peer-valid signature cannot request a different transfer');
  assert.equal(G.verifyEnvelopeReply(reply, { ...envelope, type: 'finding' }, publicKeyPem), false);
});

test('t799 C6: bounded signed chunks feed the existing inert checksum store to completion', (t) => {
  const bytes = Buffer.alloc(W.ARTIFACT_WIRE_CHUNK_BYTES * 2 + 3, 0x5a), declared = offer(bytes);
  const chunks = [...W.artifactWireChunks(declared.transfer_id, bytes)];
  assert.equal(chunks.length, 3);
  assert.ok(chunks.every((chunk) => Buffer.from(chunk.data, 'base64').length <= W.ARTIFACT_WIRE_CHUNK_BYTES));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't799-transfer-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new T.ArtifactTransferStore(root, () => 0);
  const gates = { artifactTransfer: true, codeTransfer: false, codeConsent: false, emergencyStop: false };
  assert.deepEqual(store.offer(declared, gates), { accepted: true });
  assert.deepEqual(store.request(declared.transfer_id, gates), { accepted: true });
  chunks.forEach((chunk, index) => {
    const envelope = W.makeArtifactChunkEnvelope({ originTeam: origin, destinationTeam: destination,
      seq: 4 + index, privateKeyPem, offer: declared, chunk });
    const verified = E.verifyEnvelope(envelope, new Map([[origin, publicKeyPem]]), new Set(['envelope-v1']));
    assert.ok(verified);
    const result = store.receiveChunk(W.transferChunkFromEnvelope(verified), gates);
    assert.equal(result.accepted, true);
  });
  assert.deepEqual(store.readCompleted(declared.transfer_id), bytes);
  assert.equal(store.view(declared.transfer_id).offer.sha256, sha(bytes));
});

test('t799 M3: an exact retry after a lost chunk ACK preserves the durable prefix', (t) => {
  const bytes = Buffer.alloc(W.ARTIFACT_WIRE_CHUNK_BYTES + 7, 0x31), declared = offer(bytes);
  const [first, second] = [...W.artifactWireChunks(declared.transfer_id, bytes)];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't799-retry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new T.ArtifactTransferStore(root, () => 0);
  const gates = { artifactTransfer: true, codeTransfer: false, codeConsent: false, emergencyStop: false };
  assert.equal(store.offer(declared, gates).accepted, true);
  assert.equal(store.request(declared.transfer_id, gates).accepted, true);
  assert.equal(store.receiveChunk(first, gates).accepted, true);
  assert.deepEqual(store.receiveChunk(first, gates), { accepted: true, complete: false, retry: false });
  assert.equal(store.view(declared.transfer_id).corrupt_attempts, 0);
  assert.equal(store.view(declared.transfer_id).received_bytes, W.ARTIFACT_WIRE_CHUNK_BYTES);
  assert.equal(store.receiveChunk(second, gates).complete, true);
  assert.deepEqual(store.readCompleted(declared.transfer_id), bytes);
});

test('t799 H1: production outbound entry performs the signed offer/request/chunk exchange', async () => {
  const bytes = Buffer.alloc(W.ARTIFACT_WIRE_CHUNK_BYTES + 5, 0x73), seen = [];
  let sequence = 10;
  const request = async (_host, _port, envelope, pinnedKey) => {
    assert.equal(pinnedKey, publicKeyPem);
    assert.ok(E.verifyEnvelope(envelope, new Map([[origin, publicKeyPem]]), new Set(['envelope-v1'])));
    seen.push(envelope);
    if (envelope.type === 'artifact_offer') {
      return signedReply(envelope, { kind: 'artifact_request', message_id: envelope.message_id,
        transfer_id: envelope.payload.transfer_id });
    }
    return signedReply(envelope, { kind: 'ack', message_id: envelope.message_id, seq: envelope.seq });
  };
  const declared = await W.sendOutboundArtifact({ host: '127.0.0.1', port: 53318,
    peerPublicKey: publicKeyPem, privateKeyPem, originTeam: origin, destinationTeam: destination,
    contentType: 'artifact', project: 'manual-transfer', correlationId: correlation,
    files: ['result.bin'], fileAllowed: () => true, bytes,
    liveGates: () => ({ artifactTransfer: true, codeTransfer: false, codeConsent: false, emergencyStop: false }),
    nextSequence: () => sequence++ }, request);
  assert.deepEqual(seen.map((value) => value.type), ['artifact_offer', 'artifact_chunk', 'artifact_chunk']);
  assert.equal(declared.sha256, sha(bytes));
  assert.equal(declared.size, bytes.length);
});

test('t799 H2: gate revocation after offer or between chunks stops further bytes', async () => {
  const bytes = Buffer.alloc(W.ARTIFACT_WIRE_CHUNK_BYTES * 2 + 1, 0x42);
  for (const [revoked, expected] of [['artifactTransfer', /artifact-transfer-disabled/], ['codeTransfer', /code-transfer-disabled/],
    ['codeConsent', /code-consent-required/], ['emergencyStop', /emergency-stop/]]) {
    const gates = { artifactTransfer: true, codeTransfer: true, codeConsent: true, emergencyStop: false };
    let calls = 0, sequence = 50;
    const request = async (_host, _port, envelope) => {
      calls += 1;
      gates[revoked] = revoked === 'emergencyStop';
      return signedReply(envelope, { kind: 'artifact_request', message_id: envelope.message_id,
        transfer_id: envelope.payload.transfer_id });
    };
    const declared = T.makeTransferOffer({ transfer_id: randomUUID(), origin, destination, content_type: 'bundle',
      project: 'project-root', correlation_id: correlation, files: ['repo.bundle'] }, bytes, () => true);
    await assert.rejects(W.sendArtifactTransfer({ host: '127.0.0.1', port: 1, peerPublicKey: publicKeyPem,
      privateKeyPem, offer: declared, bytes, liveGates: () => gates, nextSequence: () => sequence++ }, request), expected);
    assert.equal(calls, 1, `${revoked} after the offer must prevent the first chunk`);
  }

  const gates = { artifactTransfer: true, codeTransfer: true, codeConsent: true, emergencyStop: false };
  let chunks = 0, sequence = 80;
  const request = async (_host, _port, envelope) => {
    if (envelope.type === 'artifact_offer') return signedReply(envelope, { kind: 'artifact_request',
      message_id: envelope.message_id, transfer_id: envelope.payload.transfer_id });
    chunks += 1;
    if (chunks === 1) gates.emergencyStop = true;
    return signedReply(envelope, { kind: 'ack', message_id: envelope.message_id, seq: envelope.seq });
  };
  await assert.rejects(W.sendArtifactTransfer({ host: '127.0.0.1', port: 1, peerPublicKey: publicKeyPem,
    privateKeyPem, offer: offer(bytes), bytes, liveGates: () => gates, nextSequence: () => sequence++ }, request), /emergency-stop/);
  assert.equal(chunks, 1, 'STOP after the first ACK must prevent the second chunk');
});

test('t799 C6: chunk identity and signature tampering fail before inert bytes are accepted', () => {
  const bytes = Buffer.from('do not execute'), declared = offer(bytes);
  const [chunk] = [...W.artifactWireChunks(declared.transfer_id, bytes)];
  const envelope = W.makeArtifactChunkEnvelope({ originTeam: origin, destinationTeam: destination, seq: 9,
    privateKeyPem, offer: declared, chunk });
  assert.equal(E.verifyEnvelope({ ...envelope, payload: { ...envelope.payload, offset: 1 } },
    new Map([[origin, publicKeyPem]]), new Set(['envelope-v1'])), null);
  assert.equal(W.transferChunkFromEnvelope({ ...envelope, payload: { ...envelope.payload, index: 0.5 } }), null);
});

test('t799 D9: code-transfer consent is persisted per peer and gates the sender independently of orchestration', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't799-consent-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const user = path.join(root, 'user');
  const link = new TL.TeamLink({ hiveRoot: () => root, userDataDir: () => user, hostName: 'local',
    mspcVersion: 'test', capabilities: [] });
  const self = link.ensureSelf(), storePath = path.join(root, 'teams.json');
  const store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  store.peers[destination] = { ...self, team_id: destination, orchestrationConsent: true };
  fs.writeFileSync(storePath, JSON.stringify(store));
  assert.equal(JSON.parse(fs.readFileSync(storePath, 'utf8')).peers[destination].codeTransferConsent, undefined);
  assert.equal(link.setPeerCodeTransferConsent(destination, true), true);
  const peer = JSON.parse(fs.readFileSync(storePath, 'utf8')).peers[destination];
  assert.equal(peer.orchestrationConsent, true);
  assert.equal(peer.codeTransferConsent, true);
  const bytes = Buffer.from('bundle'), declared = T.makeTransferOffer({ transfer_id: randomUUID(), origin,
    destination, content_type: 'bundle', project: 'project-root', correlation_id: correlation,
    files: ['repo.bundle'] }, bytes, () => true);
  await assert.rejects(W.sendArtifactTransfer({ host: '127.0.0.1', port: 1, peerPublicKey: publicKeyPem,
    privateKeyPem, offer: declared, bytes, nextSequence: () => 1,
    liveGates: () => ({ artifactTransfer: true, codeTransfer: true, codeConsent: false, emergencyStop: false }) }),
  /code-consent-required/);
});

test('t799 production wiring publishes gated C5 and accepts C6 only through current gates', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  assert.match(source, /capabilities: \[STATUS_FEATURE\]/);
  assert.match(source, /statusForPeer\(local, link\.peerSharing\(peer\.team_id\), new Set\(peer\.capabilities\)\)/);
  assert.match(source, /setInterval\([^]*STATUS_PUBLISH_MS/);
  assert.match(source, /envelope\.type === 'status'[^]*acceptInboundStatus\(teamStatus, envelope\.origin_team, envelope\.payload, cfg\.emergencyStop === true\)/);
  assert.match(source, /envelope\.type === 'artifact_offer'[^]*teamTransfers\.offer\(offer, transferGates\)[^]*teamTransfers\.request\(offer\.transfer_id, transferGates\)/);
  assert.match(source, /envelope\.type === 'artifact_chunk'[^]*transfer\.offer\.origin !== envelope\.origin_team[^]*receiveChunk\(chunk, transferGates\)/);
  assert.match(source, /artifactTransfer: cfg\.artifactTransfer === true[^]*codeTransfer: cfg\.codeTransfer === true[^]*emergencyStop: cfg\.emergencyStop === true/);
  assert.match(source, /codeConsent: peer\.codeTransferConsent === true/);
  assert.match(source, /teamArtifactSender = async[^]*sendOutboundArtifact\(/);
  assert.match(source, /ipcMain\.handle\('teams:sendArtifact'/);
  assert.match(fs.readFileSync(path.join(ROOT, 'src/preload/index.ts'), 'utf8'), /teamsSendArtifact[^]*teams:sendArtifact/);
  assert.match(fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/TeamsSettings.tsx'), 'utf8'), /teamsSendArtifact\(peer\.team_id\)/);
  assert.doesNotMatch(source, /codeConsent: peer\.orchestrationConsent/);
  assert.match(source, /codeTransferConsent: Boolean\(p\.codeTransferConsent\)/);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'src/main/teamlink/statusTransferWire.ts'), 'utf8'),
    /from 'node:child_process'|execFileSync|spawnSync|\bcheckout\(|importCompleted/);
});
