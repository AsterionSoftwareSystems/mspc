'use strict';

/**
 * t-520 stage 1 (hive/research/munder-difflin/t520-memory-fusion-jim.md §C, §D.1):
 * under Pro, Memory and Graph are ONE screen with a Graph | List switcher (the
 * 0.5.2 frame sec-05). The existing graph panel and memory tab are wrapped, not
 * rewritten. Entering from `memory` shows List and from `graph` shows Graph.
 * The office skin keeps its two renders, and nothing is removed: TABS, the rail
 * and openGodTab are untouched (t509-nav-groups stays green without edits).
 *
 * FusedMemoryScreen is rendered for real (react-dom/server), with the same stub
 * map the other CommandCenterPanel suites use, and a graph stub that records
 * the props it receives.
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
  '@shared/imeGuard': { isComposingKey: () => false },
  // t-1048: god's own engine row gained an account picker. NOTE: this file's own `STUBS`
  // (module resolution) is a SEPARATE object from `STATE` above (mock store state) despite
  // the shared comment above STATE's PANEL_STUBS spread — that spread does NOT wire module
  // stubs for this harness; it has to be added here too.
  '@shared/claudeProfiles': { accountChangeStartsNewSession: () => false, ACCOUNT_DEFAULT: 'default' },
  '@/i18n/shownAccountLabel': { shownAccountLabel: (p) => p.label },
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

const { FusedMemoryScreen } = loadTsx('src/renderer/src/components/CommandCenterPanel.tsx');
const render = (view) => {
  graphProps = null;
  return renderToStaticMarkup(React.createElement(FusedMemoryScreen, { godId: 'god', view, onView: () => {}, onWho: () => {} }));
};
const selected = (html, key) => new RegExp(`aria-selected="true"[^>]*data-memory-view="${key}"`).test(html);

test('entering from the memory tab shows the List view: the existing memory tab, with List selected', () => {
  const html = render('list');
  assert.ok(selected(html, 'list') && !selected(html, 'graph'), 'List is the selected view');
  assert.match(html, /commandCenter\.memoryFile/, 'the existing memory tab renders inside');
  assert.doesNotMatch(html, /data-stub="graph"/, 'the graph is not rendered behind it');
});

test('entering from the graph tab shows the Graph view, fed the screen\'s shared log', () => {
  const html = render('graph');
  assert.ok(selected(html, 'graph') && !selected(html, 'list'), 'Graph is the selected view');
  assert.match(html, /data-stub="graph"/);
  assert.ok(Array.isArray(graphProps.log), 'the screen hands its log to the graph (one poll, §C.5)');
  assert.equal(typeof graphProps.onRefreshLog, 'function', 'the graph\'s refresh button refreshes the screen\'s log');
});

test('the switcher is labelled as in sec-05 and its labels exist in all four locales', () => {
  const html = render('graph');
  assert.match(html, /role="tablist"[^>]*aria-label="commandCenter\.memoryViews\.label"/);
  for (const loc of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const d = JSON.parse(read(`src/renderer/src/i18n/locales/${loc}.json`));
    for (const k of ['label', 'graph', 'list']) assert.ok(d.commandCenter.memoryViews[k], `${loc}: commandCenter.memoryViews.${k}`);
  }
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json')).commandCenter.memoryViews;
  assert.deepEqual([en.graph, en.list], ['Graph', 'List'], 'the labels the frame shows');
});

test('Pro gets ONE slot for both tabs; the office skin keeps its two renders unchanged', () => {
  const cc = read('src/renderer/src/components/CommandCenterPanel.tsx');
  assert.match(cc, /\{skin === 'professional' && \(tab === 'memory' \|\| tab === 'graph'\) && \(\s*<FusedMemoryScreen\s+godId=\{agent\.id\}\s+view=\{tab === 'graph' \? 'graph' : 'list'\}\s+onView=\{\(v\) => setTab\(v === 'graph' \? 'graph' : 'memory'\)\}/);
  assert.match(cc, /\{tab === 'memory' && skin !== 'professional' && \(\s*<MemoryTab godId=\{agent\.id\} who=\{selectedMemoryAgent \?\? undefined\} onWho=\{setSelectedMemoryAgent\} \/>/);
  assert.match(cc, /\{tab === 'graph' && skin !== 'professional' && \(\s*<MemoryGraphPanel\s+godId=\{agent\.id\}\s+onJumpToMemory=\{\(id\) => \{ setSelectedMemoryAgent\(id\); setTab\('memory'\); \}\}\s+\/>/);
  assert.equal((cc.match(/<FusedMemoryScreen/g) || []).length, 1, 'exactly one slot, so switching views never remounts it');
});

test('one log poll: the screen polls only while the Graph view is up, and the graph stops polling when it is handed a log', () => {
  const cc = read('src/renderer/src/components/CommandCenterPanel.tsx');
  assert.match(cc, /if \(view !== 'graph'\) return;\s*refreshLog\(\);\s*const timer = setInterval\(whenVisible\(refreshLog\), 5000\);/);
  const mg = read('src/renderer/src/components/MemoryGraphPanel.tsx');
  assert.match(mg, /const pollsItself = externalLog === undefined;\s*useEffect\(\(\) => \{\s*if \(!pollsItself\) return;/);
  assert.match(mg, /const log = externalLog \?\? ownLog;/);
  assert.match(mg, /onClick=\{onRefreshLog \?\? refresh\}/);
});
