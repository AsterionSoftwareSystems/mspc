'use strict';

/**
 * t-520 stage 3 (hive/research/munder-difflin/t520-memory-fusion-jim.md §D.3): the
 * Pro Memory screen gains a third view, Results. The header's ONE search box fires
 * BOTH existing engines (window.cth.textSearch and window.cth.searchMemory) and
 * lists each engine's results under its own label. Nothing is removed: those are
 * MemoryTab's two searches, moved out as they were, and MemoryTab (the List view
 * and the office skin) still renders both sections plus the memory file.
 *
 * FusedMemoryScreen and MemoryTab are called by hand under a tiny hook harness
 * (no DOM here), so the test types, presses Enter and clicks; react-dom/server
 * renders the Results body to check what a person reads.
 *
 * NOT PROVEN here: how it looks. Nobody has seen it rendered in the app.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

// Hooks go to the harness while one is driving a component, else to real React.
let H = null;
const hook = (name) => (...a) => (H ? H[name] : React[name])(...a);
const REACT = Object.assign({}, React, {
  useState: hook('useState'), useEffect: hook('useEffect'), useLayoutEffect: hook('useEffect'),
  useCallback: hook('useCallback'), useMemo: hook('useMemo'), useRef: hook('useRef')
});
REACT.default = REACT;

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const passthrough = (tag) => (props) => React.createElement(tag, null, props.children ?? props.label ?? null);
const nothing = () => null;

let graphProps = null;
const STATE = {
  // t-805: one shared table of what CommandCenterPanel imports, so a new VALUE import in the
  // panel is ONE edit there instead of eighteen here (and t805-panel-stub-coverage catches it
  // the moment it is added). Spread FIRST: every entry below still overrides it.
  ...require('./commandCenterPanelStubs.cjs').PANEL_STUBS,
  agents: [], restorableAgents: [], archivedAgents: [], selectedId: 'god',
  triggerHistoryVisibleIds: [], setIdeOpen: () => {}, updateAgent: () => {}, pushFeed: () => {},
  ccTabRequest: null, requestCommandCenterTab: () => {}, webhookTriggers: []
};
const useStore = (selector) => (typeof selector === 'function' ? selector(STATE) : STATE);
useStore.getState = () => STATE;

const STUBS = {
  react: REACT,
  'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
  '@/i18n/useDirection': { useRtl: () => false },
  '@/hooks/usePtyParser': { usePtyParser: () => () => {} },
  '@/hooks/useTelemetry': { useFleetTelemetry: () => ({ breakers: {}, samples: {} }), isBreakerArmed: () => false, totalTokens: () => 0, fleetTokenTotal: () => 0 },
  './terminalPool': { acquireTerminal: () => {}, disposeTerminal: () => {}, resetTerminal: () => {} },
  './terminalFontSize': { DEFAULT_TERMINAL_FONT_SIZE: 12, MAX_TERMINAL_FONT_SIZE: 40, MIN_TERMINAL_FONT_SIZE: 8, getTerminalFontSize: () => 12, setTerminalFontSize: () => {}, useTerminalFontSize: () => 12 }, // t-644: the header row's zoom
  './TerminalZoomControl': { TerminalZoomControl: () => null },
  './terminalRecovery': { terminalInstanceKey: (id) => String(id) },
  './PixelPanel': { PixelPanel: passthrough('div') },
  './PixelBadge': { PixelBadge: passthrough('span') },
  './PixelButton': { PixelButton: passthrough('button') },
  './SpritePortrait': { SpritePortrait: nothing },
  './KnightRiderInfoCard': { KnightRiderInfoCard: nothing, hasKnightRiderCard: () => false },
  './ProPageHeader': { ProPageHeader: (p) => React.createElement('div', Object.fromEntries(Object.entries(p).filter(([k]) => k.startsWith('data-'))), p.title, p.subtitle, p.children) }, // t-582: CommandCenterPanel's new local import
  './feedScrollAnchor': { AT_TOP_THRESHOLD_PX: 4, wasAtTop: () => true, nextFeedScrollTop: () => 0 }, // t-669: pure scroll-anchor math, never invoked under SSR
  './AgentChip': { AgentChip: nothing },
  '@/scene/office/pickableCast': { drawnCharacterFor: (_theme, a) => a.character },
  './PtyTerminalView': { PtyTerminalView: nothing },
  './MessageQueueComposer': { MessageQueueComposer: nothing },
  './TasksKanban': { TasksKanban: nothing, parseTasks: () => [], taskCounts: () => ({ todo: 0, doing: 0, blocked: 0, done: 0 }), waitsOnHuman: () => false, POLL_MS: 5000, useHiveTasks: () => [] },
  './AskMeTab': { AskMeTab: nothing },
  '@/hooks/whenVisible': { whenVisible: (f) => f },
  '@/hooks/useTerminalTails': { useTerminalTails: () => ({}) }, // t-532: the Pro card tails
  './triggers/TriggersTab': { TriggersTab: nothing },
  './triggers/TriggerHistoryTab': { TriggerHistoryTab: nothing },
  './WorkersTab': { WorkersTab: nothing },
  './SkillsTab': { SkillsTab: nothing },
  './MemoryGraphPanel': { MemoryGraphPanel: (props) => { graphProps = props; return React.createElement('div', { 'data-stub': 'graph' }); }, topicTotalOf: () => 0, topicsOf: () => ({ topics: [], total: 0 }) }, // t-520 s2: the header count
  './DeleteAgentModal': { DeleteAgentModal: nothing },
  './restoreArchivedAgent': { restoreArchivedLive: async () => ({ ok: true }) }, // t-549: the ARCHIVED list's restore
  './RecoverAgentModal': { RecoverAgentModal: nothing }, // t-524: god's recover…
  './StuckBanner': { StuckBanner: nothing }, // t-524 banner
  // t-709 S2: CommandCenterPanel now imports it (the Equipo page shows the Teams UI that
  // already exists instead of a second copy of it). Stubbed to nothing: no assertion in this
  // file is about Teams, and without the stub the harness dies on the unresolved import.
  './TeamsSidebarSection': { TeamsSidebarSection: () => null },
  // t-772: CommandCenterPanel's Teams switch now consumes its result through this helper, so the
  // panel imports it as a VALUE and every harness that loads the panel needs it resolvable. The
  // REAL module, not a stub: it is pure (no React, no window), so it costs nothing and cannot lie.
  '@/teams/applyChange': require('./load-ts.cjs')('src/renderer/src/teams/applyChange.ts'),
  './ProEffectNote': { ProEffectNote: nothing },
  './Icon': { Icon: nothing },
  './BlockedBanner': { BlockedBanner: nothing }, // 4c32a3b (t-517a/b) imports it
  '@/store/store': { useStore, triggerHistoryVisible: () => false },
  '@shared/agentRole': { roleForHiveSpawn: () => '' },
  // t-1048: god's own engine row gained an account picker (this file's STUBS is separate from any PANEL_STUBS spread elsewhere -- see t520-stage1's note).
  '@shared/claudeProfiles': { accountChangeStartsNewSession: () => false, ACCOUNT_DEFAULT: 'default' },
  '@/i18n/shownAccountLabel': { shownAccountLabel: (p) => p.label },
  '@shared/agentProvider': { isGodEligible: () => true },
  '@shared/imeGuard': { isComposingKey: () => false },
  '@/i18n/platformCopy': { osVariant: () => 'Mac', holdKeyVariant: () => 'Mac' },
  '@/design/skin': { useAppSkin: () => 'professional' },
  '@/store/config': {
    buildSpawnCommand: () => '', decodeProviderModel: () => null, encodeProviderModel: () => '',
    inferAgentProvider: () => 'claude', isClaudeProvider: () => true, modelProvidersForAgent: () => [],
    modelsForProvider: () => [], providerPreset: () => ({ id: 'claude', label: 'Claude' }),
    tokenizeCommand: () => [], AGENT_PROVIDER_PRESETS: []
  }
};

function loadTsx(relativePath) {
  const file = path.resolve(root, relativePath);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (request) => (STUBS[request] ? STUBS[request] : require(request));
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}



// The Graph view's poll starts a real interval; never let one keep the run alive.
const realSetInterval = global.setInterval;
global.setInterval = (...a) => { const h = realSetInterval(...a); if (h && h.unref) h.unref(); return h; };

const { FusedMemoryScreen } = loadTsx('src/renderer/src/components/CommandCenterPanel.tsx');

function mount(Comp, props) {
  const slots = [], effects = [];
  let i = 0, e = 0, dirty = false, tree = null;
  const fake = {
    useState(init) {
      const k = i++;
      if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init;
      return [slots[k], (v) => { const n = typeof v === 'function' ? v(slots[k]) : v; if (!Object.is(n, slots[k])) { slots[k] = n; dirty = true; } }];
    },
    useCallback: (f) => f,
    useMemo: (f) => f(),
    useRef(v) { const k = i++; if (!(k in slots)) slots[k] = { current: v }; return slots[k]; },
    useEffect(fn, deps) {
      const k = e++, prev = effects[k];
      if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) effects[k] = { fn, deps, run: true, cleanup: prev && prev.cleanup };
    }
  };
  const render = (p = props) => {
    props = p;
    for (let n = 0; n < 10; n++) {
      dirty = false; i = 0; e = 0;
      H = fake;
      try { tree = Comp(props); } finally { H = null; }
      for (const ef of effects) if (ef && ef.run) { ef.run = false; if (ef.cleanup) ef.cleanup(); ef.cleanup = ef.fn() || undefined; }
      if (!dirty) return tree;
    }
    throw new Error('render loop');
  };
  render();
  return { render, get tree() { return tree; } };
}

function findAll(node, pred, out = []) {
  if (Array.isArray(node)) { for (const n of node) findAll(n, pred, out); return out; }
  if (!node || typeof node !== 'object' || !node.props) return out;
  if (pred(node)) out.push(node);
  findAll(node.props.children, pred, out);
  return out;
}
const find = (tree, pred) => findAll(tree, pred)[0];
const tick = () => new Promise((r) => setImmediate(r));

let calls;
function mockCth() {
  calls = [];
  global.window = {
    cth: {
      textSearch: async (q) => { calls.push(['text', q]); return { ok: true, results: [{ source: 'agents/pam/memory.md', excerpt: 'pam keeps the paper order' }] }; },
      searchMemory: async (q) => { calls.push(['semantic', q]); return { ok: true, output: 'pam: paper order (0.91)' }; },
      hiveMemory: async () => '',
      hiveLog: async () => []
    }
  };
}

const screen = (view = 'list', onView = () => {}) => mount(FusedMemoryScreen, { godId: 'god', view, onView, onWho: () => {} });
const box = (tree) => find(tree, (el) => el.type === 'input' && 'data-memory-search' in el.props);
const tab = (tree, key) => find(tree, (el) => el.props['data-memory-view'] === key);
const selectedView = (tree) => find(tree, (el) => el.props['data-memory-view'] && el.props['aria-selected'] === true).props['data-memory-view'];
const engine = (tree, name) => find(tree, (el) => el.props['data-results-engine'] === name);

test('the header\'s one box fires BOTH engines with the same query and opens Results', async () => {
  mockCth();
  const s = screen('list');
  box(s.tree).props.onChange({ target: { value: '  paper order ' } });
  s.render();
  box(s.tree).props.onKeyDown({ key: 'Enter' });
  await tick();
  s.render();
  assert.deepEqual(calls.sort(), [['semantic', 'paper order'], ['text', 'paper order']], 'one Enter, each engine once, trimmed');
  assert.equal(selectedView(s.tree), 'results');
});

test('Results lists each engine\'s results under its own label (the labels MemoryTab uses)', async () => {
  mockCth();
  const s = screen('graph');
  box(s.tree).props.onChange({ target: { value: 'paper' } });
  s.render();
  box(s.tree).props.onKeyDown({ key: 'Enter' });
  await tick();
  s.render();
  const text = renderToStaticMarkup(engine(s.tree, 'text'));
  const semantic = renderToStaticMarkup(engine(s.tree, 'semantic'));
  assert.match(text, /commandCenter\.textSearch/);
  assert.match(text, /agents\/pam\/memory\.md/);
  assert.match(text, /pam keeps the paper order/);
  assert.doesNotMatch(text, /pam: paper order/, 'the semantic answer is not under the text label');
  assert.match(semantic, /commandCenter\.semanticSearch/);
  assert.match(semantic, /pam: paper order \(0\.91\)/);
  assert.doesNotMatch(semantic, /agents\/pam\/memory\.md/, 'the text hits are not under the semantic label');
});

test('an empty box fires neither engine and does not leave the current view', async () => {
  mockCth();
  const s = screen('list');
  box(s.tree).props.onKeyDown({ key: 'Enter' });
  box(s.tree).props.onChange({ target: { value: '   ' } });
  s.render();
  box(s.tree).props.onKeyDown({ key: 'Enter' });
  await tick();
  s.render();
  assert.deepEqual(calls, []);
  assert.equal(selectedView(s.tree), 'list');
});

test('Results is a view, not a tab: it never moves the tab; Graph and List close it and move the tab as before', () => {
  mockCth();
  const moved = [];
  const s = screen('list', (v) => moved.push(v));
  tab(s.tree, 'results').props.onClick();
  s.render();
  assert.equal(selectedView(s.tree), 'results');
  assert.deepEqual(moved, [], 'opening Results leaves the tab alone');
  tab(s.tree, 'list').props.onClick();
  s.render();
  assert.equal(selectedView(s.tree), 'list', 'List closes Results even though the tab was already memory');
  tab(s.tree, 'results').props.onClick();
  s.render();
  tab(s.tree, 'graph').props.onClick();
  assert.deepEqual(moved, ['list', 'graph']);
  s.render({ godId: 'god', view: 'graph', onView: (v) => moved.push(v), onWho: () => {} });
  tab(s.tree, 'results').props.onClick();
  s.render();
  assert.equal(selectedView(s.tree), 'results');
  s.render({ godId: 'god', view: 'list', onView: (v) => moved.push(v), onWho: () => {} });
  assert.equal(selectedView(s.tree), 'list', 'a tab change from outside (the rail) closes Results');
});

test('the log poll still runs only while the Graph view is up, not behind Results', () => {
  mockCth();
  const live = new Set();
  const [si, ci] = [global.setInterval, global.clearInterval];
  global.setInterval = () => { const id = Symbol('poll'); live.add(id); return id; };
  global.clearInterval = (id) => live.delete(id);
  try {
    const s = screen('graph');
    assert.equal(live.size, 1, 'Graph polls');
    tab(s.tree, 'results').props.onClick();
    s.render();
    assert.equal(live.size, 0, 'Results (entered from Graph) does not');
  } finally { global.setInterval = si; global.clearInterval = ci; }
});

test('nothing is removed: List is MemoryTab with both searches and the memory file, and each of its boxes still runs its own engine', async () => {
  mockCth();
  const html = renderToStaticMarkup(React.createElement(FusedMemoryScreen, { godId: 'god', view: 'list', onView: () => {}, onWho: () => {} }));
  for (const k of ['commandCenter.textSearch', 'commandCenter.semanticSearch', 'commandCenter.memoryFile']) assert.ok(html.includes(k), k);
  const s = screen('list');
  const tabEl = find(s.tree, (el) => typeof el.type === 'function' && el.type.name === 'MemoryTab');
  const m = mount(tabEl.type, tabEl.props);
  const inputs = () => findAll(m.tree, (el) => el.type === 'input');
  assert.deepEqual(inputs().map((el) => el.props.placeholder), ['commandCenter.textSearchPlaceholder', 'commandCenter.semanticPlaceholder']);
  inputs()[0].props.onChange({ target: { value: 'order' } });
  m.render();
  inputs()[0].props.onKeyDown({ key: 'Enter' });
  await tick();
  m.render();
  assert.deepEqual(calls, [['text', 'order']], 'the text box runs only text search');
  assert.match(renderToStaticMarkup(find(m.tree, (el) => el.props.title === 'commandCenter.textSearch')), /pam keeps the paper order/);
  inputs()[1].props.onChange({ target: { value: 'order' } });
  m.render();
  inputs()[1].props.onKeyDown({ key: 'Enter' });
  await tick();
  m.render();
  assert.deepEqual(calls, [['text', 'order'], ['semantic', 'order']], 'the semantic box runs only semantic search');
  assert.match(renderToStaticMarkup(find(m.tree, (el) => el.props.title === 'commandCenter.semanticSearch')), /pam: paper order/);
});

test('the Results segment and the box are labelled in all four locales; the office skin is untouched', () => {
  for (const loc of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const d = JSON.parse(read(`src/renderer/src/i18n/locales/${loc}.json`)).commandCenter.memoryViews;
    assert.ok(d.results && d.searchPlaceholder, loc);
  }
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json')).commandCenter.memoryViews;
  assert.equal(en.results, 'Results', 'the label the frame shows');
  const s = screen('list');
  assert.equal(tab(s.tree, 'results').props.children, 'commandCenter.memoryViews.results');
  assert.equal(box(s.tree).props.placeholder, 'commandCenter.memoryViews.searchPlaceholder');
  const cc = read('src/renderer/src/components/CommandCenterPanel.tsx');
  assert.match(cc, /\{tab === 'memory' && skin !== 'professional' && \(\s*<MemoryTab godId=\{agent\.id\} who=\{selectedMemoryAgent \?\? undefined\} onWho=\{setSelectedMemoryAgent\} \/>/);
  assert.equal((cc.match(/<FusedMemoryScreen/g) || []).length, 1);
});
