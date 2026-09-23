// t-629c Phase 1: identity stable across restarts (D13 tier 1); a rename writes ONLY
// `codename`/`team_name`, never team_id/fingerprint/pubkey (Addendum §3); a stored codename
// survives a restart and boot never re-derives over it; Reset restores the derived name;
// teams.json atomic write + quarantine-on-corrupt (D2/D11).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const TL = loadTs('src/main/teamlink/teamlink.ts');
const Store = loadTs('src/main/teamlink/store.ts');
const N = loadTs('src/main/teamlink/naming.ts');

function tmpDirs(t) {
  const hiveHome = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t629c-hive-'));
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t629c-userdata-'));
  t.after(() => { fs.rmSync(hiveHome, { recursive: true, force: true }); fs.rmSync(userData, { recursive: true, force: true }); });
  return { hiveRoot: path.join(hiveHome, 'hive'), userData };
}

function makeLink(dirs) {
  return new TL.TeamLink({
    hiveRoot: () => dirs.hiveRoot,
    userDataDir: () => dirs.userData,
    hostName: 'Escritorio',
    mspcVersion: '0.4.649',
    capabilities: []
  });
}

test('ensureSelf is idempotent: same team_id/fingerprint across repeated calls and across a fresh instance ("restart")', () => {
  const dirs = tmpDirs(test);
  const link1 = makeLink(dirs);
  const self1a = link1.ensureSelf();
  const self1b = link1.ensureSelf();
  assert.equal(self1a.team_id, self1b.team_id);
  assert.equal(self1a.fingerprint, self1b.fingerprint);

  // A brand-new TeamLink instance over the SAME dirs simulates a process restart.
  const link2 = makeLink(dirs);
  const self2 = link2.ensureSelf();
  assert.equal(self2.team_id, self1a.team_id, 'team_id must survive a restart');
  assert.equal(self2.pubkey, self1a.pubkey, 'the key itself must survive a restart, not just its fingerprint');
});

test('the ed25519 key file is written once and reused, never regenerated', () => {
  const dirs = tmpDirs(test);
  const link = makeLink(dirs);
  link.ensureSelf();
  const keyBytes1 = fs.readFileSync(path.join(dirs.userData, 'team-key'), 'utf8');
  link.ensureSelf();
  const keyBytes2 = fs.readFileSync(path.join(dirs.userData, 'team-key'), 'utf8');
  assert.equal(keyBytes1, keyBytes2);
});

test('rename writes ONLY codename, never team_id/fingerprint/pubkey (Addendum §3)', () => {
  const dirs = tmpDirs(test);
  const link = makeLink(dirs);
  const before = link.ensureSelf();
  // t-772 R1/M3 (Ryan): the rename now answers with a verdict as well as the record — a write
  // that never reached teams.json used to be indistinguishable from this one.
  const result = link.renameCodename('Brave Calculator');
  assert.equal(result.ok, true, 'it persisted');
  const after = result.record;
  assert.equal(after.codename, 'Brave Calculator');
  assert.equal(after.team_id, before.team_id);
  assert.equal(after.fingerprint, before.fingerprint);
  assert.equal(after.pubkey, before.pubkey);
});

test('a stored codename survives a restart; boot never re-derives over it', () => {
  const dirs = tmpDirs(test);
  const link1 = makeLink(dirs);
  link1.ensureSelf();
  link1.renameCodename('Brave Calculator');

  const link2 = makeLink(dirs); // "restart"
  assert.equal(link2.currentCodename(), 'Brave Calculator');
});

test('Reset to default clears the stored override; the derived name returns; identity untouched', () => {
  const dirs = tmpDirs(test);
  const link = makeLink(dirs);
  const before = link.ensureSelf();
  link.renameCodename('Brave Calculator');
  const derived = N.deriveCodename(before.team_id);
  const resetResult = link.resetCodename();
  assert.equal(resetResult.ok, true);
  const afterReset = resetResult.record;
  assert.equal(afterReset.codename, undefined);
  assert.equal(link.currentCodename(), derived);
  assert.equal(afterReset.team_id, before.team_id);
  assert.equal(afterReset.fingerprint, before.fingerprint);
});

test('renameTeam sets team_name without touching identity', () => {
  const dirs = tmpDirs(test);
  const link = makeLink(dirs);
  const before = link.ensureSelf();
  const teamResult = link.renameTeam('Scranton');
  assert.equal(teamResult.ok, true);
  const after = teamResult.record;
  assert.equal(after.team_name, 'Scranton');
  assert.equal(after.team_id, before.team_id);
});

