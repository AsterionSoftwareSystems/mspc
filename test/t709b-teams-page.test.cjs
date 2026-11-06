'use strict';

/**
 * t-709 S2 (Nicolás, via god 2026-09-18) — the second half of the card S1 opened.
 *
 *   1. The Slack ephemeral-worker console MOVES to the Bandeja de entrada page, whole and live.
 *   2. The EQUIPO page (the tab id is still 'workers'; only what it shows changed) becomes the Teams
 *      management UI that already exists.
 *
 * WHAT IS DELIBERATELY ABSENT: the per-team organigrama and cross-team work. Measured in
 * research/munder-difflin/t709-s2-que-puede-mostrar-la-pagina-oscar.md — TeamPeerView says WHICH team
 * and WHAT role, never WHICH AGENTS — and god ruled that half waits for C5 rather than ship a screen
 * that invents what it does not know. The last test here PINS that absence: no fabricated agent row,
 * and the page states the gap in words instead of drawing an empty organigram that pretends to be one.
 *
 * The panel is RENDERED (t582's harness, copied verbatim with its real ProPageHeader).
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
  // t-709 S2: a MARKER here, not `nothing` — this file's whole point is asserting that the Equipo page
  // really mounts the existing Teams UI, which a null stub would make invisible and unfalsifiable.
  './TeamsSidebarSection': { TeamsSidebarSection: marker('TeamsSidebarSection') },
  './ProEffectNote': { ProEffectNote: nothing },
  './Icon': { Icon: nothing },
  './BlockedBanner': { BlockedBanner: nothing },
  '@/store/store': { useStore, triggerHistoryVisible: () => HISTORY },
  // t-772 R1/M4: the Equipo page's Teams switch now consumes its result through this helper
  // (a refused write used to vanish). The REAL one — it is pure, and stubbing it would hide
  // exactly the behaviour the card is about.
  '@/teams/applyChange': require('./load-ts.cjs')('src/renderer/src/teams/applyChange.ts'),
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



const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const ccSrc = fs.readFileSync(CC, 'utf8');


// ── the two moves, rendered ──────────────────────────────────────────────────

test('t-709 S2: under Pro the EQUIPO page shows the Teams UI, and the workers console is NOT on it any more', () => {
  const h = renderTab('professional', 'workers');
  assert.ok(h.includes('data-teams-page'), 'the Equipo page renders');
  assert.ok(h.includes('data-stub="TeamsSidebarSection"'),
    'it shows the Teams UI that already exists (discovered, pairing, peers, unpair) rather than a second copy of it');
  assert.ok(!h.includes('data-stub="WorkersTab"'),
    'the workers console is no longer this page — it moved to the Inbox');
});

test('t-709 S2: under Pro the workers console IS on the Inbox page, as its own always-present row', () => {
  const h = renderTab('professional', 'human');
  assert.ok(h.includes('data-inbox-section="workers"'), "the Inbox queue list has the console's own section");
  assert.ok(h.includes('data-inbox-tab="workers"'), 'and its row');
  assert.ok(h.includes('inboxScreen.tabs.workers'), 'named by its own i18n key, never a hardcoded literal');
});

test('t-709 S2: the Equipo page header reads the page\'s own name, the same one the rail says', () => {
  const h = renderTab('professional', 'workers');
  const at = h.indexOf('data-pro-page-title');
  assert.ok(at > 0, 'the shared Pro page header is there');
  assert.ok(h.indexOf('fullscreenTerminal.navTeam', at) > at,
    'the page is titled Equipo — not the old "workers"/"trabajadores" tab label');
  assert.ok(h.indexOf('commandCenter.screenSubtitle.workers', at) > at, 'its subtitle, beside the title');
});

test('t-709 S2: OFFICE is untouched — its own tab still holds the console, and never the Teams page', () => {
  const h = renderTab('office', 'workers');
  assert.ok(h.includes('data-stub="WorkersTab"'), "Office has no Inbox page, so the console stays where it was");
  assert.ok(!h.includes('data-teams-page'), 'and the Teams page never reaches Office');
});

// ── the toggle, and why a one-key patch is safe ──────────────────────────────

test('t-709 S2: the page carries the layer toggle, and patches ONLY teams.enabled', () => {
  assert.match(ccSrc, /data-teams-page-enable/);
  // t-772 R1/M4: the click now goes through toggleTeamsEnabled, which awaits the result and shows
  // a refusal. The property THIS test guards is unchanged and still asserted: the write is a
  // ONE-KEY patch.
  assert.match(ccSrc, /window\.cth\.updateConfig\(\{ teams: \{ enabled: next \} \}/,
    'a ONE-KEY patch: writeConfig merges teams as {...DEFAULT, ...current.teams, ...patch.teams} (t-629c), so a sibling toggle cannot be dropped by this write');
  assert.match(ccSrc, /onChange=\{\(e\) => \{ void toggleTeamsEnabled\(e\.target\.checked\); \}\}/, 'and the switch still drives it');
  // The claim above is about main's writer, so it is asserted against main's own source, not assumed.
  const cfg = read('src/main/config.ts');
  assert.match(cfg, /if \(patch\.teams\) next\.teams = \{ \.\.\.DEFAULT_TEAMS_CONFIG, \.\.\.current\.teams, \.\.\.patch\.teams \};/,
    'if this merge ever goes, the one-key patch above silently starts dropping sibling toggles');
});

// ── the absence that is the point of the card ───────────────────────────────

test('t-709 S2: NO organigrama is drawn — the page states the gap in words instead of inventing rows', () => {
  const h = renderTab('professional', 'workers');
  assert.ok(h.includes('teams.pageInventoryPending'),
    'the page says which agents each team runs is not shown yet, and why');
  // C5 deliberately crossed the pin Oscar left here: main can now carry the exact typed status
  // contract, while this renderer card still draws no invented organigram until its UI half lands.
  const ipc = read('src/shared/teamsIpc.ts');
  const peer = ipc.slice(ipc.indexOf('export interface TeamPeerView'), ipc.indexOf('export interface TeamsSnapshot'));
  assert.match(peer, /status\?: TeamStatusView/, 'TeamPeerView now exposes C5 status after trust');
  const status = ipc.slice(ipc.indexOf('export interface TeamCapabilityAgentView'), ipc.indexOf('export interface TeamSelfView'));
  for (const required of ['agent_label', 'skills', 'provider', 'plan_tier', 'account_slot', 'accepting']) {
    assert.ok(status.includes(required), `C5 per-agent inventory keeps mandatory field ${required}`);
  }
});

// ── i18n ────────────────────────────────────────────────────────────────────

const loc = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));

test('t-709 S2: the four new strings exist in all four locales; es-AR is real Spanish; ar/zh-CN are declared PENDING_HUMAN', () => {
  const en = loc('en'), es = loc('es-AR');
  for (const [obj, key] of [['inboxScreen', 'sectionWorkers'], ['inboxScreen', 'workersSubtitle'], ['teams', 'pageInventoryPending']]) {
    assert.ok(en[obj][key] && es[obj][key], `${obj}.${key} in en and es-AR`);
    assert.notEqual(es[obj][key], en[obj][key], `${obj}.${key} must be translated in es-AR, not the English placeholder`);
  }
  assert.equal(en.inboxScreen.tabs.workers, 'Slack workers');
  assert.equal(es.inboxScreen.tabs.workers, 'Trabajadores de Slack');
  for (const c of ['ar', 'zh-CN']) {
    const l = loc(c);
    assert.equal(l.inboxScreen.tabs.workers, en.inboxScreen.tabs.workers, `${c} carries the English until a human translates it`);
    for (const f of ['test/arabic-ui.test.cjs', 'test/zh-cn-ui.test.cjs']) {
      assert.ok(read(f).includes("'inboxScreen.tabs.workers'"), `${f} must NAME it on PENDING_HUMAN`);
      assert.ok(read(f).includes("'teams.pageInventoryPending'"), `${f} must NAME the page's gap line too`);
    }
  }
});

test("t-709 S2: the workers page subtitle now describes the EQUIPO page, in every locale that translates it", () => {
  const en = loc('en').commandCenter.screenSubtitle.workers;
  const es = loc('es-AR').commandCenter.screenSubtitle.workers;
  assert.match(en, /[Tt]eams/, 'en names what the page is now');
  assert.match(es, /[Ee]quipos/, 'es-AR too');
  assert.notEqual(es, en, 'es-AR stays translated, not reset to English by this edit');
});

// ── negative controls ───────────────────────────────────────────────────────

test('NEGATIVE CONTROL: dropping the skin gate would take the console away from Office too', () => {
  const broken = ccSrc.replace("{tab === 'workers' && (skin === 'professional' ? <TeamsPage /> : <WorkersTab />)}",
    "{tab === 'workers' && <TeamsPage />}");
  assert.notEqual(broken, ccSrc, 'sanity: the substitution must find something to change');
  const h = renderTab('office', 'workers', loadPanel(broken));
  assert.ok(!h.includes('data-stub="WorkersTab"'),
    'this is exactly the regression the gate prevents: Office would lose the console with nowhere else to reach it');
});

test("NEGATIVE CONTROL: dropping the Inbox row's body takes the console off the Equipo page's side too", () => {
  const broken = ccSrc.replace("          {!teamAgent && sub === 'workers' && <WorkersTab />}\n", '');
  assert.notEqual(broken, ccSrc, 'sanity: the substitution must find something to change');
  const page = renderTab('professional', 'workers', loadPanel(broken));
  assert.ok(!page.includes('data-stub="WorkersTab"'), 'the Equipo page does not quietly get it back — the STOP would be gone from Pro entirely');
  // WHAT THIS CONTROL DOES NOT MEASURE, said plainly (angela's R1 LOW, which I reproduced): on the Inbox
  // page this harness renders with ask-me selected, so "no console here" is true in BOTH builds and proves
  // nothing on its own. The discriminating version — select the row, then look — needs a harness that can
  // click, and lives where that harness already is: test/t588t-inbox-team-search.test.cjs, "clicking the
  // WORKERS row mounts the console behind it" and its own negative control.
});
