'use strict';

/**
 * t-520 stage 4 (hive/research/munder-difflin/t520-memory-fusion-jim.md §D.4; frame
 * 0.5.2 sec-05's WHOSE MEMORY panel): one chip per agent, with its avatar, over the
 * SAME lifted selection that MemoryTab's Select uses. In the Graph view the active
 * chip highlights that agent (the rest dim, as on hover; nothing disappears), and
 * "Everyone" means what the graph shows today. The List view has no "Everyone":
 * there is no merged memory file, and none is invented. MemoryTab keeps its Select.
 *
 * FusedMemoryScreen and MemoryTab run under the stage-3 hook harness; the real
 * MemoryGraphPanel is rendered with react-dom/server to check the dimming.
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
  '@shared/agentProvider': { isGodEligible: () => true },
  // t-1048: god's engine-row account picker, same source list and label helper EditAgentModal uses.
  '@shared/claudeProfiles': { accountChangeStartsNewSession: () => false },
  '@/i18n/shownAccountLabel': { shownAccountLabel: (p) => p.label },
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


const loadTs = require('./load-ts.cjs');
STATE.agents = [
  { id: 'god', name: 'Michael', character: 'michael', accent: 'lemon', isGod: true, status: 'idle' },
  { id: 'pam', name: 'Pam', character: 'pam', accent: 'rose', status: 'idle' },
  { id: 'jim', name: 'Jim', character: 'jim', accent: 'sky', status: 'idle' }
];

function mockCth(memo = {}) {
  global.window = { cth: {
    hiveMemory: async (id) => { (memo.reads = memo.reads || []).push(id); return `memory of ${id}`; },
    hiveLog: async () => [], textSearch: async () => ({ ok: true, results: [] }), searchMemory: async () => ({ ok: true, output: '' })
  } };
  return memo;
}
const graphPropsOf = (tree) => find(tree, (el) => el.type === STUBS['./MemoryGraphPanel'].MemoryGraphPanel).props;
const screen = (props) => mount(FusedMemoryScreen, { godId: 'god', view: 'graph', onView: () => {}, onWho: () => {}, ...props });
const tab = (tree, key) => find(tree, (el) => el.props['data-memory-view'] === key);
const chip = (tree, id) => find(tree, (el) => el.props['data-memory-who'] === id);
const pressed = (tree) => findAll(tree, (el) => el.props['data-memory-who'] && el.props['aria-pressed'] === true).map((el) => el.props['data-memory-who']);
const chipsPanel = (tree) => find(tree, (el) => typeof el.type === 'function' && el.type.name === 'WhoseMemoryChips');
// The chips panel is its own component: run it under the harness with the props the screen gave it.
const chipsOf = (tree) => { const p = chipsPanel(tree); return p ? mount(p.type, p.props).tree : null; };

test('Graph view, no chip picked: "Everyone" is active and the graph gets no highlight (today\'s render)', () => {
  mockCth();
  const s = screen({ view: 'graph' });
  assert.deepEqual(pressed(chipsOf(s.tree)), ['everyone']);
  assert.equal(graphPropsOf(s.tree).highlightId, undefined);
});

test('Graph view: an agent chip selects that agent through the lifted state, and the graph highlights it; Everyone clears it', () => {
  mockCth();
  const picked = [];
  const s = screen({ view: 'graph', onWho: (id) => picked.push(id) });
  chip(chipsOf(s.tree), 'pam').props.onClick();
  assert.deepEqual(picked, ['pam'], 'the chip writes the SAME state MemoryTab\'s Select writes');
  s.render({ godId: 'god', view: 'graph', onView: () => {}, onWho: (id) => picked.push(id), who: 'pam' });
  assert.equal(graphPropsOf(s.tree).highlightId, 'pam');
  assert.deepEqual(pressed(chipsOf(s.tree)), ['pam']);
  chip(chipsOf(s.tree), 'everyone').props.onClick();
  assert.deepEqual(picked, ['pam', null], 'Everyone clears the selection');
});

test('List view: no "Everyone" (no merged file is invented); chips and MemoryTab\'s Select are one state, both ways', async () => {
  const memo = mockCth();
  const picked = [];
  const s = screen({ view: 'list', onWho: (id) => picked.push(id) });
  const chips = chipsOf(s.tree);
  assert.equal(chip(chips, 'everyone'), undefined);
  assert.deepEqual(pressed(chips), ['god'], 'nothing picked: god\'s file, MemoryTab\'s own fallback');
  chip(chips, 'jim').props.onClick();
  assert.deepEqual(picked, ['jim']);
  s.render({ godId: 'god', view: 'list', onView: () => {}, onWho: (id) => picked.push(id), who: 'jim' });
  assert.deepEqual(pressed(chipsOf(s.tree)), ['jim']);
  const tabEl = find(s.tree, (el) => typeof el.type === 'function' && el.type.name === 'MemoryTab');
  assert.equal(tabEl.props.who, 'jim', 'the chip changed the file shown');
  memo.reads = []; // the screen's own one-time load of every memory (stage 2) is not MemoryTab's read
  const m = mount(tabEl.type, tabEl.props);
  await tick(); m.render();
  assert.deepEqual(memo.reads, ['jim'], 'MemoryTab reads jim\'s memory file');
  const sel = find(m.tree, (el) => typeof el.type === 'function' && el.type.name === 'Select');
  assert.equal(sel.props.value, 'jim', 'the Select shows the same agent');
  sel.props.onChange('pam');
  assert.deepEqual(picked, ['jim', 'pam'], 'the Select writes the same state back');
});

test('each agent chip carries that agent\'s avatar; Results has no chips panel', () => {
  mockCth();
  const chips = chipsOf(screen({ view: 'graph' }).tree);
  for (const a of STATE.agents) {
    const portrait = find(chip(chips, a.id), (el) => typeof el.type === 'function' && el.props.character === a.character);
    assert.ok(portrait, `${a.id} has its avatar`);
    assert.match(JSON.stringify(chip(chips, a.id).props.children), new RegExp(a.name));
  }
  const s = screen({ view: 'list' });
  tab(s.tree, 'results').props.onClick();
  s.render();
  assert.equal(chipsPanel(s.tree), undefined);
});

// ── the real graph: highlightId dims the others and removes nothing ──────────
const GRAPH_STUBS = {
  react: REACT,
  'react-i18next': STUBS['react-i18next'],
  '@/store/store': STUBS['@/store/store'],
  '@/hooks/whenVisible': STUBS['@/hooks/whenVisible'],
  './PixelBadge': STUBS['./PixelBadge'],
  './Icon': STUBS['./Icon'],
  './memoryGraph/buildGraph': loadTs('src/renderer/src/components/memoryGraph/buildGraph.ts'),
  './memoryGraph/forceLayout': loadTs('src/renderer/src/components/memoryGraph/forceLayout.ts')
};
function loadGraph() {
  const file = path.resolve(root, 'src/renderer/src/components/MemoryGraphPanel.tsx');
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: file
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => GRAPH_STUBS[r] ?? require(r));
  return mod.exports.MemoryGraphPanel;
}
const RealGraph = loadGraph();
const graphHtml = (extra) => renderToStaticMarkup(React.createElement(RealGraph, { godId: 'god', onJumpToMemory: () => {}, log: [], memories: {}, ...extra }));
const nodeOpacities = (html) => [...html.matchAll(/<g transform="translate\([^"]*\)" opacity="([\d.]+)"/g)].map((m) => Number(m[1]));

test('the real graph: no highlight renders exactly as before; a highlight dims the others and removes no node', () => {
  mockCth();
  const plain = graphHtml({});
  assert.equal(graphHtml({ highlightId: undefined }), plain, 'no chip = today\'s render, byte for byte');
  const before = nodeOpacities(plain);
  assert.equal(before.length, STATE.agents.length, 'every agent is drawn');
  assert.ok(before.every((o) => o === 1));
  const lit = nodeOpacities(graphHtml({ highlightId: 'pam' }));
  assert.equal(lit.length, before.length, 'nothing disappears');
  assert.deepEqual(lit.slice().sort(), [0.3, 0.3, 1], 'pam lit, the two others dimmed (no messages, so no neighbours)');
});

test('the Results/labels contract: WHOSE MEMORY and Everyone exist in all four locales; the office graph gets no highlight', () => {
  for (const loc of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const d = JSON.parse(read(`src/renderer/src/i18n/locales/${loc}.json`)).commandCenter.memoryViews;
    assert.ok(d.whose && d.everyone, loc);
  }
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json')).commandCenter.memoryViews;
  assert.deepEqual([en.whose, en.everyone], ['Whose memory', 'Everyone'], 'the frame\'s labels');
  const cc = read('src/renderer/src/components/CommandCenterPanel.tsx');
  assert.match(cc, /\{tab === 'graph' && skin !== 'professional' && \(\s*<MemoryGraphPanel\s+godId=\{agent\.id\}\s+onJumpToMemory=\{\(id\) => \{ setSelectedMemoryAgent\(id\); setTab\('memory'\); \}\}\s+\/>/, 'office graph unchanged, no highlight');
  assert.match(cc, /\{tab === 'memory' && skin !== 'professional' && \(\s*<MemoryTab godId=\{agent\.id\} who=\{selectedMemoryAgent \?\? undefined\} onWho=\{setSelectedMemoryAgent\} \/>/, 'office MemoryTab unchanged, Select kept');
});
