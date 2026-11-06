'use strict';

/**
 * t-582 (Nicolás, 2026-09-13-nicolas-headers-like-automatizaciones.png, -page-frame-border.png): under Pro, the pages
 * that are not an agent get Automatizaciones' page header, one shared component (ProPageHeader): a bold title, the
 * subtitle beside it, the page's controls inline (Agentes' search + Agregar agente). The frame line around the page
 * goes: the panel's inset border is dropped on those pages, as Automatizaciones already looked. terminal (the agent
 * view) and Tareas (its own t-566 header) keep their frame. Office is byte-identical.
 *
 * CommandCenterPanel is RENDERED with t574's harness (t551's, copied verbatim), with the REAL ProPageHeader loaded.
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
/** t-582: the REAL shared header, transpiled like the panel. */
const PPH_REAL = (() => {
  const file = path.join(root, 'src/renderer/src/components/ProPageHeader.tsx');
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: file });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, require);
  return mod.exports;
})();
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
  ccTabRequest: null, requestCommandCenterTab: () => {}, webhookTriggers: [],
  fullscreenAgentId: null // t-588 B11: null by default (this render is not covered by an overlay)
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
  './ProPageHeader': PPH_REAL, './AgentChip': { AgentChip: marker('AgentChip') },
  './feedScrollAnchor': { AT_TOP_THRESHOLD_PX: 4, wasAtTop: () => true, nextFeedScrollTop: () => 0 }, // t-669: pure scroll-anchor math, never invoked under SSR
  '@/scene/office/pickableCast': { drawnCharacterFor: (_theme, a) => a.character },
  './PtyTerminalView': { PtyTerminalView: nothing },
  './MessageQueueComposer': { MessageQueueComposer: nothing },
  './TasksKanban': { TasksKanban: marker('TasksKanban'), parseTasks: () => [], taskCounts: () => ({ todo: 0, doing: 0, blocked: 0, done: 0 }), waitsOnHuman: () => false, POLL_MS: 5000, useHiveTasks: () => [] },
  './AskMeTab': { AskMeTab: marker('AskMeTab') },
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


// ── t-582 ────────────────────────────────────────────────────────────────────
const T582 = require('./t582-source-edits.cjs');
const T582B = require('./t582b-source-edits.cjs'); // t-582b: tasks joined the pageFlows set
const T709B = require('./t709b-source-edits.cjs'); // t-709 S2: undone before t-582 — its title edit lives inside the very line t-582 owns
const T772 = require('./t772-source-edits.cjs'); // t-772 (NEWEST, undone first): its edits live INSIDE the TeamsPage blob t709b recorded
const REAL = fs.readFileSync(CC, 'utf8');
const AUTOMATIONS = fs.readFileSync(path.join(root, 'src/renderer/src/components/triggers/AutomationsScreen.tsx'), 'utf8');
// t-588: 'human' left PAGES — under Pro it is now the Inbox screen (InboxScreen, its
// own header, tested separately below), the same way 'triggers'/'tasks' already aren't
// here. It stays covered explicitly wherever the underlying behaviour (frame line,
// Office parity) is unchanged for it.
const PAGES = ['memory', 'graph', 'floor', 'activity', 'skills', 'workers', 'trigger-history'];
// t-709 S2: the 'workers' tab id now opens the EQUIPO page, so its header reads that page's own name
// (the same key the rail says) instead of the shared tabs label. The id did not change — only what
// the page is — and commandCenter.tabs.workers still names Office's own tab.
const titleKey = (tab) => (tab === 'floor' ? 'commandCenter.agentsPage.title' : tab === 'trigger-history' ? 'commandCenter.tabs.history' : tab === 'workers' ? 'fullscreenTerminal.navTeam' : `commandCenter.tabs.${tab}`);
/** The panel's root element (the PixelPanel) on `tab`, for its style. */
function treeOf(skin, tab, Panel = loadPanel()) {
  SKIN = skin; HISTORY = tab === 'trigger-history';
  STATE.ccTabRequest = tab ? { tab, seq: ++seq } : null;
  const tree = mount(Panel, { agent: GOD });
  STATE.ccTabRequest = null;
  return tree;
}
const BOLD = /<span data-pro-page-title="true" style="font-family:var\(--cth-font-ui\);font-size:15px;font-weight:600;line-height:20px/;

