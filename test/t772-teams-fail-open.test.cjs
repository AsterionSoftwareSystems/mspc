'use strict';

/**
 * t-772 (absorbing t-766) — the fail-opens INSIDE Teams: three places where the app told the
 * operator that something had happened and teams.json said otherwise.
 *
 *   F1  `teams:setPeerControls` made TWO writes (sharing, then consent) and returned ONE verdict.
 *       A refusal on the second left a peer half-changed — disclosing its capabilities but not
 *       consenting to coordination, or the reverse — under the message "trusted peer not found".
 *   F2  every peer write dropped `persist()`'s result: `this.persist(root, store); return true;`.
 *       A write the identity guard refused, or one the disk refused, answered success.
 *   F3  `unpinPeer` returned void and `teams:unpair` returned `{ ok: true }` unconditionally
 *       (t-766, from Oscar's t-765 gate): with teams.json unreadable the peer stayed pinned and
 *       the operator was told it had been revoked. Revocation is the one direction where a silent
 *       failure is worst, and it was the one that had no verdict at all.
 *   F4  turning Teams OFF was a bare sequence of closes. One throw skipped every later step, so
 *       the announce beat or the pairing port could outlive the switch the operator just cleared.
 *   F5  the renderer `void`-ed all of it: `{ ok: false }` was dropped and a thrown handler became
 *       an unhandled rejection with nothing on screen.
 *
 * Each test below is REMOVAL-RED over the real committed files — put the guard back the way it
 * was and the assertion fails. The faults are injected at the syscall and scoped to teams.json by
 * path (t-765's idiom), and where a write is the subject the fault is chosen by what the write
 * CONTAINS, so "one atomic write" and "two writes" are told apart by what ends up on disk rather
 * than by counting anything.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.resolve(__dirname, '..');
const TL = loadTs('src/main/teamlink/teamlink.ts');
const STORE = loadTs('src/main/teamlink/store.ts');
const CONTROLS = loadTs('src/main/teamlink/controls.ts');
const LAYER = loadTs('src/main/teamlink/layer.ts');
const APPLY = loadTs('src/renderer/src/teams/applyChange.ts');

function dirs(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t772-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return { hiveRoot: path.join(home, 'hive'), userData: path.join(home, 'user') };
}

const link = (d) => new TL.TeamLink({
  hiveRoot: () => d.hiveRoot,
  userDataDir: () => d.userData,
  hostName: 'Escritorio',
  mspcVersion: '0.4.653',
  capabilities: []
});

const peerRecord = (id) => ({
  team_id: id, team_name: `Team ${id}`, host_name: 'Inspiron', mspc_version: '0.4.653',
  team_protocol: 1, capabilities: [], role: 'normal', pubkey: `PUB-${id}`,
  fingerprint: `fp-${id}`, addresses: [], pairedAt: 1, last_seen: 2
});

/** A real store on disk, written by the app itself, with one peer and every permission OFF. */
function seeded(t, ids = ['team-a']) {
  const d = dirs(t);
  const l = link(d);
  l.ensureSelf();
  for (const id of ids) assert.equal(l.pinPeer(peerRecord(id)), true);
  return { d, link: l, file: path.join(d.hiveRoot, 'teams.json'), read: () => STORE.readTeamsStore(d.hiveRoot) };
}

const isTeams = (p) => typeof p === 'string' && path.basename(String(p)).startsWith('teams.json');

/** Refuse the teams.json writes whose CONTENT matches `predicate`, at the syscall. Everything
 *  else on the machine writes normally, so the injected fault is the only variable. */
function refuseWrites(t, predicate) {
  const realWrite = fs.writeFileSync;
  fs.writeFileSync = (file, data, ...rest) => {
    if (isTeams(file) && predicate(String(data))) {
      const e = new Error('EIO: i/o error, write'); e.code = 'EIO';
      throw e;
    }
    return realWrite(file, data, ...rest);
  };
  t.after(() => { fs.writeFileSync = realWrite; });
}

/** Refuse the READS of teams.json, the way an EIO/EACCES does — the file is there and its bytes
 *  are out of reach. Returns a `heal()` so a test can look at the disk afterwards. */
function refuseReads(t) {
  const realRead = fs.readFileSync;
  let failing = true;
  fs.readFileSync = (file, ...rest) => {
    if (failing && isTeams(file) && !String(file).includes('.tmp-')) {
      const e = new Error('EIO: i/o error, read'); e.code = 'EIO';
      throw e;
    }
    return realRead(file, ...rest);
  };
  t.after(() => { fs.readFileSync = realRead; });
  return () => { failing = false; };
}

