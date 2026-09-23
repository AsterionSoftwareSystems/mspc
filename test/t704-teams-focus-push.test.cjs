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
// t-772: the teardown became a guarded, retrying object instead of a straight line of calls,
// so the slice of index.ts this harness evaluates now reaches for `teamTeardown` and
// `teardownFailureSummary`. The REAL ones from the module that owns them — a stub here would
// quietly turn 'every closer ran' into 'nothing ran', which is what this test is about.
const { LayerTeardown, teardownFailureSummary } = loadTs('src/main/teamlink/layer.ts');
const transpile = (source) => ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.CommonJS,
  jsx: ts.JsxEmit.ReactJSX
}}).outputText;

test('t704: start and stop push their completed Teams snapshots', () => {
  const source = read('src/main/index.ts');
  const ast = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  const names = ['stopTeamLink', 'teamsSnapshot', 'broadcastTeamsChanged', 'startTeamLink'];
  const bodies = names.map((name) => {
    const node = ast.statements.find((entry) => ts.isFunctionDeclaration(entry) && entry.name?.text === name);
    assert.ok(node, `missing ${name}`);
    return node.getText(ast);
  }).join('\n');

  const pushed = [];
  const self = { team_id: 'self', fingerprint: 'fp', codename: 'Self', host_name: 'fixture' };
  const context = vm.createContext({
    TEAM_DEFAULT_PORT: 53318,
    STATUS_FEATURE: 'agent-capabilities-v1',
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
    sessionForTransportRestart: (pairing, enabled) => enabled ? pairing?.snapshotSession?.() : undefined,
    TeamStatusStore: class { view() { return undefined; } },
    Discovery: class { start() {} stop() {} },
    startPairingServer: () => ({ close() {} }),
    AbortController,
    app: { getVersion: () => 'fixture', getPath: () => '/NOT-ACCESSED' },
    hostname: () => 'fixture',
    process: { platform: 'linux' },
    readConfig: () => ({ teams: { autoRoute: false } }),
    registerTeamRoutingExtension,
    teamTeardown: new LayerTeardown(),
    teardownFailureSummary,
    hive: { root: () => '', appendLog() {}, setRouteExtension() {} },
    console,
    allWindows: [{ isDestroyed: () => false, webContents: {
      isDestroyed: () => false,
      send(channel, snapshot) { pushed.push({ channel, snapshot }); }
    }}]
  });

  vm.runInContext(transpile(
    'let teamLink=null, teamPairing=null, teamDiscovery=null, teamPairingServer=null, teamLinkAbort=null, teamStatus=null, teamStatusTimer=null, teamDelivery=null, teamWorkflows=null, teamPipeline=null; let currentTeamPort=53318, teamLinkGeneration=0;\n'
    // t-772: the layer grew these, and startTeamLink/stopTeamLink/teamsSnapshot all touch them.
    + 'let teamOffload=null, teamConvergence=null, teamTransfers=null, teamQuarantine=null;\n'
    + 'let teamsStopFailure=null, teamsStartFailure=null;\n'
    // t-800a: the local C7 review desk is a module-level handle like the rest, and stopTeamLink
    // clears it, so the slice this harness evaluates reads it on every teardown.
    + 'let teamReviewDesk=null;\n' + bodies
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
