'use strict';

/**
 * t-916 — the pairing grant WIRED, not just decided.
 *
 * t916e pins the rule; this pins that the rule is actually applied at the two moments that matter.
 * Written BEFORE the mutant matrix this time, because the same gap has been found in my work three
 * times now — the producer in t-890, the wiring in t-898, the handler in t-916 tip 1 — always with
 * the pure function well covered and the code that calls it untouched.
 *
 * Both sites are sliced out of index.ts and run for real: `finalizeAndPinIfReady` (a completed
 * pairing) and `applyPairGrantMigration` (teams that paired under the old rules).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');
const loadTs = require('./load-ts.cjs');

const ROOT = path.resolve(__dirname, '..');
const PEER = 'peer-1';

const SOURCE = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
const SF = ts.createSourceFile('index.ts', SOURCE, ts.ScriptTarget.Latest, true);

function fnSource(name) {
  const node = SF.statements.find((e) => ts.isFunctionDeclaration(e) && e.name?.text === name);
  assert.ok(node, `${name} must still be a top-level function declaration`);
  return node.getText(SF);
}

const ALL_OFF = { enabled: true, discovery: true, peerComm: false, remoteTaskOut: false,
  remoteTaskIn: false, emergencyStop: false };

const peerRecord = (over = {}) => ({ team_id: PEER, team_name: 'Other', codename: 'Graceful Chili',
  host_name: 'winbox', os: 'win', fingerprint: 'FP1', role: 'normal', pubkey: 'PK',
  addresses: [{ host: '10.0.0.2', port: 53318, learned: 'discovery', ts: 1 }],
  orchestrationConsent: false, ...over });

/** A context with config + peers that record what was written to them. */
function world({ teams = { ...ALL_OFF }, peers = { [PEER]: peerRecord() }, trusted = peerRecord(),
  consentResult = () => true } = {}) {
  const writes = [];
  const consents = [];
  const logged = [];
  let cfg = { teams: { ...teams } };
  const context = createIndexContext({
    readConfig: () => cfg,
    writeConfig: (patch) => { writes.push(patch); cfg = { ...cfg, ...patch }; },
    hive: { appendLog: (row) => logged.push(row) },
    teamLink: {
      listPeers: () => peers,
      setPeerOrchestrationConsent: (id, v) => { consents.push({ id, v }); return consentResult(id); },
      pinPeer: () => true
    },
    link: {
      listPeers: () => peers,
      setPeerOrchestrationConsent: (id, v) => { consents.push({ id, v }); return true; },
      pinPeer: () => true
    },
    teamPairing: {
      finalizeTrust: () => trusted,
      readyToTrust: () => true,
      getPending: () => ({ team_id: PEER, learned: 'discovery' }),
      listPending: () => []
    },
    grantOnPair: loadTs('src/main/teamlink/pairGrant.ts').grantOnPair,
    grantOnUpgrade: loadTs('src/main/teamlink/pairGrant.ts').grantOnUpgrade
  });
  return { context, writes, consents, logged, config: () => cfg };
}

function run(name, w) {
  vm.runInContext(ts.transpileModule(fnSource(name), { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS
  }}).outputText, w.context);
  return w.context;
}

test('t916f (1) completing a pairing turns the talking switches ON', () => {
  const w = world();
  run('finalizeAndPinIfReady', w);
  vm.runInContext(`finalizeAndPinIfReady('${PEER}')`, w.context);
  assert.equal(w.config().teams.peerComm, true, 'a paired peer must not be left mute');
  assert.equal(w.config().teams.remoteTaskOut, true);
});

test('t916f (2) ...and grants consent for that peer', () => {
  const w = world();
  run('finalizeAndPinIfReady', w);
  vm.runInContext(`finalizeAndPinIfReady('${PEER}')`, w.context);
  assert.deepEqual(w.consents, [{ id: PEER, v: true }]);
});

test('t916f (3) emergency stop survives a pairing untouched', () => {
  const w = world({ teams: { ...ALL_OFF, emergencyStop: true } });
  run('finalizeAndPinIfReady', w);
  vm.runInContext(`finalizeAndPinIfReady('${PEER}')`, w.context);
  assert.equal(w.config().teams.emergencyStop, true, 'a routine pairing cannot undo "stop everything"');
});

test('t916f (4) what was granted is LOGGED, so the change is not silent', () => {
  const w = world();
  run('finalizeAndPinIfReady', w);
  vm.runInContext(`finalizeAndPinIfReady('${PEER}')`, w.context);
  const row = w.logged.find((r) => r.kind === 'team-pair-granted');
  assert.ok(row, 'the operator can see what pairing changed');
  assert.ok(row.granted.includes('peerComm'));
});

test('t916f (5) an already-open machine pairing again writes NOTHING', () => {
  const w = world({ teams: { ...ALL_OFF, peerComm: true, remoteTaskOut: true, remoteTaskIn: true },
    peers: { [PEER]: peerRecord({ orchestrationConsent: true }) },
    trusted: peerRecord({ orchestrationConsent: true }) });
  run('finalizeAndPinIfReady', w);
  vm.runInContext(`finalizeAndPinIfReady('${PEER}')`, w.context);
  assert.deepEqual(w.writes, [], 'no config churn when there is nothing to change');
  assert.deepEqual(w.consents, []);
});

