'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');

const ROOT = path.resolve(__dirname, '..');
const { PairingState, completeSymmetricPairing, dispatchLegacyPairing, ownDisclosureIfLocallyConfirmed, recordCandidateHandshake, resolvePairingSelection, sessionForTransportRestart } = loadTs('src/main/teamlink/pairing.ts');
const { runPairAction } = loadTs('src/renderer/src/teams/pairAction.ts');
const { listLanInterfaces } = loadTs('src/main/teamlink/discovery.ts');
const { signHandshake, verifyHandshake } = loadTs('src/main/teamlink/gateway.ts');
const { fingerprintOf } = loadTs('src/main/teamlink/teamlink.ts');

function handshake(id, fp, codename, os, port) {
  return { team_id: id, pubkey: `key-${id}`, fingerprint: fp, codename, os, port, sig: `sig-${id}` };
}
function record(id, fp, codename, os, port) {
  return { kind: 'confirm', team_id: id, team_name: undefined, codename, os,
    host_name: `raw-${id}`, mspc_version: '0.4.654', team_protocol: 1, capabilities: [], role: 'normal',
    pubkey: `key-${id}`, fingerprint: fp, port, sig: `sig-${id}` };
}
function finalize(state, id, persisted) {
  state.finalizeTrust(id, 'discovery', (peer) => { persisted.push(peer); return true; });
}

test('t764: the same one-click Pair action on each side converges and persists both peers', async () => {
  const afp = 'a'.repeat(64), bfp = 'b'.repeat(64);
  let a = new PairingState(), b = new PairingState();
  a.recordHandshake(handshake('B', bfp, 'Clever Briefcase', 'linux', 54002), '192.0.2.2', 53318);
  b.recordHandshake(handshake('A', afp, 'Daring Stapler', 'win', 54001), '192.0.2.1', 53318);
  const aRecord = record('A', afp, 'Daring Stapler', 'win', 54001);
  const bRecord = record('B', bfp, 'Clever Briefcase', 'linux', 54002);
  const aPersisted = [], bPersisted = [];

  const clickA = () => completeSymmetricPairing(a, 'B', async () => {
    const ownReady = b.getPending('A')?.confirmedByMe ? bRecord : null;
    b.recordPeerConfirm(aRecord); finalize(b, 'A', bPersisted);
    return ownReady ?? { kind: 'pending' };
  }, (id) => finalize(a, id, aPersisted));
  const clickB = () => completeSymmetricPairing(b, 'A', async () => {
    const ownReady = a.getPending('B')?.confirmedByMe ? aRecord : null;
    a.recordPeerConfirm(bRecord); finalize(a, 'B', aPersisted);
    return ownReady ?? { kind: 'pending' };
  }, (id) => finalize(b, id, bPersisted));

  await clickA();
  assert.deepEqual(aPersisted, []); assert.deepEqual(bPersisted, [], 'one click never trusts early');

  // The exact config-save failure mode: transport rebuilds, ceremony state survives.
  b = new PairingState(sessionForTransportRestart(b, true));
  await clickB();
  assert.equal(aPersisted.length, 1); assert.equal(bPersisted.length, 1);
  assert.equal(aPersisted[0].team_id, 'B'); assert.equal(bPersisted[0].team_id, 'A');
  assert.equal(aPersisted[0].codename, 'Clever Briefcase');
  assert.equal(aPersisted[0].os, 'linux');
});

test('t764: symmetric pairing also converges when the inbound side presses Pair first', async () => {
  const afp = 'a'.repeat(64), bfp = 'b'.repeat(64);
  const a = new PairingState(), b = new PairingState(), aPins = [], bPins = [];
  a.recordHandshake(handshake('B', bfp, 'Clever Briefcase', 'linux', 54002), '192.0.2.2', 53318);
  b.recordHandshake(handshake('A', afp, 'Daring Stapler', 'win', 54001), '192.0.2.1', 53318);
  const aRecord = record('A', afp, 'Daring Stapler', 'win', 54001);
  const bRecord = record('B', bfp, 'Clever Briefcase', 'linux', 54002);
  await completeSymmetricPairing(b, 'A', async () => {
    const reply = a.getPending('B').confirmedByMe ? aRecord : { kind: 'pending' };
    a.recordPeerConfirm(bRecord); finalize(a, 'B', aPins); return reply;
  }, (id) => finalize(b, id, bPins));
  assert.deepEqual({ a: aPins.length, b: bPins.length }, { a: 0, b: 0 });
  await completeSymmetricPairing(a, 'B', async () => {
    const reply = b.getPending('A').confirmedByMe ? bRecord : { kind: 'pending' };
    b.recordPeerConfirm(aRecord); finalize(b, 'A', bPins); return reply;
  }, (id) => finalize(a, id, aPins));
  assert.deepEqual({ a: aPins.map((p) => p.team_id), b: bPins.map((p) => p.team_id) }, { a: ['B'], b: ['A'] });
});

