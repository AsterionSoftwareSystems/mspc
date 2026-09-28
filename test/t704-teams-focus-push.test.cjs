'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { registerTeamRoutingExtension } = loadTs('src/main/teamlink/routing.ts');
const { teamModuleVarPrelude } = require('./indexTeamModuleVars.cjs');
const { ftBindings } = require('./fullscreenTerminalStubs.cjs');
// t-772: the teardown became a guarded, retrying object instead of a straight line of calls,
// so the slice of index.ts this harness evaluates now reaches for `teamTeardown` and
// `teardownFailureSummary`. The REAL ones from the module that owns them — a stub here would
// quietly turn 'every closer ran' into 'nothing ran', which is what this test is about.
const { LayerTeardown, teardownFailureSummary } = loadTs('src/main/teamlink/layer.ts');
// t-805 rebase onto 302ebae9c: startTeamLink now calls sessionForTransportRestart, a top-level
// IMPORT rather than a module handle — so the derived prelude cannot supply it (deriving `let
// sessionForTransportRestart = null` would turn a call into 'not a function'). The REAL one, for
// the same reason as the teardown above: it decides whether a restart keeps the pairing session.
const { sessionForTransportRestart } = loadTs('src/main/teamlink/pairing.ts');
// Same class: startTeamLink announces this capability on the gateway, so the slice reads the
// REAL constant — a fixture string here would let a rename drift past this harness unnoticed.
const { STATUS_FEATURE } = loadTs('src/main/teamlink/status.ts');
const transpile = (source) => ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.CommonJS,
  jsx: ts.JsxEmit.ReactJSX
}}).outputText;

test('t704: start and stop push their completed Teams snapshots', () => {
  const source = read('src/main/index.ts');
  const ast = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  // t-915: startTeamLink measures the Windows firewall rule on every start. The REAL function, so
  // this fixture (platform 'linux') also pins that a Linux start never probes and never pushes an
  // extra snapshot — the exact `pushed` lists below would grow if it did.
  const names = ['stopTeamLink', 'teamsSnapshot', 'broadcastTeamsChanged', 'startTeamLink', 'refreshTeamFirewall'];
  const bodies = names.map((name) => {
    const node = ast.statements.find((entry) => ts.isFunctionDeclaration(entry) && entry.name?.text === name);
    assert.ok(node, `missing ${name}`);
    return node.getText(ast);
  }).join('\n');

  const pushed = [];
  const self = { team_id: 'self', fingerprint: 'fp', codename: 'Self', host_name: 'fixture' };
  const context = vm.createContext({
    TEAM_DEFAULT_PORT: 53318,
    // t-889: `teamsSnapshot` now reports which LAN interfaces discovery is announcing on, and it
    // calls the `listLanInterfaces` import to do it. Per indexTeamModuleVars.cjs, imports are the
    // harness's job (a derived `let` would turn the call into 'not a function'), and a fixed list
    // keeps this file deterministic — the real one answers differently on every machine.
    listTeamLanInterfaces: () => [{ name: 'eth0', address: '192.0.2.10' }],
    TeamLink: class {
      ensureSelf() { return self; }
      // t-772 R2: startTeamLink now refuses to build any transport until the identity it is about
      // to announce is DURABLY persisted (a provisional one used to go on the wire and change
      // later). `{ ok: true }` is the healthy store this test's fixture has always implied — the
      // refusal path has its own coverage in the t-772 suite, and is not what this file measures.
      durableSelf() { return { ok: true, record: self }; }
      currentCodename() { return 'Self'; }
      listPeers() { return {}; }
    },
    PairingState: class { listCandidates() { return []; } listPending() { return []; } },
    TeamStatusStore: class { view() { return undefined; } },
    Discovery: class { start() {} stop() {} },
    startPairingServer: () => ({ close() {} }),
    AbortController,
    // t-921: startTeamLink now arms the presence beat (a 15s interval plus the first beat's own
    // delay). INERT on purpose: this file measures the snapshots a start and a stop push, and a
    // real timer would fire the beat into a vm context that has no `runPresenceBeat` — and, if it
    // did, would dial a subnet from a unit test. The beat has its own harness in
    // t921-presence-wiring, which slices it and drives it with the transport faked.
    // The two constants the arming reads; imports are the harness's job (indexTeamModuleVars.cjs).
    PRESENCE_BEAT_MS: 15_000,
    FIRST_BEAT_DELAY_MS: 2_000,
    setInterval: () => ({ unref() {} }),
    clearInterval: () => {},
    setTimeout: () => ({ unref() {} }),
    clearTimeout: () => {},
    app: { getVersion: () => 'fixture', getPath: () => '/NOT-ACCESSED' },
    hostname: () => 'fixture',
    process: { platform: 'linux' },
    readConfig: () => ({ teams: { autoRoute: false } }),
    registerTeamRoutingExtension,
    sessionForTransportRestart,
    STATUS_FEATURE,
    teamTeardown: new LayerTeardown(),
    teardownFailureSummary,
    hive: { root: () => '', appendLog() {}, setRouteExtension() {} },
    console,
    allWindows: [{ isDestroyed: () => false, webContents: {
      isDestroyed: () => false,
      send(channel, snapshot) { pushed.push({ channel, snapshot }); }
    }}]
  });

  // t-805: DERIVED from index.ts, not hand-written. The list this replaces fell behind the layer
  // three times (teamsStopFailure, teamTeardown, teamReviewDesk), and each time the ReferenceError
  // surfaced only in a gate's full suite — this file is in nobody's focused set.
  // `teamTeardown` is skipped because the context below injects the REAL LayerTeardown.
  vm.runInContext(transpile(
    teamModuleVarPrelude({ values: { currentTeamPort: '53318', teamLinkGeneration: '0' }, skip: ['teamTeardown'] })
    + bodies
  ), context);

  vm.runInContext('startTeamLink({enabled:true, discovery:false})', context);
  assert.deepEqual(pushed.map(({ channel, snapshot }) => [channel, snapshot.enabled]), [
    ['teams:changed', true]
  ]);

  vm.runInContext('startTeamLink({enabled:false})', context);
  assert.deepEqual(pushed.map(({ channel, snapshot }) => [channel, snapshot.enabled]), [
    ['teams:changed', true],
    ['teams:changed', false]
  ]);
});

