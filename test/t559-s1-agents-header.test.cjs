'use strict';

/**
 * t-559 stage 1 (Nicolás's markup 2026-09-12-nicolas-monitor-to-agents-page.png, red;
 * plan hive/research/munder-difflin/t559-agents-page-plan-kelly.md H1/H2/H8/H9/H10):
 * under Pro, the monitor tab becomes the "Agents" page. Its header row is the title,
 * the SAME live subtitle, a search box that filters the roster rows, and add agent.
 * The sidebar's AGENTS label opens that page, and the rail item is named "Agents".
 * Office (Chill) is byte-identical, and so is every other Pro screen's title.
 *
 * CommandCenterPanel and FullscreenTerminal are RENDERED: a hook harness runs the
 * component (so its state really changes when the search box is typed into), and
 * react-dom/server serialises the tree. The stub maps follow t551 (the god panel)
 * and t508 (the focus view). The Office pins are sha256 of renders taken with this
 * same harness on 04f8a98, before this stage.
 *
 * NOT PROVEN here: how it looks. Nobody has seen it rendered in the app.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.join(__dirname, '..');
const CC = path.join(root, 'src/renderer/src/components/CommandCenterPanel.tsx');
const FT = path.join(root, 'src/renderer/src/components/FullscreenTerminal.tsx');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ── the hook harness (t551's), with a re-render after an interaction ─────────

let H = null;
const hook = (n) => (...a) => (H ? H[n] : React[n])(...a);
const REACT = Object.assign({}, React, { useState: hook('useState'), useEffect: hook('useEffect'), useLayoutEffect: hook('useEffect'), useCallback: hook('useCallback'), useMemo: hook('useMemo'), useRef: hook('useRef') });
REACT.default = REACT;
const realSetInterval = global.setInterval;
global.setInterval = (...a) => { const h = realSetInterval(...a); if (h && h.unref) h.unref(); return h; };
const anyAsync = new Proxy({}, { get: () => async () => [] });
if (typeof globalThis.localStorage === 'undefined') globalThis.localStorage = { getItem: () => null, setItem: () => {} };
global.window = { cth: anyAsync, localStorage: globalThis.localStorage, addEventListener() {}, removeEventListener() {} };
global.document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible', hidden: false };
// FullscreenTerminal's effects schedule reflows; the harness runs effects, so give them no-ops.
global.requestAnimationFrame = () => 0;
global.cancelAnimationFrame = () => {};
if (typeof global.ResizeObserver === 'undefined') global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

/** A component mounted with fake hooks. `render()` settles it (effects included) and
 *  can be called again after a setter fired, keeping the same state slots. */
function mount(Comp, props) {
  const slots = [], effects = []; let i = 0, e = 0, dirty = false;
  const fake = { useState(init) { const k = i++; if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init; return [slots[k], (v) => { const n = typeof v === 'function' ? v(slots[k]) : v; if (!Object.is(n, slots[k])) { slots[k] = n; dirty = true; } }]; },
    useCallback: (f) => f, useMemo: (f) => f(), useRef(v) { const k = i++; if (!(k in slots)) slots[k] = { current: v }; return slots[k]; },
    useEffect(fn, deps) { const k = e++, prev = effects[k]; if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) effects[k] = { fn, deps, run: true, cleanup: prev && prev.cleanup }; } };
  const render = () => {
    for (let n = 0; n < 10; n++) {
      dirty = false; i = 0; e = 0; H = fake;
      let tree;
      try { tree = Comp(props); } finally { H = null; }
      for (const ef of effects) if (ef && ef.run) { ef.run = false; if (ef.cleanup) ef.cleanup(); ef.cleanup = ef.fn() || undefined; }
      if (!dirty) return tree;
    }
    throw new Error('render loop');
  };
  return { render };
}

