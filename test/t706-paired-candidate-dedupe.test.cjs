'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const transpile = (source) => ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS
}}).outputText;

const announce = {
  v: 1, app: 'mspc-teams', team_id: 'paired-id', codename: 'Loyal Teapot',
  os: 'linux', fingerprint: 'paired-fp', port: 53318, team_protocol: 1
};
const peer = {
  team_id: announce.team_id, team_name: 'Fixture team', codename: announce.codename,
  host_name: 'fixture', fingerprint: announce.fingerprint, role: 'normal'
};

function snapshotFor(pairing, peers = { [peer.team_id]: peer }) {
  const source = read('src/main/index.ts');
  const ast = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  const node = ast.statements.find((entry) => ts.isFunctionDeclaration(entry) && entry.name?.text === 'teamsSnapshot');
  assert.ok(node);
  // t-805 derived the module handles and seeded them here; t-778 moved the seeding INTO
  // createIndexContext, because this file had a second context that did not remember to do it.
  // Null is "nothing went wrong", the state every assertion here is about — the dedupe, not a
  // failure line. The entries below still say what this file actually cares about.
  const context = createIndexContext({
    readConfig: () => ({ teams: { autoRoute: false } }),
    // t-889: `teamsSnapshot` now reports which LAN interfaces discovery is announcing on, and it
    // calls the `listLanInterfaces` import to do it. Per indexTeamModuleVars.cjs, imports are the
    // harness's job (a derived `let` would turn the call into 'not a function'), and a fixed list
    // keeps this file deterministic — the real one answers differently on every machine.
    listTeamLanInterfaces: () => [{ name: 'eth0', address: '192.0.2.10' }],
    teamPairing: pairing,
    teamLink: {
      ensureSelf: () => ({ team_id: 'self', fingerprint: 'self-fp', host_name: 'fixture' }),
      currentCodename: () => 'Self',
      listPeers: () => peers,
      peerHasValidRoleConfirmation: () => false
    }
  });
  vm.runInContext(transpile(node.getText(ast)), context);
  return vm.runInContext('teamsSnapshot()', context);
}

test('t706: a paired id stays out of candidates after reannounce and layer restart', () => {
  const { PairingState } = loadTs('src/main/teamlink/pairing.ts');
  const pairing = new PairingState();
  pairing.onAnnounce(announce, '192.0.2.1');
  pairing.onAnnounce(announce, '192.0.2.1');
  let snapshot = snapshotFor(pairing);
  assert.deepEqual(snapshot.candidates, []);
  assert.equal(snapshot.peers.length, 1);

  const restartedPairing = new PairingState();
  restartedPairing.onAnnounce(announce, '192.0.2.1');
  snapshot = snapshotFor(restartedPairing);
  assert.deepEqual(snapshot.candidates, []);
  assert.equal(snapshot.peers[0].team_id, announce.team_id);
});

test('t706: unknown ids remain candidates and fingerprint conflicts remain warnings', () => {
  const { PairingState } = loadTs('src/main/teamlink/pairing.ts');
  const pairing = new PairingState();
  pairing.onAnnounce({ ...announce, team_id: 'unknown-id' }, '192.0.2.2');
  const snapshot = snapshotFor(pairing);
  assert.equal(snapshot.candidates.length, 1);
  assert.equal(snapshot.candidates[0].team_id, 'unknown-id');

  const { evaluateAgainstKnownAddress } = loadTs('src/main/teamlink/discovery.ts');
  assert.deepEqual(
    evaluateAgainstKnownAddress('192.0.2.1', 'hostile-fingerprint', [{ host: '192.0.2.1', fingerprint: peer.fingerprint }]),
    { spoofed: true, matchedFingerprint: peer.fingerprint }
  );
});

test('t706: after unpair, the next announce makes that identity a candidate again', () => {
  const { PairingState } = loadTs('src/main/teamlink/pairing.ts');
  const pairing = new PairingState();
  pairing.onAnnounce(announce, '192.0.2.1');
  const snapshot = snapshotFor(pairing, {}); // unpair = the pin no longer exists
  assert.equal(snapshot.peers.length, 0);
  assert.equal(snapshot.candidates.length, 1);
  assert.equal(snapshot.candidates[0].team_id, announce.team_id);
});

test('t706: a pinned id with a changed fingerprint is surfaced and refused before candidate admission', () => {
  const source = read('src/main/index.ts');
  const ast = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  const node = ast.statements.find((entry) => ts.isFunctionDeclaration(entry) && entry.name?.text === 'pinnedIdentityConflict');
  assert.ok(node);
  // t-778: the file's SECOND context, the one t-805 did not reach — a bare scope for a slice of
  // index.ts. Correct today only because pinnedIdentityConflict touches nothing but teamLink; one
  // more module handle in that function and this would have failed in someone else's gate.
  const context = createIndexContext({ teamLink: { listPeers: () => ({ [peer.team_id]: peer }) } });
  vm.runInContext(transpile(node.getText(ast)), context);
  const conflict = vm.runInContext(`pinnedIdentityConflict(${JSON.stringify({ ...announce, fingerprint: 'changed-fingerprint' })})`, context);
  assert.equal(conflict.team_id, peer.team_id);
  assert.equal(vm.runInContext(`pinnedIdentityConflict(${JSON.stringify(announce)})`, context), null);

  const onCandidate = source.slice(source.indexOf('onCandidate: (a: TeamAnnounce'), source.indexOf('onSpoofWarning:'));
  assert.match(onCandidate, /pinnedIdentityConflict\(a\)/);
  assert.match(onCandidate, /kind: 'team-identity-conflict'/);
  assert.ok(onCandidate.indexOf('if (conflict)') < onCandidate.indexOf('pairing.onAnnounce(a, addr)'));
});
