// t-2015: the installed 0.4.674 app had nothing listening on TCP 53318 (Teams' pairing port) —
// config fully enabled, identity on disk, outbound working, yet inbound pairing/envelopes dead,
// and log.jsonl had no trace at all. Root cause (gateway.ts, present since the pairing server
// was first written — NOT a 674 regression): `server.listen()` fails ASYNCHRONOUSLY on a bind
// error (EADDRINUSE from another process still releasing the port on a fast restart, an address-
// family mismatch, …), and the 'error' handler only ever did `console.error` — invisible once
// the moment passes, because nothing captures main-process stdout/stderr. These tests exercise
// the real bind failure (no mocked error object) and pin that index.ts actually wires the new
// callback through to something the operator/log can see — index.ts itself cannot run under
// node:test (full Electron entry point; see t629c-wiring.test.cjs's header for the same call),
// so that half is a source-text pin, the established pattern for this exact situation.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { generateKeyPairSync } = require('node:crypto');
const loadTs = require('./load-ts.cjs');

const G = loadTs('src/main/teamlink/gateway.ts');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

function keypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    pub: publicKey.export({ type: 'spki', format: 'pem' }),
    priv: privateKey.export({ type: 'pkcs8', format: 'pem' })
  };
}

function ephemeralPort() {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => resolve(p)); });
  });
}

function deps(port, extra) {
  const { pub } = keypair();
  // None of these tests complete a handshake (no client ever connects) — buildOwnHandshake/sign
  // only need to exist to satisfy the required shape, never actually run.
  return {
    port,
    bindHost: '127.0.0.1',
    buildOwnHandshake: () => ({ team_id: 't', pubkey: pub, fingerprint: 'f' }),
    sign: () => '',
    onCandidate: () => {},
    ...extra
  };
}

test('a real bind failure (port already held) reaches onListenError with the actual EADDRINUSE error', async (t) => {
  const port = await ephemeralPort();
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(port, '127.0.0.1', resolve));
  t.after(() => blocker.close());

  let captured = null;
  const { server, close } = G.startPairingServer(deps(port, { onListenError: (e) => { captured = e; } }));
  t.after(close);

  await new Promise((resolve) => server.once('error', resolve));
  assert.ok(captured instanceof Error, 'onListenError must receive the real Error, not a stand-in');
  assert.equal(captured.code, 'EADDRINUSE');
});

test('onListenError is optional — a bind failure with no callback wired still does not throw (backward compatible)', async (t) => {
  const port = await ephemeralPort();
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(port, '127.0.0.1', resolve));
  t.after(() => blocker.close());

  // No onListenError in these deps at all — every existing caller in test/t629c-gateway.test.cjs
  // and test/t772b-ryan-changes.test.cjs omits it; this must keep working exactly as before.
  const { server, close } = G.startPairingServer(deps(port));
  t.after(close);

  await assert.doesNotReject(new Promise((resolve, reject) => {
    server.once('error', resolve);
    setTimeout(() => reject(new Error('no error event fired')), 2000);
  }));
});

test('a clean bind (no conflict) never calls onListenError', async (t) => {
  const port = await ephemeralPort();
  let called = false;
  const { server, close } = G.startPairingServer(deps(port, { onListenError: () => { called = true; } }));
  t.after(close);
  await new Promise((resolve) => (server.listening ? resolve() : server.once('listening', resolve)));
  assert.equal(called, false);
});

// ─── index.ts wiring (source-text pin — index.ts cannot run under node:test) ────────────────

test('index.ts wires onListenError through to a logged, user-visible failure (t-2015)', () => {
  const src = read('src/main/index.ts');
  const callSite = src.slice(src.indexOf('teamPairingServer = startPairingServer({'), src.indexOf('teamPairingServer = startPairingServer({') + 1200);
  assert.match(callSite, /onListenError:\s*\(err\)\s*=>/, 'startPairingServer must be given an onListenError callback');
  assert.match(callSite, /teamsGatewayFailure\s*=/, 'the callback must set a status variable the snapshot can read');
  assert.match(callSite, /hive\.appendLog\(\{\s*kind:\s*'team-gateway-listen-error'/, 'the failure must reach log.jsonl, not just console.error');
  assert.match(callSite, /broadcastTeamsChanged\(\)/, 'an open window must be told, not just the next poll');
});

test('teamsSnapshot surfaces teamsGatewayFailure even while the layer is otherwise enabled', () => {
  const src = read('src/main/index.ts');
  const fnStart = src.indexOf('function teamsSnapshot(): TeamsSnapshot {');
  const fnBody = src.slice(fnStart, fnStart + 1600);
  assert.match(fnBody, /stopFailure:\s*teamsStopFailure\s*\?\?\s*teamsGatewayFailure\s*\?\?\s*undefined/,
    'the enabled:true branch must OR in teamsGatewayFailure — it never consulted teamsStartFailure either, which is why this bug was invisible on screen too');
});

test('teamsGatewayFailure is cleared both when Teams is turned off and at the start of a fresh attempt', () => {
  const src = read('src/main/index.ts');
  const fnStart = src.indexOf('function startTeamLink(teams: TeamsConfig | undefined): void {');
  const fnBody = src.slice(fnStart, fnStart + 2400);
  const disabledBranch = fnBody.slice(fnBody.indexOf('if (!teams?.enabled) {'), fnBody.indexOf('if (!teams?.enabled) {') + 300);
  assert.match(disabledBranch, /teamsGatewayFailure\s*=\s*null/, 'turning Teams off must drop a stale listener-failure message');
  assert.match(fnBody, /teamsStartFailure\s*=\s*null;\s*\n\s*teamsGatewayFailure\s*=\s*null;/,
    'a fresh start must clear the PREVIOUS generation\'s gateway failure before its own listener gets a chance to set a new one');
});