/** Every element in a tree (unrendered component elements keep their own props). */
function findAll(node, pred, out = []) {
  if (Array.isArray(node)) { for (const c of node) findAll(c, pred, out); return out; }
  if (!node || typeof node !== 'object' || !node.props) return out;
  if (pred(node)) out.push(node);
  for (const v of Object.values(node.props)) if (v && typeof v === 'object') findAll(v, pred, out);
  return out;
}

function transpile(file, source) {
  return ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  }).outputText;
}
function load(file, source, stubs) {
  const mod = { exports: {} };
  const req = (r) => {
    if (stubs[r]) return stubs[r];
    if (r.startsWith('.') || r.startsWith('@')) throw new Error(`unstubbed import ${r}`);
    return require(r);
  };
  new Function('module', 'exports', 'require', transpile(file, source))(mod, mod.exports, req);
  return mod.exports;
}
const mutant = (file, from, to) => {
  const src = fs.readFileSync(file, 'utf8');
  assert.ok(src.includes(from), `mutant anchor must exist: ${from.slice(0, 60)}`);
  return src.replace(from, to);
};

// ── fixtures: a god and two workers ──────────────────────────────────────────

const GOD = { id: 'god', name: 'Michael', isGod: true, character: 'michael', accent: 'coral', description: 'runs the floor', cwd: '/w/hive', status: 'idle', action: 'awaiting', ptyId: 'p0' };
const JIM = { id: 'w1', name: 'Jim', character: 'jim', accent: 'sky', description: 'growth hacker', model: 'claude-opus-5', cwd: '/w/a', status: 'idle', ptyId: 'p1' };
const PAM = { id: 'w2', name: 'Pam', character: 'pam', accent: 'mint', description: 'designer', model: 'claude-fable-5', cwd: '/w/b', status: 'working', ptyId: 'p2' };

const calls = [];
const STATE = {
  // t-805: one shared table of what CommandCenterPanel imports, so a new VALUE import in the
  // panel is ONE edit there instead of eighteen here (and t805-panel-stub-coverage catches it
  // the moment it is added). Spread FIRST: every entry below still overrides it.
  ...require('./commandCenterPanelStubs.cjs').PANEL_STUBS,
  agents: [GOD, JIM, PAM], restorableAgents: [], archivedAgents: [], selectedId: 'god', toolCounts: {},
  triggerHistoryVisibleIds: [], webhookTriggers: [], ccTabRequest: null, fullscreenAgentId: 'god', addAgentOpen: false,
  messageQueues: {}, drafts: {}, freeflowEnabled: false, hasGroqKey: false,
  setIdeOpen() {}, updateAgent() {}, pushFeed() {}, requestCommandCenterTab() {}, select() {}, setFullscreen() {},
  setAddAgentOpen: (v) => calls.push(['setAddAgentOpen', v]), openGodTab: (k) => calls.push(['openGodTab', k]),
  setAgentNote() {}, reorderAgents() {}, removeRestorableAgent() {}, refocusFullscreen() {}
};
const useStore = (selector) => (typeof selector === 'function' ? selector(STATE) : STATE);
useStore.getState = () => STATE;

