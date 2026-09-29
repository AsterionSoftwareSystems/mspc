'use strict';

/**
 * t-923 — THE SWEEP HAS TO SAY WHAT IT COULD NOT REACH, on screen and in the row.
 *
 * t-921 shipped the /24 sweep with all of its honesty in the `team-sweep` log row: `partial` (a
 * fixed /24 is a declared bound, not coverage), `skipped` (interfaces past the cap were never
 * looked at) and `interrupted` (a stop cut it short). The person who cannot find their other
 * machine does not read log rows. On screen, a list of zero — or of one, when there are two — read
 * as the whole truth.
 *
 * Two defects, one card, because they are the same lie in two places:
 *
 *   1. PRODUCER (Ryan's non-blocking R4 finding): `interrupted` was only ever set inside the loop
 *      over `reachable`. A stop landing during the PROBE phase — the phase that takes the seconds —
 *      with nothing reachable yet left the row reading `interrupted: null` after 50 of 253
 *      connects, which is exactly "a complete sweep that found nothing".
 *   2. SURFACE: none of it was published at all, so the sidebar could not say it even if it wanted.
 *
 * WHAT IS REAL HERE: the sliced `runTeamSweep`/`teamDialingAllowed`/`teamHandshakeAt` from index.ts
 * (t-921's harness rule — the card's value lives in the handler, so the handler is what runs), the
 * real `planScan` and `probeAll`, the real `teamsSnapshot`, the real component and the real en.json.
 * Faked: the socket and the handshake transport, at the two seams t-921 already injects.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
const EN = require('../src/renderer/src/i18n/locales/en.json');
const NOW = 7_000_000;
const SELF = 'self-team';

/** Named function declarations out of index.ts, as source text. */
function slice(names) {
  const sf = ts.createSourceFile('index.ts', SOURCE, ts.ScriptTarget.Latest, true);
  const found = new Map();
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) found.set(node.name.text, node.getText(sf));
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  for (const name of names) assert.ok(found.has(name), `${name} must still be a top-level function in index.ts`);
  return names.map((n) => found.get(n)).join('\n\n');
}
// t-924 split the beat: `runPresenceBeat` is the one-at-a-time guard and `runPresenceBeatOnce` is the
// body. Both are sliced — with only the wrapper, P9/P10 call an undefined function; with only the
// body, they would exercise a beat the product no longer calls directly.
// t-940 R1: `runPresenceBeatOnce` now also calls `retryConfirmedPairings`, so the slice carries it
// or the beat throws. The class this repo keeps meeting: a new call inside a sliced function is a
// red in every harness that slices it, never a conflict.
const SWEEP_SOURCE = slice(['teamDialingAllowed', 'teamHandshakeAt', 'runTeamSweep',
  'retryConfirmedPairings', 'runPresenceBeatOnce', 'runPresenceBeat']);
const transpile = (source) => ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;

const scanPlan = loadTs('src/main/teamlink/scanPlan.ts');
const probe = loadTs('src/main/teamlink/probe.ts');
const heartbeat = loadTs('src/main/teamlink/heartbeat.ts');
const sweepBeat = loadTs('src/main/teamlink/sweepBeat.ts');
const { sweepNotice, scanResultLine } = loadTs('src/renderer/src/teams/sweepNotice.ts');

/** A /24 interface: our fixed sweep covers its whole subnet, so there is nothing to confess. */
const SLASH24 = { name: 'eth0', address: '192.168.10.5', netmask: '255.255.255.0' };
/** A /16: the sweep covers 254 of 65534 addresses, which is the standing limit `partial` names. */
const SLASH16 = { name: 'eth0', address: '192.168.10.5', netmask: '255.255.0.0' };

/**
 * Mount the real sweep.
 *
 * `onConnect` is the seam the probe-phase cases need: it runs from inside a TCP connect, which is
 * where an operator's emergency stop actually lands — in the middle of 253 of them, long before any
 * handshake.
 */
