'use strict';

/**
 * t-805 — ONE place that knows what `CommandCenterPanel.tsx` imports.
 *
 * THE PROBLEM THIS EXISTS FOR (measured four times, most recently in t-772's gate): every harness
 * that loads the panel resolves its imports through a hand-maintained `STUBS` map. The panel is
 * imported by ~18 of them. So the moment the panel gains ONE new VALUE import, all eighteen die
 * with `Cannot find module`, and nothing says so until somebody runs the full suite at a gate —
 * by which point the author has moved on and a reviewer is reading 80 unrelated reds.
 *
 * The fix is not cleverness, it is location: the knowledge lives here once, and
 * `t805-panel-stub-coverage.test.cjs` fails the moment the panel imports something this table does
 * not cover. One new import, one edit, and the failure lands on the person who added it.
 *
 * HOW HARNESSES USE IT: spread this FIRST and keep their own entries AFTER, so a harness that
 * cares about a module keeps deciding what it means:
 *
 *     const STUBS = { ...PANEL_STUBS, react: REACT, './AgentChip': { AgentChip: marker('AgentChip') } };
 *
 * WHAT BELONGS HERE: only the panel's own local/aliased imports (`./…`, `@/…`, `@shared/…`), whose
 * job is to keep the module graph resolvable. Real node modules (`react`, `react-i18next`) are
 * deliberately absent — every harness's shim falls back to a real `require` for those, and a stub
 * here would quietly replace the real React.
 *
 * ONE RULE FOR HARNESSES THAT LOAD A MODULE FOR REAL: resolve it BEFORE consulting this table.
 * This table covers every module the panel imports, so a shim that checks it first will hand back
 * an inert `() => null` instead of the component the file exists to measure — and every assertion
 * in it will pass against nothing. `blocked-banner.test.cjs` loads the real BlockedBanner and
 * checks for it first for exactly this reason.
 *
 * WHAT THESE DEFAULTS PROMISE: nothing but resolvability. A component renders nothing, a predicate
 * is false, a list is empty. They are the *inert* answer on purpose: a harness that asserts
 * anything about a module must say so itself, and a default that pretended to be a real
 * implementation would let a test pass while measuring this file instead of the product.
 */

const none = () => null;          // a component that renders nothing
const noop = () => {};            // a side effect that does nothing
const zero = () => 0;
const no = () => false;