let SKIN = 'office';
const marker = (name) => () => React.createElement('i', { 'data-stub': name });
const passthrough = (tag) => (props) => React.createElement(tag, { title: props.title }, props.children ?? props.label ?? null);
const nothing = () => null;
const COMMON = {
  react: REACT,
  'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
  'react-dom': { createPortal: () => null },
  '@/store/store': { useStore, triggerHistoryVisible: () => false },
  '@/design/skin': { useAppSkin: () => SKIN },
  '@/i18n/useDirection': { useRtl: () => false },
  '@/i18n/platformCopy': { osVariant: () => 'Mac', holdKeyVariant: () => 'Mac' },
  '@/hooks/usePtyParser': { usePtyParser: () => () => {} },
  '@/hooks/whenVisible': { whenVisible: (f) => f },
  '@shared/imeGuard': { isComposingKey: () => false },
  '@/scene/office/pickableCast': { drawnCharacterFor: (_t, a) => a.character },
  './terminalRecovery': { terminalInstanceKey: (id) => String(id) },
  './PixelBadge': { PixelBadge: passthrough('span') },
  './PixelButton': { PixelButton: passthrough('button') },
  './Icon': { Icon: (p) => React.createElement('i', { 'data-icon': p.name }) },
  './SpritePortrait': { SpritePortrait: nothing },
  './KnightRiderInfoCard': { KnightRiderInfoCard: nothing, hasKnightRiderCard: () => false },
  './PtyTerminalView': { PtyTerminalView: nothing },
  './MessageQueueComposer': { MessageQueueComposer: nothing },
  './DeleteAgentModal': { DeleteAgentModal: nothing },
  './RecoverAgentModal': { RecoverAgentModal: nothing },
  './StuckBanner': { StuckBanner: marker('StuckBanner') }
};
const CC_STUBS = Object.assign({}, COMMON, {
  '@/hooks/useTelemetry': { useFleetTelemetry: () => ({ breakers: {}, samples: {}, spark: {}, rate: {}, lastTool: {} }), isBreakerArmed: () => false, totalTokens: () => 0, fleetTokenTotal: () => 0 },
  '@/hooks/useTerminalTails': { useTerminalTails: () => ({}) },
  './terminalPool': { acquireTerminal: () => {}, disposeTerminal: () => {}, resetTerminal: () => {} },
  './terminalFontSize': { DEFAULT_TERMINAL_FONT_SIZE: 12, MAX_TERMINAL_FONT_SIZE: 40, MIN_TERMINAL_FONT_SIZE: 8, getTerminalFontSize: () => 12, setTerminalFontSize: () => {}, useTerminalFontSize: () => 12 }, // t-644: the header row's zoom
  './PixelPanel': { PixelPanel: passthrough('div') },
  './ProPageHeader': { ProPageHeader: (p) => React.createElement('div', Object.fromEntries(Object.entries(p).filter(([k]) => k.startsWith('data-'))), p.title, p.subtitle, p.children) }, // t-582: CommandCenterPanel's new local import
  './feedScrollAnchor': { AT_TOP_THRESHOLD_PX: 4, wasAtTop: () => true, nextFeedScrollTop: () => 0 }, // t-669: pure scroll-anchor math, never invoked under SSR
  './AgentChip': { AgentChip: marker('AgentChip') },
  './TasksKanban': { TasksKanban: marker('TasksKanban'), parseTasks: () => [], taskCounts: () => ({ todo: 0, doing: 0, blocked: 0, done: 0 }), waitsOnHuman: () => false, POLL_MS: 5000, useHiveTasks: () => [] },
  './AskMeTab': { AskMeTab: nothing },
  './triggers/TriggersTab': { TriggersTab: marker('TriggersTab') },
  './triggers/TriggerHistoryTab': { TriggerHistoryTab: nothing },
  './WorkersTab': { WorkersTab: marker('WorkersTab') },
  // t-709 S2: CommandCenterPanel imports it now (the Equipo page shows the Teams UI that already
  // exists). FT_STUBS below has had it since t-704; this is the CC map's own copy — two loaders,
  // two maps, and only the one whose component gained the import needed the line.
  './TeamsSidebarSection': { TeamsSidebarSection: () => null },
  // t-772: CommandCenterPanel's Teams switch now consumes its result through this helper, so the
  // panel imports it as a VALUE and every harness that loads the panel needs it resolvable. The
  // REAL module, not a stub: it is pure (no React, no window), so it costs nothing and cannot lie.
  '@/teams/applyChange': require('./load-ts.cjs')('src/renderer/src/teams/applyChange.ts'),
  './SkillsTab': { SkillsTab: nothing },
  './MemoryGraphPanel': { MemoryGraphPanel: nothing, topicTotalOf: () => 0, topicsOf: () => [] },
  './restoreArchivedAgent': { restoreArchivedLive: async () => ({ ok: true }) },
  './ProEffectNote': { ProEffectNote: nothing },
  './BlockedBanner': { BlockedBanner: nothing },
  '@shared/agentRole': { roleForHiveSpawn: () => '' },
  '@shared/agentProvider': { isGodEligible: () => true },
  '@/store/config': {
    buildSpawnCommand: () => '', decodeProviderModel: () => null, encodeProviderModel: () => '',
    inferAgentProvider: () => 'claude', isClaudeProvider: () => true, modelProvidersForAgent: () => [],
    modelsForProvider: () => [], providerCanResume: () => false, providerPreset: () => ({ id: 'claude', label: 'Claude', supportsModel: true }),
    tokenizeCommand: () => [], AGENT_PROVIDER_PRESETS: []
  }
});