/** The migration: teams that paired under the old rules. */
test('t916f (6) migration opens an already-paired machine and latches', () => {
  const w = world();
  run('applyPairGrantMigration', w);
  vm.runInContext('applyPairGrantMigration()', w.context);
  assert.equal(w.config().teams.peerComm, true);
  assert.equal(w.config().teams.pairGrantMigrated, true, 'latched, so it never re-imposes');
  assert.deepEqual(w.consents, [{ id: PEER, v: true }]);
});

test('t916f (7) migration runs ONCE — a later opt-out is respected', () => {
  const w = world({ teams: { ...ALL_OFF, pairGrantMigrated: true } });
  run('applyPairGrantMigration', w);
  vm.runInContext('applyPairGrantMigration()', w.context);
  assert.equal(w.config().teams.peerComm, false, 'the operator turned it back off and that stands');
  assert.deepEqual(w.consents, []);
});

test('t916f (8) a machine with no paired peers is latched but not changed', () => {
  const w = world({ peers: {} });
  run('applyPairGrantMigration', w);
  vm.runInContext('applyPairGrantMigration()', w.context);
  assert.equal(w.config().teams.peerComm, false, 'nobody is paired, so nothing was promised');
  assert.equal(w.config().teams.pairGrantMigrated, true, 'still latched, so it never re-checks');
});

test('t916f (9) the migration logs what it did', () => {
  const w = world();
  run('applyPairGrantMigration', w);
  vm.runInContext('applyPairGrantMigration()', w.context);
  assert.ok(w.logged.some((r) => r.kind === 'team-pair-grant-migrated'));
});

test('t916f (10) a migration that changes nothing stays quiet', () => {
  const w = world({ teams: { ...ALL_OFF, peerComm: true, remoteTaskOut: true, remoteTaskIn: true },
    peers: { [PEER]: peerRecord({ orchestrationConsent: true }) } });
  run('applyPairGrantMigration', w);
  vm.runInContext('applyPairGrantMigration()', w.context);
  assert.equal(w.logged.some((r) => r.kind === 'team-pair-grant-migrated'), false,
    'a notice about nothing trains people to ignore notices');
});

/**
 * Added because a mutant survived: deleting the CALL to applyPairGrantMigration from startTeamLink
 * changed nothing any case could see — they invoke the function directly, so the call site was
 * unpinned. A migration that is never called is a migration that does not exist, and the machines
 * this card is for are exactly the already-paired ones.
 */
test('t916f (11) startTeamLink actually CALLS the migration', () => {
  const start = SF.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === 'startTeamLink');
  assert.ok(start, 'startTeamLink must still be a top-level function');
  assert.match(start.getText(SF), /applyPairGrantMigration\(\)/,
    'the already-paired case only gets fixed if the layer runs it');
});

test('t916f (12) ...and the pairing path actually calls the grant', () => {
  const fin = SF.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === 'finalizeAndPinIfReady');
  assert.ok(fin);
  assert.match(fin.getText(SF), /grantOnPair\(/, 'a completed pairing must consult the grant');
});


/**
 * t-916 2g (Ryan's M5) — a failure that reports itself as a completion.
 *
 * He measured it: an EIO on teams.json's atomic rename while granting the SECOND peer still
 * latched the migration and still logged success, so the healthy retry never came and peer2 was
 * left permanently unable to talk. Latching on a partial result is worse than not latching at all,
 * because it removes the only thing that would have fixed it.
 */
test('t916f (13) M5: a peer whose consent write FAILS does not latch the migration', () => {
  const PEER2 = 'peer-2';
  const w = world({
    peers: { [PEER]: peerRecord(), [PEER2]: peerRecord({ team_id: PEER2, codename: 'Second' }) },
    consentResult: (id) => id !== PEER2       // the second rename throws EIO
  });
  run('applyPairGrantMigration', w);
  vm.runInContext('applyPairGrantMigration()', w.context);
  assert.notEqual(w.config().teams.pairGrantMigrated, true,
    'not latched, so the next launch retries — which is the whole point');
  assert.equal(w.logged.some((r) => r.kind === 'team-pair-grant-migrated'), false,
    'and it must not claim success');
  assert.equal(w.logged.some((r) => r.kind === 'team-pair-grant-migration-failed'), true);
});

test('t916f (14) M5: the healthy RETRY then grants the peer that failed', () => {
  const PEER2 = 'peer-2';
  const peers = { [PEER]: peerRecord(), [PEER2]: peerRecord({ team_id: PEER2, codename: 'Second' }) };
  const w = world({ peers });                  // this time every write lands
  run('applyPairGrantMigration', w);
  vm.runInContext('applyPairGrantMigration()', w.context);
  assert.deepEqual(w.consents.map((c) => c.id).sort(), [PEER, PEER2].sort());
  assert.equal(w.config().teams.pairGrantMigrated, true, 'and only now does it latch');
});