// ─── F1: the consent write is all-or-nothing ────────────────────────────────

test('t-772 F1: a consent write refused halfway leaves NO switch changed — not the sharing half alone', (t) => {
  const { link: l, read } = seeded(t);
  // The fault lands on any write that carries the consent grant. The two-write version got its
  // sharing write in FIRST, under this same fault, and that write did not carry consent — so it
  // landed, and the peer was left disclosing capabilities it had never been allowed to while the
  // call reported a failure. One write carries all three, so the same fault changes nothing.
  refuseWrites(t, (data) => data.includes('"orchestrationConsent": true'));

  const result = l.setPeerControls('team-a', { shareCapabilities: true, shareResources: true, orchestrationConsent: true, codeTransferConsent: true });

  assert.deepEqual(result, { ok: false, reason: 'write-refused' }, 'the verdict is the write\'s');
  const peer = read().peers['team-a'];
  assert.equal(peer.orchestrationConsent, undefined, 'consent was refused');
  assert.equal(peer.shareCapabilities, undefined, 'and the sharing half did NOT land on its own');
  assert.equal(peer.shareResources, undefined);
});

test('t-772 F1 CONTROL: with nothing refused, one call applies all three switches together', (t) => {
  const { link: l, read } = seeded(t);
  assert.deepEqual(l.setPeerControls('team-a', { shareCapabilities: true, shareResources: false, orchestrationConsent: true, codeTransferConsent: true }), { ok: true });
  const peer = read().peers['team-a'];
  assert.equal(peer.orchestrationConsent, true);
  assert.equal(peer.shareCapabilities, true);
  assert.equal(peer.shareResources, false);
});

// ─── F2: the verdict is the write's, and a refused write is not a throw ─────

test('t-772 F2: a refused write is reported, not swallowed and not thrown', (t) => {
  const { link: l, read } = seeded(t);
  refuseWrites(t, () => true); // every teams.json write fails, the way a full or read-only disk does

  let controls;
  assert.doesNotThrow(() => { controls = l.setPeerControls('team-a', { shareCapabilities: true, shareResources: true, orchestrationConsent: true, codeTransferConsent: true }); },
    'the throw used to travel up into the IPC handler and out as a rejected promise nobody caught');
  assert.deepEqual(controls, { ok: false, reason: 'write-refused' });
  assert.equal(l.setPeerSharing('team-a', { shareCapabilities: true, shareResources: true }), false, 'the boolean setters answer for the write too');
  assert.equal(l.setPeerOrchestrationConsent('team-a', true), false);
  assert.deepEqual(l.unpinPeer('team-a'), { ok: false, reason: 'write-refused' });

  const peer = read().peers['team-a'];
  assert.ok(peer, 'nothing was applied: the peer is still pinned');
  assert.equal(peer.shareCapabilities, undefined);
  assert.equal(peer.orchestrationConsent, undefined);
});

test('t-772 F2: a refused write leaves no half-written temp beside the trust file', (t) => {
  const { d, link: l, file } = seeded(t);
  const before = fs.readFileSync(file, 'utf8');
  const realRename = fs.renameSync;
  fs.renameSync = (from, to, ...rest) => {
    if (isTeams(to)) { const e = new Error('EPERM: operation not permitted, rename'); e.code = 'EPERM'; throw e; }
    return realRename(from, to, ...rest);
  };
  t.after(() => { fs.renameSync = realRename; });

  assert.deepEqual(l.setPeerControls('team-a', { shareCapabilities: true, shareResources: true, orchestrationConsent: true, codeTransferConsent: true }), { ok: false, reason: 'write-refused' });
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'the rename is what makes the change visible; it never happened');
  assert.deepEqual(fs.readdirSync(d.hiveRoot).filter((n) => n.includes('.tmp-')), [], 'and its temp was cleaned up');
});

// ─── F3 (t-766): revocation reports whether the peer is actually gone ───────

test('t-766: an unpair over an unreadable teams.json is reported as failed, and the peer is STILL pinned', (t) => {
  const { link: l, read } = seeded(t, ['team-a', 'team-b']);
  const heal = refuseReads(t);

  const result = l.unpinPeer('team-a');

  assert.equal(result.ok, false, 'void meant the caller said "revoked" for a peer that was never touched');
  assert.equal(result.reason, 'store-unreadable');
  heal();
  const peers = read().peers;
  assert.ok(peers['team-a'], 'the pubkey is still pinned: the operator must be told, or they stop watching a trusted machine');
  assert.ok(peers['team-b'], 'and the rest of the trust list was never rewritten from nothing');
});