function mountSweep({ peers = {}, teams: teamsOverride = {}, handshakes = {}, open = [], interfaces = [SLASH24],
  lastSweepMs = null } = {}) {
  // t-926: the fixture STATES the consent it relies on. `teamDialingAllowed()` is fail-closed now —
  // an absent `peerComm` no longer authorises dialling, like every other reader of that key — so a
  // `teams` object without it would turn all six producer cases into "the sweep did nothing".
  // Production never sees it absent (`readConfig` merges DEFAULT_TEAMS_CONFIG, t-629c), so leaving it
  // out described a config that cannot happen. A case that wants it off says so in its own `teams`.
  const teams = { peerComm: true, ...teamsOverride };
  const log = [];
  let connects = 0;
  let connectHook = null;
  let broadcasts = 0;
  const context = createIndexContext({
    teamLink: {
      listPeers: () => ({ ...peers }),
      ensureSelf: () => ({ team_id: SELF, fingerprint: 'SELFFP', pubkey: 'SELFPK' }),
      markPeerAddress: () => true,
      currentCodename: () => 'Loyal Teapot'
    },
    // t-940 R2: the beat asks this (an import, so the harness supplies it) before awaiting the
    // pairing retry — a beat with nothing to finish must not suspend before its first handshake.
    pendingAwaitingOurConfirm: loadTs('src/main/teamlink/pairing.ts').pendingAwaitingOurConfirm,
    // t-940 R1: `runPresenceBeatOnce` now also finishes a pairing this operator already
    // confirmed, so the beat asks the pairing state for its pending rows. None here.
    teamPairing: { onAnnounce: () => {}, listPending: () => [] },
    teamLinkGeneration: 1,
    teamPeerSeen: new Map(),
    teamProbeState: new Map(),
    teamLastSweepMs: lastSweepMs,
    teamLinkAbort: { signal: { aborted: false, addEventListener: () => {}, removeEventListener: () => {} } },
    currentTeamPort: 53318,
    readConfig: () => ({ teams }),
    broadcastTeamsChanged: () => { broadcasts += 1; },
    hive: { appendLog: (row) => log.push(row) },
    listTeamLanInterfaces: () => interfaces,
    planScan: scanPlan.planScan,
    SCAN_CONCURRENCY_PER_INTERFACE: scanPlan.SCAN_CONCURRENCY_PER_INTERFACE,
    SCAN_PROBE_TIMEOUT_MS: scanPlan.SCAN_PROBE_TIMEOUT_MS,
    probeAll: (targets, options) => probe.probeAll(targets, { ...options,
      connect: async (target) => { connects += 1; if (connectHook) connectHook(connects); return open.includes(target.host); } }),
    peerProbeTarget: sweepBeat.peerProbeTarget,
    candidateFromHandshake: sweepBeat.candidateFromHandshake,
    HANDSHAKE_TIMEOUT_MS: sweepBeat.HANDSHAKE_TIMEOUT_MS,
    HANDSHAKE_CONCURRENCY: sweepBeat.HANDSHAKE_CONCURRENCY,
    pinnedIdentityConflict: () => null,
    // The beat half: the schedule and the presence rules t-921 pins elsewhere, real, because a
    // sweep the UI is never told about is the defect P9 measures.
    shouldProbe: heartbeat.shouldProbe,
    applyProbe: heartbeat.applyProbe,
    HEARTBEAT_FRESH_MS: heartbeat.HEARTBEAT_FRESH_MS,
    sweepDue: sweepBeat.sweepDue,
    replyIsPinnedPeer: sweepBeat.replyIsPinnedPeer,
    isIdentityConflict: sweepBeat.isIdentityConflict,
    PRESENCE_BEAT_MS: sweepBeat.PRESENCE_BEAT_MS,
    signOwnHandshake: (self) => ({ team_id: self.team_id, pubkey: self.pubkey, fingerprint: self.fingerprint, sig: 'OURS' }),
    requestHandshake: async (host) => {
      const reply = handshakes[host];
      if (!reply) throw new Error('handshake reply failed verification');
      return reply;
    },
    setTimeout, clearTimeout, AbortController, console,
    Date: { now: () => NOW }
  });
  vm.runInContext(`${transpile(SWEEP_SOURCE)}\nglobalThis.__sweep = runTeamSweep; globalThis.__beat = runPresenceBeat;`, context);
  return {
    sweep: () => vm.runInContext('__sweep()', context),
    beat: () => vm.runInContext('__beat()', context),
    get broadcasts() { return broadcasts; },
    /** Act from inside the nth TCP connect: `flip` an operator switch, or replace the layer. */
    onConnect: (fn) => { connectHook = fn; },
    flipGate: (next) => { Object.assign(teams, next); },
    replaceLayer: () => vm.runInContext('teamLinkGeneration = teamLinkGeneration + 1', context),
    /** What the snapshot would publish. */
    view: () => vm.runInContext('teamLastSweep', context),
    get connects() { return connects; },
    row: () => log.filter((r) => r.kind === 'team-sweep').at(-1),
    log
  };
}

