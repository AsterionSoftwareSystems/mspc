'use strict';

/**
 * t-524 stage 2 fix (Kelly's blocker on a26a945): god's view is CommandCenterPanel in
 * BOTH skins (AgentDetailPanel returns it for god before its header, and
 * FullscreenTerminal renders it instead of its Header), so god, whose stall freezes
 * the whole floor, had no "recover…" anywhere. This suite RENDERS CommandCenterPanel
 * for god in office and in professional (docked and fullscreen) and finds the button.
 *
 * Harness: the stub map of blocked-banner.test.cjs (the god CommandCenterPanel
 * render), with the skin switchable.
 *
 * NOT PROVEN: a click (this is a static render); the modal on screen.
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
  '@/hooks/useTerminalTails': { useTerminalTails: () => ({}) }, // t-532 (971a438) imports it
  './triggers/TriggersTab': { TriggersTab: nothing },
  './triggers/TriggerHistoryTab': { TriggerHistoryTab: nothing },
  './WorkersTab': { WorkersTab: nothing },
  './SkillsTab': { SkillsTab: nothing },
  './MemoryGraphPanel': { MemoryGraphPanel: nothing },
  './DeleteAgentModal': { DeleteAgentModal: nothing },
  './restoreArchivedAgent': { restoreArchivedLive: async () => ({ ok: true }) }, // t-549: the ARCHIVED list's restore
  './RecoverAgentModal': { RecoverAgentModal: nothing },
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
  './BlockedBanner': { BlockedBanner: nothing },
  '@/store/store': { useStore, triggerHistoryVisible: () => false },
  '@shared/agentRole': { roleForHiveSpawn: () => '' },
  // t-1048: god's own engine row gained an account picker (this file's STUBS is separate from any PANEL_STUBS spread elsewhere -- see t520-stage1's note).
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

const { CommandCenterPanel } = loadTsx('src/renderer/src/components/CommandCenterPanel.tsx');
const GOD = {
  id: 'god', name: 'Michael', isGod: true, character: 'michael', accent: 'coral',
  description: 'runs the floor', project: 'munder-difflin', cwd: '/tmp/x',
  status: 'idle', action: 'awaiting', ptyId: 'pty-1'
};
const render = (skin, props = {}) => {
  SKIN = skin;
  return renderToStaticMarkup(React.createElement(CommandCenterPanel, { agent: GOD, ...props }));
};
const buttons = (html) => (html.match(/<button>recoverAgent\.button<\/button>/g) || []).length;

test('god in the OFFICE skin: the Command Center header offers exactly one "recover…"', () => {
  assert.equal(buttons(render('office')), 1);
});

test('god in the PROFESSIONAL skin, docked and fullscreen: exactly one "recover…"', () => {
  assert.equal(buttons(render('professional')), 1, 'docked');
  assert.equal(buttons(render('professional', { fullscreen: true, rosterCollapsed: false, onToggleRoster: () => {} })), 1, 'fullscreen');
});

test('the button opens RecoverAgentModal for god; it sits after auto and IDE (⧉ is gone since t-541)', () => {
  const cc = read('src/renderer/src/components/CommandCenterPanel.tsx');
  assert.match(cc, /import \{ RecoverAgentModal \} from '\.\/RecoverAgentModal';/);
  assert.match(cc, /const \[recovering, setRecovering\] = useState\(false\);/);
  assert.match(cc, /onClick=\{\(\) => setRecovering\(true\)\} title=\{t\('recoverAgent\.buttonTip', \{ name: agent\.name \}\)\}>\s*\{t\('recoverAgent\.button'\)\}/);
  assert.match(cc, /\{recovering && <RecoverAgentModal agent=\{agent\} onClose=\{\(\) => setRecovering\(false\)\} \/>\}/);
  const ide = cc.indexOf("t('commandCenter.ide')");
  const rec = cc.indexOf("t('recoverAgent.button')");
  // t-541 (Nicolás's markup #2, R1) removed ⧉ from god's header, so recover… is last.
  assert.ok(ide > 0 && ide < rec, 'auto/IDE, then recover…');
  assert.doesNotMatch(cc, /onToggleRoster/, "no ⧉ in god's header any more");
});
