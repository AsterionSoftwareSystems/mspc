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

// angela's t-651 R1: a structurally-valid-but-incomplete frame (parses as JSON, is an object,
// but is missing the string fields verify* touches) sails between the parse guard and the
// signature guard straight into fingerprintOf(undefined) -> pem.replace on undefined -> a
// TypeError that used to escape the socket handler to process level. These tests send the raw
// bytes directly (bypassing every helper that would build a well-formed object) and prove BOTH
// that nothing crashes AND that the connection is refused exactly like a badly-signed frame.
function rawSend(port, rawLine) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.end(rawLine + '\n'));
    let buf = '';
    const timer = setTimeout(() => { socket.destroy(); resolve({ buf, closed: false, timedOut: true }); }, 2000);
    socket.on('data', (chunk) => { buf += chunk.toString('utf8'); });
    socket.on('close', () => { clearTimeout(timer); resolve({ buf, closed: true, timedOut: false }); });
    socket.on('error', () => { clearTimeout(timer); resolve({ buf, closed: true, timedOut: false }); });
  });
}

test('pairing server: a malformed CONFIRM frame ({"kind":"confirm"}, missing every other field) does not crash the process and is refused with no reply', async (t) => {
  const server = keypair();
  let onConfirmCalled = false;
  let sawConnection = false;
  let uncaught = null;
  const onUncaught = (e) => { uncaught = e; };
  process.on('uncaughtException', onUncaught);
  t.after(() => process.removeListener('uncaughtException', onUncaught));

  const port = await ephemeralPort();
  const { server: srv, close } = G.startPairingServer({
    port, bindHost: '127.0.0.1',
    buildOwnHandshake: () => ({ team_id: 'team-server', pubkey: server.pub, fingerprint: TL.fingerprintOf(server.pub) }),
    sign: (c) => TL.signCanonical(server.priv, c),
    onCandidate: () => {},
    onConfirm: () => { onConfirmCalled = true; },
    ownConfirmIfReady: () => null
  });
  // Kelly's t-651 gate observation: the three negative assertions below (no throw, no callback,
  // no reply) are ALSO exactly what a socket that never connected would produce — they prove the
  // fix is safe, but not that these bytes reached the server at all. `connection` fires the
  // moment the TCP handshake completes, independent of anything sent afterward, so THIS is the
  // assertion that makes the test self-sufficient without depending on someone re-running the
  // mutation to stay honest.
  srv.on('connection', () => { sawConnection = true; });
  t.after(() => close());
  await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));

  const result = await rawSend(port, JSON.stringify({ kind: 'confirm' }));
  assert.equal(sawConnection, true, 'the raw bytes must actually have reached the server for this test to mean anything');
  assert.equal(uncaught, null, 'a malformed confirm frame must never throw out of the socket handler');
  assert.equal(onConfirmCalled, false, 'a structurally incomplete frame must never reach onConfirm');
  assert.equal(result.buf, '', 'no reply — refuse, do not explain');
});

test('pairing server: a bare {} takes the (unchanged) handshake path and is refused the same way — no crash', async (t) => {
  const server = keypair();
  let onCandidateCalled = false;
  let sawConnection = false;
  let uncaught = null;
  const onUncaught = (e) => { uncaught = e; };
  process.on('uncaughtException', onUncaught);
  t.after(() => process.removeListener('uncaughtException', onUncaught));

  const port = await ephemeralPort();
  const { server: srv, close } = G.startPairingServer({
    port, bindHost: '127.0.0.1',
    buildOwnHandshake: () => ({ team_id: 'team-server', pubkey: server.pub, fingerprint: TL.fingerprintOf(server.pub) }),
    sign: (c) => TL.signCanonical(server.priv, c),
    onCandidate: () => { onCandidateCalled = true; },
    onConfirm: () => {},
    ownConfirmIfReady: () => null
  });
  srv.on('connection', () => { sawConnection = true; });
  t.after(() => close());
  await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));

  const result = await rawSend(port, '{}');
  assert.equal(sawConnection, true, 'the raw bytes must actually have reached the server for this test to mean anything');
  assert.equal(uncaught, null, 'an empty-object frame must never throw out of the socket handler');
  assert.equal(onCandidateCalled, false);
  assert.equal(result.buf, '');
});

test('client side: requestPairingConfirm rejects (not throws/crashes) when the peer replies with a malformed frame', async (t) => {
  const port = await ephemeralPort();
  let sawData = false;
  const srv = net.createServer((socket) => {
    socket.on('data', () => { sawData = true; socket.end(JSON.stringify({ kind: 'confirm' }) + '\n'); });
  });
  srv.listen(port, '127.0.0.1');
  t.after(() => srv.close());
  await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));

  let uncaught = null;
  const onUncaught = (e) => { uncaught = e; };
  process.on('uncaughtException', onUncaught);
  t.after(() => process.removeListener('uncaughtException', onUncaught));

  const client = keypair();
  const own = G.signPairingConfirm((c) => TL.signCanonical(client.priv, c), unsignedConfirm(client, { team_id: 'team-client' }));
  await assert.rejects(() => G.requestPairingConfirm('127.0.0.1', port, own));
  // Same self-sufficiency point as the server-side tests, mirrored for the client direction:
  // without this, a client that failed to connect at all would reject identically.
  assert.equal(sawData, true, 'the client must actually have sent its request for this test to mean anything');
  assert.equal(uncaught, null, 'a malformed reply must reject the promise, never crash the initiating side');
});

test('client side: requestHandshake rejects (not throws/crashes) when the peer replies with a bare {}', async (t) => {
  const port = await ephemeralPort();
  let sawData = false;
  const srv = net.createServer((socket) => {
    socket.on('data', () => { sawData = true; socket.end('{}\n'); });
  });
  srv.listen(port, '127.0.0.1');
  t.after(() => srv.close());
  await new Promise((resolve) => (srv.listening ? resolve() : srv.once('listening', resolve)));

  let uncaught = null;
  const onUncaught = (e) => { uncaught = e; };
  process.on('uncaughtException', onUncaught);
  t.after(() => process.removeListener('uncaughtException', onUncaught));

  const client = keypair();
  const own = G.signHandshake((c) => TL.signCanonical(client.priv, c), { team_id: 'team-client', pubkey: client.pub, fingerprint: TL.fingerprintOf(client.pub) });
  await assert.rejects(() => G.requestHandshake('127.0.0.1', port, own));
  assert.equal(sawData, true, 'the client must actually have sent its request for this test to mean anything');
  assert.equal(uncaught, null, 'a malformed reply must reject the promise, never crash the initiating side');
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