// ── 1. the producer: a stop during the PROBE phase ───────────────────────────────────────────────

test('t-923 (P1) THE FIX: a stop during the probe phase is reported, not rounded to "complete"', async () => {
  // Ryan's measured case. Nothing is reachable, so the wave loop — the only place that used to set
  // `interrupted` — never runs, and the row used to claim a finished sweep over 50 of 253 connects.
  const h = mountSweep();
  h.onConnect((n) => { if (n === 10) h.flipGate({ emergencyStop: true }); });
  await h.sweep();
  const row = h.row();
  assert.equal(row.interrupted, 'stopped', 'the row has to say the sweep was cut short');
  assert.equal(row.reachable, 0);
  assert.ok(h.connects < row.targets, `the sweep really did stop early (${h.connects} of ${row.targets})`);
});

test('t-923 (P2) the same for a layer that went down under it', async () => {
  const h = mountSweep();
  h.onConnect((n) => { if (n === 10) h.replaceLayer(); });
  await h.sweep();
  assert.equal(h.row().interrupted, 'layer');
});

test('t-923 (P3) CONTROL: an undisturbed sweep still reports no interruption', async () => {
  // The other half of P1: a field that always said "stopped" would be just as false.
  const h = mountSweep();
  await h.sweep();
  assert.equal(h.row().interrupted, null);
  assert.equal(h.connects, h.row().targets, 'and it probed every planned target');
});

test('t-923 (P4) peerComm is the other stop switch, and it counts the same', async () => {
  const h = mountSweep();
  h.onConnect((n) => { if (n === 10) h.flipGate({ peerComm: false }); });
  await h.sweep();
  assert.equal(h.row().interrupted, 'stopped');
});

// ── 2. the producer: publishing coverage for the UI ──────────────────────────────────────────────

test('t-923 (P5) a finished sweep publishes what it covered and what it skipped', async () => {
  // Five eligible interfaces, a cap of three (t-917's bound): "we only looked at three" is now a
  // fact the sidebar can read, instead of one buried in a log row.
  const many = ['eth0', 'eth1', 'eth2', 'eth3', 'eth4']
    .map((name, i) => ({ name, address: `192.168.${10 + i}.5`, netmask: '255.255.255.0' }));
  const h = mountSweep({ interfaces: many });
  await h.sweep();
  const view = h.view();
  assert.deepEqual(view.interfaces, ['eth0', 'eth1', 'eth2']);
  assert.deepEqual(view.skipped, ['eth3', 'eth4']);
  assert.equal(view.partial, false, 'every interface it DID sweep is a /24');
  assert.equal(view.interrupted, null);
});

test('t-923 (P6) a /16 is published as partial: 254 addresses are not that subnet', async () => {
  const h = mountSweep({ interfaces: [SLASH16] });
  await h.sweep();
  assert.equal(h.view().partial, true);
  assert.equal(h.row().partial, true, 'the row and the view tell the same story');
});

test('t-923 (P7) a stop reaches the view too, not only the row', async () => {
  const h = mountSweep();
  h.onConnect((n) => { if (n === 10) h.flipGate({ emergencyStop: true }); });
  await h.sweep();
  assert.equal(h.view().interrupted, 'stopped');
});

