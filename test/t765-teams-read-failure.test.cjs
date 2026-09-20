// t-765: a FAILED read of teams.json must never erase peers or regenerate the team_id.
//
// Ryan reproduced the incident: one EIO inside readTeamsStore, during a fresh instance's
// ensureSelf(), over a perfectly valid store — and the peers were gone, the team_id was new,
// and there was no aside and no log line to explain any of it. The root cause is a single
// `null` that meant BOTH "there is no store yet" and "I could not read the store that is
// there"; the first legitimately invites minting a new identity, the second must never.
//
// These tests inject the fault at the syscall, scoped to teams.json by path, so nothing else
// the code under test reads (the keypair in userData) is affected. The EISDIR case needs no
// injection at all — an `exists but unreadable` that the kernel produces on its own.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const TL = loadTs('src/main/teamlink/teamlink.ts');
const STORE = loadTs('src/main/teamlink/store.ts');

function tmpDirs(t) {
  const hiveHome = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t765-hive-'));
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t765-userdata-'));
  t.after(() => { fs.rmSync(hiveHome, { recursive: true, force: true }); fs.rmSync(userData, { recursive: true, force: true }); });
  return { hiveRoot: path.join(hiveHome, 'hive'), userData };
}

function makeLink(dirs) {
  return new TL.TeamLink({
    hiveRoot: () => dirs.hiveRoot,
    userDataDir: () => dirs.userData,
    hostName: 'Escritorio',
    mspcVersion: '0.4.653',
    capabilities: []
  });
}

const peerRecord = (id, name) => ({
  team_id: id, team_name: name, codename: 'Steady Copier', host_name: 'Inspiron',
  mspc_version: '0.4.653', team_protocol: 1, capabilities: [], role: 'normal',
  pubkey: `PUB-${id}`, fingerprint: `fp-${id}`, addresses: [], pairedAt: 1, last_seen: 2
});

/** A real, paired store on disk: our identity plus two peers, written by the app itself. */
function seedPairedStore(dirs) {
  const link = makeLink(dirs);
  const self = link.ensureSelf();
  link.pinPeer(peerRecord('team-a', 'Stamford'));
  link.pinPeer(peerRecord('team-b', 'Utica'));
  const p = path.join(dirs.hiveRoot, 'teams.json');
  return { self, p, bytes: fs.readFileSync(p, 'utf8') };
}

/** Fail exactly the reads of teams.json, with the errno the incident reported. Everything else
 *  (the keypair under userData) reads normally, so the fault under test is the only variable. */
function failTeamsRead(t, code) {
  const real = fs.readFileSync;   // handed back, so a test can still look at the DISK while shimmed
  fs.readFileSync = function (file, ...rest) {
    if (typeof file === 'string' && file.endsWith('teams.json')) {
      const e = new Error(`${code}: injected by t-765`);
      e.code = code;
      throw e;
    }
    return real.call(this, file, ...rest);
  };
  t.after(() => { fs.readFileSync = real; });
  return real;
}

const asides = (root) => fs.existsSync(root)
  ? fs.readdirSync(root).filter((f) => f.startsWith('teams.json.corrupt-')) : [];

// ---------------------------------------------------------------------------------------------
// The incident itself
// ---------------------------------------------------------------------------------------------

test('t-765: one EIO during a fresh ensureSelf leaves the peers AND the team_id exactly as they were', (t) => {
  const dirs = tmpDirs(t);
  const { self, p } = seedPairedStore(dirs);
  const readReal = failTeamsRead(t, 'EIO');

  const restarted = makeLink(dirs);   // a fresh instance: nothing cached, the disk is the truth
  restarted.ensureSelf();

  const onDisk = JSON.parse(readReal(p, 'utf8'));   // the DISK, read past the shim
  assert.equal(onDisk.self.team_id, self.team_id, 'the identity on disk was not regenerated');
  assert.deepEqual(Object.keys(onDisk.peers).sort(), ['team-a', 'team-b'], 'and every peer is still pinned');
  assert.equal(asides(dirs.hiveRoot).length, 0, 'an unreadable store is not a corrupt one: nothing quarantined');
});