let seq = 0;
/** The god panel on `tab`, mounted: { html(), tree(), rerender() }. */
function panel(skin, tab, source = fs.readFileSync(CC, 'utf8')) {
  SKIN = skin;
  STATE.ccTabRequest = { tab, seq: ++seq };
  const exp = load(CC, source, CC_STUBS);
  const m = mount(exp.CommandCenterPanel, { agent: GOD, fullscreen: true });
  let tree = m.render();
  return {
    exports: exp,
    tree: () => tree,
    rerender: () => { tree = m.render(); return tree; },
    html: () => { SKIN = skin; return renderToStaticMarkup(tree); }
  };
}
/** Expand the (unrendered) AgentsPageHeader element one level, to reach its input and button. */
function headerParts(p) {
  const [el] = findAll(p.tree(), (n) => typeof n.props.onQuery === 'function');
  assert.ok(el, 'the Agents page header element must be in the tree');
  const inner = el.type(el.props);
  const [input] = findAll(inner, (n) => n.type === 'input');
  const [add] = findAll(inner, (n) => typeof n.props.onClick === 'function');
  return { el, input, add };
}
const typeQuery = (p, q) => { headerParts(p).input.props.onChange({ target: { value: q } }); p.rerender(); };

/** Office's god panel on the monitor tab, and Pro's tasks screen: the two renders
 *  this stage must NOT change. Same harness, same fixtures. */
function officeHashes(source) {
  return {
    officeFloor: sha(panel('office', 'floor', source).html()),
    proTasks: sha(panel('professional', 'tasks', source).html())
  };
}
const OFFICE_PINS = {
  officeFloor: 'a03ab98971f9a04440d46980fe71725a5322b4bd610bce7d02a43ec176e068db',
  // t-566 S1: Pro Tasks now draws its own header row (TasksHeaderRow), re-taken with officeHashes() on that tree.
  proTasks: 'f4e3e0c4952c8ee7bea56b78e62a2188f3d5f9edf53ecc221a338b787a38db96'
};

// ── Pro: the header row ──────────────────────────────────────────────────────

test('Pro monitor tab: the Agents header has the title, the live subtitle, the search box and add agent', () => {
  const html = panel('professional', 'floor').html();
  assert.match(html, /data-agents-header/);
  assert.ok(html.includes('commandCenter.agentsPage.title'), 'the title is "Agents"');
  assert.ok(html.includes('commandCenter.screenSubtitle.floor'), 'the SAME live subtitle as before (N agents · T tok)');
  const input = html.match(/<input data-agents-search="true"[^>]*>/);
  assert.ok(input, 'the search box is in the header');
  for (const attr of ['type="search"', 'placeholder="commandCenter.agentsPage.search"', 'aria-label="commandCenter.agentsPage.search"', 'value=""']) {
    assert.ok(input[0].includes(attr), `search box: ${attr}`);
  }
  assert.ok(html.includes('fullscreenTerminal.addAgent'), 'add agent is in the header');
  assert.ok(!html.includes('commandCenter.tabs.floor'), 'the generic "monitor" title is replaced, not doubled');
});

test('Pro: add agent opens the SAME Add flow as the roster "+" (setAddAgentOpen(true))', () => {
  const p = panel('professional', 'floor');
  calls.length = 0;
  headerParts(p).add.props.onClick();
  assert.deepEqual(calls, [['setAddAgentOpen', true]]);
});