test('t764: disabling discards pairing intent while an enabled config save preserves it', () => {
  const state = new PairingState();
  state.recordHandshake(handshake('B', 'b'.repeat(64), 'Clever Briefcase', 'linux', 54002), '192.0.2.2', 53318);
  state.confirmLocally('B');
  assert.equal(new PairingState(sessionForTransportRestart(state, true)).getPending('B').confirmedByMe, true);
  assert.equal(sessionForTransportRestart(state, false), undefined);
});

test('t764: a failed confirm exchange keeps consent retryable instead of disabling pairing forever', async () => {
  const state = new PairingState();
  state.recordHandshake(handshake('B', 'b'.repeat(64), 'Clever Briefcase', 'linux', 54002), '192.0.2.2', 53318);
  await assert.rejects(completeSymmetricPairing(state, 'B', async () => { throw new Error('offline'); }, () => {}), /offline/);
  assert.equal(state.getPending('B').confirmedByMe, true);
  let exchanges = 0;
  await completeSymmetricPairing(state, 'B', async () => { exchanges++; return { kind: 'pending' }; }, () => {});
  assert.equal(exchanges, 1, 'the same action can resend after the first transport failure');
});

test('t764: a confirm returned on the Pair round trip is recorded before persistence', async () => {
  const state = new PairingState(), persisted = [];
  state.recordHandshake(handshake('B', 'b'.repeat(64), 'Clever Briefcase', 'linux', 54002), '192.0.2.2', 53318);
  await completeSymmetricPairing(
    state,
    'B',
    async () => record('B', 'b'.repeat(64), 'Clever Briefcase', 'linux', 54002),
    (id) => finalize(state, id, persisted)
  );
  assert.deepEqual(persisted.map((peer) => peer.team_id), ['B']);
});

test('t764+t710: signed handshake metadata supplies readable identity, platform and the real callback port', () => {
  const state = new PairingState();
  state.onAnnounce({ v: 1, app: 'mspc-teams', team_id: 'B', codename: 'stale discovery name', os: 'linux',
    fingerprint: 'b'.repeat(64), port: 53318, team_protocol: 1 }, '192.0.2.2');
  const candidate = state.listCandidates()[0];
  const row = recordCandidateHandshake(state, candidate, handshake('B', 'b'.repeat(64), 'Clever Briefcase', 'win', 54999));
  assert.ok(row);
  assert.equal(row.codename, 'Clever Briefcase');
  assert.equal(row.os, 'win');
  assert.equal(row.port, 54999, 'never substitute our own/default port for the peer signed port');
  assert.equal(recordCandidateHandshake(state, candidate, handshake('C', 'c'.repeat(64), 'Other Desk', 'win', 55000)), null);
  assert.equal(recordCandidateHandshake(state, candidate, handshake('B', 'c'.repeat(64), 'Imposter Desk', 'win', 55000)), null);
});

test('t764+t710: name, platform and callback port are covered by the peer handshake signature', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubkey = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const signed = signHandshake(
    (canonical) => crypto.sign(null, Buffer.from(canonical), privateKey).toString('base64'),
    { team_id: 'peer', pubkey, fingerprint: fingerprintOf(pubkey), codename: 'Clever Briefcase', os: 'win', port: 54999 }
  );
  assert.equal(verifyHandshake(signed), true);
  assert.equal(verifyHandshake({ ...signed, codename: 'Imposter Desk' }), false);
  assert.equal(verifyHandshake({ ...signed, os: 'linux' }), false);
  assert.equal(verifyHandshake({ ...signed, port: 53318 }), false);
});