test('t-923 (P8) a sweep whose LAYER was replaced publishes nothing (t-921 H2)', async () => {
  // The row still records it, because the row is history. The view is state belonging to the layer
  // that is gone: writing coverage into the layer that replaced it is the H2 class Ryan found, and
  // nobody is left to show it anyway.
  const h = mountSweep();
  h.onConnect((n) => { if (n === 10) h.replaceLayer(); });
  await h.sweep();
  assert.equal(h.view(), null, 'no coverage is published into a layer that did not sweep');
  assert.equal(h.row().interrupted, 'layer', 'but the row says what happened');
});

test('t-923 (P2b) a stop AND a lost layer reads as the layer, like the wave loop already does', async () => {
  // Both can be true at once (teardown flips no config switch, but an operator can press the stop
  // while Teams is being reconfigured). The loop below this fix answers `layer` first; answering
  // differently two lines apart in the same function would be a row that changes meaning with the
  // phase it was cut in.
  const h = mountSweep();
  h.onConnect((n) => { if (n === 10) { h.flipGate({ emergencyStop: true }); h.replaceLayer(); } });
  await h.sweep();
  assert.equal(h.row().interrupted, 'layer');
});

test('t-923 (P9) a sweep that found NOBODY still tells the UI — that is the sweep this card is for', async () => {
  // Measured defect: `broadcastTeamsChanged` only ran when something changed, and a sweep that
  // identified nobody changes nothing. That is exactly the sweep whose coverage the sidebar has to
  // state, so the screen would have kept showing an empty list with no line under it until some
  // unrelated event refreshed the snapshot.
  const h = mountSweep({ interfaces: [SLASH16] });
  await h.beat();
  assert.equal(h.view().partial, true, 'the sweep ran and had something to confess');
  assert.equal(h.broadcasts, 1, 'and the renderer was handed the new snapshot');
});

test('t-923 (P10) CONTROL: a beat with no peers and no sweep due tells the UI nothing', async () => {
  // The other half of P9: broadcasting on every beat would be a snapshot every fifteen seconds for
  // no news at all. The refresh is tied to a sweep having happened, not to the timer firing.
  const h = mountSweep({ lastSweepMs: NOW });
  await h.beat();
  assert.equal(h.broadcasts, 0);
  assert.equal(h.row(), undefined, 'and no sweep ran');
});

// ── 3. the boundary: the snapshot the renderer reads ─────────────────────────────────────────────

function snapshotWith({ sweep, candidates = [] }) {
  const sf = ts.createSourceFile('index.ts', SOURCE, ts.ScriptTarget.Latest, true);
  const node = sf.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === 'teamsSnapshot');
  assert.ok(node, 'teamsSnapshot must still be a top-level function declaration');
  const context = createIndexContext({
    teamLastSweep: sweep,
    currentTeamPort: 53318,
    listTeamLanInterfaces: () => [],
    teamPairing: { listCandidates: () => candidates, listPending: () => [] },
    readConfig: () => ({ teams: {} }),
    teamLink: {
      ensureSelf: () => ({ team_id: SELF, fingerprint: 'SELFFP', host_name: 'fixture' }),
      currentCodename: () => 'Self', listPeers: () => ({}), peerHasValidRoleConfirmation: () => false
    }
  });
  vm.runInContext(transpile(node.getText(sf)), context);
  return vm.runInContext('teamsSnapshot()', context);
}

test('t-923 (B1) the snapshot carries the sweep coverage the sidebar needs', () => {
  const sweep = { interfaces: ['eth0'], skipped: ['eth1'], partial: true, interrupted: null };
  // Realm boundary: values built inside the vm carry the vm's prototypes, so compare as plain data.
  assert.deepEqual(JSON.parse(JSON.stringify(snapshotWith({ sweep }).sweep)), sweep);
});

test('t-923 (B2) and carries no `sweep` field at all before the first sweep', () => {
  // Same rule as t-915's firewall: absent, never a guessed default — an invented "complete" would
  // be the very claim this card removes.
  const snapshot = snapshotWith({ sweep: null });
  assert.equal(snapshot.sweep, undefined);
  assert.ok(!Object.prototype.hasOwnProperty.call(JSON.parse(JSON.stringify(snapshot)), 'sweep'));
});