/** The roster ROWS' names, read from each row's name button (the dispatch box's
 *  suggested-owner <option>s also carry the names, and must NOT be filtered). */
const rowNames = (html) => [...html.matchAll(/cursor:pointer;padding:0;font-family:var\(--cth-font-ui\);font-size:12px;color:var\(--cth-ink-900\)">([^<]*?)(?:commandCenter\.godTag)?<\/button>/g)].map((m) => m[1]);

test('Pro: typing in the search filters the roster rows; totals still count everyone', () => {
  const p = panel('professional', 'floor');
  // t-559 S4: under Pro god is the orchestrator card, so the grid shows the workers only.
  assert.deepEqual(rowNames(p.html()), ['Jim', 'Pam'], 'all worker cards shown at first');
  typeQuery(p, 'JIM');
  assert.deepEqual(rowNames(p.html()), ['Jim'], 'only the match stays');
  assert.match(p.html(), /<option value="w2">Pam<\/option>/, 'the suggested-owner picker still lists everyone');
  typeQuery(p, 'designer');
  assert.deepEqual(rowNames(p.html()), ['Pam'], 'the description matches too');
  const src = fs.readFileSync(CC, 'utf8');
  assert.match(src, /const sumTokens = fleetTokenTotal\(agents, samples\);/, 'the fleet total is over the whole roster');
  assert.match(src, /for \(const a of agents\) \{\n    const s = samples\[a\.id\];/, 'the fleet band too');
});

test('Pro: a search with no match says so instead of an empty list', () => {
  const p = panel('professional', 'floor');
  typeQuery(p, 'zzz');
  const html = p.html();
  assert.ok(html.includes('commandCenter.agentsPage.noMatch'));
  assert.deepEqual(rowNames(html), []);
});

test('agentMatchesQuery: case-insensitive over name, description and model; blank matches all', () => {
  const { agentMatchesQuery: m } = panel('professional', 'floor').exports;
  assert.equal(m(JIM, ''), true);
  assert.equal(m(JIM, '   '), true);
  assert.equal(m(JIM, 'jI'), true);
  assert.equal(m(JIM, 'GROWTH'), true);
  assert.equal(m(JIM, 'opus'), true);
  assert.equal(m(PAM, 'opus'), false);
  assert.equal(m({ name: 'X', description: 'y' }, 'z'), false, 'no model is fine');
});

// ── Office and the other Pro screens: unchanged ──────────────────────────────

test('Office (Chill) monitor tab is BYTE-IDENTICAL to 04f8a98, and has no Agents header', () => {
  const html = panel('office', 'floor').html();
  assert.ok(!html.includes('data-agents-header') && !html.includes('commandCenter.agentsPage'));
  assert.equal(sha(html), OFFICE_PINS.officeFloor);
});

test('Pro Tasks is BYTE-IDENTICAL to its pin (its own header row since t-566 S1; no Agents header)', () => {
  assert.equal(sha(panel('professional', 'tasks').html()), OFFICE_PINS.proTasks);
});

// ── the sidebar entry and the rail name ──────────────────────────────────────

const FT_STUBS = Object.assign({}, COMMON, {
  '@/design/theme': { useAppTheme: () => 'light', toggleAppTheme() {} },
  // t-773 phase 2: the theme toggles mirror into config.terminalTheme through this hook
  // instead of a bare `void`. Stubbed quiet — this harness is about markup, not the mirror,
  // whose own three outcomes live in t773-terminal-theme-mirror.test.cjs.
  '@/design/useTerminalThemeMirror': { useTerminalThemeMirror: () => ({ notice: undefined, mirror() {} }) },
  '@/hooks/useRestoreTeam': { useRestoreTeam: () => ({ restoring: false, autoRestoring: false, restoreTeam() {} }) },
  '@/freeflow/recorder': { useFreeflow: () => ({ targetAgentId: null, status: 'idle', error: null }), freeflowRecorder: { toggle() {} } },
  '@shared/fork': { FORK_NAME: 'MSPC' },
  '@shared/claudeProfiles': { agentAccountLabel: () => null },
  '@/i18n/shownAccountLabel': { shownAccountLabel: (p) => p.label, shownAgentAccountLabel: () => null }, // t-590 S16
  '@/scene/office/portraitArt': { PORTRAIT_W: 16 },
  '@/realtime/CostHud': { CostHud: nothing },
  './terminalFontSize': { useTerminalFontSize: () => 13 },
  './terminalPool': { useHasTerminalDraft: () => false, disposeTerminal() {}, reflowTerminal() {}, notifyThemeChangeAll() {},
  './terminalFontSize': { DEFAULT_TERMINAL_FONT_SIZE: 12, MAX_TERMINAL_FONT_SIZE: 40, MIN_TERMINAL_FONT_SIZE: 8, getTerminalFontSize: () => 12, setTerminalFontSize: () => {}, useTerminalFontSize: () => 12 }, // t-644: the header row's zoom
    clearTerminalDraft: () => '', dismissTerminalPicker() {}, terminalAutomationBlockFor: () => null },
  './AgentControlStrip': { AgentControlStrip: nothing },
  './CommandCenterPanel': { CommandCenterPanel: nothing, GLOBAL_NAV_TABS: [{ key: 'floor', icon: 'floor', labelKey: 'commandCenter.tabs.floor' }, { key: 'tasks', icon: 'check', labelKey: 'commandCenter.tabs.tasks' }, { key: 'human', icon: 'ask', labelKey: 'commandCenter.tabs.human' }, { key: 'triggers', icon: 'clock', labelKey: 'commandCenter.tabs.triggers' }] }, // t-576: + triggers; t-588: + human
  './TasksKanban': { useHiveTasks: () => [], waitsOnHuman: () => false },
  './EditAgentModal': { EditAgentModal: nothing },
  './RealtimeMichaelToggle': { RealtimeMichaelToggle: nothing },
  './UpdateBadge': { UpdateBadge: nothing },
  './TeamsSidebarSection': { TeamsSidebarSection: nothing }
});
function sidebar(skin, source = fs.readFileSync(FT, 'utf8')) {
  SKIN = skin;
  const { FullscreenTerminal } = load(FT, source, FT_STUBS);
  const tree = mount(FullscreenTerminal, { config: null }).render();
  return { tree, html: () => { SKIN = skin; return renderToStaticMarkup(tree); } };
}
const entryOf = (tree) => findAll(tree, (n) => n.props['data-agents-page-entry'] !== undefined)[0];

test('Pro sidebar: the AGENTS label opens the Agents page (god\'s monitor tab)', () => {
  const s = sidebar('professional');
  const entry = entryOf(s.tree);
  assert.ok(entry, 'the entry button wraps the AGENTS label');
  // A native <button type="button">: the button role, focus, and Enter/Space come with it.
  assert.equal(entry.type, 'button');
  assert.equal(entry.props.type, 'button');
  assert.equal(entry.props['aria-label'], 'commandCenter.agentsPage.open', 'an accessible name');
  assert.equal(entry.props.className, 'cth-hoverable', 'the shared hover state');
  assert.equal(entry.props.disabled, false);
  calls.length = 0;
  entry.props.onClick();
  assert.deepEqual(calls, [['openGodTab', 'floor']]);
  assert.match(s.html(), /<button type="button" data-agents-page-entry="true" title="commandCenter\.agentsPage\.open"[^>]*><span[^>]*>commandCenter\.agents<\/span><\/button>/);
});

test('Pro sidebar: the "+" beside the label still only adds an agent, and is not inside the entry', () => {
  const s = sidebar('professional');
  const plus = findAll(s.tree, (n) => n.props['aria-label'] === 'agentStrip.addAgent')[0];
  assert.ok(plus, 'the "+" is still there');
  calls.length = 0;
  plus.props.onClick();
  assert.deepEqual(calls, [['setAddAgentOpen', true]], 'the "+" adds an agent and never opens the page');
  assert.equal(findAll(entryOf(s.tree), (n) => n.props['aria-label'] === 'agentStrip.addAgent').length, 0,
    'the "+" is a sibling of the entry, so a click on it cannot reach the entry');
});

test('Pro sidebar: with no god the entry is disabled, like the rail', () => {
  const saved = { agents: STATE.agents, focus: STATE.fullscreenAgentId };
  STATE.agents = [JIM, PAM];
  STATE.fullscreenAgentId = 'w1'; // with no god, a worker is the one in focus
  try {
    const entry = entryOf(sidebar('professional').tree);
    assert.ok(entry, 'the entry still renders');
    assert.equal(entry.props.disabled, true);
    assert.equal(entry.props.title, 'fullscreenTerminal.noGodForNav');
  } finally { STATE.agents = saved.agents; STATE.fullscreenAgentId = saved.focus; }
});

test('Pro rail (t-596): the duplicate monitor/Agents item is gone; the AGENTES header opens the Agents page, other items keep their names', () => {
  const html = sidebar('professional').html();
  // t-596 removed the old duplicate monitor rail item (which the rail labelled
  // agentsPage.title); the Agents page is now reached only via the AGENTES section header.
  assert.ok(!html.includes('commandCenter.tabs.floor'));
  assert.ok(!html.includes('commandCenter.agentsPage.title'), 'the floor/monitor rail item is removed');
  assert.ok(html.includes('commandCenter.agentsPage.open'), 'the AGENTES header still opens the Agents page');
  assert.ok(html.includes('commandCenter.tabs.tasks'));
});

test('Pro rail (t-596): folding hides the nav sections but keeps the terminal item, the AGENTES header and the aria-controls region', () => {
  const KEY = 'cth.fullscreen.navSectionsCollapsed';
  // expanded (default localStorage returns null): the Work/Memory micro-labels render.
  const open = sidebar('professional').html();
  assert.ok(open.includes('fullscreenTerminal.navGroupWork'), 'the section group micro-labels show when expanded');
  assert.ok(open.includes('fullscreenTerminal.commandCenter'), 'the Command center item is present');
  // folded: localStorage says the sections are collapsed.
  const orig = globalThis.localStorage.getItem;
  globalThis.localStorage.getItem = (k) => (k === KEY ? '1' : null);
  try {
    const shut = sidebar('professional').html();
    assert.ok(!shut.includes('fullscreenTerminal.navGroupWork'), 'the sections are hidden when folded');
    assert.ok(shut.includes('fullscreenTerminal.commandCenter'), 'the terminal/Command center item stays');
    assert.ok(shut.includes('id="cth-nav-sections"'), 'the aria-controls region container remains');
    assert.ok(shut.includes('commandCenter.agentsPage.open'), 'the AGENTES header stays reachable when folded');
  } finally {
    globalThis.localStorage.getItem = orig;
  }
});

/** The rail button whose label is `key` (the i18n stub renders keys). */
const railItem = (tree, key) => findAll(tree, (n) => n.type === 'button' && [].concat(n.props.children).flat(Infinity).includes(key))[0];

test('Pro rail (t-576, Nicolás): the triggers item reads "Automations", its screen\'s own header key, and still opens the triggers tab', () => {
  const s = sidebar('professional');
  const html = s.html();
  assert.ok(html.includes('triggersTab.automations'), 'the Automations screen header key (es "Automatizaciones")');
  assert.ok(!html.includes('commandCenter.tabs.triggers'), 'the old "disparadores" label is replaced, not doubled');
  const item = railItem(s.tree, 'triggersTab.automations');
  assert.ok(item, 'the rail item carries the new label');
  calls.length = 0;
  item.props.onClick();
  assert.deepEqual(calls, [['openGodTab', 'triggers']], 'the same tab as before: same id, same click');
});

test('Pro rail (t-588, Kelly\'s BLOCK item 1): the human item reads "Inbox", its screen\'s own header key, still opens the SAME human tab, and keeps its ask-me waiting badge', () => {
  const s = sidebar('professional');
  const html = s.html();
  assert.ok(html.includes('inboxScreen.title'), "the Inbox screen's own header key (es \"Bandeja de entrada\")");
  assert.ok(!html.includes('commandCenter.tabs.human'), 'the old "ask me" rail label is replaced, not doubled');
  const item = railItem(s.tree, 'inboxScreen.title');
  assert.ok(item, 'the rail item carries the new label');
  calls.length = 0;
  item.props.onClick();
  assert.deepEqual(calls, [['openGodTab', 'human']], 'the same tab as before: same id, same click');
  // t-533's own badge condition (`tb.key === 'human' && railWaitingCount > 0`) is untouched by
  // the rename — verified structurally here (this harness's waitsOnHuman stub is hardcoded
  // false, so it can never render a non-zero count to observe); the REAL non-zero-count
  // render is t533-askme-badge-channel-lines.test.cjs's own job, unaffected by this rename
  // (confirmed still green).
  assert.match(fs.readFileSync(FT, 'utf8'), /tb\.key === 'human' && railWaitingCount > 0 && \(/, "the badge's own condition still names 'human', not a renamed key");
});

test('CONTROL (t-588): without the human branch the Pro rail says "ask me" again', () => {
  const html = sidebar('professional', mutant(FT, "tb.key === 'human' ? 'inboxScreen.title' : ", '')).html();
  assert.ok(html.includes('commandCenter.tabs.human') && !html.includes('inboxScreen.title'));
});

test('Office sidebar: no entry button and no renamed rail (Office has no rail)', () => {
  const html = sidebar('office').html();
  assert.ok(!html.includes('data-agents-page-entry') && !html.includes('commandCenter.agentsPage'));
  assert.ok(!html.includes('triggersTab.automations'), 't-576: Office never shows the Pro rail label');
  assert.ok(!html.includes('inboxScreen.title'), 't-588: Office never shows the Pro rail label either');
});

// ── NEGATIVE CONTROLS: each check above goes red on the bug it guards ─────────

test('CONTROL: without the floor branch, Pro keeps the old "monitor" title and no search', () => {
  const html = panel('professional', 'floor', mutant(CC, "tab === 'floor' ? (", 'false ? (')).html();
  assert.ok(!html.includes('data-agents-header'));
  assert.ok(html.includes('commandCenter.tabs.floor'));
});

test('CONTROL: without the filter, the search changes nothing (the filter test would fail)', () => {
  const p = panel('professional', 'floor', mutant(CC, 'agents.filter((a) => agentMatchesQuery(a, agentQuery))', 'agents'));
  typeQuery(p, 'jim');
  assert.ok(p.html().includes('>Pam'));
});

test('CONTROL: with the filter ungated, it would be Office\'s code path too (the gate is what keeps Office out)', () => {
  const src = mutant(CC, "const shownAgents = skin === 'professional' ? ", 'const shownAgents = true ? ');
  assert.ok(src.includes('const shownAgents = true ? agents.filter'));
  assert.ok(fs.readFileSync(CC, 'utf8').includes("const shownAgents = skin === 'professional' ? agents.filter((a) => agentMatchesQuery(a, agentQuery)) : agents;"));
});

test('CONTROL: an entry that opened the wrong tab is caught', () => {
  const entry = entryOf(sidebar('professional', mutant(FT, "onClick={() => openGodTab('floor')}", "onClick={() => openGodTab('tasks')}")).tree);
  calls.length = 0;
  entry.props.onClick();
  assert.notDeepEqual(calls, [['openGodTab', 'floor']]);
});

test('CONTROL (t-576): without the triggers branch the Pro rail says "disparadores" again', () => {
  const html = sidebar('professional', mutant(FT, "tb.key === 'triggers' ? 'triggersTab.automations' : ", '')).html();
  assert.ok(html.includes('commandCenter.tabs.triggers') && !html.includes('triggersTab.automations'));
});

module.exports = { officeHashes };