test('t704: the fullscreen roster rail mounts the shared Teams section', () => {
  const noop = () => {};
  const marker = function TeamsSidebarSection() { return null; };
  const state = new Proxy({
    agents: [{ id: 'god-fixture', isGod: true, ptyId: 'fake-pty', cwd: '/fixture', name: 'Michael' }],
    restorableAgents: [], fullscreenAgentId: 'god-fixture', addAgentOpen: false
  }, { get: (target, key) => key in target ? target[key] : noop });
  const useStore = (selector) => selector(state);
  useStore.getState = () => state;
  const jsx = (type, props) => ({ type, props });
  const base = {
    // t-814: FullscreenTerminal's imports by NAME, from the shared table, so its next import is
    // one edit there instead of a guess here. What follows is what THIS rail decides.
    ...ftBindings(),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, noop],
    useEffect: noop, useMemo: (fn) => fn(), useRef: (current) => ({ current }),
    useStore, triggerHistoryVisible: () => false,
    useTranslation: () => ({ t: (key) => key }),
    useAppSkin: () => 'professional', useAppTheme: () => 'light',
    useHiveTasks: () => [], waitsOnHuman: () => false, useRtl: () => false,
    useRestoreTeam: () => ({ restoring: false, autoRestoring: false, restoreTeam: noop }),
    useTerminalFontSize: () => 14, usePtyParser: () => noop,
    GLOBAL_NAV_TABS: [], PORTRAIT_W: 18,
    shownAgentAccountLabel: () => '', TeamsSidebarSection: marker
  };
  const exports = {};
  const requireMock = (id) => id === 'react/jsx-runtime'
    ? { jsx, jsxs: jsx, Fragment: 'Fragment' }
    : new Proxy(base, { get: (target, key) => key in target ? target[key] : String(key) });
  vm.runInNewContext(transpile(read('src/renderer/src/components/FullscreenTerminal.tsx')), {
    exports, require: requireMock, console, localStorage: { getItem: () => null }
  });

  const tree = exports.FullscreenTerminal({ config: null });
  const nodes = [];
  (function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object' || !node.props) return;
    nodes.push(node);
    visit(node.props.children);
  })(tree);

  assert.equal(tree.props.style.position, 'fixed');
  assert.equal(tree.props.style.inset, 0);
  assert.equal(tree.props.style.zIndex, 250);
  const rails = nodes.filter((node) => node.type === 'aside');
  assert.equal(rails.length, 1);
  assert.equal(nodes.filter((node) => node.type === marker).length, 1);
});