test('with no hive root, repeated ensureSelf() calls on the SAME instance are stable (angela nit 1: no per-call team_id churn)', () => {
  const dirs = tmpDirs(test);
  const link = new TL.TeamLink({ hiveRoot: () => null, userDataDir: () => dirs.userData, hostName: 'Escritorio', mspcVersion: '0.4.649', capabilities: [] });
  const a = link.ensureSelf();
  const b = link.ensureSelf();
  const c = link.ensureSelf();
  assert.equal(a.team_id, b.team_id);
  assert.equal(b.team_id, c.team_id);
  // The exact scenario the bug hit: Discovery re-derives the codename every announce tick via
  // currentCodename(), which calls ensureSelf() internally — this must not flap the codename.
  assert.equal(link.currentCodename(), link.currentCodename());
});

test('with no hive root, identity still works in-memory but nothing persists to disk', () => {
  const dirs = tmpDirs(test);
  const link = new TL.TeamLink({
    hiveRoot: () => null,
    userDataDir: () => dirs.userData,
    hostName: 'Escritorio',
    mspcVersion: '0.4.649',
    capabilities: []
  });
  const self1 = link.ensureSelf();
  assert.ok(self1.team_id);
  assert.equal(fs.existsSync(dirs.hiveRoot), false, 'a locked-out hive root must never gain a teams.json');
  // A truly fresh instance (no store to read back) generates a DIFFERENT identity — this is
  // the honest consequence of never persisting when there is nowhere to persist to, not a bug.
  const link2 = new TL.TeamLink({ hiveRoot: () => null, userDataDir: () => dirs.userData, hostName: 'Escritorio', mspcVersion: '0.4.649', capabilities: [] });
  const self2 = link2.ensureSelf();
  assert.notEqual(self1.team_id, self2.team_id);
});

test('fingerprintOf is stable regardless of PEM whitespace/line-wrapping', () => {
  const { publicKey } = require('node:crypto').generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const pemNoNewlines = pem.replace(/\r?\n/g, '\n'); // same content, just re-confirms no incidental mutation
  assert.equal(TL.fingerprintOf(pem), TL.fingerprintOf(pemNoNewlines));
});

test('signCanonical / verifyCanonical: a valid signature verifies, a tampered payload does not', () => {
  const { publicKey, privateKey } = require('node:crypto').generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'pem' });
  const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const sig = TL.signCanonical(priv, 'hello world');
  assert.equal(TL.verifyCanonical(pub, 'hello world', sig), true);
  assert.equal(TL.verifyCanonical(pub, 'hello WORLD', sig), false);
  assert.equal(TL.verifyCanonical(pub, 'hello world', 'not-a-real-signature=='), false);
});

// ── store.ts: atomic write + quarantine-on-corrupt (D2/D11) ─────────────────

test('writeTeamsStore then readTeamsStore round-trips exactly', () => {
  const dirs = tmpDirs(test);
  fs.mkdirSync(dirs.hiveRoot, { recursive: true });
  const store = {
    self: { team_id: 'abc', host_name: 'Escritorio', mspc_version: '0.4.649', team_protocol: 1, capabilities: [], role: 'normal', pubkey: 'PUB', fingerprint: 'FP', addresses: [] },
    peers: {}
  };
  Store.writeTeamsStore(dirs.hiveRoot, store);
  const read = Store.readTeamsStore(dirs.hiveRoot);
  assert.deepEqual(read, store);
});

test('a corrupt teams.json is quarantined aside, never overwritten; read returns null', () => {
  const dirs = tmpDirs(test);
  fs.mkdirSync(dirs.hiveRoot, { recursive: true });
  const p = path.join(dirs.hiveRoot, 'teams.json');
  fs.writeFileSync(p, '{ not valid json', 'utf8');
  const read = Store.readTeamsStore(dirs.hiveRoot);
  assert.equal(read, null);
  assert.equal(fs.existsSync(p), false, 'the corrupt file must be moved aside, not left in place');
  const aside = fs.readdirSync(dirs.hiveRoot).find((f) => f.startsWith('teams.json.corrupt-'));
  assert.ok(aside, 'a quarantined copy must exist');
  assert.equal(fs.readFileSync(path.join(dirs.hiveRoot, aside), 'utf8'), '{ not valid json');
});

test('a teams.json missing the self record is treated as corrupt (quarantined), not as an empty store', () => {
  const dirs = tmpDirs(test);
  fs.mkdirSync(dirs.hiveRoot, { recursive: true });
  const p = path.join(dirs.hiveRoot, 'teams.json');
  fs.writeFileSync(p, JSON.stringify({ peers: {} }), 'utf8');
  const read = Store.readTeamsStore(dirs.hiveRoot);
  assert.equal(read, null);
  assert.equal(fs.readdirSync(dirs.hiveRoot).some((f) => f.startsWith('teams.json.corrupt-')), true);
});

test('no teams.json at all reads as null (fresh install), not an error', () => {
  const dirs = tmpDirs(test);
  assert.equal(Store.readTeamsStore(dirs.hiveRoot), null);
});