test('t-766: a successful unpair says so, and removes exactly that peer', (t) => {
  const { link: l, read } = seeded(t, ['team-a', 'team-b']);
  assert.deepEqual(l.unpinPeer('team-a'), { ok: true });
  assert.equal(read().peers['team-a'], undefined);
  assert.ok(read().peers['team-b'], 'its neighbour is untouched');
  assert.deepEqual(l.unpinPeer('team-a'), { ok: false, reason: 'peer-not-found' }, 'revoking what is not pinned is not a success');
});

test('t-766: with no hive root there is nowhere to revoke, and that is not a success either', (t) => {
  const d = dirs(t);
  const l = new TL.TeamLink({ hiveRoot: () => null, userDataDir: () => d.userData, hostName: 'h', mspcVersion: '0.4.653', capabilities: [] });
  assert.deepEqual(l.unpinPeer('team-a'), { ok: false, reason: 'no-hive-root' });
});

// ─── F1/F3 at the IPC boundary: the handler's answer is the store's answer ──

test('t-772: the unpair IPC answers with the store\'s verdict, not with a literal ok', (t) => {
  const { link: l } = seeded(t);
  const heal = refuseReads(t);
  const refused = CONTROLS.unpairRequest(l, 'team-a');
  assert.equal(refused.ok, false, 'the handler used to return { ok: true } over a void call');
  assert.match(refused.error, /teams\.json could not be read/);
  heal();
  assert.deepEqual(CONTROLS.unpairRequest(l, 'team-a'), { ok: true });
  assert.deepEqual(CONTROLS.unpairRequest(l, 42), { ok: false, error: 'invalid request' });
  assert.deepEqual(CONTROLS.unpairRequest(null, 'team-a'), { ok: false, error: 'invalid request' });
});

test('t-772: the peer-controls IPC refuses a partial payload without writing, and reports a refused write', (t) => {
  const { link: l, read } = seeded(t);
  // A missing switch is not `false`: reading it as one would revoke a permission nobody touched.
  // t-799 added a FOURTH switch (codeTransferConsent), so each of the four is checked for by its
  // absence — the one most worth refusing by omission is the one that grants code bytes.
  const whole = { team_id: 'team-a', shareCapabilities: true, shareResources: true, orchestrationConsent: true, codeTransferConsent: true };
  for (const missing of ['shareCapabilities', 'shareResources', 'orchestrationConsent', 'codeTransferConsent']) {
    const partial = { ...whole };
    delete partial[missing];
    assert.deepEqual(CONTROLS.peerControlsRequest(l, partial), { ok: false, error: 'invalid request' },
      `a payload without ${missing} is refused, not read as false`);
  }
  assert.equal(read().peers['team-a'].shareCapabilities, undefined, 'and nothing was written on the way to those answers');

  assert.deepEqual(CONTROLS.peerControlsRequest(l, whole), { ok: true });
  assert.equal(read().peers['team-a'].codeTransferConsent, true, 't-799\'s switch rides the SAME single write as the other three');
  assert.deepEqual(CONTROLS.peerControlsRequest(l, { ...whole, team_id: 'ghost' }),
    { ok: false, error: 'trusted peer not found' });

  refuseWrites(t, () => true);
  const refused = CONTROLS.peerControlsRequest(l, { team_id: 'team-a', shareCapabilities: false, shareResources: false, orchestrationConsent: false, codeTransferConsent: false });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /could not be written/);
  assert.equal(read().peers['team-a'].orchestrationConsent, true, 'the grant is still on disk, which is exactly what the message says');
});

// ─── F4: turning Teams OFF cannot stop halfway ──────────────────────────────

test('t-772 F4: one teardown step that throws does not strand the steps after it', () => {
  const ran = [];
  const outcome = LAYER.teardownAll([
    { name: 'in-flight requests', run: () => ran.push('abort') },
    { name: 'discovery', run: () => { ran.push('discovery'); throw new Error('socket already closed'); } },
    { name: 'pairing server', run: () => ran.push('pairing') },
    { name: 'delivery', run: () => ran.push('delivery') }
  ]);
  // The bare sequence stopped at the throw: the pairing port stayed open and the delivery loop
  // stayed running on a machine whose operator had just turned Teams off.
  assert.deepEqual(ran, ['abort', 'discovery', 'pairing', 'delivery']);
  assert.equal(outcome.ok, false);
  assert.deepEqual(outcome.failures, [{ step: 'discovery', message: 'socket already closed' }]);
  assert.match(LAYER.teardownFailureSummary(outcome), /Teams did not stop cleanly: discovery \(socket already closed\)/);
});

