'use strict';

/**
 * t-916 TIP 1 — a paired peer's announce must refresh its presence.
 *
 * MEASURED ON A REAL MACHINE before any code: `last_seen` in teams.json had exactly ONE writer
 * (pairing.ts, at pairing time) and nothing ever refreshed it. Both of this machine's paired peers
 * had `last_seen === pairedAt` exactly — one of them ~8 hours stale while its announces were
 * arriving every 30s and being logged 60,274 times. So `Date.now() - last_seen < 90s` was always
 * false after the first 90 seconds, and EVERY paired peer read "disconnected" forever, on every
 * platform. That is what the operator reported as "they pair and after ~4 minutes both go
 * disconnected", and no firewall rule was ever going to change it.
 *
 * The signal was never missing, which is the part worth remembering: `onAnnounce` files it into
 * `candidates` with a fresh timestamp, and then the snapshot filters candidates by
 * `!peers[team_id]` — throwing it away BECAUSE the peer is paired.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');

const ROOT = path.resolve(__dirname, '..');
const PEER = 'peer-1';
const NOW = 1_700_000_000_000;
const PAIRED_AT = NOW - 8 * 3_600_000; // the measured shape: paired hours ago, announcing all along

/** Evaluate a named top-level function out of index.ts, with the module scope it expects. */
function evaluate(name, context) {
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const ast = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  const node = ast.statements.find((e) => ts.isFunctionDeclaration(e) && e.name?.text === name);
  assert.ok(node, `${name} must still be a top-level function declaration`);
  vm.runInContext(ts.transpileModule(node.getText(ast), { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS
  }}).outputText, context);
  return context;
}

function peerRecord(over = {}) {
  return { team_id: PEER, team_name: 'Other', codename: 'Graceful Chili', host_name: 'winbox',
    os: 'win', fingerprint: 'FP1', role: 'normal', pubkey: 'PK', pairedAt: PAIRED_AT,
    last_seen: PAIRED_AT, addresses: [{ host: '192.168.10.196', port: 53318, learned: 'discovery', ts: PAIRED_AT }],
    orchestrationConsent: true, codeTransferConsent: true, shareCapabilities: true, shareResources: true, ...over };
}

/** Build the snapshot with a chosen live-sighting map, and read back the peer's last_seen. */
function snapshotLastSeen(seen) {
  const context = createIndexContext({
    teamPeerSeen: seen,
    teamPairing: { listCandidates: () => [], listPending: () => [] },
    readConfig: () => ({ teams: { autoRoute: false, peerComm: true } }),
    listTeamLanInterfaces: () => [],
    teamLink: {
      ensureSelf: () => ({ team_id: 'self', fingerprint: 'self-fp', host_name: 'mint' }),
      currentCodename: () => 'Loyal Teapot',
      listPeers: () => ({ [PEER]: peerRecord() }),
      peerHasValidRoleConfirmation: () => false
    }
  });
  evaluate('teamsSnapshot', context);
  const snapshot = vm.runInContext('teamsSnapshot()', context);
  return snapshot.peers.find((p) => p.team_id === PEER).last_seen;
}

const OFFLINE_AFTER_MS = 90_000;

test('t-916a (1) the BUG, pinned: with no live sighting the peer reads as paired-time only', () => {
  // This is the shipped behaviour and it is why the operator saw "disconnected": the only value
  // available is pairedAt, hours old.
  assert.equal(snapshotLastSeen(new Map()), PAIRED_AT);
  assert.ok(NOW - PAIRED_AT > OFFLINE_AFTER_MS, 'and that is far past the offline window');
});

test('t-916a (2) a live sighting WINS over the stored pairing time', () => {
  const fresh = NOW - 1_000;
  assert.equal(snapshotLastSeen(new Map([[PEER, fresh]])), fresh);
});

test('t-916a (3) a fresh sighting puts the peer back inside the online window', () => {
  const fresh = NOW - 1_000;
  const seen = snapshotLastSeen(new Map([[PEER, fresh]]));
  assert.ok(NOW - seen < OFFLINE_AFTER_MS, 'online, which is the whole point of the card');
});

test('t-916a (4) a sighting OLDER than the stored value never moves presence backwards', () => {
  // Math.max, not an override: a peer re-paired in this session must not be aged by a stale sighting.
  assert.equal(snapshotLastSeen(new Map([[PEER, PAIRED_AT - 60_000]])), PAIRED_AT);
});

test('t-916a (5) a sighting for a DIFFERENT team does not touch this peer', () => {
  assert.equal(snapshotLastSeen(new Map([['someone-else', NOW]])), PAIRED_AT);
});

test('t-916a (6) after 90s with no new sighting the peer goes offline again — not sticky', () => {
  const stale = NOW - OFFLINE_AFTER_MS - 1;
  const seen = snapshotLastSeen(new Map([[PEER, stale]]));
  assert.equal(seen, stale, 'the live value is still used...');
  assert.ok(NOW - seen >= OFFLINE_AFTER_MS, '...and it correctly reads offline');
});

/**
 * The durability half. `markPeerAddress` must write ONLY when the address really changed: teams.json
 * is the git-committed trust store (14 changes in its whole history) and an announce lands every 30s
 * per peer, so a write-per-announce would turn the trust store into thousands of diffs a day. This
 * is the same growth class as t-898's announce log, arrived at from the other direction.
 */
test('t-916a (7) markPeerAddress does NOT write when the address is unchanged', () => {
  const { TeamLink } = require('./load-ts.cjs')('src/main/teamlink/teamlink.ts');
  let writes = 0;
  const link = Object.create(TeamLink.prototype);
  link.listPeers = () => ({ [PEER]: peerRecord() });
  link.mutatePeer = () => { writes += 1; return { ok: true }; };
  assert.equal(link.markPeerAddress(PEER, { host: '192.168.10.196', port: 53318 }), false);
  assert.equal(writes, 0, 'an announce from the SAME address must not touch the trust store');
});

test('t-916a (8) markPeerAddress DOES write when the peer moved, and puts the new address first', () => {
  const { TeamLink } = require('./load-ts.cjs')('src/main/teamlink/teamlink.ts');
  let patched = null;
  const link = Object.create(TeamLink.prototype);
  link.listPeers = () => ({ [PEER]: peerRecord() });
  link.mutatePeer = (_id, fn) => { patched = fn(peerRecord()); return { ok: true }; };
  assert.equal(link.markPeerAddress(PEER, { host: '192.168.10.50', port: 53318 }), true);
  assert.equal(patched.addresses[0].host, '192.168.10.50', 'the reachable address is the first one');
  assert.equal(patched.addresses[0].learned, 'discovery');
  assert.ok(patched.addresses.some((a) => a.host === '192.168.10.196'),
    'and the old one is kept behind it rather than discarded');
});

test('t-916a (9) markPeerAddress refuses for an unknown team — it cannot invent a peer', () => {
  const { TeamLink } = require('./load-ts.cjs')('src/main/teamlink/teamlink.ts');
  const link = Object.create(TeamLink.prototype);
  link.listPeers = () => ({});
  link.mutatePeer = () => { throw new Error('must not be called'); };
  assert.equal(link.markPeerAddress('nobody', { host: '10.0.0.1', port: 53318 }), false);
});
