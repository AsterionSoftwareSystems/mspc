'use strict';

/**
 * t-708 (Nicolás's markup, research/munder-difflin/nicolas-2026-09-17/sidebar-equipo-memoria.png):
 * under MEMORIA the sidebar carried TWO items — "memoria" and the graph — and his red
 * cross deletes the second one. What is left is ONE item, "memoria y grafo", that opens
 * both views.
 *
 * Nothing is lost by the deletion: under Pro, memory and graph have been the SAME screen
 * since t-520 stage 1 (FusedMemoryScreen, one slot for both tabs) with a view switcher on
 * the screen itself. The two rail items opened one page twice. So this card is the rail
 * only: 'graph' stays a CCTab and stays in GLOBAL_NAV_TABS (the Office skin keeps its own
 * separate graph tab and its MemoryGraphPanel, untouched), it is simply in no rail group —
 * exactly what t-596 did to 'floor'.
 *
 * The rail is RENDERED here, not just grepped: GLOBAL_NAV_TABS is stubbed from the REAL
 * TABS list parsed out of CommandCenterPanel.tsx, so the stub cannot drift from the source
 * it stands in for.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const FT = 'src/renderer/src/components/FullscreenTerminal.tsx';
const CC = 'src/renderer/src/components/CommandCenterPanel.tsx';
const ftSrc = read(FT);
const ccSrc = read(CC);

if (typeof globalThis.localStorage === 'undefined') globalThis.localStorage = { getItem: () => null, setItem: () => {} };
if (typeof globalThis.window === 'undefined') {
  globalThis.window = { cth: {}, localStorage: globalThis.localStorage, addEventListener() {}, removeEventListener() {} };
}

// ── the real TABS list, parsed from CommandCenterPanel.tsx ───────────────────

/** GLOBAL_NAV_TABS as the real component exports it: TABS minus 'terminal'.
 *  Parsed from the source so a future rename/reorder reaches this test too. */
function realGlobalNavTabs() {
  const i = ccSrc.indexOf('const TABS: {');
  const end = ccSrc.indexOf('];', i);
  assert.ok(i >= 0 && end > i, 'TABS must be findable in CommandCenterPanel.tsx');
  const rows = [...ccSrc.slice(i, end).matchAll(/key: '([a-z-]+)', labelKey: '([^']+)', icon: '([^']+)'/g)]
    .map((m) => ({ key: m[1], labelKey: m[2], icon: m[3] }));
  assert.ok(rows.length >= 10, `TABS must parse (got ${rows.length})`);
  return rows.filter((tb) => tb.key !== 'terminal');
}
const NAV_TABS = realGlobalNavTabs();

test('fixture check: the parsed TABS still HAS a graph tab — this card hides it from the rail, it does not delete it', () => {
  assert.ok(NAV_TABS.some((tb) => tb.key === 'graph' && tb.labelKey === 'commandCenter.tabs.graph'),
    "'graph' must still be a tab in GLOBAL_NAV_TABS — Office's own graph tab depends on it");
  assert.ok(NAV_TABS.some((tb) => tb.key === 'memory' && tb.labelKey === 'commandCenter.tabs.memory'),
    "'memory' must still be a tab, under its own shared label (Office's memory tab keeps that name)");
});

// ── render the rail ─────────────────────────────────────────────────────────

const GOD = { id: 'god', name: 'Michael', isGod: true, character: 'michael', accent: 'coral', cwd: '/w/hive', status: 'idle', ptyId: 'p0' };
const W1 = { id: 'w1', name: 'Stanley', isGod: false, character: 'stanley', accent: 'sky', cwd: '/w/docs', status: 'idle', ptyId: 'p1' };
const OPENED = [];
const STATE = {
  // t-805: one shared table of what CommandCenterPanel imports, so a new VALUE import in the
  // panel is ONE edit there instead of eighteen here (and t805-panel-stub-coverage catches it
  // the moment it is added). Spread FIRST: every entry below still overrides it.
  ...require('./commandCenterPanelStubs.cjs').PANEL_STUBS,
  agents: [GOD, W1], restorableAgents: [], fullscreenAgentId: 'w1', addAgentOpen: false,
  messageQueues: { w1: [] }, drafts: {}, freeflowEnabled: true, hasGroqKey: true,
  setFullscreen() {}, select() {}, setAddAgentOpen() {}, openGodTab(tab) { OPENED.push(tab); }, setAgentNote() {}, updateAgent() {},
  reorderAgents() {}, enqueueMessage() {}, removeQueuedMessage() {}, releaseQueuedMessage() {}, clearQueue() {}, setDraft() {},
  removeRestorableAgent() {}
};
const useStore = (sel) => (typeof sel === 'function' ? sel(STATE) : STATE);
useStore.getState = () => STATE;

