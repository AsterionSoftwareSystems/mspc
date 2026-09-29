'use strict';
const assert = require('node:assert/strict');
const { generateKeyPairSync, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const loadTs = require('./load-ts.cjs');
const T = loadTs('src/main/teamlink/teamlink.ts');
const S = loadTs('src/main/teamlink/store.ts');
const RP = loadTs('src/main/teamlink/roleProof.ts');
const ROOT = path.resolve(__dirname, '..');

function temp(t) { const root = fs.mkdtempSync(path.join(os.tmpdir(), 't702-c8-')); t.after(() => fs.rmSync(root, { recursive: true, force: true })); return root; }
function record(overrides = {}) { const { publicKey } = generateKeyPairSync('ed25519'); return { team_id: randomUUID(), host_name: 'peer', mspc_version: '0.4.653', team_protocol: 1, capabilities: [], role: 'normal', pubkey: publicKey.export({ type: 'spki', format: 'pem' }), fingerprint: 'a'.repeat(64), addresses: [], ...overrides }; }
function link(root, version = '0.4.653') { return new T.TeamLink({ hiveRoot: () => root, userDataDir: () => path.join(root, 'user'), hostName: 'local', mspcVersion: version, capabilities: ['agent-capabilities-v1'] }); }
function seeded(t, peerOverrides = {}) { const root = temp(t), self = record({ host_name: 'old', mspc_version: '0.4.651' }), peer = record(peerOverrides); S.writeTeamsStore(root, { self, peers: { [peer.team_id]: peer } }); return { root, self, peer, team: link(root) }; }

test('C8: peer orchestration consent defaults OFF and only the explicit local transition writes it', (t) => {
  const { root, peer, team } = seeded(t, { role: 'orchestrator' });
  assert.equal(S.readTeamsStore(root).peers[peer.team_id].orchestrationConsent, undefined, 'trust and announced role grant nothing');
  assert.equal(team.setPeerOrchestrationConsent(peer.team_id, true), true);
  assert.equal(S.readTeamsStore(root).peers[peer.team_id].orchestrationConsent, true);
  assert.equal(team.setPeerOrchestrationConsent('missing', true), false);
});

test('C8: orchestrator promotion rejects a caller boolean and requires a peer-signed confirmation', (t) => {
  const keys = generateKeyPairSync('ed25519');
  const peerRecord = { pubkey: keys.publicKey.export({ type: 'spki', format: 'pem' }) };
  const { root, self, peer, team } = seeded(t, peerRecord);
  assert.equal(team.setSelfRole('orchestrator', peer.team_id, true), false, 'peer consent is independently required');
  team.setPeerOrchestrationConsent(peer.team_id, true);
  assert.equal(team.setSelfRole('orchestrator', peer.team_id, true), false, 'renderer boolean is not bilateral evidence');
  // t-776: proofs are role-proof-v2 (nonce + expiry) and intake returns a VERDICT, not a boolean.
  // Every assertion below is the one this test always made; only the proof format and the reply
  // shape moved. A v1 proof is refused outright — that is t776-role-proof's own case.
  const sign = (canonical) => require('node:crypto').sign(null, Buffer.from(canonical), keys.privateKey).toString('base64');
  const wrongRole = RP.mintRoleConfirmation(sign, peer.team_id, self.team_id, Date.now());
  assert.equal(team.recordPeerRoleConfirmation(peer.team_id, { ...wrongRole, role: 'normal' }).ok, false, 'runtime intake rejects a valid signature for the wrong action');
  const minted = RP.mintRoleConfirmation(sign, peer.team_id, self.team_id, Date.now());
  assert.equal(team.recordPeerRoleConfirmation(peer.team_id, minted).ok, true);
  assert.equal(team.peerHasValidRoleConfirmation(peer.team_id), true);
  assert.equal(team.setSelfRole('orchestrator', peer.team_id), true);
  assert.equal(S.readTeamsStore(root).self.role, 'orchestrator');
  assert.equal(team.setSelfRole('normal'), true, 'local demotion never needs remote permission');
  const tamperedStore = S.readTeamsStore(root);
  tamperedStore.peers[peer.team_id].roleConfirmation = { ...minted, role: 'normal' };
  S.writeTeamsStore(root, tamperedStore);
  assert.equal(team.setSelfRole('orchestrator', peer.team_id), false, 'consumption revalidates the literal action even if storage was edited');
});

test('C8: runtime version refreshes without rotating identity or peer permissions', (t) => {
  const { root, self, peer } = seeded(t, { orchestrationConsent: true, shareCapabilities: true });
  const current = link(root).ensureSelf(), store = S.readTeamsStore(root);
  assert.equal(current.mspc_version, '0.4.653'); assert.equal(current.team_id, self.team_id); assert.equal(current.pubkey, self.pubkey);
  assert.equal(store.peers[peer.team_id].orchestrationConsent, true); assert.equal(store.peers[peer.team_id].shareCapabilities, true);
});

test('C8 A-F6: production disclosure boundary emits only after local confirmation', () => {
  const discovery = fs.readFileSync(path.join(ROOT, 'src/main/teamlink/discovery.ts'), 'utf8');
  const pairing = fs.readFileSync(path.join(ROOT, 'src/shared/teamsIpc.ts'), 'utf8');
  const pairingLogic = loadTs('src/main/teamlink/pairing.ts');
  let builds = 0; const build = () => { builds += 1; return { private: true }; };
  assert.equal(pairingLogic.ownDisclosureIfLocallyConfirmed(undefined, 'fp', build), null);
  assert.equal(pairingLogic.ownDisclosureIfLocallyConfirmed({ confirmedByMe: false, fingerprint: 'fp' }, 'fp', build), null, 'peer-only confirmation discloses nothing');
  assert.deepEqual(pairingLogic.ownDisclosureIfLocallyConfirmed({ confirmedByMe: true, fingerprint: 'fp' }, 'fp', build), { private: true });
  assert.equal(builds, 1);
  const index = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  // t-940: the wiring now goes through `ownDisclosureForInbound`, which asks
  // `ownDisclosureIfLocallyConfirmed` first (the boundary measured directly above, unchanged) and
  // adds ONE further case: a peer already pinned on this exact fingerprint gets the record it was
  // already given, so a machine that lost its half of a pair can rejoin without the operator being
  // asked to pair a team the app already trusts. The `pending` row is still what the D5 path reads.
  assert.match(index, /ownConfirmIfReady:[\s\S]*?ownDisclosureForInbound\(\{ pending, verifiedFingerprint: fingerprint,[\s\S]*?signOwnConfirm/);
  const forInbound = loadTs('src/main/teamlink/pairing.ts').ownDisclosureForInbound;
  assert.equal(forInbound({ pending: undefined, verifiedFingerprint: 'fp', build: () => ({ private: true }) }), null,
    'an unknown peer with nothing pending still discloses nothing');
  assert.equal(forInbound({ pending: { confirmedByMe: false, fingerprint: 'fp' }, verifiedFingerprint: 'fp',
    pinnedFingerprint: 'OTHER', build: () => ({ private: true }) }), null,
    'and a pinned peer on a DIFFERENT key is a different machine');
  for (const secret of ['host_name', 'mspc_version', 'capabilities', 'role']) assert.equal(/interface TeamCandidateView[\s\S]*?\n}/.exec(pairing)[0].includes(secret), false);
  assert.match(discovery, /no team_name, no\s+\*\s+host_name, no mspc_version, no capabilities, no role/);
  assert.match(pairing, /hasPeerRecord: boolean/);
});

test('C8: Settings IPC is the unique writer for consent, sharing, and role ritual', () => {
  const index = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  assert.equal((index.match(/ipcMain\.handle\('teams:setPeerControls'/g) ?? []).length, 1);
  assert.equal((index.match(/ipcMain\.handle\('teams:setRole'/g) ?? []).length, 1);
  // t-772: the handler now applies all three switches in ONE atomic write (peerControlsRequest
  // -> TeamLink.setPeerControls) instead of calling setPeerSharing and
  // setPeerOrchestrationConsent in sequence, so the unique-writer property is pinned on the
  // single writer it goes through now. What this test guards is unchanged: consent is written
  // from the Settings IPC and from nowhere else.
  assert.match(index, /peerControlsRequest\(teamLink, arg\)/); assert.match(index, /verified bilateral role confirmation and peer consent required/);
  assert.match(index, /if \(value\.role === 'orchestrator'\)[\s\S]*?requestRoleConfirmation[\s\S]*?recordPeerRoleConfirmation/,
    'C9 replaces the temporary hard block only with the connected signed ceremony');
  const ui = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/TeamsSettings.tsx'), 'utf8');
  assert.match(ui, /p\.orchestrationConsent && p\.orchestratorConfirmed/, 'promotion stays visibly blocked until verified peer evidence exists');
});

/**
 * t-940 (god's decision 4) — auto-route is GONE from both screens, and C8's claim inverts with it.
 *
 * C8 pinned it as "operator-visible, persistent, default OFF, no agent writer", which was true and
 * beside the point: Ryan searched src/ for a consumer on main 42d362110 and there is none. Nothing
 * dispatches on it. Enabling it saved a boolean and coloured a badge — a control that told someone
 * they had changed how work is routed, while routing never read it. The operator's verdict on the
 * whole family: "ME PONES 500000000 CONTROLES DE POLITICAS Y NINGUNO HACE NADA".
 *
 * The CONFIG key stays (this build must not rewrite a value an older one persisted, and removing a
 * key is a migration); what C8's guarantee becomes is that nothing offers it and nothing reads it.
 */
test('C8: auto-route is offered by nothing and read by nothing', () => {
  const config = fs.readFileSync(path.join(ROOT, 'src/main/config.ts'), 'utf8');
  assert.match(config, /autoRoute: false/, 'the key keeps its conservative default for older configs');
  // Comments stripped first: both files EXPLAIN the removal, and a pin that reads prose would be
  // measuring whether the deletion is documented rather than whether it happened.
  const code = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const rel of ['src/renderer/src/components/TeamsSettings.tsx',
    'src/renderer/src/components/TeamsSidebarSection.tsx']) {
    assert.equal(/autoRoute/.test(code(rel)), false, `${rel} still renders a switch for it`);
  }
  assert.equal(fs.readFileSync(path.join(ROOT, 'src/main/teamlink/pipeline.ts'), 'utf8').includes('autoRoute'), false,
    'pipeline/transport still does not read it — which is why the control had to go');
  // The toggles that remain are the ones with consumers, and they are still written the same way.
  const ui = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/TeamsSettings.tsx'), 'utf8');
  assert.match(ui, /patchTeams\(\{ \[key\]: e\.target\.checked \}\)/);
});

test('C8: peer controls cross IPC as booleans and legacy absence stays false in snapshots', () => {
  const shared = fs.readFileSync(path.join(ROOT, 'src/shared/teamsIpc.ts'), 'utf8');
  const index = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  for (const field of ['orchestrationConsent', 'shareCapabilities', 'shareResources']) {
    assert.match(shared, new RegExp(`${field}: boolean`)); assert.match(index, new RegExp(`${field}: Boolean\\(p\\.${field}\\)`));
  }
  assert.match(shared, /orchestratorConfirmed: boolean/); assert.match(index, /peerHasValidRoleConfirmation\(p\.team_id\)/);
});