test('Pro: each of the seven pages draws the shared header, Automatizaciones\' bold title with the subtitle beside it (control: a light title → red)', () => {
  for (const tab of PAGES) {
    const h = renderTab('professional', tab);
    assert.ok(h.includes('data-pro-page-header'), `${tab}: the shared header`);
    assert.match(h, BOLD, `${tab}: Automatizaciones' bold title`);
    const at = h.indexOf('data-pro-page-title');
    assert.ok(h.indexOf(titleKey(tab), at) > at, `${tab}: its own title`);
    assert.ok(h.indexOf(`commandCenter.screenSubtitle.${tab}`, at) > at, `${tab}: its subtitle, beside the title`);
  }
});

test('Pro Agentes: the same header carries its search and Agregar agente inline, after the title and subtitle', () => {
  const h = renderTab('professional', 'floor');
  assert.match(h, /data-pro-page-header="true" data-agents-header="true"/);
  const order = ['data-pro-page-title', 'commandCenter.screenSubtitle.floor', 'data-agents-search', 'fullscreenTerminal.addAgent'].map((s) => h.indexOf(s));
  assert.ok(order.every((i) => i > 0) && order.every((i, k) => k === 0 || i > order[k - 1]), 'title, subtitle, search, add, on one row');
});

test('Pro: the page flows, no frame line, on the seven, Automatizaciones, Tareas (t-582b) and Inbox (t-588); only terminal keeps it (control: frame back → red)', () => {
  for (const tab of [...PAGES, 'triggers', 'tasks', 'human']) assert.equal(treeOf('professional', tab).props.style.boxShadow, 'none', `${tab}: no frame line`);
  for (const tab of [null]) assert.equal(treeOf('professional', tab).props.style.boxShadow, undefined, `${tab ?? 'terminal'}: its frame stays`);
});

test('Automatizaciones uses the same component (its header is ProPageHeader, the old inline title is gone)', () => {
  assert.match(AUTOMATIONS, /import \{ ProPageHeader \} from '\.\.\/ProPageHeader';/);
  assert.match(AUTOMATIONS, /<ProPageHeader data-automations-header title=\{t\('triggersTab\.automations'\)\}>/);
  assert.doesNotMatch(AUTOMATIONS, /fontSize: 15, fontWeight: 600/, 'the title style lives in the shared component now');
});

// ── t-588: Pro's Inbox screen (ASK ME as its first inner tab) ────────────────
test("Pro Inbox: the shared header, Inbox's OWN title (not the generic capitalized 'ask me'), and ASK ME as its first, already-selected inner tab", () => {
  const h = renderTab('professional', 'human');
  assert.match(h, /data-pro-page-header="true" data-inbox-header="true"/, 'the shared header, Inbox-flavoured');
  assert.match(h, BOLD, "Automatizaciones' bold title");
  const at = h.indexOf('data-pro-page-title');
  const titleEnd = h.indexOf('</span>', at);
  assert.ok(h.indexOf('inboxScreen.title', at) > at && h.indexOf('inboxScreen.title', at) < titleEnd, "its own title, not the generic tab label");
  assert.doesNotMatch(titleStyle(h), /text-transform:capitalize/, "Inbox's own title is not the generic capitalized one");
  const tabAt = h.indexOf('data-inbox-tab="ask-me"');
  assert.ok(tabAt > at, 'ASK ME is the first inner tab, after the title');
  assert.match(h.slice(Math.max(0, tabAt - 80), tabAt + 200), /aria-selected="true"[^>]*data-inbox-tab="ask-me"|data-inbox-tab="ask-me"[^>]*aria-selected="true"/, 'ASK ME starts selected');
});