test('t-772 F4: a clean teardown reports nothing to show the operator', () => {
  const outcome = LAYER.teardownAll([{ name: 'discovery', run: () => {} }, { name: 'stores', run: () => {} }]);
  assert.deepEqual(outcome, { ok: true, failures: [] });
  assert.equal(LAYER.teardownFailureSummary(outcome), null);
});

test('t-772 F4 WIRING: stopTeamLink drops each reference BEFORE the call that can throw, and goes through teardownAll', () => {
  // Not the guard — the guard is the test above, over the code that does the work. This is the
  // wiring: that index.ts's stop really is built out of it, and that a close which throws cannot
  // leave a live object reachable as the current layer.
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  let stop = null;
  const findStop = (n) => { if (ts.isFunctionDeclaration(n) && n.name?.text === 'stopTeamLink') stop = n; ts.forEachChild(n, findStop); };
  findStop(sf);
  assert.ok(stop, 'stopTeamLink is still a function declaration in index.ts');
  const body = stop.body.getText(sf);
  assert.match(body, /teamTeardown\.run\(\[/, 'the teardown runs through the guarded, retrying runner');
  // t-772 R1/H1 (Ryan): detach first, then close the detached handle. The assertion is about the
  // ORDER of those two, because the handle is what makes a later stop a real retry.
  for (const [ref, local] of [['teamDiscovery', 'discovery?.stop()'], ['teamPairingServer', 'pairingServer?.close()'], ['teamLinkAbort', 'abort?.abort()']]) {
    assert.ok(body.indexOf(`${ref} = null;`) >= 0 && body.indexOf(`${ref} = null;`) < body.indexOf(local),
      `${ref} is detached before the call that can throw`);
  }
});

// ─── F5: the renderer says what came back ───────────────────────────────────

test('t-772 F5: a refused reply and a thrown handler both reach the operator', async () => {
  assert.deepEqual(await APPLY.applyTeamsAction(async () => ({ ok: true }), 'fallback'), { ok: true });
  assert.deepEqual(await APPLY.applyTeamsAction(async () => ({ ok: false, error: 'teams.json could not be read: nothing was changed' }), 'fallback'),
    { ok: false, error: 'teams.json could not be read: nothing was changed' });
  // `void window.cth.…(…)` turned this into an unhandled rejection with nothing on screen.
  assert.deepEqual(await APPLY.applyTeamsAction(async () => { throw new Error('handler exploded'); }, 'fallback'),
    { ok: false, error: 'handler exploded' });
  assert.deepEqual(await APPLY.applyTeamsAction(async () => { throw new Error(''); }, 'fallback'), { ok: false, error: 'fallback' });
  assert.deepEqual(await APPLY.applyTeamsAction(async () => ({ ok: false }), 'fallback'), { ok: false, error: 'fallback' },
    'a refusal with no words still has to say something');
});

test('t-772 F5 WIRING: the consent, unpair and toggle switches no longer throw their answer away', () => {
  // Scoped to the three channels this card owns. The pairing rows (teamsIgnoreCandidate,
  // teamsCancelPairing) belong to t-764 and the offload/convergence decisions to their own cards;
  // they have the same `void` shape and are deliberately left for their owners rather than
  // rewritten from here — this assertion would otherwise quietly claim them.
  const OWNED = ['updateConfig', 'teamsUnpair', 'teamsSetPeerControls'];
  for (const file of ['src/renderer/src/components/TeamsSettings.tsx', 'src/renderer/src/components/TeamsSidebarSection.tsx']) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const sf = ts.createSourceFile(path.basename(file), src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
    const discarded = [];
    const visit = (n) => {
      // `void <call on window.cth>` — the shape that dropped both the verdict and the rejection.
      if (ts.isVoidExpression(n) && ts.isCallExpression(n.expression)) {
        const callee = n.expression.expression.getText(sf);
        if (OWNED.some((name) => callee === `window.cth.${name}`)) discarded.push(n.getText(sf).slice(0, 60));
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    assert.deepEqual(discarded, [], `${file}: these must be awaited through applyTeamsAction`);
  }
});