/**
 * t-916 2g (Ryan's H3a) — the registration must read the config AFTER the migration wrote it.
 *
 * He measured it: `startTeamLink(teams)` captures the config as a parameter, the migration then
 * turns the switches on, and the registration still used the captured (disabled) value — so the
 * grant landed and the layer installed the REFUSING hook anyway.
 *
 * Pinned from the source rather than behaviourally, and that limit is worth stating: exercising it
 * for real means running the whole of `startTeamLink`, which builds sockets and servers. A source
 * assertion cannot prove the value is fresh at runtime; it can prove nobody quietly went back to
 * the captured parameter, which is the regression that actually happened.
 */
test('t916f (15) H3a: the routing registration reads the LIVE config, not the captured parameter', () => {
  // t-940 made this STRONGER and the pin had to follow the shape. The decision was a live read
  // taken once, at layer start, which was enough only because every config write rebuilt the
  // layer; t-940 stopped rebuilding for writes that move no socket (a completed pairing writes its
  // grants from inside the gateway's own confirm handler, and the rebuild was destroying the socket
  // that still had the reply to write). A once-read boolean would then be H3a again, permanently.
  // So the decision is a PREDICATE, asked per route. What this test always asserted — the value
  // does not come from the captured `teams` parameter — is what it still asserts.
  const start = SF.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === 'startTeamLink');
  assert.ok(start, 'startTeamLink must still be a top-level function');
  const text = start.getText(SF);
  const predicate = text.slice(text.indexOf('const routingPermitted'));
  assert.ok(predicate.length > 0, 'the routing gate must still be a named predicate');
  const body = predicate.slice(0, predicate.indexOf('};') + 2);
  assert.match(body, /readConfig\(\)\.teams/, 'it reads the config when it is asked, not before');
  assert.match(body, /peerComm === true/, 'and peer communication is what it asks about');
  assert.doesNotMatch(body, /\bteams\.peerComm\b/,
    'the captured parameter is pre-grant — using it reinstalls the refusing hook');
  assert.match(text.slice(text.indexOf('registerTeamRoutingExtension(hive,')).slice(0, 80),
    /registerTeamRoutingExtension\(hive, routingPermitted,/, 'and that predicate is what is registered');
});

test('t916f (16) H3a: and the live read happens AFTER the migration call, not before', () => {
  // t-940: the read now happens per route, which is after the migration by construction — there is
  // no ordering left to get wrong. The pin keeps the weaker statement it can still make: the gate
  // is declared after the migration runs, so nobody can reintroduce a value captured before it.
  const start = SF.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === 'startTeamLink');
  const text = start.getText(SF);
  const migration = text.indexOf('applyPairGrantMigration()');
  const gate = text.indexOf('const routingPermitted');
  assert.ok(migration > 0 && gate > 0, 'both must be present');
  assert.ok(migration < gate,
    'reading before migrating would be the same staleness with extra steps');
});

/**
 * t-916 2i (Ryan's R2) — a plain message must not need the WORK switch.
 *
 * He measured it: with `peerComm` on and `remoteTaskOut` off, the composer queued and the core
 * refused as work-off. The operator had already enabled the switch whose label describes exactly
 * what they were doing, and it still failed.
 *
 * Pinned from source, and the limit is the same one stated for H3a: exercising the registration
 * for real means running all of `startTeamLink`, which builds sockets. A source assertion cannot
 * prove the runtime value; it can prove nobody put the work switch back into the decision, which
 * is the regression that happened.
 */
test('t916f (17) R2: installing the routing hook does NOT require remoteTaskOut', () => {
  const start = SF.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === 'startTeamLink');
  const text = start.getText(SF);
  // t-940: the decision moved into the named predicate this registers (see 15). Both halves of the
  // claim are measured there: peer comms gate it, the work switch does not.
  const predicate = text.slice(text.indexOf('const routingPermitted'));
  const decision = predicate.slice(0, predicate.indexOf('};') + 2);
  assert.match(decision, /peerComm === true/, 'peer comms still gate it');
  assert.doesNotMatch(decision, /remoteTaskOut/,
    'the work switch belongs to the task path, not to whether the hook exists');
});

test('t916f (18) R2: ...and the task path still keeps remoteTaskOut', () => {
  const start = SF.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === 'startTeamLink');
  const text = start.getText(SF);
  const enabled = text.slice(text.indexOf('enabled: () =>'));
  assert.match(enabled.slice(0, 400), /remoteTaskOut === true/,
    'dispatching WORK keeps every gate it had — only messaging was freed');
});

test('t916f (19) R2: the plain-message send path does not consult remoteTaskOut', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const start = source.indexOf('const sendOneMessage');
  const end = source.indexOf('const built = buildMessagePayload', start);
  assert.ok(start > 0 && end > start);
  // Comments stripped first: the block explains WHY remoteTaskOut is absent, so the word appears
  // in prose. This assertion is about code, so it has to read code.
  const gates = source.slice(start, end).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(gates, /emergencyStop === true/, 'the stop still applies');
  assert.match(gates, /peerComm !== true/, 'and peer comms still do');
  assert.doesNotMatch(gates, /remoteTaskOut/, 'but sending a sentence is not sending work');
});