test('CONTROL (t-588): without automationsView covering human, the generic capitalized "ask me" header draws FIRST, ahead of Inbox\'s own', () => {
  const h = renderTab('professional', 'human', mutant(" || tab === 'human');", ");"));
  const at = h.indexOf('data-pro-page-title'); // the FIRST title on the page now
  assert.ok(h.indexOf('commandCenter.tabs.human', at) > at, 'the generic tab label leads, not inboxScreen.title');
  assert.match(h.slice(at, h.indexOf('</span>', at) + 20), /text-transform:capitalize/, "and it is the generic header's capitalized style");
});

test("Pro Inbox (Kelly's B11 review nit): the DOCKED instance, covered by a fullscreen overlay on the SAME agent, does not mount InboxScreen at all — only the source reconstructions caught this before", () => {
  const saved = STATE.fullscreenAgentId;
  try {
    STATE.fullscreenAgentId = 'god'; // covered: fullscreenAgentId === agent.id, and this render is the docked one (fullscreen=false)
    const covered = renderTab('professional', 'human');
    assert.doesNotMatch(covered, /data-inbox-header/, 'the covered docked instance renders nothing for the human tab — no second poll');
    STATE.fullscreenAgentId = null;
    const uncovered = renderTab('professional', 'human');
    assert.match(uncovered, /data-inbox-header/, 'sanity: with nothing covering it, InboxScreen renders as normal');
  } finally { STATE.fullscreenAgentId = saved; }
});

test('CONTROL (Kelly\'s B11 review nit): removing the !isFullscreenedHere gate would mount InboxScreen on the covered instance too', () => {
  STATE.fullscreenAgentId = 'god';
  try {
    const h = renderTab('professional', 'human', mutant(" && !isFullscreenedHere && (", " && ("));
    assert.match(h, /data-inbox-header/, 'without the gate, the covered instance WOULD mount InboxScreen — this is what the gate prevents');
  } finally { STATE.fullscreenAgentId = null; }
});

// ── Kelly's BLOCK on b436666 (test-only): items 2 and 3 ──────────────────────
// item 1 (the Pro rail's label rename) has its own pins in
// test/t559-s1-agents-header.test.cjs, mirroring t-576's triggers rail tests —
// not here, since this file never renders FullscreenTerminal's rail.
test("Pro Inbox: ASK ME's real body (the stubbed AskMeTab marker) renders exactly once, after the inner tab bar — never dropped, never duplicated (Kelly's item 2)", () => {
  const h = renderTab('professional', 'human');
  const marks = h.split('data-stub="AskMeTab"').length - 1;
  assert.equal(marks, 1, 'AskMeTab renders exactly once — not dropped (a bare header with nothing under it would read as done to every OTHER check here) and not duplicated beside InboxScreen');
  const tabBarAt = h.indexOf('data-inbox-tab="ask-me"');
  const bodyAt = h.indexOf('data-stub="AskMeTab"');
  assert.ok(tabBarAt !== -1 && bodyAt > tabBarAt, 'the body sits AFTER the tab bar, not beside/above it');
});

test('CONTROL (Kelly\'s item 2): dropping the ask-me body line leaves Inbox\'s header with nothing under it, undetected by every OTHER check here', () => {
  const DROP = "      {!teamAgent && sub === 'ask-me' && <AskMeTab />}\n"; // t-588t: the arm now also yields to a team row
  const before = renderTab('professional', 'human');
  assert.match(before, /data-inbox-header="true"/, 'sanity: the header still renders in the real source');
  const after = renderTab('professional', 'human', mutant(DROP, ''));
  assert.match(after, /data-inbox-header="true"/, 'the header alone survives the drop — a weaker check would report this page as fine');
  assert.equal(after.split('data-stub="AskMeTab"').length - 1, 0, 'this is the check that actually catches it: the body is gone');
});

test("Pro Inbox: the ASK ME inner tab's label goes through i18n (t(labelKey)), never a hardcoded literal (Kelly's item 3; A3: its OWN inboxScreen.tabs.askMe key, not Office's lowercase commandCenter.tabs.human)", () => {
  const h = renderTab('professional', 'human');
  const tabAt = h.indexOf('data-inbox-tab="ask-me"');
  const closeAt = h.indexOf('</button>', tabAt);
  assert.match(h.slice(tabAt, closeAt), />inboxScreen\.tabs\.askMe</, "the stub's t(key) => key contract means the RAW i18n key must be the row's own label text");
});

