'use strict';

/**
 * t-551 (Nicolás's markup, 2026-09-12-nicolas-automations-remove-header.png): in the Pro
 * Automations view (Command Center's Triggers tab under Pro), the agent strip at the top
 * (the agent chip, auto, IDE, recover…) and the legacy "Triggers / N endpoints" title are
 * crossed out; the Automations row (title, filters, New automation) is the page header.
 * Every other tab, and Office on every tab, keeps both exactly as before.
 *
 * CommandCenterPanel is RENDERED: a small hook harness runs its effects, so the store's
 * tab request really moves the panel to the tab under test; react-dom/server then
 * serialises the tree. The stub map is t524-stage2d-god-recover's (the god render).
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
  '@/store/store': { useStore, triggerHistoryVisible: () => false },
  '@shared/agentRole': { roleForHiveSpawn: () => '' },
  '@shared/agentProvider': { isGodEligible: () => true },
  '@shared/imeGuard': { isComposingKey: () => false },
  // t-1048: god's own engine row gained an account picker.
  '@shared/claudeProfiles': { accountChangeStartsNewSession: () => false, ACCOUNT_DEFAULT: 'default' },
  '@/i18n/shownAccountLabel': { shownAccountLabel: (p) => p.label },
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
  SKIN = skin;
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

test('Pro, Triggers (the Automations view): no agent strip, no auto / IDE / recover…, no legacy "Triggers / N endpoints" title; the screen itself renders', () => {
  const h = renderTab('professional', 'triggers');
  assert.ok(has.triggersBody(h), 'the harness really reached the Triggers tab');
  assert.ok(!has.strip(h), 'the agent chip is crossed out');
  assert.ok(!has.auto(h) && !has.ide(h) && !has.recover(h), 'auto / IDE / recover… are crossed out');
  assert.ok(!has.legacyTitle(h), 'the "Triggers / N endpoints" title is crossed out');
});

test('Pro, the terminal (the agent view) keeps the strip, recover… included', () => {
  // t-574: every non-agent Pro page (workers included) drops the strip now; see test/t574-no-agent-strip.test.cjs.
  const term = renderTab('professional', null);
  assert.ok(has.auto(term) && has.ide(term) && has.recover(term), 'terminal: the original header stays');
});

test('Pro, Tasks (t-566 S1): no agent strip, no auto / IDE / recover…, no panel title row; the board draws its own header', () => {
  const h = renderTab('professional', 'tasks');
  assert.ok(h.includes('data-stub="TasksKanban"'), 'reached tasks');
  assert.ok(!has.strip(h) && !has.auto(h) && !has.ide(h) && !has.recover(h), 'the strip is crossed out');
  assert.ok(!h.includes('commandCenter.screenSubtitle.tasks'), 'the panel title row is not drawn');
});

test('Office, Triggers: the header (title, auto, IDE, recover…) is untouched', () => {
  const h = renderTab('office', 'triggers');
  assert.ok(has.triggersBody(h));
  assert.ok(has.officeTitle(h) && has.auto(h) && has.ide(h) && has.recover(h));
});

// sha256 of the Office renders, per tab, taken with this same harness from 5f1025c's
// CommandCenterPanel.tsx (before t-551): Office is byte-identical on every tab.
const OFFICE_SHA256 = {"terminal":"f478b1b31c53fce1f847a2de1c3b8873d879d32ca350732471bc0e16dbe57cbc","tasks":"174277e608bdfc1160523fb9fd1ab9620ef77de9d477f2b2e34ca2768562c473","triggers":"07297e273fd5971f2beb80b8929d43a5d77a8c932ec27ed40c3a26a9d3db7abb","workers":"d72da619b61c5a40c9cfed983642a1712595c28c6ff1b657644d1d052b6e4932"};

test('Office is byte-identical on every tab (sha256 of 5f1025c\'s renders)', () => {
  for (const [tab, pin] of Object.entries(OFFICE_SHA256)) {
    assert.equal(sha(renderTab('office', tab === 'terminal' ? null : tab)), pin, `Office ${tab} moved`);
  }
});

/** Office renders, for the pins above (read by a one-off script, never by the suite). */
function officeHashes() {
  const out = {};
  for (const tab of ['terminal', 'tasks', 'triggers', 'workers']) out[tab] = sha(renderTab('office', tab === 'terminal' ? null : tab));
  return JSON.stringify(out);
}
module.exports = { officeHashes };

// ── NEGATIVE CONTROLS: each mutant of the real source must turn a check above red ──

const REAL = fs.readFileSync(CC, 'utf8');
function mutant(from, to) {
  assert.equal(REAL.split(from).length, 2, `control anchor must occur exactly once: ${from}`);
  return loadPanel(REAL.replace(from, to));
}

test('CONTROL: the header drawn unconditionally again → the strip is back on Automations', () => {
  const h = renderTab('professional', 'triggers', mutant('{!noAgentStrip && (', '{true && ('));
  assert.ok(has.strip(h) && has.recover(h));
});

test('CONTROL: the title guard without its new clause → the legacy "Triggers / N endpoints" title is back', () => {
  const h = renderTab('professional', 'triggers', mutant("tab !== 'terminal' && !automationsView && (", "tab !== 'terminal' && ("));
  assert.ok(has.legacyTitle(h));
});

test('CONTROL: a gate on the skin alone → every Pro tab loses its strip (recover… unreachable)', () => {
  const h = renderTab('professional', null, mutant("const automationsView = skin === 'professional' && (tab === 'triggers' || tab === 'tasks' || tab === 'human');", "const automationsView = skin === 'professional';"));
  assert.ok(!has.strip(h) && !has.recover(h));
});

test('CONTROL: a gate on the tab alone → Office\'s Triggers header changes', () => {
  const h = renderTab('office', 'triggers', mutant("const automationsView = skin === 'professional' && (tab === 'triggers' || tab === 'tasks' || tab === 'human');", "const automationsView = (tab === 'triggers' || tab === 'tasks' || tab === 'human');"));
  assert.notEqual(sha(h), OFFICE_SHA256.triggers);
});
