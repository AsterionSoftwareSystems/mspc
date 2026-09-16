// t-629c Phase 1 (D5, D14: "server half only; no envelopes yet"). angela's t-629c review:
// R1 — the server must never disclose team_name/host_name/mspc_version/capabilities/role to an
// unconfirmed connection (F11); this file now only exercises the minimal handshake
// (team_id/pubkey/fingerprint), which is all the server ever sends or expects. R2 — the
// fingerprint/pubkey cross-check needs a FRESH, validly self-signed forgery to isolate it from
// the signature check (mutating an already-signed message breaks the signature too, so that
// kind of test would still pass with the cross-check deleted).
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

function ephemeralPort() {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => resolve(p)); });
  });
}

test('canonicalizeForSig is deterministic regardless of key insertion order', () => {
  const a = { z: 1, a: 2, m: 3 };
  const b = { a: 2, m: 3, z: 1 };
  assert.equal(G.canonicalizeForSig(a), G.canonicalizeForSig(b));
});

test('signHandshake + verifyHandshake: a validly signed handshake verifies', () => {
  const { pub, priv } = keypair();
  const h = G.signHandshake((c) => TL.signCanonical(priv, c), { team_id: 'team-a', pubkey: pub, fingerprint: TL.fingerprintOf(pub) });
  assert.equal(G.verifyHandshake(h), true);
});

test('verifyHandshake rejects a tampered field even though the signature string is unchanged', () => {
  const { pub, priv } = keypair();
  const h = G.signHandshake((c) => TL.signCanonical(priv, c), { team_id: 'team-a', pubkey: pub, fingerprint: TL.fingerprintOf(pub) });
  const tampered = { ...h, team_id: 'team-evil' };
  assert.equal(G.verifyHandshake(tampered), false);
});

test('verifyHandshake rejects a handshake signed by a DIFFERENT key than the one it carries', () => {
  const { pub } = keypair();
  const attacker = keypair();
  const forged = G.signHandshake((c) => TL.signCanonical(attacker.priv, c), { team_id: 'team-a', pubkey: pub, fingerprint: TL.fingerprintOf(pub) });
  assert.equal(G.verifyHandshake(forged), false);
});

// R2: the fingerprint/pubkey cross-check, isolated from the signature check. This is a FRESH
// forgery — the attacker's own pubkey, but a fabricated fingerprint field copied from the
// victim — validly self-signed over exactly those (fabricated) bytes. The signature verifies
// perfectly (the attacker really did sign this exact payload with their own key); only
// `fingerprintOf(pubkey) !== fingerprint` catches it. If that line were deleted, this specific
// test — unlike a tampered-after-signing test — would start passing, proving it exercises the
// check angela's review named.
test('verifyHandshake rejects a fresh, validly self-signed handshake carrying a DIFFERENT team\'s fingerprint (R2)', () => {
  const attacker = keypair();
  const victim = keypair();
  const forged = G.signHandshake(
    (c) => TL.signCanonical(attacker.priv, c),
    { team_id: 'team-attacker', pubkey: attacker.pub, fingerprint: TL.fingerprintOf(victim.pub) }
  );
  // Prerequisite check: the signature genuinely verifies over these exact bytes — this is not
  // a signature failure in disguise.
  assert.equal(TL.verifyCanonical(attacker.pub, G.canonicalizeForSig({ team_id: forged.team_id, pubkey: forged.pubkey, fingerprint: forged.fingerprint }), forged.sig), true);
  assert.equal(G.verifyHandshake(forged), false);
});

test('pairing server: full handshake round trip — server replies with its OWN handshake, nothing more', async (t) => {
  const client = keypair();
  const server = keypair();
  let surfaced = null;

  const port = await ephemeralPort();
  const { server: srv, close } = G.startPairingServer({
    port,
    bindHost: '127.0.0.1',
    buildOwnHandshake: () => ({ team_id: 'team-server', pubkey: server.pub, fingerprint: TL.fingerprintOf(server.pub) }),
    sign: (c) => TL.signCanonical(server.priv, c),
    onCandidate: (handshake, addr) => { surfaced = { handshake, addr }; }
  });
  t.after(() => close());
  await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));

  const own = G.signHandshake((c) => TL.signCanonical(client.priv, c), { team_id: 'team-client', pubkey: client.pub, fingerprint: TL.fingerprintOf(client.pub) });
  const reply = await G.requestHandshake('127.0.0.1', port, own);

  assert.ok(surfaced, 'the server must surface the candidate handshake');
  assert.equal(surfaced.handshake.team_id, 'team-client');
  assert.equal(reply.team_id, 'team-server');
  assert.equal(G.verifyHandshake(reply), true);
  // R1: the reply is a bare handshake — structurally incapable of carrying the post-trust
  // disclosure, because PairingHandshake has no such fields to begin with.
  assert.deepEqual(Object.keys(reply).sort(), ['fingerprint', 'pubkey', 'sig', 'team_id']);
});

test('pairing server refuses a badly signed handshake: the socket is destroyed, nothing is surfaced', async (t) => {
  const server = keypair();
  const attacker = keypair();
  const victim = keypair();
  let surfaced = false;

  const port = await ephemeralPort();
  const { server: srv, close } = G.startPairingServer({
    port,
    bindHost: '127.0.0.1',
    buildOwnHandshake: () => ({ team_id: 'team-server', pubkey: server.pub, fingerprint: TL.fingerprintOf(server.pub) }),
    sign: (c) => TL.signCanonical(server.priv, c),
    onCandidate: () => { surfaced = true; }
  });
  t.after(() => close());
  await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));

  // Forged: claims victim's pubkey/fingerprint but is signed by the attacker's key.
  const forged = G.signHandshake((c) => TL.signCanonical(attacker.priv, c), { team_id: 'team-evil', pubkey: victim.pub, fingerprint: TL.fingerprintOf(victim.pub) });

  await assert.rejects(() => G.requestHandshake('127.0.0.1', port, forged));
  assert.equal(surfaced, false, 'a badly signed handshake must never reach onCandidate');
});

test('pairing server refuses a fresh fingerprint-swap forgery (R2, over the wire)', async (t) => {
  const server = keypair();
  const attacker = keypair();
  const victim = keypair();
  let surfaced = false;

  const port = await ephemeralPort();
  const { server: srv, close } = G.startPairingServer({
    port,
    bindHost: '127.0.0.1',
    buildOwnHandshake: () => ({ team_id: 'team-server', pubkey: server.pub, fingerprint: TL.fingerprintOf(server.pub) }),
    sign: (c) => TL.signCanonical(server.priv, c),
    onCandidate: () => { surfaced = true; }
  });
  t.after(() => close());
  await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));

  const forged = G.signHandshake(
    (c) => TL.signCanonical(attacker.priv, c),
    { team_id: 'team-attacker', pubkey: attacker.pub, fingerprint: TL.fingerprintOf(victim.pub) }
  );
  await assert.rejects(() => G.requestHandshake('127.0.0.1', port, forged));
  assert.equal(surfaced, false);
});

test('MAX_FRAME_BYTES is a real cap (RECEIVE is size-capped, D6 precedent)', () => {
  assert.ok(G.MAX_FRAME_BYTES > 0);
  assert.ok(G.MAX_FRAME_BYTES < 10 * 1024 * 1024); // sanity: a handshake is never megabytes
});