// ── 4. the decision, as a pure function ──────────────────────────────────────────────────────────

const view = (over = {}) => ({ interfaces: ['eth0'], skipped: [], partial: false, interrupted: null, ...over });

test('t-923 (D1) nothing to say about a sweep with nothing to confess', () => {
  assert.equal(sweepNotice(view()), null);
  assert.equal(sweepNotice(undefined), null, 'and nothing on an older main');
});

test('t-923 (D2) being cut short wins over every other limit', () => {
  // Precedence matters because all three can be true at once, and only this one says the sweep did
  // not finish what it planned — the limit a person can undo by releasing the stop.
  const notice = sweepNotice(view({ interrupted: 'stopped', skipped: ['eth1'], partial: true }));
  assert.equal(notice.key, 'teams.sweepInterrupted');
});

test('t-923 (D3) interfaces we never looked at are counted as swept-of-eligible', () => {
  const notice = sweepNotice(view({ interfaces: ['eth0', 'eth1', 'eth2'], skipped: ['eth3', 'eth4'] }));
  assert.equal(notice.key, 'teams.sweepSkipped');
  assert.deepEqual(notice.vars, { looked: 3, total: 5 });
});

test('t-923 (D4) the /24 bound is the last thing left to say', () => {
  assert.equal(sweepNotice(view({ partial: true })).key, 'teams.sweepPartial');
});

// ── 5. the surface ───────────────────────────────────────────────────────────────────────────────

/** The real translator over the real en.json: a missing key or a dropped {{var}} shows up as text. */
function translate(key, vars) {
  const value = key.split('.').reduce((o, k) => (o == null ? o : o[k]), EN);
  if (typeof value !== 'string') return key;
  return value.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(vars?.[name] ?? `{{${name}}}`));
}

let snapshot = null;
const STUBS = require('./teamsSidebarSectionStubs.cjs').teamsSidebarSectionStubs({
  'react-i18next': { useTranslation: () => ({ t: translate }) },
  '@/store/store': { useStore: (sel) => sel({ teamsSnapshot: snapshot }) }
});

