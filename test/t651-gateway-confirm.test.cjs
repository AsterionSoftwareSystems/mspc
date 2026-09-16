// t-651: gateway.ts's second message, PairingConfirm (D5's post-trust disclosure exchange).
// Same discipline as t629c-gateway.test.cjs's R2 fix: a fingerprint/pubkey cross-check needs a
// FRESH, validly self-signed forgery to isolate it from the signature check.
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
  return { pub: publicKey.export({ type: 'spki', format: 'pem' }), priv: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

function ephemeralPort() {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => resolve(p)); });
  });
}

function unsignedConfirm(kp, overrides = {}) {
  return {
    kind: 'confirm', team_id: 'team-a', team_name: 'Scranton', host_name: 'Inspiron',
    mspc_version: '0.4.650', team_protocol: 1, capabilities: [], role: 'normal',
    pubkey: kp.pub, fingerprint: TL.fingerprintOf(kp.pub), port: 53318, ...overrides
  };
}

test('canonicalizeConfirm is deterministic regardless of key insertion order', () => {
  const a = { z: 1, a: 2, m: 3 };
  const b = { a: 2, m: 3, z: 1 };
  assert.equal(G.canonicalizeConfirm(a), G.canonicalizeConfirm(b));
});

test('signPairingConfirm + verifyPairingConfirm: a validly signed confirm verifies', () => {
  const kp = keypair();
  const record = G.signPairingConfirm((c) => TL.signCanonical(kp.priv, c), unsignedConfirm(kp));
  assert.equal(G.verifyPairingConfirm(record), true);
});

test('verifyPairingConfirm rejects a wrong `kind` (never confusable with a bare handshake)', () => {
  const kp = keypair();
  const record = G.signPairingConfirm((c) => TL.signCanonical(kp.priv, c), unsignedConfirm(kp));
  assert.equal(G.verifyPairingConfirm({ ...record, kind: 'handshake' }), false);
});

test('verifyPairingConfirm rejects a tampered field even though the signature string is unchanged', () => {
  const kp = keypair();
  const record = G.signPairingConfirm((c) => TL.signCanonical(kp.priv, c), unsignedConfirm(kp));
  assert.equal(G.verifyPairingConfirm({ ...record, team_name: 'Utica' }), false);
});

test('verifyPairingConfirm rejects a confirm signed by a DIFFERENT key than the one it carries', () => {
  const kp = keypair();
  const attacker = keypair();
  const forged = G.signPairingConfirm((c) => TL.signCanonical(attacker.priv, c), unsignedConfirm(kp));
  assert.equal(G.verifyPairingConfirm(forged), false);
});

// Fresh-forgery discipline (t-629c R2 precedent): the attacker's own pubkey, but a fabricated
// fingerprint COPIED from a victim, correctly self-signed over exactly those bytes. The
// signature verifies perfectly; only fingerprintOf(pubkey) !== fingerprint catches it.
test('verifyPairingConfirm rejects a fresh, validly self-signed confirm carrying a DIFFERENT team\'s fingerprint', () => {
  const attacker = keypair();
  const victim = keypair();
  const unsigned = unsignedConfirm(attacker, { fingerprint: TL.fingerprintOf(victim.pub) });
  const forged = G.signPairingConfirm((c) => TL.signCanonical(attacker.priv, c), unsigned);
  assert.equal(TL.verifyCanonical(attacker.pub, G.canonicalizeConfirm(unsigned), forged.sig), true, 'prerequisite: the signature genuinely verifies over these exact bytes');
  assert.equal(G.verifyPairingConfirm(forged), false);
});

test('pairing server: confirm path replies {kind:"pending"} when this side has not locally confirmed yet, and surfaces onConfirm', async (t) => {
  const server = keypair();
  const client = keypair();
  let surfaced = null;

  const port = await ephemeralPort();
  const { server: srv, close } = G.startPairingServer({
    port, bindHost: '127.0.0.1',
    buildOwnHandshake: () => ({ team_id: 'team-server', pubkey: server.pub, fingerprint: TL.fingerprintOf(server.pub) }),
    sign: (c) => TL.signCanonical(server.priv, c),
    onCandidate: () => {},
    onConfirm: (record, addr) => { surfaced = { record, addr }; },
    ownConfirmIfReady: () => null // this operator hasn't clicked Confirm yet
  });
  t.after(() => close());
  await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));

  const own = G.signPairingConfirm((c) => TL.signCanonical(client.priv, c), unsignedConfirm(client, { team_id: 'team-client' }));
  const reply = await G.requestPairingConfirm('127.0.0.1', port, own);

  assert.ok(surfaced, 'a validly signed confirm must reach onConfirm regardless of local readiness');
  assert.equal(surfaced.record.team_id, 'team-client');
  assert.deepEqual(reply, { kind: 'pending' });
});

