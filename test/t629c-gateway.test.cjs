// t-629c Phase 1 (D5, D14: "server half only; no envelopes yet"). Envelope canonicalization +
// sign/verify (good/bad sig); fingerprint must match the claimed key; RECEIVE is size-capped;
// the server never pins trust itself — it only surfaces a verified candidate record.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { generateKeyPairSync } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const G = loadTs('src/main/teamlink/gateway.ts');
const TL = loadTs('src/main/teamlink/teamlink.ts');

function keypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'pem' });
  const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
  return { pub, priv };
}

function unsignedRecord(pub) {
  return {
    team_id: 'team-a', team_name: 'Scranton', host_name: 'Escritorio', mspc_version: '0.4.649',
    team_protocol: 1, capabilities: [], role: 'normal', pubkey: pub, fingerprint: TL.fingerprintOf(pub)
  };
}

test('canonicalizeForSig is deterministic regardless of key insertion order', () => {
  const a = { z: 1, a: 2, m: 3 };
  const b = { a: 2, m: 3, z: 1 };
  assert.equal(G.canonicalizeForSig(a), G.canonicalizeForSig(b));
});

test('signPairingRecord + verifyPairingRecord: a validly signed record verifies', () => {
  const { pub, priv } = keypair();
  const record = G.signPairingRecord((c) => TL.signCanonical(priv, c), unsignedRecord(pub));
  assert.equal(G.verifyPairingRecord(record), true);
});

test('verifyPairingRecord rejects a tampered field even when the signature string is unchanged', () => {
  const { pub, priv } = keypair();
  const record = G.signPairingRecord((c) => TL.signCanonical(priv, c), unsignedRecord(pub));
  const tampered = { ...record, team_name: 'Stamford' }; // attacker edits a field post-signing
  assert.equal(G.verifyPairingRecord(tampered), false);
});

test('verifyPairingRecord rejects a record whose claimed fingerprint does not match its own pubkey', () => {
  const { pub, priv } = keypair();
  const other = keypair();
  const record = G.signPairingRecord((c) => TL.signCanonical(priv, c), unsignedRecord(pub));
  const spoofed = { ...record, fingerprint: TL.fingerprintOf(other.pub) };
  assert.equal(G.verifyPairingRecord(spoofed), false);
});

test('verifyPairingRecord rejects a record signed by a DIFFERENT key than the one it carries', () => {
  const { pub } = keypair();
  const attacker = keypair();
  const record = G.signPairingRecord((c) => TL.signCanonical(attacker.priv, c), unsignedRecord(pub));
  assert.equal(G.verifyPairingRecord(record), false);
});

test('pairing server: full request/response round trip', async (t) => {
  const client = keypair();
  const server = keypair();
  let surfaced = null;

  const port = await new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => resolve(p)); });
  });

  const { server: srv, close } = G.startPairingServer({
    port,
    bindHost: '127.0.0.1',
    buildOwnRecord: () => unsignedRecord(server.pub),
    sign: (c) => TL.signCanonical(server.priv, c),
    onCandidate: (record, addr) => { surfaced = { record, addr }; }
  });
  t.after(() => close());
  await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));

  const own = G.signPairingRecord((c) => TL.signCanonical(client.priv, c), unsignedRecord(client.pub));
  const reply = await G.requestPairing('127.0.0.1', port, own);

  assert.ok(surfaced, 'the server must surface the candidate record');
  assert.equal(surfaced.record.team_id, 'team-a');
  assert.equal(reply.team_id, 'team-a'); // both sides use the same fixture team_id here; identity is the pubkey/fingerprint
  assert.equal(G.verifyPairingRecord(reply), true);
});

test('pairing server refuses a badly signed record: the socket is destroyed, nothing is surfaced', async (t) => {
  const server = keypair();
  const attacker = keypair();
  const victim = keypair();
  let surfaced = false;

  const port = await new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => resolve(p)); });
  });
  const { server: srv, close } = G.startPairingServer({
    port,
    bindHost: '127.0.0.1',
    buildOwnRecord: () => unsignedRecord(server.pub),
    sign: (c) => TL.signCanonical(server.priv, c),
    onCandidate: () => { surfaced = true; }
  });
  t.after(() => close());
  await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));

  // Forged: claims victim's pubkey/fingerprint but is signed by the attacker's key.
  const forged = G.signPairingRecord((c) => TL.signCanonical(attacker.priv, c), unsignedRecord(victim.pub));

  await assert.rejects(() => G.requestPairing('127.0.0.1', port, forged));
  assert.equal(surfaced, false, 'a badly signed record must never reach onCandidate');
});

test('MAX_FRAME_BYTES is a real cap (RECEIVE is size-capped, D6 precedent)', () => {
  assert.ok(G.MAX_FRAME_BYTES > 0);
  assert.ok(G.MAX_FRAME_BYTES < 10 * 1024 * 1024); // sanity: a pairing record is never megabytes
});
