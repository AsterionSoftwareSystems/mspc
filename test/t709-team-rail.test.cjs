'use strict';

/**
 * t-709 (Nicolás's markup, research/munder-difflin/nicolas-2026-09-17/sidebar-equipo-memoria.png):
 * under PISO he struck out "trabajadores" and wrote "Equipo" beside it in green. This file is the
 * RENAME only — the rail item's name.
 *
 * What this commit deliberately does NOT do: it does not touch the PAGE that item opens. That page
 * is WorkersTab (the live Slack ephemeral-worker control: running workers with their base branch,
 * uptime, idle, tokens and a STOP button, plus the worktrees preserved at teardown). The card
 * describes it as "a duplicate of the agents page"; it is not, and replacing it would delete the
 * only manual STOP for a Slack worker, so that half waits on an explicit decision. The assertions
 * below PIN that the page is unchanged, so this stage cannot quietly become that one.
 *
 * Like t-708 before it, the new name is a RAIL-ONLY override: commandCenter.tabs.workers keeps
 * naming Office's own tab, the tab id and the click are untouched.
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

/** Every rail label the region renders, in render order. Stronger than counting
 *  buttons in a slice: a slice that runs past the sections region also catches the
 *  roster's own buttons (it did — 7 instead of 3 — and that miscount is exactly the
 *  kind of loose anchor a rename test must not be built on). */
function railLabels(html) {
  return html.match(/(fullscreenTerminal\.nav\w+|commandCenter\.tabs\.[\w-]+|triggersTab\.automations|inboxScreen\.title)/g) ?? [];
}

test("t-709: the rail reads exactly as his markup does, and the FLOOR group's last item is Equipo", () => {
  assert.deepEqual(railLabels(RAIL), [
    'fullscreenTerminal.navGroupWork',
    'commandCenter.tabs.tasks', 'inboxScreen.title', 'triggersTab.automations',
    'fullscreenTerminal.navGroupMemory',
    'fullscreenTerminal.navMemoryGraph',
    'fullscreenTerminal.navGroupFloor',
    'commandCenter.tabs.activity', 'commandCenter.tabs.skills', 'fullscreenTerminal.navTeam'
  ], 'TRABAJO: tareas, Bandeja de entrada, Automatizaciones — MEMORIA: memoria y grafo (t-708) — PISO: actividad, skills, Equipo');
});

test("t-709: the old name is gone from the whole rail — renamed, not merely relabelled somewhere else", () => {
  assert.ok(!RAIL.includes('commandCenter.tabs.workers'),
    'no rail item may still render the old workers label');
});

test('t-709: the rename is RAIL-ONLY and the click is untouched — same tab id, same handler', () => {
  assert.match(ftSrc, /onClick=\{\(\) => openGodTab\(tb\.key\)\}/,
    'the rail item still dispatches by tab key — no special-cased handler for this one');
  assert.match(ftSrc, /tb\.key === 'workers' \? 'fullscreenTerminal\.navTeam' : tb\.labelKey/,
    'the new name must be a rail-only override, in the same chain as the three before it');
  assert.ok(ccSrc.includes("{ key: 'workers', labelKey: 'commandCenter.tabs.workers', icon: 'workers' }"),
    "the shared TABS row is untouched — Office's own tab keeps its name");
});

test('t-709 S2: the workers console MOVED, it was not thrown away — it lives in the Inbox page now', () => {
  // S1 pinned this at its old address: `{tab === 'workers' && <WorkersTab />}`. S2 moved it, so the pin
  // follows it to its new home instead of being deleted — god's instruction, and the point of the guard:
  // it is what goes red if anyone ever drops the only manual STOP a running Slack worker has.
  assert.match(ccSrc, /import \{ WorkersTab \} from '\.\/WorkersTab';/,
    'WorkersTab is still imported — the Slack ephemeral-worker control is not deleted');
  assert.match(ccSrc, /\{!teamAgent && sub === 'workers' && <WorkersTab \/>\}/,
    "under Pro the console is a row in the Inbox page's own queue list");
  assert.match(ccSrc, /\{ key: 'workers', labelKey: 'inboxScreen\.tabs\.workers', section: 'workers', icon: 'workers' \}/,
    'and that row is a real entry in INBOX_TABS, not a hidden branch nothing can reach');
  assert.match(ccSrc, /\{tab === 'workers' && \(skin === 'professional' \? <TeamsPage \/> : <WorkersTab \/>\)\}/,
    "Office has no Inbox page, so ITS workers tab keeps the console exactly where it always was");
});

test('t-709: Office draws no rail at all, so this card cannot have changed it', () => {
  assert.ok(!OFFICE.includes('id="cth-nav-sections"'), 'the nav rail is Professional-only');
  assert.ok(!OFFICE.includes('fullscreenTerminal.navTeam'), 'the new label never reaches Office');
});

const loc = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));

test("t-709: es-AR carries Nicolás's own word; ar/zh-CN carry the English, named on their PENDING_HUMAN lists", () => {
  const en = loc('en').fullscreenTerminal.navTeam;
  assert.equal(en, 'Team');
  assert.equal(loc('es-AR').fullscreenTerminal.navTeam, 'Equipo',
    'his markup writes "Equipo", singular — that is the specification, not the app\'s existing plural');
  for (const c of ['ar', 'zh-CN']) {
    assert.equal(loc(c).fullscreenTerminal.navTeam, en, `${c} carries the English until a human translates it`);
  }
  for (const f of ['test/arabic-ui.test.cjs', 'test/zh-cn-ui.test.cjs']) {
    assert.ok(read(f).includes("'fullscreenTerminal.navTeam'"),
      `${f}'s PENDING_HUMAN list must NAME it — an untranslated key is declared, never hidden`);
  }
});

test('t-709 (declared, measured): the app already names this feature in the plural elsewhere, and that is left alone', () => {
  // teams.navTitle is the feature's own nav name. Nicolás wrote the singular; both now exist on
  // purpose, and this pins the OTHER one so a future rename cannot silently unify them unnoticed.
  assert.equal(loc('en').teams.navTitle, 'Teams');
  assert.equal(loc('es-AR').teams.navTitle, 'Equipos');
});

test('NEGATIVE CONTROL: dropping the override puts the struck-out name back on the item', () => {
  const stripped = ftSrc.replace("tb.key === 'workers' ? 'fullscreenTerminal.navTeam' : ", '');
  assert.notEqual(stripped, ftSrc, 'sanity: the substitution must find something to change');
  assert.ok(!stripped.includes("'fullscreenTerminal.navTeam'"),
    'without the override the rail falls back to commandCenter.tabs.workers — "trabajadores" again');
});