test('t-765: the store is not written AT ALL during the fault — same bytes, same mtime', (t) => {
  const dirs = tmpDirs(t);
  const { p, bytes } = seedPairedStore(dirs);
  const before = fs.statSync(p);
  const readReal = failTeamsRead(t, 'EIO');

  makeLink(dirs).ensureSelf();

  // "still has peers" would also pass if the file had been rewritten with the same content. The
  // property is stronger and simpler: nobody touched it.
  assert.equal(readReal(p, 'utf8'), bytes, 'byte for byte');
  assert.equal(fs.statSync(p).mtimeMs, before.mtimeMs, 'and not even rewritten with identical content');
});

test('t-765: the provisional identity is never cached — the real one wins the moment the fault clears', (t) => {
  const dirs = tmpDirs(t);
  const { self } = seedPairedStore(dirs);
  const restarted = makeLink(dirs);

  const real = fs.readFileSync;
  let failing = true;
  fs.readFileSync = function (file, ...rest) {
    if (failing && typeof file === 'string' && file.endsWith('teams.json')) {
      const e = new Error('EIO: injected by t-765'); e.code = 'EIO'; throw e;
    }
    return real.call(this, file, ...rest);
  };
  t.after(() => { fs.readFileSync = real; });

  const degraded = restarted.ensureSelf();
  assert.notEqual(degraded.team_id, self.team_id, 'it is provisional, and says so by not being the stored one');
  assert.equal(degraded.fingerprint, self.fingerprint, 'the KEY is real: it lives in userData, not the hive');

  failing = false;                       // the disk comes back
  const recovered = restarted.ensureSelf();   // the SAME instance, not a restart
  assert.equal(recovered.team_id, self.team_id, 'the stored identity is adopted, not the provisional one');
});

// ---------------------------------------------------------------------------------------------
// The other two writers that could wipe on the same null
// ---------------------------------------------------------------------------------------------

test('t-765: pinPeer refuses during the fault instead of writing a store with only the new peer', (t) => {
  const dirs = tmpDirs(t);
  const { p, bytes } = seedPairedStore(dirs);
  const link = makeLink(dirs);
  failTeamsRead(t, 'EIO');

  link.pinPeer(peerRecord('team-c', 'Scranton'));

  const onDisk = JSON.parse(bytes);
  assert.deepEqual(Object.keys(onDisk.peers).sort(), ['team-a', 'team-b'], 'the fixture is what we compare against');
  assert.equal(fs.statSync(p).size, Buffer.byteLength(bytes), 'the store was not rewritten');
});

test('t-765: renaming the codename refuses during the fault — a name is not worth the peer list', (t) => {
  const dirs = tmpDirs(t);
  const { p, bytes } = seedPairedStore(dirs);
  const link = makeLink(dirs);
  failTeamsRead(t, 'EIO');

  link.renameCodename('Brand New Name');

  assert.equal(fs.statSync(p).size, Buffer.byteLength(bytes), 'the store was not rewritten');
});

// ---------------------------------------------------------------------------------------------
// R1 (Ryan): two reads of a file that changed underneath
// ---------------------------------------------------------------------------------------------

/** Fail only the FIRST read of teams.json, then let every later one through. This is the shape
 *  Ryan found: neither call breaks its own rule, and the damage happens BETWEEN them. */
function failFirstTeamsRead(t) {
  const real = fs.readFileSync;
  let failed = false;
  fs.readFileSync = function (file, ...rest) {
    if (!failed && typeof file === 'string' && file.endsWith('teams.json')) {
      failed = true;
      const e = new Error('EIO: injected by t-765'); e.code = 'EIO'; throw e;
    }
    return real.call(this, file, ...rest);
  };
  t.after(() => { fs.readFileSync = real; });
  return real;
}

test('t-765 R1/HIGH: a rename with the fault on the FIRST read only never persists the provisional id', (t) => {
  const dirs = tmpDirs(t);
  const { self, p } = seedPairedStore(dirs);
  const link = makeLink(dirs);            // fresh instance: ensureSelf() will read, and that read fails
  const readReal = failFirstTeamsRead(t);

  link.renameCodename('Brand New Name');  // ensureSelf -> provisional; patchSelf's own read -> ok

  const onDisk = JSON.parse(readReal(p, 'utf8'));
  assert.equal(onDisk.self.team_id, self.team_id, 'the stored identity is still the stored identity');
  assert.deepEqual(Object.keys(onDisk.peers).sort(), ['team-a', 'team-b'], 'and the peers are untouched');
});