function loadComponent() {
  const file = path.join(ROOT, 'src/renderer/src/components/TeamsSidebarSection.tsx');
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (r) => {
    if (STUBS[r]) return STUBS[r];
    if (r.startsWith('.') || r.startsWith('@')) throw new Error(`unstubbed import ${r}`);
    return require(r);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports.TeamsSidebarSection;
}
const TeamsSidebarSection = loadComponent();
const render = (next) => { snapshot = next; return renderToStaticMarkup(React.createElement(TeamsSidebarSection)); };
const base = { enabled: true, self: { team_id: SELF, codename: 'blue-otter', fingerprint: 'AA' },
  discovery: { on: true, port: 53318, interfaces: [{ name: 'eth0', address: '192.168.10.5' }] } };

/**
 * U1-U7 -> t-940 (god's decision 5): THE LINE MOVED, AND ITS CLAIM DID NOT.
 *
 * t-923 put the coverage line on the permanent surface, next to the list it limits, and that was
 * right for what it measures. What it also was, on screen, is a standing paragraph about subnets —
 * "El ultimo escaneo de red cubre 254 direcciones por interfaz de red, que puede ser menos que toda
 * tu subred" is the first thing in the operator's own screenshot, and their instruction about that
 * whole section was: "quita todo el texto ... 400000 lineas de instrucciones PARA FUNCIONES QUE NO
 * FUNCIONAN". god's call, approved explicitly rather than inferred: the coverage rides the RESULT
 * of the manual scan (t-940's "Buscar equipos"), where it is about something that just happened,
 * and nothing about subnets stands on the surface when nobody asked.
 *
 * Every case below kept its own claim — this asserts the same six states through the same decider,
 * which is the half that says what coverage MEANS. What no longer has a case is the rendering: see
 * the blind spot named in the last assertion.
 */
test('t-923 (U1-U7 -> t-940) every coverage state still says exactly what it said, off the standing surface', () => {
  const cases = [
    ['U1 a /24 is not the whole subnet', view({ partial: true }), 'teams.sweepPartial'],
    ['U2 the interface counts', view({ interfaces: ['eth0', 'eth1', 'eth2'], skipped: ['eth3', 'eth4'] }), 'teams.sweepSkipped'],
    ['U3 a stop cut it short', view({ interrupted: 'stopped' }), 'teams.sweepInterrupted'],
    ['U4 a layer swap cut it short', view({ interrupted: 'layer' }), 'teams.sweepInterrupted']
  ];
  for (const [what, v, key] of cases) {
    const notice = sweepNotice(v);
    assert.ok(notice, `${what}: still has something to confess`);
    assert.equal(notice.key, key, what);
  }
  // U2's numbers are the REAL counts, not a guess.
  assert.deepEqual(sweepNotice(view({ interfaces: ['eth0', 'eth1', 'eth2'], skipped: ['eth3', 'eth4'] })).vars,
    { looked: 3, total: 5 });
  // U6/U7: the wording can only ever say MAY. The four-locale half of that is R1/L1 below.
  for (const v of [view({ skipped: ['eth3'] }), view({ interrupted: 'stopped' })]) {
    assert.match(EN.teams[sweepNotice(v).key.split('.')[1]], /may be missing/);
  }
  // And it is NOT on the permanent surface any more.
  const html = render({ ...base, candidates: [], sweep: view({ partial: true }) });
  assert.equal(html.includes('data-teams-sweep-reach'), false,
    'no paragraph about subnets on a screen nobody asked a question on');
  // WHERE IT IS INSTEAD — RUN, not read. This was a source pin until t-940 R3, and a source pin
  // says the code is ARRANGED a certain way, never that it behaves that way. The composition now
  // lives in `scanResultLine`, so the rule is exercised instead of described.
  const covered = view({ partial: true });
  assert.deepEqual(scanResultLine('Scan finished: 1 new, 1 team(s) on the list.', sweepNotice(covered)),
    { text: 'Scan finished: 1 new, 1 team(s) on the list.', failed: false, coverage: { key: 'teams.sweepPartial' } },
    'a scan that ran carries its coverage');
  // A FAILED scan gets none: `snapshot.sweep` describes the last sweep that FINISHED, which on a
  // refused scan is an older one. Appending its reach to "the scan could not run" would answer a
  // question nobody asked with a fact about a different run.
  assert.equal(scanResultLine('!The scan could not run: emergency stop is on', sweepNotice(covered)).coverage, null);
  assert.equal(scanResultLine('!The scan could not run: emergency stop is on', sweepNotice(covered)).failed, true);
  assert.equal(scanResultLine('!x', sweepNotice(covered)).text, 'x', 'the failure marker is stripped, not rendered');
  // No note at all: no line, which is the permanent surface this card moved it off.
  assert.equal(scanResultLine('', sweepNotice(covered)), null);
  // A sweep with nothing to confess: the note stands alone.
  assert.equal(scanResultLine('Scan finished: 0 new, 0 team(s) on the list.', null).coverage, null);
});

test('t-923 (R1/L1) no locale asserts absence: all four hedge both coverage lines', () => {
  // The same defect has four translations, and en.json passing would say nothing about the other
  // three. A hedge token per language rather than a phrase, so a retranslation is free to reword as
  // long as it keeps the uncertainty this line exists to express.
  const HEDGES = { 'en.json': 'may be', 'es-AR.json': 'puede', 'ar.json': 'قد يكون', 'zh-CN.json': '可能' };
  for (const [file, hedge] of Object.entries(HEDGES)) {
    const teams = require(`../src/renderer/src/i18n/locales/${file}`).teams;
    for (const key of ['sweepInterrupted', 'sweepSkipped']) {
      assert.ok(teams[key].includes(hedge),
        `${file} ${key} must not claim a machine IS absent — the sweep only knows what it scanned`);
    }
  }
});

test('t-923 (U5) CONTROL: a complete sweep, and an older main, say nothing', () => {
  assert.doesNotMatch(render({ ...base, candidates: [], sweep: view() }), /data-teams-sweep-reach/);
  assert.doesNotMatch(render({ ...base, candidates: [] }), /data-teams-sweep-reach/);
});
