'use strict';

/**
 * t-574 (Nicolás, 2026-09-13-nicolas-michael-strip-*.png): the agent strip (Michael's AgentChip + auto / IDE /
 * recover…) sat on top of pages that are not an agent. Under Pro it is gone from the seven: preguntame (human),
 * memoria, grafo, Agentes (floor), actividad, skills, trabajadores (workers). Their page title row stays.
 *  - terminal, Michael's own view, keeps the whole strip, so auto / IDE / recover… stay reachable.
 *  - Disparadores (triggers) and Tareas already had none under Pro (t-551, t-566 S1).
 *  - t-574b (Nicolás: "sí, sacala también del historial"): historial (trigger-history) is the eighth.
 *  - Office is byte-identical on the seven: its renders equal those of the source without t-574's edits.
 *
 * CommandCenterPanel is RENDERED with t551's harness (hook harness + stub map, copied verbatim).
 *
 * NOT PROVEN here: how it looks in the app.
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
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

let H = null;
const hook = (n) => (...a) => (H ? H[n] : React[n])(...a);
const REACT = Object.assign({}, React, { useState: hook('useState'), useEffect: hook('useEffect'), useLayoutEffect: hook('useEffect'), useCallback: hook('useCallback'), useMemo: hook('useMemo'), useRef: hook('useRef') });
REACT.default = REACT;
const realSetInterval = global.setInterval;
global.setInterval = (...a) => { const h = realSetInterval(...a); if (h && h.unref) h.unref(); return h; };
const anyAsync = new Proxy({}, { get: () => async () => [] });
global.window = { cth: anyAsync, addEventListener() {}, removeEventListener() {} };
global.document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible', hidden: false };

let SKIN = 'office';
let HISTORY = false; // t-574b: the store's triggerHistoryVisible, true for historial's render only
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

const marker = (name) => () => React.createElement('i', { 'data-stub': name });
const passthrough = (tag) => (props) => React.createElement(tag, null, props.children ?? props.label ?? null);
const nothing = () => null;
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
  './AgentChip': { AgentChip: marker('AgentChip') },
  '@/scene/office/pickableCast': { drawnCharacterFor: (_theme, a) => a.character },
  './PtyTerminalView': { PtyTerminalView: nothing },
  './MessageQueueComposer': { MessageQueueComposer: nothing },
  './TasksKanban': { TasksKanban: marker('TasksKanban'), parseTasks: () => [], taskCounts: () => ({ todo: 0, doing: 0, blocked: 0, done: 0 }), waitsOnHuman: () => false, POLL_MS: 5000, useHiveTasks: () => [] },
  './AskMeTab': { AskMeTab: nothing },
  '@/hooks/whenVisible': { whenVisible: (f) => f },
  '@/hooks/useTerminalTails': { useTerminalTails: () => ({}) },
  './triggers/TriggersTab': { TriggersTab: marker('TriggersTab') },
  './triggers/TriggerHistoryTab': { TriggerHistoryTab: nothing },
  './WorkersTab': { WorkersTab: marker('WorkersTab') },
  './SkillsTab': { SkillsTab: nothing },
  './MemoryGraphPanel': { MemoryGraphPanel: nothing },
  './DeleteAgentModal': { DeleteAgentModal: nothing },
  './restoreArchivedAgent': { restoreArchivedLive: async () => ({ ok: true }) },
  './RecoverAgentModal': { RecoverAgentModal: nothing },
  './StuckBanner': { StuckBanner: marker('StuckBanner') },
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
  './BlockedBanner': { BlockedBanner: nothing },
  '@/store/store': { useStore, triggerHistoryVisible: () => HISTORY },
  '@shared/agentRole': { roleForHiveSpawn: () => '' },
  // t-1048: god's own engine row gained an account picker.
  '@shared/claudeProfiles': { accountChangeStartsNewSession: () => false, ACCOUNT_DEFAULT: 'default' },
  '@/i18n/shownAccountLabel': { shownAccountLabel: (p) => p.label },
  '@shared/agentProvider': { isGodEligible: () => true },
  '@shared/imeGuard': { isComposingKey: () => false },
  '@/i18n/platformCopy': { osVariant: () => 'Mac', holdKeyVariant: () => 'Mac' },
  '@/design/skin': { useAppSkin: () => SKIN },
  '@/store/config': {
    buildSpawnCommand: () => '', decodeProviderModel: () => null, encodeProviderModel: () => '',
    inferAgentProvider: () => 'claude', isClaudeProvider: () => true, modelProvidersForAgent: () => [],
    modelsForProvider: () => [], providerPreset: () => ({ id: 'claude', label: 'Claude' }),
    tokenizeCommand: () => [], AGENT_PROVIDER_PRESETS: []
  }
};

/** Load CommandCenterPanel from `source` (the real file unless a control hands in a mutant). */
function loadPanel(source = fs.readFileSync(CC, 'utf8')) {
  const out = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: CC
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => (STUBS[r] ? STUBS[r] : require(r)));
  return mod.exports.CommandCenterPanel;
}