test('t-765 R1/HIGH: and the refusal is not permanent — the next rename applies to the STORED record', (t) => {
  // The fix must not be "refuse for ever" either. Once the fault is gone the rename lands, and it
  // lands on the identity that was on disk all along — not on the provisional one minted during it.
  const dirs = tmpDirs(t);
  const { self, p } = seedPairedStore(dirs);
  const link = makeLink(dirs);
  const readReal = failFirstTeamsRead(t);

  link.renameCodename('Refused While Faulted');
  assert.notEqual(JSON.parse(readReal(p, 'utf8')).self.codename, 'Refused While Faulted', 'refused during the fault');

  link.renameCodename('Applied After');
  const onDisk = JSON.parse(readReal(p, 'utf8'));
  assert.equal(onDisk.self.codename, 'Applied After', 'the rename works again once the store is readable');
  assert.equal(onDisk.self.team_id, self.team_id, 'applied to the STORED identity');
  assert.equal(onDisk.self.fingerprint, self.fingerprint);
  assert.deepEqual(Object.keys(onDisk.peers).sort(), ['team-a', 'team-b'], 'and the peers came through it');
});

test('t-765 R1/HIGH: a rename applies to the record ON DISK NOW, not to one this instance cached earlier', (t) => {
  // The general form of Ryan's finding, and the one that survives without any injected fault: the
  // patch must be built from the read that is about to be written back, not from whatever this
  // instance happened to cache. Here the store changes under us between the two — a restart of the
  // app, a restored backup, another writer — and patching the cached record silently reverts it.
  const dirs = tmpDirs(t);
  const { p } = seedPairedStore(dirs);
  const link = makeLink(dirs);
  link.ensureSelf();                       // caches the identity as it is right now

  const onDisk = JSON.parse(fs.readFileSync(p, 'utf8'));
  const replaced = { ...onDisk, self: { ...onDisk.self, team_id: 'identity-written-by-someone-else' } };
  fs.writeFileSync(p, JSON.stringify(replaced, null, 2) + '\n', 'utf8');

  link.renameCodename('Applied To The New One');

  const after = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.equal(after.self.team_id, 'identity-written-by-someone-else', 'the rename did not revert the identity');
  assert.equal(after.self.codename, 'Applied To The New One', 'and it did apply');
  assert.deepEqual(Object.keys(after.peers).sort(), ['team-a', 'team-b']);
});

test('t-765 R1/HIGH: the provisional identity cannot reach disk by ANY route', (t) => {
  const dirs = tmpDirs(t);
  const { self, p } = seedPairedStore(dirs);
  const link = makeLink(dirs);
  const readReal = failFirstTeamsRead(t);

  const provisional = link.ensureSelf();          // the fault is consumed here
  assert.notEqual(provisional.team_id, self.team_id, 'we really are holding the provisional record');
  // Every write path, now that reads succeed again. None of them may carry the provisional self.
  link.renameCodename('One');
  link.renameTeam('Two');
  link.pinPeer(peerRecord('team-c', 'Scranton'));

  const onDisk = JSON.parse(readReal(p, 'utf8'));
  assert.notEqual(onDisk.self.team_id, provisional.team_id, 'the provisional id never landed');
  assert.equal(onDisk.self.team_id, self.team_id, 'and the stored one is intact');
});

test('t-765 R1/MED: pinPeer REPORTS a refusal instead of returning void', (t) => {
  const dirs = tmpDirs(t);
  seedPairedStore(dirs);
  const link = makeLink(dirs);
  link.ensureSelf();                      // cache the real self, so only the pin read faults
  failTeamsRead(t, 'EIO');
  assert.equal(link.pinPeer(peerRecord('team-c', 'Scranton')), false, 'a refusal is visible to the caller');
});

test('t-765 R1/MED: a pin that succeeds still reports true (the fix is not "always false")', (t) => {
  const dirs = tmpDirs(t);
  seedPairedStore(dirs);
  const link = makeLink(dirs);
  assert.equal(link.pinPeer(peerRecord('team-c', 'Scranton')), true);
});

