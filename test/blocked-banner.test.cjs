'use strict';

/**
 * `blockReason` was a finished feature missing its last centimetre. usePtyParser
 * has been computing it — summary, detail, the approve/deny actions — writing it
 * into the store, and no surface read it back, so an agent stuck waiting on the
 * human announced that only inside the terminal scrollback.
 *
 * WHERE IT MOUNTS WAS MEASURED, NOT GUESSED, and the obvious answer was wrong.
 * The parser writes blockReason ONLY for the god agent (usePtyParser.ts,
 * `if (isGod)`; the sub-agent arm writes `blockReason: undefined` explicitly).
 * And AgentDetailPanel — the panel that shows one agent — returns
 * <CommandCenterPanel/> for god before rendering anything of its own. Mounting
 * the banner on AgentDetailPanel would have put it exactly where the data can
 * never arrive, and it would have looked correct in review.
 *
 * SO THE PANEL IS RENDERED FOR REAL, through react-dom's server renderer, with
 * the child components stubbed to trivial passthroughs. The claim under test is
 * that the reason reaches the markup and that it stays away when it should —
 * not how a PixelButton looks. Absence is half the feature and cannot be tested
 * on BlockedBanner itself, which always renders what it is handed: only the
 * mount decides whether it appears at all.
 *
 * WHAT THIS DOES NOT PROVE, stated rather than implied:
 *   - that it LOOKS right, that the coral on cream has usable contrast, or that
 *     it appears at the right moment of a real session. That needs the running
 *     app and a pair of eyes; nobody has seen this rendered.
 *   - that clicking Approve reaches the pty. The handler calls
 *     window.cth.writePty, which is an IPC boundary this harness does not cross.
 *     What is pinned is the wiring up to that call.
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

/** Surfaces whatever text it is given and nothing of its own — `label` as well
 *  as `children`, because PixelBadge/PixelButton take text as a prop and a stub
 *  that only forwarded children would silently drop it. */
const passthrough = (tag) => (props) =>
  React.createElement(tag, null, props.children ?? props.label ?? null);
const nothing = () => null;

