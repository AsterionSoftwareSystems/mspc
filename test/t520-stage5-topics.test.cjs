'use strict';

/**
 * t-520 stage 5 (hive/research/munder-difflin/t520-memory-fusion-jim.md §D.5; frame
 * 0.5.2 sec-05's TOPICS panel): in the Graph view, a counter and one card per shown
 * topic, from topicsOf, the SAME extractTopics call and cap the header counts. Each
 * card shows the topic and the agents who share it; the frame's snippet and
 * "Pinned" badge have no data behind them, so neither is drawn. A card highlights
 * its topic in the graph (the topic layer is drawn while it is highlighted);
 * picking an agent clears it.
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


// This file uses the REAL topic functions and a t() that shows its params, so the
// header's number can be read and compared with the TOPICS counter.
const BG = loadTs('src/renderer/src/components/memoryGraph/buildGraph.ts');
STUBS['./MemoryGraphPanel'].topicsOf = BG.topicsOf;
STUBS['./MemoryGraphPanel'].topicTotalOf = BG.topicTotalOf;
// Changed in place: the module under test already holds this stub object.
STUBS['react-i18next'].useTranslation = () => ({ t: (key, o) => (o ? `${key}${JSON.stringify(o)}` : key) });

const MEMORIES = {
  god: '## 2026-09-12 — Paper order\n**closing time** notes',
  pam: '## 2026-09-11 — Paper order\n**closing time**\n**front desk**',
  jim: '## 2026-09-10 — paper order\n**front desk**'
};
// 30 more topics shared by pam and jim, so the total (33) is past the graph's cap
// (24 shown): the counter must show the TOTAL, as the header does.
const EXTRA = Array.from({ length: 30 }, (_, i) => `**shared item ${i}**`).join('\n');
MEMORIES.pam += '\n' + EXTRA;
MEMORIES.jim += '\n' + EXTRA;
const topicsExpected = BG.topicsOf(MEMORIES);

function mockTopicCth() {
  global.window = { cth: {
    hiveMemory: async (id) => MEMORIES[id] ?? '',
    hiveLog: async () => [], textSearch: async () => ({ ok: true, results: [] }), searchMemory: async () => ({ ok: true, output: '' })
  } };
}
const topicScreen = async (props = {}) => {
  mockTopicCth();
  const s = mount(FusedMemoryScreen, { godId: 'god', view: 'graph', onView: () => {}, onWho: () => {}, ...props });
  await tick(); s.render();
  return s;
};
const panelOf = (tree) => { const p = chipsPanel(tree); return p ? mount(p.type, p.props).tree : null; };
const topicsPanel = (tree) => find(panelOf(tree), (el) => typeof el.type === 'function' && el.type.name === 'TopicsPanel');
const topicsTree = (tree) => { const p = topicsPanel(tree); return p ? mount(p.type, p.props).tree : null; };
const headerNumber = (tree) => JSON.parse(find(tree, (el) => 'data-memory-counts' in el.props).props.children.replace('commandCenter.memoryHeader', '')).topics;

test('COHERENCE: the TOPICS counter is the header\'s number and the graph\'s total, from the same cache', async () => {
  const s = await topicScreen();
  const counter = find(topicsTree(s.tree), (el) => 'data-topic-total' in el.props).props.children;
  assert.ok(topicsExpected.total > topicsExpected.topics.length, 'the total is past the cap, so the counter cannot be the card count');
  assert.equal(counter, topicsExpected.total);
  assert.equal(counter, headerNumber(s.tree), 'the counter and the header can never disagree');
  assert.equal(counter, BG.buildGraph(STATE.agents, [], { showTopics: true, memories: MEMORIES }).topicTotal);
});

test('one card per shown topic, in order: the topic and the agents who share it, nothing invented', async () => {
  const s = await topicScreen();
  const cards = findAll(topicsTree(s.tree), (el) => el.props['data-topic']);
  assert.deepEqual(cards.map((c) => c.props['data-topic']), topicsExpected.topics.map((tp) => tp.id));
  const names = Object.fromEntries(STATE.agents.map((a) => [a.id, a.name]));
  cards.forEach((c, i) => {
    const kids = [].concat(c.props.children).filter(Boolean);
    assert.equal(kids.length, 2, 'label + agents only: no snippet, no Pinned badge (no data behind them)');
    assert.equal(kids[0].props.children, topicsExpected.topics[i].label);
    assert.equal(kids[1].props.children, topicsExpected.topics[i].agentIds.map((id) => names[id]).join(', '));
  });
});

test('a card highlights its topic in the graph; again clears it; picking an agent clears it too', async () => {
  const picked = [];
  const props = { onWho: (id) => picked.push(id) };
  const s = await topicScreen(props);
  const id = topicsExpected.topics[0].id;
  find(topicsTree(s.tree), (el) => el.props['data-topic'] === id).props.onClick();
  s.render();
  assert.equal(graphPropsOf(s.tree).highlightId, id);
  assert.equal(find(topicsTree(s.tree), (el) => el.props['data-topic'] === id).props['aria-pressed'], true);
  find(topicsTree(s.tree), (el) => el.props['data-topic'] === id).props.onClick();
  s.render();
  assert.equal(graphPropsOf(s.tree).highlightId, undefined, 'clicking it again clears it');
  find(topicsTree(s.tree), (el) => el.props['data-topic'] === id).props.onClick();
  s.render();
  chip(panelOf(s.tree), 'pam').props.onClick();
  assert.deepEqual(picked, ['pam']);
  s.render({ godId: 'god', view: 'graph', onView: () => {}, ...props, who: 'pam' });
  assert.equal(graphPropsOf(s.tree).highlightId, 'pam', 'the agent pick replaced the topic highlight');
});

test('TOPICS sits in the Graph view only (as in the frame), and not before the memories have loaded', async () => {
  mockTopicCth();
  const early = mount(FusedMemoryScreen, { godId: 'god', view: 'graph', onView: () => {}, onWho: () => {} });
  assert.equal(topicsPanel(early.tree), undefined, 'nothing before the load, never a confident 0');
  const list = await topicScreen({ view: 'list' });
  assert.equal(topicsPanel(list.tree), undefined);
  const s = await topicScreen();
  tab(s.tree, 'results').props.onClick();
  s.render();
  assert.equal(chipsPanel(s.tree), undefined);
});

test('the state cue is t-517c\'s: ring and weight change, not fill alone (chips and topic cards)', async () => {
  const s = await topicScreen({ who: 'pam' });
  const on = chip(panelOf(s.tree), 'pam').props.style, off = chip(panelOf(s.tree), 'jim').props.style;
  assert.notEqual(on.boxShadow, off.boxShadow);
  assert.notEqual(on.fontWeight, off.fontWeight);
  const id = topicsExpected.topics[0].id;
  find(topicsTree(s.tree), (el) => el.props['data-topic'] === id).props.onClick();
  s.render();
  const cards = findAll(topicsTree(s.tree), (el) => el.props['data-topic']);
  const onC = cards.find((c) => c.props['aria-pressed']).props.style, offC = cards.find((c) => !c.props['aria-pressed']).props.style;
  assert.notEqual(onC.boxShadow, offC.boxShadow);
  assert.notEqual(onC.fontWeight, offC.fontWeight);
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


test('the real graph: a topic highlight draws the topic layer and lights that topic and its agents; an unknown id lights nothing', () => {
  mockTopicCth();
  const id = topicsExpected.topics[0].id;
  const html = graphHtml({ memories: MEMORIES, highlightId: id });
  const ops = nodeOpacities(html);
  assert.ok(ops.length > STATE.agents.length, 'the topic layer is drawn while a topic is highlighted');
  const sharers = topicsExpected.topics[0].agentIds.length;
  assert.equal(ops.filter((o) => o === 1).length, 1 + sharers, 'the topic and the agents who share it stay lit');
  assert.ok(ops.some((o) => o === 0.3), 'the rest dim');
  const unknown = nodeOpacities(graphHtml({ memories: MEMORIES, highlightId: 'topic:not here' }));
  assert.ok(unknown.every((o) => o === 1), 'an id that is not drawn dims nothing');
  assert.equal(graphHtml({ memories: MEMORIES }), graphHtml({ memories: MEMORIES, highlightId: undefined }), 'no highlight: as before');
});