function mount(Comp, props) {
  const slots = [], effects = []; let i = 0, e = 0, dirty = false, tree = null;
  const fake = { useState(init) { const k = i++; if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init; return [slots[k], (v) => { const n = typeof v === 'function' ? v(slots[k]) : v; if (!Object.is(n, slots[k])) { slots[k] = n; dirty = true; } }]; },
    useCallback: (f) => f, useMemo: (f) => f(), useRef(v) { const k = i++; if (!(k in slots)) slots[k] = { current: v }; return slots[k]; },
    useEffect(fn, deps) { const k = e++, prev = effects[k]; if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) effects[k] = { fn, deps, run: true, cleanup: prev && prev.cleanup }; } };
  for (let n = 0; n < 10; n++) {
    dirty = false; i = 0; e = 0; H = fake;
    try { tree = Comp(props); } finally { H = null; }
    for (const ef of effects) if (ef && ef.run) { ef.run = false; if (ef.cleanup) ef.cleanup(); ef.cleanup = ef.fn() || undefined; }
    if (!dirty) return tree;
  }
  throw new Error('render loop');
}

const GOD = {
  id: 'god', name: 'Michael', isGod: true, character: 'michael', accent: 'coral',
  description: 'runs the floor', project: 'munder-difflin', cwd: '/tmp/x',
  status: 'idle', action: 'awaiting', ptyId: 'pty-1'
};
let seq = 0;
/** The panel's HTML on `tab` (null = the default terminal tab), asked for through the store as the app does. */
function renderTab(skin, tab, Panel = loadPanel()) {
  SKIN = skin; HISTORY = tab === 'trigger-history';
  STATE.ccTabRequest = tab ? { tab, seq: ++seq } : null;
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, mount(Panel, { agent: GOD })));
  STATE.ccTabRequest = null;
  return html;
}

const has = {
  strip: (h) => h.includes('data-stub="AgentChip"'),
  auto: (h) => h.includes('commandCenter.deliveryAuto'),
  ide: (h) => h.includes('commandCenter.ide<'),
  recover: (h) => h.includes('recoverAgent.button'),
  legacyTitle: (h) => h.includes('commandCenter.screenSubtitle.triggers'),
  officeTitle: (h) => h.includes('commandCenter.title<'),
  triggersBody: (h) => h.includes('data-stub="TriggersTab"')
};

const REAL = fs.readFileSync(CC, 'utf8');
const PAGES = ['human', 'memory', 'graph', 'floor', 'activity', 'skills', 'workers', 'trigger-history'];
const title = (h, tab) => h.includes(`commandCenter.screenSubtitle.${tab}`);

test('Pro: the eight non-agent pages (historial included) draw no agent strip (no chip, auto, IDE, recover…) and keep their page title (control: strip back → red)', () => {
  for (const tab of PAGES) {
    const h = renderTab('professional', tab);
    assert.ok(title(h, tab), `${tab}: reached, and its page title stays`);
    assert.ok(!has.strip(h) && !has.auto(h) && !has.ide(h) && !has.recover(h), `${tab}: no agent strip`);
  }
});