const nothing = () => null;
const passthrough = (tag) => (p) => React.createElement(tag, { 'data-stub': tag, title: p.title }, p.children ?? p.label ?? null);
let skin = 'professional';
const STUBS = {
  'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
  'react-dom': { createPortal: () => null },
  '@/store/store': { useStore, triggerHistoryVisible: () => false },
  '@/design/skin': { useAppSkin: () => skin },
  '@/design/theme': { useAppTheme: () => 'light', toggleAppTheme() {} },
  // t-773 phase 2: the theme toggles mirror into config.terminalTheme through this hook
  // instead of a bare `void`. Stubbed quiet — this harness is about markup, not the mirror,
  // whose own three outcomes live in t773-terminal-theme-mirror.test.cjs.
  '@/design/useTerminalThemeMirror': { useTerminalThemeMirror: () => ({ notice: undefined, mirror() {} }) },
  '@/i18n/useDirection': { useRtl: () => false },
  '@/i18n/platformCopy': { holdKeyVariant: () => 'Mac', osVariant: () => 'Mac' },
  '@/hooks/usePtyParser': { usePtyParser: () => () => {} },
  '@/hooks/useRestoreTeam': { useRestoreTeam: () => ({ restoring: false, autoRestoring: false, restoreTeam() {} }) },
  '@/freeflow/recorder': { useFreeflow: () => ({ targetAgentId: null, status: 'idle', error: null }), freeflowRecorder: { toggle() {} } },
  '@shared/imeGuard': { isComposingKey: () => false },
  '@shared/fork': { FORK_NAME: 'MSPC' },
  '@shared/claudeProfiles': { agentAccountLabel: () => null },
  '@/i18n/shownAccountLabel': { shownAccountLabel: (p) => p.label, shownAgentAccountLabel: () => null },
  '@/scene/office/pickableCast': { drawnCharacterFor: (_t, a) => a.character },
  '@/scene/office/portraitArt': { PORTRAIT_W: 16 },
  '@/realtime/CostHud': { CostHud: nothing },
  './terminalFontSize': { useTerminalFontSize: () => 13 },
  '@/hooks/whenVisible': { whenVisible: (f) => f },
  './terminalPool': { useHasTerminalDraft: () => false, disposeTerminal() {}, reflowTerminal() {}, notifyThemeChangeAll() {},
    clearTerminalDraft: () => '', dismissTerminalPicker() {}, terminalAutomationBlockFor: () => null },
  './terminalRecovery': { terminalInstanceKey: (id) => String(id) },
  './PixelBadge': { PixelBadge: passthrough('span') },
  './PixelButton': { PixelButton: passthrough('button') },
  './Icon': { Icon: (p) => React.createElement('i', { 'data-icon': p.name }) },
  './PtyTerminalView': { PtyTerminalView: nothing },
  './MessageQueueComposer': { MessageQueueComposer: nothing },
  './AgentControlStrip': { AgentControlStrip: nothing },
  './CommandCenterPanel': { CommandCenterPanel: nothing, GLOBAL_NAV_TABS: NAV_TABS },
  './TasksKanban': { useHiveTasks: () => [], waitsOnHuman: () => false },
  './EditAgentModal': { EditAgentModal: nothing },
  './DeleteAgentModal': { DeleteAgentModal: nothing },
  './RecoverAgentModal': { RecoverAgentModal: nothing },
  './StuckBanner': { StuckBanner: nothing },
  './SpritePortrait': { SpritePortrait: nothing },
  './KnightRiderInfoCard': { KnightRiderInfoCard: nothing, hasKnightRiderCard: () => false },
  './RealtimeMichaelToggle': { RealtimeMichaelToggle: nothing },
  './UpdateBadge': { UpdateBadge: nothing },
  // t-704 (landed after this file was written) gave FullscreenTerminal a new LOCAL import.
  // Every STUBS map that loads that file needs it or the harness dies with
  // `unstubbed import ./TeamsSidebarSection` — the same line t-704 added to the four
  // harnesses that existed then. Stubbed to nothing: the rail assertions below are about
  // the nav SECTIONS, and the Teams section renders outside them.
  './TeamsSidebarSection': { TeamsSidebarSection: nothing },
  // t-772: CommandCenterPanel's Teams switch now consumes its result through this helper, so the
  // panel imports it as a VALUE and every harness that loads the panel needs it resolvable. The
  // REAL module, not a stub: it is pure (no React, no window), so it costs nothing and cannot lie.
  '@/teams/applyChange': require('./load-ts.cjs')('src/renderer/src/teams/applyChange.ts'),
};