const STUBS = {
  // t-805: one shared table of what CommandCenterPanel imports, so a new VALUE import in the
  // panel is ONE edit there instead of eighteen here (and t805-panel-stub-coverage catches it
  // the moment it is added). Spread FIRST: every entry below still overrides it.
  ...require('./commandCenterPanelStubs.cjs').PANEL_STUBS,
  'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
  '@/i18n/useDirection': { useRtl: () => false },
  '@/hooks/usePtyParser': { usePtyParser: () => () => {} },
  // t-511 stage 3: the header now ALSO calls useFleetTelemetry (for the
  // floor screen's live subtitle) plus isBreakerArmed/totalTokens directly.
  // t-511 stage 3 B3 fix: fleetTokenTotal (the header's Σtokens), called
  // unconditionally in the component body, same as taskCounts/waitsOnHuman.
  '@/hooks/useTelemetry': {
    useFleetTelemetry: () => ({ breakers: {}, samples: {} }),
    isBreakerArmed: () => false,
    totalTokens: () => 0,
    fleetTokenTotal: () => 0
  },
  './terminalPool': { acquireTerminal: () => {}, disposeTerminal: () => {}, resetTerminal: () => {} },
  './terminalFontSize': { DEFAULT_TERMINAL_FONT_SIZE: 12, MAX_TERMINAL_FONT_SIZE: 40, MIN_TERMINAL_FONT_SIZE: 8, getTerminalFontSize: () => 12, setTerminalFontSize: () => {}, useTerminalFontSize: () => 12 }, // t-644: the header row's zoom
  './TerminalZoomControl': { TerminalZoomControl: () => null },
  './terminalRecovery': { terminalInstanceKey: (id) => String(id) },
  './PixelPanel': { PixelPanel: passthrough('div') },
  './PixelBadge': { PixelBadge: passthrough('span') },
  './PixelButton': { PixelButton: passthrough('button') },
  './SpritePortrait': { SpritePortrait: nothing },
  // t-502: the Pro header's Knight Rider card + the theme rule (themeRegistry pulls in pixi).
  './KnightRiderInfoCard': { KnightRiderInfoCard: nothing, hasKnightRiderCard: () => false },
  // t-511 stage 2: the Pro tool-tab header chip — office-skin stub above means
  // it's never actually rendered here, but the import is still eager at load time.
  './ProPageHeader': { ProPageHeader: (p) => React.createElement('div', Object.fromEntries(Object.entries(p).filter(([k]) => k.startsWith('data-'))), p.title, p.subtitle, p.children) }, // t-582: CommandCenterPanel's new local import
  './feedScrollAnchor': { AT_TOP_THRESHOLD_PX: 4, wasAtTop: () => true, nextFeedScrollTop: () => 0 }, // t-669: pure scroll-anchor math, never invoked under SSR
  './AgentChip': { AgentChip: nothing },
  '@/scene/office/pickableCast': { drawnCharacterFor: (_theme, a) => a.character },
  './PtyTerminalView': { PtyTerminalView: nothing },
  './MessageQueueComposer': { MessageQueueComposer: nothing },
  // t-511 stage 3: the header derives its live tasks/human subtitles through
  // these same exported functions, called unconditionally in the component
  // body (not just inside the tasks tab).
  './TasksKanban': {
    TasksKanban: nothing,
    parseTasks: () => [],
    taskCounts: () => ({ todo: 0, doing: 0, blocked: 0, done: 0 }),
    waitsOnHuman: () => false,
    POLL_MS: 5000,
    useHiveTasks: () => [] // t-516 C1: the header reads the shared ledger
  },
  './AskMeTab': { AskMeTab: nothing },
  '@/hooks/whenVisible': { whenVisible: (f) => f }, // t-516 C2
  './triggers/TriggersTab': { TriggersTab: nothing },
  './triggers/TriggerHistoryTab': { TriggerHistoryTab: nothing },
  './WorkersTab': { WorkersTab: nothing },
  './SkillsTab': { SkillsTab: nothing },
  './MemoryGraphPanel': { MemoryGraphPanel: nothing },
  './DeleteAgentModal': { DeleteAgentModal: nothing }, // t-496: the Archived list's delete confirm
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
  './ProEffectNote': { ProEffectNote: nothing }, // t-521: renders nothing in the office skin this suite stubs
  './Icon': { Icon: nothing }
};

/** The store is read through a selector AND through getState(); both have to
 *  answer, because a render-time getState() that returns undefined throws. */
const STATE = {
  agents: [], restorableAgents: [], archivedAgents: [], selectedId: 'god',
  triggerHistoryVisibleIds: [],
  setIdeOpen: () => {}, updateAgent: () => {}, pushFeed: () => {},
  ccTabRequest: null, requestCommandCenterTab: () => {},
  webhookTriggers: [] // t-511 stage 3: the header's live "N endpoints" subtitle
};
const useStore = (selector) => (typeof selector === 'function' ? selector(STATE) : STATE);
useStore.getState = () => STATE;
STUBS['@/store/store'] = { useStore, triggerHistoryVisible: () => false };
STUBS['@shared/agentRole'] = { roleForHiveSpawn: () => '' };
STUBS['@shared/agentProvider'] = { isGodEligible: () => true };
STUBS['@shared/imeGuard'] = { isComposingKey: () => false };
STUBS['@/i18n/platformCopy'] = { osVariant: () => 'Mac', holdKeyVariant: () => 'Mac' };
// t-505 stage 3: CommandCenterPanel's tab row now branches on this hook.
STUBS['@/design/skin'] = { useAppSkin: () => 'office' };
// t-532: the Pro card tails (a hook that reads the terminal pool) are off in office.
STUBS['@/hooks/useTerminalTails'] = { useTerminalTails: () => ({}) };
STUBS['@/store/config'] = {
  buildSpawnCommand: () => '', decodeProviderModel: () => null,
  encodeProviderModel: () => '', inferAgentProvider: () => 'claude',
  isClaudeProvider: () => true, modelProvidersForAgent: () => [],
  modelsForProvider: () => [], providerPreset: () => ({ id: 'claude', label: 'Claude' }),
  tokenizeCommand: () => [], AGENT_PROVIDER_PRESETS: []
};

