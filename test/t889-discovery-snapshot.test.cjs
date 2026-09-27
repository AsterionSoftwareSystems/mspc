'use strict';

/**
 * t-889 — the PRODUCER half of the discovery diagnosis.
 *
 * The renderer cases in t889-discovery-empty-state build the snapshot by hand, so they pin what the
 * UI does with `discovery` and say nothing about where it comes from. Measured: replacing
 * `interfaces: listTeamLanInterfaces()` with `interfaces: []` in index.ts left all 17 of those
 * cases green. This file closes that — it evaluates the real `teamsSnapshot` and asserts the three
 * fields are the LIVE values, not constants.
 *
 * `on` deliberately reads the socket handle (`teamDiscovery !== null`) and not `teams.discovery`:
 * a config flag that is true over a layer that failed to start is the exact state the hint exists
 * to expose, so the two cases below drive the handle, not the config.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');
const ROOT = path.resolve(__dirname, '..');

const INTERFACES = [{ name: 'eth0', address: '192.0.2.10' }, { name: 'wlan0', address: '192.0.2.11' }];

/**
 * Cross the realm boundary before comparing. Values `teamsSnapshot` builds inside the vm carry the
 * vm's prototypes, so a bare `deepEqual` against a host-realm literal reports "same structure but
 * not reference-equal" and a case can die for the realm rather than for the defect — measured
 * while building the mutant matrix for this file.
 */
const plain = (value) => JSON.parse(JSON.stringify(value));

function snapshotWith({ discoveryOn, port, interfaces = INTERFACES, teams = {} }) {
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const ast = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  const node = ast.statements.find((e) => ts.isFunctionDeclaration(e) && e.name?.text === 'teamsSnapshot');
  assert.ok(node, 'teamsSnapshot must still be a top-level function declaration');
  // t-778: the seed lives in createIndexContext now, so a harness cannot forget it and cannot
  // re-invent it privately (this file had its own one-line copy). `values` still win over the seed.
  const context = createIndexContext({
    // The two handles this file is actually about, overriding the null seed.
    teamDiscovery: discoveryOn ? { stop() {} } : null,
    currentTeamPort: port,
    // An import, so it is the harness's job (indexTeamModuleVars.cjs).
    listTeamLanInterfaces: () => interfaces,
    // Without these two the function takes its disabled early-return, which carries NO `discovery`
    // field at all — the shape renderer case 11 covers.
    teamPairing: { listCandidates: () => [], listPending: () => [] },
    readConfig: () => ({ teams: { autoRoute: false, ...teams } }),
    teamLink: {
      ensureSelf: () => ({ team_id: 'self', fingerprint: 'self-fp', host_name: 'fixture' }),
      currentCodename: () => 'Self',
      listPeers: () => ({}),
      peerHasValidRoleConfirmation: () => false
    }
  });
  vm.runInContext(ts.transpileModule(node.getText(ast), { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS
  }}).outputText, context);
  return vm.runInContext('teamsSnapshot()', context);
}

test('t-889 (P1) the snapshot reports the interfaces the layer would announce on', () => {
  const snapshot = snapshotWith({ discoveryOn: true, port: 53318 });
  assert.deepEqual(plain(snapshot.discovery.interfaces), INTERFACES);
});

// NOTE: a hardcoded `interfaces: []` in index.ts SURVIVES this case, and should — "empty is
// reported as an empty list rather than omitted" is exactly what a constant satisfies. P1 is the
// case that kills the constant; this one guards the shape of the nothing-found answer.
test('t-889 (P2) no eligible interface is reported as an empty list, not omitted', () => {
  const snapshot = snapshotWith({ discoveryOn: true, port: 53318, interfaces: [] });
  assert.ok(Array.isArray(snapshot.discovery.interfaces), 'still an array');
  assert.equal(snapshot.discovery.interfaces.length, 0);
  assert.ok('interfaces' in snapshot.discovery, 'present, not dropped');
});

test('t-889 (P3) the port is the one in use, not the compiled-in default', () => {
  assert.equal(snapshotWith({ discoveryOn: true, port: 61000 }).discovery.port, 61000);
});

test('t-889 (P4) `on` follows the live socket: a dead layer reports OFF', () => {
  assert.equal(snapshotWith({ discoveryOn: true, port: 53318 }).discovery.on, true);
  assert.equal(snapshotWith({ discoveryOn: false, port: 53318 }).discovery.on, false);
});

/**
 * t-890 (Jim's required change on that card): the GATES half of the same producer.
 *
 * Measured by him: hardcoding `gates: { peerComm: true, emergencyStop: false }` in index.ts
 * survived 44/44. It is the same class this file was created to close for `discovery` (P1-P4) and I
 * closed it at one door and not the one next to it — in this very file.
 *
 * Why it is worth its own cases rather than trust: this producer is the ONLY path by which
 * `peerComm=false`, the measured root cause of "no agent named X is reachable", reaches the UI. A
 * main that always claimed `peerComm: true` would paint a blocked peer GREEN with a green suite —
 * the exact failure t-890 exists to end, reintroduced one layer down.
 */
test('t-890 (G1) the gates are the LIVE config: both switches off is reported as such', () => {
  const snapshot = snapshotWith({ discoveryOn: true, port: 53318,
    teams: { peerComm: false, emergencyStop: true } });
  assert.deepEqual(plain(snapshot.gates), { peerComm: false, emergencyStop: true });
});

test('t-890 (G2) and the open case is read from config too, not assumed', () => {
  const snapshot = snapshotWith({ discoveryOn: true, port: 53318,
    teams: { peerComm: true, emergencyStop: false } });
  assert.deepEqual(plain(snapshot.gates), { peerComm: true, emergencyStop: false });
});

/**
 * The mutant Jim named explicitly, and it is the subtle one: `=== true` -> `!== false` looks
 * harmless but INVERTS the default. `config.ts` defaults `peerComm` to false, so a config that has
 * never set it would read as ON — a blocked peer painted green again, this time by a missing key
 * rather than a hardcoded constant. An ABSENT key is the common shape on a fresh install, so it
 * gets its own case instead of riding on the two above.
 */
test('t-890 (G3) an ABSENT peerComm reads as OFF, the way config.ts defaults it', () => {
  const snapshot = snapshotWith({ discoveryOn: true, port: 53318, teams: {} });
  assert.equal(snapshot.gates.peerComm, false, 'a key nobody set is not a switch nobody turned on');
  assert.equal(snapshot.gates.emergencyStop, false);
});