function loadTsx(rel) {
  const file = path.join(ROOT, rel);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (r) => {
    if (STUBS[r]) return STUBS[r];
    if (r.startsWith('.') || r.startsWith('@')) throw new Error(`unstubbed import ${r} in ${rel}`);
    return require(r);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}
const { FullscreenTerminal } = loadTsx(FT);
function renderRail(as) {
  skin = as;
  return renderToStaticMarkup(React.createElement(FullscreenTerminal, { config: null }));
}
const PRO = renderRail('professional');
const OFFICE = renderRail('office');

/** The nav-sections region only — never the whole page, so a match elsewhere
 *  (a screen's own body, a tooltip) cannot stand in for a rail item. */
function navSections(html) {
  const i = html.indexOf('id="cth-nav-sections"');
  assert.ok(i >= 0, 'the rail nav-sections region must render under Pro');
  return html.slice(i, html.indexOf('</aside>', i));
}
const RAIL = navSections(PRO);

test('t-708: the MEMORY group renders ONE item, and its name is the one that covers both views', () => {
  const memIdx = RAIL.indexOf('fullscreenTerminal.navGroupMemory');
  const floorIdx = RAIL.indexOf('fullscreenTerminal.navGroupFloor');
  assert.ok(memIdx >= 0 && floorIdx > memIdx, 'MEMORY then FLOOR, in rail order');
  const memoryGroup = RAIL.slice(memIdx, floorIdx);
  const buttons = memoryGroup.match(/<button/g) ?? [];
  assert.equal(buttons.length, 1, `MEMORY must hold exactly one rail item (got ${buttons.length}) — Nicolás's red cross deletes the second`);
  assert.ok(memoryGroup.includes('fullscreenTerminal.navMemoryGraph'),
    'the surviving item is named for both views (navMemoryGraph)');
});

test("t-708: the graph's own rail item is GONE from the whole rail — not moved to another group", () => {
  assert.ok(!RAIL.includes('commandCenter.tabs.graph'),
    'no rail item may render the graph tab label any more');
  assert.ok(!RAIL.includes('data-icon="graph"'),
    "the graph icon must not appear in the rail either — the item is gone, not merely relabelled");
});

test('t-708: the surviving item still opens the memory tab (the same click it always was)', () => {
  assert.match(ftSrc, /onClick=\{\(\) => openGodTab\(tb\.key\)\}/,
    'the rail item still dispatches by tab key — no special-cased memory handler');
  // t-709 re-wording (Oscar): this used to pin `… navMemoryGraph' : tb.labelKey`, i.e. the memory
  // override AND whatever came after it. t-709 legitimately inserted its own override between the
  // two and turned this red — the same brittleness I gated t-704 on (t629c pinned the exact wording
  // of a guard that a later card had to reshape). So it now asserts the two things that are actually
  // the rule: the memory override exists, and the chain still ENDS in the shared labelKey fallback,
  // which is what makes every override rail-only. What sits between them is not this test's business.
  assert.match(ftSrc, /tb\.key === 'memory' \? 'fullscreenTerminal\.navMemoryGraph' :/,
    'the new name must be a RAIL-ONLY label override, like triggers/human above it');
  assert.match(ftSrc, /: tb\.labelKey\)\}/,
    'the override chain must still fall back to the shared TABS label — that fallback is what keeps Office untouched');
});

