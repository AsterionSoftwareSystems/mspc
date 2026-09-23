'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { generateKeyPairSync } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.resolve(__dirname, '..');
const teamlink = loadTs('src/main/teamlink/teamlink.ts');
const envelope = loadTs('src/main/teamlink/envelope.ts');
const roleProof = loadTs('src/main/teamlink/roleProof.ts');

class FakeSocket extends EventEmitter {
  constructor() { super(); this.destroyed = false; this.replies = []; this.remoteAddress = 'fixture'; }
  setTimeout() {}
  end(value) { this.replies.push(value); }
  destroy() { if (this.destroyed) return; this.destroyed = true; this.emit('close'); }
}

function loadGateway() {
  let accept;
  let outbound;
  const server = Object.assign(new EventEmitter(), {
    listen() {}, closeCalls: 0, close() { this.closeCalls += 1; }
  });
  const net = {
    createServer(callback) { accept = callback; return server; },
    connect(_port, _host, _connected) { outbound = new FakeSocket(); return outbound; }
  };
  const file = path.join(ROOT, 'src/main/teamlink/gateway.ts');
  const output = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
  }}).outputText;
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', output)(mod, mod.exports, (id) => {
    if (id === 'node:net') return net;
    if (id === './teamlink') return teamlink;
    if (id === './envelope') return envelope;
    // t-776: gateway now judges a role proof through the shared verdict module.
    if (id === './roleProof') return roleProof;
    return require(id);
  });
  return { gateway: mod.exports, server, accepted: (socket) => accept(socket), outbound: () => outbound };
}

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const fingerprint = teamlink.fingerprintOf(publicKeyPem);
const signer = (canonical) => teamlink.signCanonical(privateKeyPem, canonical);

test('t711: close destroys accepted sockets and an in-flight handshake cannot reply', () => {
  const { gateway, server, accepted } = loadGateway();
  let candidates = 0;
  const running = gateway.startPairingServer({
    port: 53318,
    buildOwnHandshake: () => ({ team_id: 'self', pubkey: publicKeyPem, fingerprint }),
    sign: signer, onCandidate: () => { candidates += 1; }, onConfirm() {}, ownConfirmIfReady: () => null
  });
  const socket = new FakeSocket();
  accepted(socket);
  running.close();
  assert.equal(socket.destroyed, true);
  assert.equal(server.closeCalls, 1);
  const handshake = gateway.signHandshake(signer, { team_id: 'peer', pubkey: publicKeyPem, fingerprint });
  socket.emit('data', Buffer.from(JSON.stringify(handshake) + '\n'));
  assert.equal(candidates, 0);
  assert.deepEqual(socket.replies, []);
});

test('t711: a late confirm after close cannot call or re-emit disclosure', () => {
  const { gateway, accepted } = loadGateway();
  let confirms = 0;
  let disclosures = 0;
  const running = gateway.startPairingServer({
    port: 53318,
    buildOwnHandshake: () => ({ team_id: 'self', pubkey: publicKeyPem, fingerprint }),
    sign: signer, onCandidate() {}, onConfirm: () => { confirms += 1; },
    ownConfirmIfReady: () => { disclosures += 1; return null; }
  });
  const socket = new FakeSocket();
  accepted(socket);
  running.close();
  const confirm = gateway.signPairingConfirm(signer, {
    kind: 'confirm', team_id: 'peer', team_name: 'Fixture team', host_name: 'fixture',
    mspc_version: '0.4.651', team_protocol: 1, capabilities: [], role: 'normal',
    pubkey: publicKeyPem, fingerprint, port: 53318
  });
  socket.emit('data', Buffer.from(JSON.stringify(confirm) + '\n'));
  assert.equal(confirms, 0);
  assert.equal(disclosures, 0);
  assert.deepEqual(socket.replies, []);
});

test('t711: aborting an outbound handshake destroys it and ignores a late reply', async () => {
  const { gateway, outbound } = loadGateway();
  const controller = new AbortController();
  const own = gateway.signHandshake(signer, { team_id: 'self', pubkey: publicKeyPem, fingerprint });
  const pending = gateway.requestHandshake('fixture', 53318, own, controller.signal);
  const socket = outbound();
  controller.abort();
  await assert.rejects(pending, /aborted/);
  assert.equal(socket.destroyed, true);
  socket.emit('end');
});

test('t711: index invalidates generation before teardown and rechecks async continuations', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const stop = source.slice(source.indexOf('function stopTeamLink'), source.indexOf('function teamsSnapshot'));
  // t-772: the closes moved into teardownAll's step list (one throw must not strand the rest),
  // so the ordering this guards — generation invalidated BEFORE anything is torn down — is
  // pinned against that call instead of against the pairing server's own close.
  assert.ok(stop.indexOf('teamLinkGeneration += 1') < stop.indexOf('teamTeardown.run('));
  // t-772 R1/H1: the handles are DETACHED first (plain assignments that cannot throw) and the
  // closers hold them, so a close that fails is retried by the next stop instead of lost.
  // t-772 R2 (Ryan): comparing indexOf alone LOST the presence check — a missing detach gives
  // -1 < positive, which passes. Presence first, then order.
  assert.ok(stop.includes('teamPairingServer = null;'), 'the pairing server handle is detached');
  assert.ok(stop.includes('pairingServer?.close()'), 'and closed through the detached handle');
  assert.ok(stop.indexOf('teamPairingServer = null;') < stop.indexOf('pairingServer?.close()'));
  // t-764 replaced the inline post-await generation comparison with `stillCurrent()`. Asserting
  // only the call would be WEAKER than what t-772 pinned, because a `stillCurrent` that forgot the
  // generation would satisfy it. So both halves are pinned: the helper really compares the
  // generation (and the link and the pairing state t-764 added), and BOTH awaits are guarded by it.
  assert.match(source, /const stillCurrent = \(\) => [^;]*generation === teamLinkGeneration[^;]*;/,
    'stillCurrent must still be the generation check t-711 is about, not just a name');
  assert.match(source, /requestHandshake\([^;]+signal\);[\s\S]+if \(!stillCurrent\(\)\)/);
  assert.match(source, /requestPairingConfirm\([^;]+signal\);[\s\S]+if \(!stillCurrent\(\)\)/);
  assert.match(source, /ownConfirmIfReady:[\s\S]+if \(!layerIsCurrent\(\)\) return null/);
});

test('t711: discovery rejects a stale generation before identity checks or candidate admission', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  assert.match(source, /onCandidate: \(a: TeamAnnounce[\s\S]+if \(!layerIsCurrent\(\)\) return;[\s\S]+const conflict = pinnedIdentityConflict\(a\);/,
    'a stale generation must return before pinned-identity conflict handling or candidate admission');
});