test('CONTROL (Kelly\'s item 3): a hardcoded English literal in place of t(labelKey) would slip past every other check', () => {
  const LITERAL = "{ key: 'ask-me', labelKey: 'inboxScreen.tabs.askMe', section: 'forYou', icon: 'ask' }";
  const h = renderTab('professional', 'human', mutant(LITERAL, "{ key: 'ask-me', labelKey: '', section: 'forYou', icon: 'ask' }"));
  const tabAt = h.indexOf('data-inbox-tab="ask-me"');
  const closeAt = h.indexOf('</button>', tabAt);
  assert.doesNotMatch(h.slice(tabAt, closeAt), />inboxScreen\.tabs\.askMe</, 'an empty/hardcoded label reads as anything but the real key — this is the check that would catch t-590\'s exact concern');
});

test('Office is byte-identical and keeps its frame (renders equal the source without t-582) (control: no skin gate → red)', () => {
  const Before = loadPanel(T582.undo(T582B.undo(T709B.undo(T772.undo(REAL)))));
  for (const tab of [...PAGES, null, 'tasks', 'triggers', 'human']) {
    assert.equal(sha(renderTab('office', tab)), sha(renderTab('office', tab, Before)), `Office ${tab ?? 'terminal'}: byte-identical`);
    assert.equal(treeOf('office', tab).props.style.boxShadow, undefined, `Office ${tab ?? 'terminal'}: its frame stays`);
  }
});

// ── NEGATIVE CONTROLS: each mutant of the real source must turn a check above red ──
function mutant(from, to) {
  assert.equal(REAL.split(from).length, 2, `control anchor must occur exactly once: ${from}`);
  return loadPanel(REAL.replace(from, to));
}
const FLOWS = "const pageFlows = skin === 'professional' && (tab === 'triggers' || tab === 'tasks' || NON_AGENT_TABS.includes(tab));";

test('CONTROL: pageFlows off → the frame line is back on memoria', () => {
  assert.notEqual(treeOf('professional', 'memory', mutant(FLOWS, 'const pageFlows = false;')).props.style.boxShadow, 'none');
});

test('CONTROL: pageFlows without the skin gate → Office loses its frame on memoria', () => {
  assert.equal(treeOf('office', 'memory', mutant(FLOWS, "const pageFlows = (tab === 'triggers' || tab === 'tasks' || NON_AGENT_TABS.includes(tab));")).props.style.boxShadow, 'none');
});

// ── t-582c (Kelly's BLOCK on 8f15103): the page padding and the generic title's capitalization, seen in behaviour ──
const GENERIC_ROW = '<ProPageHeader pad capitalize title=';
const headerStyle = (h) => (h.match(/<div data-pro-page-header="true"[^>]*style="([^"]*)"/) || [])[1] || '';
const titleStyle = (h) => (h.match(/<span data-pro-page-title="true" style="([^"]*)"/) || [])[1] || '';

test("Pro: every page's header carries the page padding, and the generic pages keep their capitalized title (controls: no pad / no capitalize → red)", () => {
  for (const tab of PAGES) {
    const h = renderTab('professional', tab);
    assert.match(headerStyle(h), /padding:10px 10px 8px/, `${tab}: the padded header`);
    if (tab !== 'floor') assert.match(titleStyle(h), /text-transform:capitalize/, `${tab}: "memoria" still reads "Memoria"`);
  }
});

test('CONTROL (t-582c): the generic row without capitalize → its title is no longer capitalized', () => {
  const h = renderTab('professional', 'memory', mutant(GENERIC_ROW, '<ProPageHeader pad title='));
  assert.doesNotMatch(titleStyle(h), /text-transform:capitalize/);
});

test('CONTROL (t-582c): the generic row without pad → its header loses the page padding', () => {
  const h = renderTab('professional', 'memory', mutant(GENERIC_ROW, '<ProPageHeader capitalize title='));
  assert.doesNotMatch(headerStyle(h), /padding:10px 10px 8px/);
});