test('t-708: the shared TABS label is untouched — Office keeps its own memory and graph tabs', () => {
  assert.ok(ccSrc.includes("{ key: 'memory', labelKey: 'commandCenter.tabs.memory', icon: 'memory' },"),
    'commandCenter.tabs.memory still names Office\'s memory tab');
  assert.ok(ccSrc.includes("{ key: 'graph', labelKey: 'commandCenter.tabs.graph', icon: 'graph' },"),
    'the graph tab row in TABS is untouched');
  assert.match(ccSrc, /\{tab === 'graph' && skin !== 'professional' && \(/,
    "Office's separate MemoryGraphPanel render is untouched");
});

test('t-708: under Pro the graph view is still reachable — the fused screen serves BOTH tabs and owns the switcher', () => {
  assert.match(ccSrc, /skin === 'professional' && \(tab === 'memory' \|\| tab === 'graph'\)/,
    'one Pro screen for both tabs (t-520 stage 1) — that is why one rail item is enough');
  assert.match(ccSrc, /onView=\{\(v\) => setTab\(v === 'graph' \? 'graph' : 'memory'\)\}/,
    "the screen's own view switcher still moves the tab to 'graph'");
});

test('t-708: Office draws no rail at all, so this card cannot have changed it', () => {
  assert.ok(!OFFICE.includes('id="cth-nav-sections"'), 'the nav rail is Professional-only');
  assert.ok(!OFFICE.includes('fullscreenTerminal.navMemoryGraph'), 'the new label never reaches Office');
});

// ── the name, in every locale ───────────────────────────────────────────────

const loc = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));

test('t-708: all four locales carry the new key; es-AR is Nicolás\'s own wording; ar/zh-CN carry the English on their PENDING_HUMAN lists', () => {
  const en = loc('en').fullscreenTerminal.navMemoryGraph;
  assert.equal(en, 'memory & graph');
  assert.equal(loc('es-AR').fullscreenTerminal.navMemoryGraph, 'memoria y grafo',
    'his markup writes "memoria y grafo" beside the surviving item');
  for (const c of ['ar', 'zh-CN']) {
    assert.equal(loc(c).fullscreenTerminal.navMemoryGraph, en, `${c} carries the English until a human translates it`);
  }
  for (const f of ['test/arabic-ui.test.cjs', 'test/zh-cn-ui.test.cjs']) {
    assert.ok(read(f).includes("'fullscreenTerminal.navMemoryGraph'"),
      `${f}'s PENDING_HUMAN list must NAME it — an untranslated key is declared, never hidden`);
  }
});

test('t-708: the name mentions both views in en and es-AR — a one-view name would be the bug the merge creates', () => {
  for (const [c, words] of [['en', ['memory', 'graph']], ['es-AR', ['memoria', 'grafo']]]) {
    const v = loc(c).fullscreenTerminal.navMemoryGraph.toLowerCase();
    for (const w of words) assert.ok(v.includes(w), `${c}: the label must name "${w}" — it opens both views`);
  }
});

// ── negative controls ───────────────────────────────────────────────────────

const groupBlock = (src) => {
  const i = src.indexOf('const RAIL_GROUPS: { labelKey: string; keys: string[] }[] = [');
  return src.slice(i, src.indexOf('];', i));
};

test('NEGATIVE CONTROL: putting \'graph\' back in the MEMORY group must break the one-item rule', () => {
  const block = groupBlock(ftSrc);
  const back = block.replace("keys: ['memory'] },", "keys: ['memory', 'graph'] },");
  assert.notEqual(back, block, 'sanity: the substitution must find something to change');
  const keys = [...back.matchAll(/labelKey: 'fullscreenTerminal\.navGroupMemory', keys: \[([^\]]*)\]/g)]
    .flatMap((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
  assert.deepEqual(keys, ['memory', 'graph'], 'sanity: the mutated map is the pre-t-708 one');
  assert.equal(keys.length === 1, false, 'the assertion above (exactly one MEMORY item) is what would go red');
});

test('NEGATIVE CONTROL: dropping the rail-only override would put the OLD one-view name back on the item', () => {
  const stripped = ftSrc.replace("tb.key === 'memory' ? 'fullscreenTerminal.navMemoryGraph' : ", '');
  assert.notEqual(stripped, ftSrc, 'sanity: the substitution must find something to change');
  assert.ok(!stripped.includes("'fullscreenTerminal.navMemoryGraph'"),
    'without the override the rail would fall back to commandCenter.tabs.memory — "memoria", not "memoria y grafo"');
});