test('t764 R2: a verified wrong key sharing a consented team_id receives no local disclosure', () => {
  let builds = 0;
  const pending = { confirmedByMe: true, fingerprint: 'a'.repeat(64) };
  assert.equal(ownDisclosureIfLocallyConfirmed(pending, 'b'.repeat(64), () => { builds++; return { private: true }; }), null);
  assert.deepEqual(ownDisclosureIfLocallyConfirmed(pending, pending.fingerprint, () => { builds++; return { private: true }; }), { private: true });
  assert.equal(builds, 1);
  const gateway = fs.readFileSync(path.join(ROOT, 'src/main/teamlink/gateway.ts'), 'utf8');
  const main = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  assert.match(gateway, /ownConfirmIfReady\(record\.team_id, record\.fingerprint\)/);
  // t-940 RE-ANCHORED, invariant unchanged. index.ts now calls `ownDisclosureForInbound`, which
  // asks `ownDisclosureIfLocallyConfirmed` first (the rule this test is about, exercised directly
  // above and unmodified) and adds ONE further way to disclose: a peer already pinned on this
  // EXACT fingerprint, for the machine that lost its half of a pair and asks again. That rule is
  // fingerprint-bound — `pinnedFingerprint === verifiedFingerprint` — so a verified WRONG key
  // still receives nothing, which is what this case exists to hold.
  assert.match(main, /ownDisclosureForInbound\(\{ pending, verifiedFingerprint: fingerprint,/);
  const forInbound = loadTs('src/main/teamlink/pairing.ts').ownDisclosureForInbound;
  assert.equal(forInbound({ pending, verifiedFingerprint: 'b'.repeat(64), pinnedFingerprint: pending.fingerprint,
    build: () => ({ private: true }) }), null, 'a wrong key discloses nothing even against a pinned peer');
});

test('t764 R2: Pair selection stays bound to the displayed fingerprint with competing rows', () => {
  const state = new PairingState();
  state.onAnnounce({ v: 1, app: 'mspc-teams', team_id: 'B', codename: 'Legitimate', os: 'linux',
    fingerprint: 'a'.repeat(64), port: 53318, team_protocol: 1 }, '192.0.2.10');
  state.recordHandshake(handshake('B', 'b'.repeat(64), 'Wrong pending', 'linux', 54444), '192.0.2.20', 54444);
  assert.equal(resolvePairingSelection(state, 'B', 'a'.repeat(64)).kind, 'candidate');
  assert.equal(resolvePairingSelection(state, 'B', 'b'.repeat(64)).kind, 'pending');
  assert.equal(resolvePairingSelection(state, 'B', 'c'.repeat(64)), null, 'stale UI identity is refused');
  const main = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const ui = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/TeamsSidebarSection.tsx'), 'utf8');
  assert.match(main, /resolvePairingSelection\(pairing, teamId,[^)]*fingerprint/);
  assert.match(ui, /pair\(c\.team_id, c\.fingerprint\)/);
  assert.match(ui, /pair\(p\.team_id, p\.fingerprint\)/);
});

test('t764 R2: rejected Pair bridge calls surface error and always release busy for retry', async () => {
  const busy = [], errors = [];
  const ok = await runPairAction({ team_id: 'B', fingerprint: 'a'.repeat(64) }, async () => { throw new Error('bridge offline'); },
    (value) => busy.push(value), (value) => errors.push(value), (value) => `visible: ${value}`);
  assert.equal(ok, false);
  assert.deepEqual(busy, ['B', null]);
  assert.deepEqual(errors, ['', 'visible: bridge offline']);
  const ui = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/TeamsSidebarSection.tsx'), 'utf8');
  assert.match(ui, /runPairAction\(\{ team_id, fingerprint \}/);
});

test('t764 R3: legacy beginPairing cannot authorize a replacement for an observed candidate key', async () => {
  let calls = 0;
  const pair = async () => { calls++; return { ok: true }; };
  const refused = await dispatchLegacyPairing({ team_id: 'B' }, pair);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /identity.*refresh|refresh.*identity/i);
  assert.equal(calls, 0, 'identity-only legacy IPC must cause no disclosure or pin attempt');
  const bound = { team_id: 'B', fingerprint: 'a'.repeat(64) };
  assert.deepEqual(await dispatchLegacyPairing(bound, async (target) => { calls++; assert.deepEqual(target, bound); return { ok: true }; }), { ok: true });
  assert.equal(calls, 1);
});

test('t764 R3: legacy confirmPairing cannot authorize a replacement for an observed pending key', async () => {
  let calls = 0;
  const refused = await dispatchLegacyPairing('B', async () => { calls++; return { ok: true }; });
  assert.equal(refused.ok, false);
  assert.equal(calls, 0, 'team-id-only confirmation must cause no disclosure or pin attempt');
  const main = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  // t-940 RE-ANCHORED, invariant unchanged. The slice used to run from the first alias to
  // `teams:cancelPairing` and relied on nothing else living between them; t-940's "Search for
  // teams" handler now does, and it legitimately reads `listCandidates`/`getPending`. A positional
  // range was never what this rule is about — it is about the two ALIASES — so each handler is now
  // sliced by its own name and the rule is asserted on it alone. That also stops the next handler
  // dropped in this neighbourhood from reopening the same false alarm.
  const handlerFor = (channel) => {
    const at = main.indexOf(`ipcMain.handle('${channel}'`);
    assert.ok(at >= 0, `${channel} must still be registered`);
    const next = main.indexOf("ipcMain.handle('", at + 1);
    return main.slice(at, next < 0 ? main.length : next);
  };
  for (const channel of ['teams:beginPairing', 'teams:confirmPairing']) {
    const handler = handlerFor(channel);
    assert.match(handler, /dispatchLegacyPairing\(arg, pairTeam\)/, `${channel} delegates to the identity-bound path`);
    assert.doesNotMatch(handler, /listCandidates|getPending|fingerprint:/,
      `${channel} never fabricates selection identity from current state`);
  }
});

test('t764: discovery considers every eligible physical LAN interface, not whichever one enumerates first', () => {
  const v4 = (address, internal = false) => ({ address, netmask: '255.255.255.0', family: 'IPv4', mac: '', internal, cidr: `${address}/24` });
  const got = listLanInterfaces({
    docker0: [v4('172.17.0.1')],
    tailscale0: [v4('100.64.0.1')],
    wlan0: [v4('192.168.10.20')],
    eth0: [v4('10.0.0.20')],
    lo: [v4('127.0.0.1', true)]
  });
  assert.deepEqual(got, [
    { name: 'wlan0', address: '192.168.10.20' },
    { name: 'eth0', address: '10.0.0.20' }
  ]);
});

test('t764: production wiring exposes one Pair action, preserves sessions and keeps retry visible', () => {
  const main = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const ui = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/TeamsSidebarSection.tsx'), 'utf8');
  const preload = fs.readFileSync(path.join(ROOT, 'src/preload/index.ts'), 'utf8');
  const ipc = fs.readFileSync(path.join(ROOT, 'src/shared/teamsIpc.ts'), 'utf8');
  assert.match(main, /const pairingSession = sessionForTransportRestart\(teamPairing, teams\?\.enabled === true\)/);
  assert.match(main, /new PairingState\(pairingSession\)/);
  assert.match(main, /completeSymmetricPairing\(pairing, teamId!/);
  assert.match(main, /ipcMain\.handle\('teams:pair'/);
  assert.match(preload, /teamsPair:[\s\S]*?ipcRenderer\.invoke\('teams:pair'/);
  // t-940 RE-ANCHORED, and the answer to Kelly's question is that the third one is legitimate.
  //
  // "One Pair action" is a claim about the ACTION, not about how many rows can start it. t-940
  // split the single unlabelled pending block into the two states a person actually distinguishes
  // — an incoming request they can Accept, and their own request that is still waiting — so the
  // same action now has three entry points: Accept, Try again, and Pair on a discovered row. They
  // carry different words because they are different moments; underneath, all three call the same
  // `pair(team_id, fingerprint)`, which is the ONE `window.cth.teamsPair` call site in the file.
  //
  // So the pin stops counting buttons, which is what drifted, and asserts the invariant instead:
  // every Pair control routes to the same action, and there is exactly one way out to main.
  const pairButtons = ui.match(/data-team-pair=\{[^}]+\}/g) ?? [];
  assert.equal(pairButtons.length, 3, 'incoming request, our waiting request, and discovered candidate');
  assert.equal((ui.match(/void pair\(/g) ?? []).length, 3, 'and every one of them calls the same action');
  // TWO call sites, and the second is not a drift: `pair()` is the identity-bound path all three
  // rows share, and `pairByAddress` is t-889's manual {host, port} entry, which main has accepted
  // since t-764 and which exists for the network that filters multicast. Both reach the same
  // `teams:pair` channel. (I first wrote "a single way out" here and it was simply false — the
  // second site predates t-940 by two cards.)
  assert.equal((ui.match(/window\.cth\.teamsPair/g) ?? []).length, 2,
    'the shared row action, plus the pair-by-address form');
  assert.match(ui, /const pair = \([\s\S]{0,200}window\.cth\.teamsPair/,
    'the three row controls go through one helper');
  assert.match(ui, /teamsPair\(\{ host: parsed\.host, port: parsed\.port \}\)/,
    'and the address form is the other, deliberate entry point');
  assert.match(ui, /incomingPairings\.length[\s\S]*?teams\.pending\.acceptButton/);
  assert.match(ui, /ourPairings\.length[\s\S]*?teams\.pending\.retryButton/);
  assert.match(ipc, /export interface TeamPeerView[\s\S]*?os\?: TeamOsFamily/);
});