test('Pro: terminal, Michael\'s own view, keeps the whole strip: auto, IDE, recover…', () => {
  const h = renderTab('professional', null);
  assert.ok(has.officeTitle(h) && has.auto(h) && has.ide(h) && has.recover(h));
});

test('the non-agent list is exactly the eight (terminal, tasks and triggers are not in it)', () => {
  const m = REAL.match(/const NON_AGENT_TABS: CCTab\[\] = \[([^\]]*)\];/);
  assert.ok(m, 'NON_AGENT_TABS is declared');
  assert.deepEqual(m[1].split(',').map((s) => s.trim().replace(/'/g, '')), PAGES);
  assert.match(REAL, /const noAgentStrip = automationsView \|\| \(skin === 'professional' && NON_AGENT_TABS\.includes\(tab\)\);/);
  assert.match(REAL, /\{\/\* Header \*\/\}\n\s+\{!noAgentStrip && \(/);
});

// The source before t-574: the three edits taken back out (each must be found exactly once).
function beforeT574() {
  const U = require(path.join(root, 'test/t574-source-edits.cjs'));
  let s = REAL;
  for (const [from, to] of [[U.NEW_CONST, ''], ['\n' + U.NEW_TABS, ''], ['{!noAgentStrip && (', '{!automationsView && (']]) {
    assert.equal(s.split(from).length, 2, 'the t-574 edit is found exactly once');
    s = s.replace(from, to);
  }
  return s;
}

test('Office is byte-identical on the eight pages and the terminal (renders equal the source without t-574)', () => {
  const Before = loadPanel(beforeT574());
  for (const tab of [...PAGES, null]) {
    const h = renderTab('office', tab);
    assert.ok(has.officeTitle(h) && has.auto(h) && has.ide(h) && has.recover(h), `Office ${tab}: the header is there`);
    assert.equal(sha(h), sha(renderTab('office', tab, Before)), `Office ${tab}: byte-identical`);
  }
});

// ── NEGATIVE CONTROLS: each mutant of the real source must turn a check above red ──
function mutant(from, to) {
  assert.equal(REAL.split(from).length, 2, `control anchor must occur exactly once: ${from}`);
  return loadPanel(REAL.replace(from, to));
}

test('CONTROL: noAgentStrip without the non-agent pages → the strip is back on memoria', () => {
  const h = renderTab('professional', 'memory', mutant("const noAgentStrip = automationsView || (skin === 'professional' && NON_AGENT_TABS.includes(tab));", 'const noAgentStrip = automationsView;'));
  assert.ok(has.strip(h) && has.recover(h));
});

test('CONTROL: the non-agent check without the skin gate → Office loses its header on memoria', () => {
  const h = renderTab('office', 'memory', mutant("(skin === 'professional' && NON_AGENT_TABS.includes(tab))", '(NON_AGENT_TABS.includes(tab))'));
  assert.ok(!has.auto(h) && !has.recover(h));
});

test('CONTROL: the title row gated on noAgentStrip too → the eight lose their page title', () => {
  const h = renderTab('professional', 'memory', mutant("tab !== 'terminal' && !automationsView && (", "tab !== 'terminal' && !noAgentStrip && ("));
  assert.ok(!title(h, 'memory'));
});

test('Pro, historial (t-574b): reached, no chip / auto / IDE / recuperar, its own title kept', () => {
  const h = renderTab('professional', 'trigger-history');
  assert.ok(title(h, 'trigger-history'), 'the harness reached historial, and its title stays');
  assert.ok(!has.strip(h) && !has.auto(h) && !has.ide(h) && !has.recover(h), 'no agent strip on historial');
});

test('CONTROL: historial out of the non-agent list → its strip is back', () => {
  const h = renderTab('professional', 'trigger-history', mutant("'workers', 'trigger-history'];", "'workers'];"));
  assert.ok(has.strip(h) && has.recover(h));
});
