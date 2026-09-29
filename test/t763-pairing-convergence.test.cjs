'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');
const { PairingState } = loadTs('src/main/teamlink/pairing.ts');
const ROOT = path.resolve(__dirname, '..');

function record(id, fingerprint, port) {
  return { kind: 'confirm', team_id: id, team_name: id, host_name: id, mspc_version: '0.4.653',
    team_protocol: 1, capabilities: [], role: 'normal', pubkey: `key-${id}`, fingerprint, port, sig: `sig-${id}` };
}
function pending(id, fingerprint, port) {
  const p = new PairingState();
  p.recordHandshake({ team_id: id, pubkey: `key-${id}`, fingerprint, sig: `sig-${id}` }, id, port);
  return p;
}
function finalize(state, id, pins) {
  const peer = state.finalizeTrust(id, 'static');
  if (peer) pins.push(peer.team_id);
}

function run(first) {
  const a = pending('B', 'b'.repeat(64), 2), b = pending('A', 'a'.repeat(64), 1);
  const aOwn = record('A', 'a'.repeat(64), 1), bOwn = record('B', 'b'.repeat(64), 2);
  const aPins = [], bPins = [];
  const click = (who) => {
    if (who === 'A') {
      a.confirmLocally('B');
      // Server B snapshots its authorized reply BEFORE onConfirm might delete pending.
      const reply = b.getPending('A')?.confirmedByMe ? bOwn : null;
      b.recordPeerConfirm(aOwn); finalize(b, 'A', bPins);
      if (reply) a.recordPeerConfirm(reply);
      // Client finalizes after every successful response, including pending.
      finalize(a, 'B', aPins);
    } else {
      b.confirmLocally('A');
      const reply = a.getPending('B')?.confirmedByMe ? aOwn : null;
      a.recordPeerConfirm(bOwn); finalize(a, 'B', aPins);
      if (reply) b.recordPeerConfirm(reply);
      finalize(b, 'A', bPins);
    }
  };
  click(first); assert.deepEqual(aPins, []); assert.deepEqual(bPins, [], 'one local confirmation never trusts');
  click(first === 'A' ? 'B' : 'A');
  return { aPins, bPins };
}

function pinProductionOrder() {
  const gateway = fs.readFileSync(path.join(ROOT, 'src/main/teamlink/gateway.ts'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const pairing = fs.readFileSync(path.join(ROOT, 'src/main/teamlink/pairing.ts'), 'utf8');
  const server = gateway.slice(gateway.indexOf("if ((parsed as { kind?: unknown }).kind === 'confirm')"), gateway.indexOf('const handshake = parsed as PairingHandshake'));
  assert.ok(server.indexOf('deps.ownConfirmIfReady(record.team_id, record.fingerprint)') < server.indexOf('deps.onConfirm(record, remoteAddress)'), 'server must snapshot identity-bound reply before finalization deletes pending');
  const handler = main.slice(main.indexOf('async function pairTeam'), main.indexOf("ipcMain.handle('teams:cancelPairing'"));
  assert.match(handler, /completeSymmetricPairing\(pairing, teamId!/);
  const helper = pairing.slice(pairing.indexOf('export async function completeSymmetricPairing'));
  // t-940 RE-ANCHORED, invariant unchanged. `finalize(teamId)` now appears TWICE: t-940 R1 added a
  // catch-path finalize for the one-working-TCP-direction case, and it sits textually before the
  // success path, so a bare indexOf found the wrong one. The original rule is asserted where it
  // was always about — the SUCCESS path, after the exchange returned.
  const success = helper.slice(helper.indexOf("if (reply.kind === 'confirm'"));
  assert.ok(success.indexOf('pairing.recordPeerConfirm(reply)') < success.indexOf('finalize(teamId)'),
    'confirm replies are recorded before finalization');
  assert.match(success, /if \(reply\.kind === 'confirm'[\s\S]*?}\n\s*finalize\(teamId\)/, 'pending replies still run local finalization');
  // AND the new path carries the same guarantee by a different route, which is why it is safe: it
  // finalizes only when `readyToTrust` is ALREADY true, and readyToTrust requires BOTH this
  // operator's confirm and a verified peer disclosure for the same fingerprint. So the catch path
  // cannot pin anything the success path would not have pinned; what it recovers is the case where
  // the peer's record is already on file and only OUR copy failed to go out.
  const caught = helper.slice(helper.indexOf('} catch (error) {'), helper.indexOf("if (reply.kind === 'confirm'"));
  assert.match(caught, /if \(pairing\.readyToTrust\(teamId\)\) \{ finalize\(teamId\); return; \}/,
    'the recovery path trusts only what was already both-sided');
  assert.match(caught, /throw error;/, 'and with nothing on file it is still a failed pairing');
}

test('t763: A-confirm-first converges on both peers without early trust', () => {
  pinProductionOrder(); assert.deepEqual(run('A'), { aPins: ['B'], bPins: ['A'] });
});

test('t763: B-confirm-first converges on both peers without early trust', () => {
  pinProductionOrder(); assert.deepEqual(run('B'), { aPins: ['B'], bPins: ['A'] });
});