function loadTsx(relativePath) {
  const file = path.resolve(root, relativePath);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true
    },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (request) => {
    // BlockedBanner is the thing under test, so it is loaded for real — and this check comes FIRST
    // on purpose (t-805). The shared stub table covers every module the panel imports, this one
    // included, so consulting the table first would hand this file an inert `() => null` in place
    // of the component it exists to measure: every assertion below would go green against nothing.
    if (request === './BlockedBanner') return loadTsx('src/renderer/src/components/BlockedBanner.tsx');
    if (STUBS[request]) return STUBS[request];
    return require(request);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}

const { CommandCenterPanel } = loadTsx('src/renderer/src/components/CommandCenterPanel.tsx');

const REASON = {
  summary: 'Waiting for your reply',
  detail: 'Claude is waiting for input. Check the terminal for the exact prompt.',
  actions: [
    { label: 'Approve', kind: 'approve', send: 'y\r' },
    { label: 'Deny', kind: 'deny', send: 'n\r' }
  ]
};

const GOD = {
  id: 'god', name: 'Michael', isGod: true, character: 'michael', accent: 'coral',
  description: 'runs the floor', project: 'munder-difflin', cwd: '/tmp/x',
  status: 'idle', action: 'awaiting', ptyId: 'pty-1'
};

const render = (agent) => renderToStaticMarkup(React.createElement(CommandCenterPanel, { agent }));

test('a blocked god shows the reason on screen, not only in the scrollback', () => {
  const html = render({ ...GOD, status: 'blocked', blockReason: REASON });
  assert.ok(html.includes(REASON.summary), 'the summary must reach the markup');
  assert.ok(html.includes(REASON.detail), 'and so must the detail');
  for (const a of REASON.actions) {
    assert.ok(html.includes(a.label), `the ${a.label} action must render as something clickable`);
  }
});

test('no reason, no banner — the panel renders without it', () => {
  // Absence is half the feature, and it cannot be tested on BlockedBanner
  // itself: that component always renders what it is handed. Only the mount
  // decides whether it appears at all.
  const html = render(GOD);
  assert.ok(html.length > 0, 'the panel must still render — an empty string would pass every check below');
  assert.ok(!html.includes(REASON.summary), 'a banner appeared with nothing to report');
  assert.ok(!html.includes('blockedBanner.needsYou'), 'the banner headline leaked without a reason');
});

test('a stale reason on a running god does not keep the banner up', () => {
  // The parser clears blockReason on exactly ONE path (the sub-agent arm), and
  // updateAgent is a shallow merge, so the object OUTLIVES the block: after the
  // god answers and goes back to work, status moves to 'working' and the reason
  // stays behind. Rendering on the object alone would pin a banner that never
  // goes away, which is why the mount is guarded on status as well.
  for (const status of ['working', 'idle']) {
    const html = render({ ...GOD, status, blockReason: REASON });
    assert.ok(!html.includes(REASON.summary),
      `a leftover reason still showed a banner while the agent was ${status}`);
  }
});

test('the banner carries the headline and the actions, with the reason it was given', () => {
  const html = render({ ...GOD, status: 'blocked', blockReason: REASON });
  assert.ok(html.includes('blockedBanner.needsYou'),
    'the "needs you" headline is what makes it a call for the human');
  // The key resolves in every locale — a missing one would render as the key
  // itself on a banner whose whole job is to be readable in a hurry.
  for (const name of ['en', 'ar', 'zh-CN']) {
    const data = JSON.parse(read(`src/renderer/src/i18n/locales/${name}.json`));
    assert.equal(typeof data.blockedBanner?.needsYou, 'string', `${name}: blockedBanner.needsYou must resolve`);
  }
});

test('the optional command block appears only when there is a command', () => {
  // usePtyParser does not fill `command` today, so this is the shape the banner
  // promises rather than a path in use. Pinned because the banner reads it and a
  // future producer will hand it over.
  const withCmd = render({ ...GOD, status: 'blocked', blockReason: { ...REASON, command: 'rm -rf build' } });
  assert.ok(withCmd.includes('rm -rf build'), 'a command awaiting confirmation must be shown verbatim');
  const without = render({ ...GOD, status: 'blocked', blockReason: REASON });
  assert.ok(!without.includes('$ '), 'no command, no command row');
});