const PANEL_STUBS = {
  // ── panels, chrome and controls ────────────────────────────────────────────────────────────
  './PixelPanel': { PixelPanel: none },
  './PixelBadge': { PixelBadge: none },
  './PixelButton': { PixelButton: none },
  './ProEffectNote': { ProEffectNote: none },
  './SpritePortrait': { SpritePortrait: none },
  './KnightRiderInfoCard': { KnightRiderInfoCard: none, hasKnightRiderCard: no },
  './AgentChip': { AgentChip: none },
  './ProPageHeader': { ProPageHeader: none },
  './Icon': { Icon: none },
  './BlockedBanner': { BlockedBanner: none },
  './StuckBanner': { StuckBanner: none },
  './DeleteAgentModal': { DeleteAgentModal: none },
  './RecoverAgentModal': { RecoverAgentModal: none },

  // ── tabs and pages ─────────────────────────────────────────────────────────────────────────
  './AskMeTab': { AskMeTab: none },
  './WorkersTab': { WorkersTab: none },
  './SkillsTab': { SkillsTab: none },
  './triggers/TriggersTab': { TriggersTab: none },
  './triggers/TriggerHistoryTab': { TriggerHistoryTab: none },
  './MessageQueueComposer': { MessageQueueComposer: none },
  './PtyTerminalView': { PtyTerminalView: none },
  './MemoryGraphPanel': { MemoryGraphPanel: none, topicTotalOf: zero, topicsOf: () => [] },
  './TasksKanban': {
    TasksKanban: none, taskCounts: () => ({ todo: 0, doing: 0, blocked: 0, done: 0 }),
    waitsOnHuman: no, useHiveTasks: () => []
  },
  './TeamsSidebarSection': { TeamsSidebarSection: none },

  // ── terminal plumbing ──────────────────────────────────────────────────────────────────────
  './terminalPool': { acquireTerminal: noop, disposeTerminal: noop, resetTerminal: noop },
  './terminalRecovery': { terminalInstanceKey: (id) => String(id) },
  // t-876/W1: the zoom control (and the terminalFontSize store it used to read directly) moved to
  // its own shared component, TerminalZoomControl — see FullscreenTerminal's Header, which now
  // mounts the same one.
  './TerminalZoomControl': { TerminalZoomControl: none },
  '@/hooks/usePtyParser': { usePtyParser: () => noop },
  '@/hooks/useTerminalTails': { useTerminalTails: () => ({}) },

  // ── pure helpers the panel calls ───────────────────────────────────────────────────────────
  './feedScrollAnchor': { nextFeedScrollTop: zero },
  './restoreArchivedAgent': { restoreArchivedLive: async () => ({ ok: true }) },
  '@/hooks/whenVisible': { whenVisible: (f) => f },
  '@/scene/office/pickableCast': { drawnCharacterFor: (_theme, agent) => agent && agent.character },
  '@shared/agentRole': { roleForHiveSpawn: () => '' },
  '@shared/agentProvider': { isGodEligible: () => true },
  // t-1048: god's own engine row gained an account picker, same source list as EditAgentModal's.
  // t-2116 F2: god's engine-row picker's default option is the explicit ACCOUNT_DEFAULT
  // sentinel now, not undefined.
  '@shared/claudeProfiles': { accountChangeStartsNewSession: no, ACCOUNT_DEFAULT: 'default' },
  // t-814's fullscreenTerminalStubs.cjs stubs the SAME path for its own (unrelated)
  // shownAgentAccountLabel use; a harness that spreads both tables keeps whichever one of these
  // two entries is spread LAST, so this one carries both exports rather than silently dropping
  // FullscreenTerminal's.
  '@/i18n/shownAccountLabel': { shownAccountLabel: (p) => p.label, shownAgentAccountLabel: () => null },
  '@shared/imeGuard': { isComposingKey: no },
  '@/i18n/useDirection': { useRtl: no },
  '@/i18n/platformCopy': { osVariant: () => 'Mac' },
  '@/design/skin': { useAppSkin: () => 'professional' },

  // t-772: the Teams switch consumes its result through this helper. The REAL module, not a stub —
  // it is pure (no React, no window), so it costs nothing and cannot lie about what it decides.
  '@/teams/applyChange': require('./load-ts.cjs')('src/renderer/src/teams/applyChange.ts'),

  // ── store and config ───────────────────────────────────────────────────────────────────────
  // `useStore` is the one almost every harness overrides, because the panel's content comes from
  // it. The default answers "no agents, nothing selected" rather than throwing.
  '@/store/store': { useStore: (sel) => (typeof sel === 'function' ? sel({ agents: [], selectedId: null }) : undefined), triggerHistoryVisible: no },
  '@/hooks/useTelemetry': {
    useFleetTelemetry: () => ({ breakers: {}, samples: {} }), isBreakerArmed: no,
    fleetTokenTotal: zero, totalTokens: zero
  },
  '@/store/config': {
    buildSpawnCommand: () => '', decodeProviderModel: () => null, encodeProviderModel: () => '',
    inferAgentProvider: () => 'claude', isClaudeProvider: () => true, modelProvidersForAgent: () => [],
    modelsForProvider: () => [], providerCanResume: no, providerPreset: () => ({ id: 'claude', label: 'Claude' }),
    tokenizeCommand: () => [], AGENT_PROVIDER_PRESETS: []
  }
};

module.exports = { PANEL_STUBS };
