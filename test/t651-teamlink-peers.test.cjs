// t-651: TeamLink's peer store methods (listPeers/pinPeer/unpinPeer). pairing.ts's
// finalizeTrust() is the only intended caller of pinPeer — these tests only prove the
// persistence contract, not the trust decision (that's t651-pairing.test.cjs).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const TL = loadTs('src/main/teamlink/teamlink.ts');

function tmpDirs(t) {
  const hiveHome = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t651-hive-'));
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t651-userdata-'));
  t.after(() => { fs.rmSync(hiveHome, { recursive: true, force: true }); fs.rmSync(userData, { recursive: true, force: true }); });
  return { hiveRoot: path.join(hiveHome, 'hive'), userData };
}

function makeLink(dirs, hiveRootOverride) {
  return new TL.TeamLink({
    hiveRoot: () => (hiveRootOverride === undefined ? dirs.hiveRoot : hiveRootOverride),
    userDataDir: () => dirs.userData,
    hostName: 'Escritorio',
    mspcVersion: '0.4.650',
    capabilities: []
  });
}

function peerRecord(overrides = {}) {
  return {
    team_id: 'team-peer', team_name: 'Stamford', codename: 'Steady Copier', host_name: 'Inspiron',
    mspc_version: '0.4.650', team_protocol: 1, capabilities: [], role: 'normal',
    pubkey: 'PUB-PEER', fingerprint: 'fp-peer', addresses: [], pairedAt: Date.now(), last_seen: Date.now(),
    ...overrides
  };
}

test('listPeers is empty before any pin', () => {
  const dirs = tmpDirs(test);
  const link = makeLink(dirs);
  assert.deepEqual(link.listPeers(), {});
});

test('pinPeer persists, keyed by team_id; listPeers reflects it from a FRESH instance (restart)', () => {
  const dirs = tmpDirs(test);
  const link1 = makeLink(dirs);
  link1.ensureSelf();
  link1.pinPeer(peerRecord());
  const link2 = makeLink(dirs); // "restart"
  const peers = link2.listPeers();
  assert.equal(Object.keys(peers).length, 1);
  assert.equal(peers['team-peer'].team_name, 'Stamford');
});

test('pinPeer never touches the self record or other existing peers', () => {
  const dirs = tmpDirs(test);
  const link = makeLink(dirs);
  const self = link.ensureSelf();
  link.pinPeer(peerRecord({ team_id: 'team-a' }));
  link.pinPeer(peerRecord({ team_id: 'team-b', team_name: 'Utica' }));
  assert.equal(Object.keys(link.listPeers()).length, 2);
  assert.equal(link.ensureSelf().team_id, self.team_id);
  assert.equal(link.listPeers()['team-a'].team_name, 'Stamford');
});

test('unpinPeer removes exactly one peer, leaving others and self untouched', () => {
  const dirs = tmpDirs(test);
  const link = makeLink(dirs);
  link.pinPeer(peerRecord({ team_id: 'team-a' }));
  link.pinPeer(peerRecord({ team_id: 'team-b' }));
  link.unpinPeer('team-a');
  const peers = link.listPeers();
  assert.deepEqual(Object.keys(peers), ['team-b']);
});

test('unpinPeer on a team_id that was never pinned is a harmless no-op', () => {
  const dirs = tmpDirs(test);
  const link = makeLink(dirs);
  link.pinPeer(peerRecord({ team_id: 'team-a' }));
  link.unpinPeer('team-ghost');
  assert.equal(Object.keys(link.listPeers()).length, 1);
});

test('with no hive root, pinPeer/listPeers never touch disk (locked-out hive contract, same as ensureSelf)', () => {
  const dirs = tmpDirs(test);
  const link = makeLink(dirs, null);
  link.pinPeer(peerRecord());
  assert.equal(fs.existsSync(dirs.hiveRoot), false, 'a locked-out hive must never gain a teams.json from a peer pin either');
  assert.deepEqual(link.listPeers(), {}, 'nothing to read back without a root — an honest empty list, not a stale in-memory guess');
});