test('pairing server: confirm path replies with our OWN confirm record when ownConfirmIfReady has one', async (t) => {
  const server = keypair();
  const client = keypair();

  const port = await ephemeralPort();
  const ownRecord = G.signPairingConfirm((c) => TL.signCanonical(server.priv, c), unsignedConfirm(server, { team_id: 'team-server', team_name: 'Stamford' }));
  const { server: srv, close } = G.startPairingServer({
    port, bindHost: '127.0.0.1',
    buildOwnHandshake: () => ({ team_id: 'team-server', pubkey: server.pub, fingerprint: TL.fingerprintOf(server.pub) }),
    sign: (c) => TL.signCanonical(server.priv, c),
    onCandidate: () => {},
    onConfirm: () => {},
    ownConfirmIfReady: (team_id) => (team_id === 'team-client' ? ownRecord : null)
  });
  t.after(() => close());
  await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));

  const own = G.signPairingConfirm((c) => TL.signCanonical(client.priv, c), unsignedConfirm(client, { team_id: 'team-client' }));
  const reply = await G.requestPairingConfirm('127.0.0.1', port, own);
  assert.equal(reply.kind, 'confirm');
  assert.equal(reply.team_name, 'Stamford');
  assert.equal(G.verifyPairingConfirm(reply), true);
});

test('pairing server refuses a badly signed confirm: socket destroyed, onConfirm never called, no reply', async (t) => {
  const server = keypair();
  const attacker = keypair();
  const victim = keypair();
  let surfaced = false;

  const port = await ephemeralPort();
  const { server: srv, close } = G.startPairingServer({
    port, bindHost: '127.0.0.1',
    buildOwnHandshake: () => ({ team_id: 'team-server', pubkey: server.pub, fingerprint: TL.fingerprintOf(server.pub) }),
    sign: (c) => TL.signCanonical(server.priv, c),
    onCandidate: () => {},
    onConfirm: () => { surfaced = true; },
    ownConfirmIfReady: () => null
  });
  t.after(() => close());
  await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));

  const unsigned = unsignedConfirm(victim, { team_id: 'team-evil' });
  const forged = { ...unsigned, sig: TL.signCanonical(attacker.priv, G.canonicalizeConfirm(unsigned)) };
  await assert.rejects(() => G.requestPairingConfirm('127.0.0.1', port, forged));
  assert.equal(surfaced, false);
});

test('handshake and confirm share one port without cross-contamination (a bare handshake never triggers onConfirm, and vice versa)', async (t) => {
  const server = keypair();
  const client = keypair();
  let handshakeSeen = false;
  let confirmSeen = false;

  const port = await ephemeralPort();
  const { server: srv, close } = G.startPairingServer({
    port, bindHost: '127.0.0.1',
    buildOwnHandshake: () => ({ team_id: 'team-server', pubkey: server.pub, fingerprint: TL.fingerprintOf(server.pub) }),
    sign: (c) => TL.signCanonical(server.priv, c),
    onCandidate: () => { handshakeSeen = true; },
    onConfirm: () => { confirmSeen = true; },
    ownConfirmIfReady: () => null
  });
  t.after(() => close());
  await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));

  const handshake = G.signHandshake((c) => TL.signCanonical(client.priv, c), { team_id: 'team-client', pubkey: client.pub, fingerprint: TL.fingerprintOf(client.pub) });
  const reply = await G.requestHandshake('127.0.0.1', port, handshake);
  assert.equal(G.verifyHandshake(reply), true);
  assert.equal(handshakeSeen, true);
  assert.equal(confirmSeen, false, 'a bare handshake connection must never be treated as a confirm');
});