test('t-765 R1/MED: a refused persist leaves the pairing RESUMABLE — pending is not consumed', (t) => {
  // finalizeTrust used to delete the pending row and hand back a record the caller then failed to
  // store: paired according to the log, absent from disk, and no way back without re-pairing.
  const PAIRING = loadTs('src/main/teamlink/pairing.ts');
  const state = new PAIRING.PairingState();
  const confirm = {
    kind: 'confirm', team_id: 'team-a', team_name: 'Scranton', host_name: 'Inspiron',
    mspc_version: '0.4.653', team_protocol: 1, capabilities: [], role: 'normal',
    pubkey: 'PUB-A', fingerprint: 'fp-a', port: 53318, sig: 'sig-confirm-a'
  };
  state.recordHandshake({ team_id: 'team-a', pubkey: 'PUB-A', fingerprint: 'fp-a', sig: 'sig-a' }, '192.168.1.10', 53318);
  state.confirmLocally('team-a');
  state.recordPeerConfirm(confirm);
  assert.equal(state.readyToTrust('team-a'), true, 'fixture: both halves are in');

  const refused = state.finalizeTrust('team-a', 'discovery', () => false);
  assert.equal(refused, null, 'a refused persist is not a completed pairing');
  assert.equal(state.readyToTrust('team-a'), true, 'and the pending row is still there to retry from');

  const ok = state.finalizeTrust('team-a', 'discovery', () => true);
  assert.equal(ok.team_id, 'team-a', 'the retry completes it');
  assert.equal(state.readyToTrust('team-a'), false, 'and only THEN is the pending row consumed');
});

/** Fail the reads of teams.json by POSITION, with a different errno each: the Nth read throws
 *  codes[N]. One operation can read the store more than once, and the states those reads land in
 *  are independent — that is the whole point of this fixture. */
function failTeamsReadsInOrder(t, codes) {
  const real = fs.readFileSync;
  let n = 0;
  fs.readFileSync = function (file, ...rest) {
    if (typeof file === 'string' && file.endsWith('teams.json')) {
      const code = codes[n++];
      if (code) { const e = new Error(`${code}: injected by t-765`); e.code = code; throw e; }
    }
    return real.call(this, file, ...rest);
  };
  t.after(() => { fs.readFileSync = real; });
  return real;
}

test('t-765 R2 (Ryan): ENOENT then EIO reaches the persist guard — pinPeer would wipe the store without it', (t) => {
  // I claimed in R1 that the persist() guard was unreachable once patchSelf was fixed. That was
  // WRONG, and Ryan found the sequence: pinPeer's own read lands on ENOENT, which this code
  // deliberately classifies as `absent` (a file that vanished between the stat and the read), so
  // pinPeer takes the "nothing there, build a fresh store" branch — and ensureSelf's read, one
  // syscall later, lands on EIO and hands back the PROVISIONAL identity. Nothing in either call is
  // wrong on its own. Without the guard the result is written: a store holding a brand-new team_id
  // and only the peer being pinned, i.e. the exact incident this card exists for, arrived at from
  // the other direction.
  const dirs = tmpDirs(t);
  const { self, p, bytes } = seedPairedStore(dirs);
  const link = makeLink(dirs);                       // fresh: nothing cached, both reads go to disk
  const readReal = failTeamsReadsInOrder(t, ['ENOENT', 'EIO']);

  const pinned = link.pinPeer(peerRecord('team-c', 'Scranton'));

  assert.equal(pinned, false, 'the caller is told the peer was NOT stored');
  const onDisk = JSON.parse(readReal(p, 'utf8'));
  assert.equal(onDisk.self.team_id, self.team_id, 'the provisional identity did not land');
  assert.deepEqual(Object.keys(onDisk.peers).sort(), ['team-a', 'team-b'], 'and no peer was lost');
  assert.equal(readReal(p, 'utf8'), bytes, 'byte for byte: the store was not written at all');
});

// ---------------------------------------------------------------------------------------------
// The four states, kept apart — including the ones that MUST still mint
// ---------------------------------------------------------------------------------------------

test('t-765: `absent` still mints and writes — the fix must not freeze a fresh install', (t) => {
  const dirs = tmpDirs(t);
  const link = makeLink(dirs);
  const self = link.ensureSelf();
  const onDisk = JSON.parse(fs.readFileSync(path.join(dirs.hiveRoot, 'teams.json'), 'utf8'));
  assert.equal(onDisk.self.team_id, self.team_id, 'a first run persists its identity');
});

test('t-765: a read that hits ENOENT is ABSENT, not unreadable (the file vanished under us)', (t) => {
  const dirs = tmpDirs(t);
  seedPairedStore(dirs);
  const real = fs.readFileSync;
  fs.readFileSync = function (file, ...rest) {
    if (typeof file === 'string' && file.endsWith('teams.json')) {
      const e = new Error('ENOENT: injected'); e.code = 'ENOENT'; throw e;
    }
    return real.call(this, file, ...rest);
  };
  t.after(() => { fs.readFileSync = real; });
  const res = STORE.readTeamsStoreResult(dirs.hiveRoot);
  assert.equal(res.state, 'absent', 'an ENOENT between the stat and the read is a file that is not there');
});

test('t-765: a directory where teams.json should be is `unreadable` — no injection, the kernel says EISDIR', (t) => {
  const dirs = tmpDirs(t);
  fs.mkdirSync(path.join(dirs.hiveRoot, 'teams.json'), { recursive: true });
  const res = STORE.readTeamsStoreResult(dirs.hiveRoot);
  assert.equal(res.state, 'unreadable');
  assert.equal(res.error.code, 'EISDIR');
  assert.equal(asides(dirs.hiveRoot).length, 0, 'and nothing was quarantined');
});

test('t-765: `corrupt` is unchanged — the bytes go aside and minting from there is still right', (t) => {
  const dirs = tmpDirs(t);
  seedPairedStore(dirs);
  const p = path.join(dirs.hiveRoot, 'teams.json');
  fs.writeFileSync(p, '{"self":{"team_id":"t-1","pubkey"', 'utf8');

  const res = STORE.readTeamsStoreResult(dirs.hiveRoot);
  assert.equal(res.state, 'corrupt');
  assert.equal(asides(dirs.hiveRoot).length, 1, 'the pinned pubkey material is kept');
  assert.equal(fs.readFileSync(asides(dirs.hiveRoot).map((f) => path.join(dirs.hiveRoot, f))[0], 'utf8'),
    '{"self":{"team_id":"t-1","pubkey"', 'byte for byte');
  assert.equal(fs.existsSync(p), false, 'and the path is free, which is what makes minting legitimate');

  const self = makeLink(dirs).ensureSelf();
  assert.equal(JSON.parse(fs.readFileSync(p, 'utf8')).self.team_id, self.team_id);
});

test('t-765: the collapsed read is still safe for the callers that only ANSWER questions', (t) => {
  const dirs = tmpDirs(t);
  seedPairedStore(dirs);
  const link = makeLink(dirs);
  failTeamsRead(t, 'EIO');
  assert.deepEqual(link.listPeers(), {}, 'a reader shows nothing rather than a stale guess');
  assert.equal(link.peerSharing('team-a').shareCapabilities, false);
  assert.equal(asides(dirs.hiveRoot).length, 0, 'and answering a question never quarantines anything');
});

// ---------------------------------------------------------------------------------------------
// Negative control: without the distinction, the same EIO wipes the store
// ---------------------------------------------------------------------------------------------

test('t-765 negative control: the pre-fix shape (every failure collapses to null) DOES wipe the peers', (t) => {
  // Verbatim shape of the old readTeamsStore + old ensureSelf tail. If this passed under the new
  // code the tests above would be proving nothing, because the fault would not be reaching.
  const dirs = tmpDirs(t);
  const { self } = seedPairedStore(dirs);
  const p = path.join(dirs.hiveRoot, 'teams.json');

  const oldRead = () => {                       // the single null, as it was
    if (!fs.existsSync(p)) return null;
    try { fs.readFileSync(p, 'utf8'); } catch { return null; }   // <- EIO and absence, same answer
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  };
  failTeamsRead(t, 'EIO');
  const existing = oldRead();   // the fault reaches the old code exactly as it reaches the new one
  assert.equal(existing, null, 'the old read cannot tell the two apart');
  const minted = { self: { ...self, team_id: 'a-brand-new-id' }, peers: existing?.peers ?? {} };
  fs.writeFileSync(p, JSON.stringify(minted, null, 2) + '\n', 'utf8');

  assert.deepEqual(Object.keys(minted.peers), [], 'every peer gone, from ONE failed read — the incident');
  assert.notEqual(minted.self.team_id, self.team_id, 'and a new identity on top of it');
});
