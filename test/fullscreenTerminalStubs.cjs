'use strict';

/**
 * t-814 — ONE place that knows what `FullscreenTerminal.tsx` imports. The t-805 idea, applied to
 * the other component that harnesses keep executing: `commandCenterPanelStubs.cjs` covers the
 * panel, and until now every harness that renders the fullscreen shell kept its own copy of this.
 *
 * WHY, measured on t-773: one new hook (`useTerminalThemeMirror`) imported by FullscreenTerminal
 * meant the same stub added by hand to seven harnesses (plus a flat-name copy in t704), and any
 * harness missed would have died with `unstubbed import` at somebody else's gate. The drift was
 * already visible in the copies: one had a `'./terminalFontSize'` entry merged INSIDE its
 * `'./terminalPool'` object literal — valid JavaScript, so nothing ever failed — and carried three
 * terminalPool functions the component stopped importing long ago.
 *
 * `t814-fullscreen-stub-coverage.test.cjs` fails the moment FullscreenTerminal imports a module or
 * a NAME this table does not cover — names, not just modules: `./terminalPool` means
 * `acquireTerminal` to the panel and `reflowTerminal` here, so a module-level check would pass
 * while the harness still died.
 *
 * HOW HARNESSES USE IT: spread FIRST, keep your own entries after — the harness still decides what
 * any module it asserts about means:
 *
 *     const STUBS = { ...FT_STUBS, react: REACT, '@/design/skin': { useAppSkin: () => SKIN } };
 *
 * A harness that resolves every import through ONE flat table of export names (t704) uses
 * `ftBindings()` instead — the same defaults, keyed by name.
 *
 * WHAT BELONGS HERE: FullscreenTerminal's local/aliased imports, plus `react-dom`. `react-dom` is
 * the one real node module included, deliberately and against the t-805 rule: every harness
 * stubbed it identically, because `createPortal` cannot render under the server renderer these
 * harnesses use. `react` and `react-i18next` stay out — the shims fall back to the real modules.
 *
 * WHAT THESE DEFAULTS PROMISE: nothing but resolvability. A component renders nothing, a predicate
 * is false, a list is empty, a hook reports the quiet state. A harness that asserts anything about
 * a module overrides it; a default that pretended to be the product would let a test measure this
 * file instead.
 *
 * WHY THERE IS NO App.tsx TABLE, although t-773 changed App.tsx too: no harness EXECUTES App.tsx
 * (the widest stub map covers 6 of its 41 local value imports; the rest only read it as text). A
 * table with no consumer would be a thing that exists and is not wired, and it would drift with
 * nobody to notice. When a harness starts rendering App, that harness is the reason to add one.
 */

const none = () => null;          // a component that renders nothing
const noop = () => {};            // a side effect that does nothing
const no = () => false;

const FT_STUBS = {
  // ── the one real node module (see header) ──────────────────────────────────────────────────
  'react-dom': { createPortal: none },

  // ── chrome, controls and modals ────────────────────────────────────────────────────────────
  './PixelBadge': { PixelBadge: none },
  './PixelButton': { PixelButton: none },
  './Icon': { Icon: none },
  './SpritePortrait': { SpritePortrait: none },
  './KnightRiderInfoCard': { KnightRiderInfoCard: none },
  './StuckBanner': { StuckBanner: none },
  './UpdateBadge': { UpdateBadge: none },
  './RealtimeMichaelToggle': { RealtimeMichaelToggle: none },
  './AgentControlStrip': { AgentControlStrip: none },
  './TerminalZoomControl': { TerminalZoomControl: none },
  './PixelMenu': { PixelMenu: none },
  './EditAgentModal': { EditAgentModal: none },
  './DeleteAgentModal': { DeleteAgentModal: none },
  './RecoverAgentModal': { RecoverAgentModal: none },
  '@/realtime/CostHud': { CostHud: none },

  // ── what the fullscreen shell hosts ────────────────────────────────────────────────────────
  // CommandCenterPanel is stubbed, not loaded: a harness that wants the real panel loads it with
  // PANEL_STUBS. The nav tabs are an empty list — a harness that asserts on tabs supplies its own.
  './CommandCenterPanel': { CommandCenterPanel: none, GLOBAL_NAV_TABS: [] },
  './PtyTerminalView': { PtyTerminalView: none },
  './MessageQueueComposer': { MessageQueueComposer: none },
  './TasksKanban': { useHiveTasks: () => [], waitsOnHuman: no },
  './TeamsSidebarSection': { TeamsSidebarSection: none },

  // ── terminal plumbing ──────────────────────────────────────────────────────────────────────
  './terminalPool': { useHasTerminalDraft: no, disposeTerminal: noop, reflowTerminal: noop, notifyThemeChangeAll: noop },
  './terminalRecovery': { terminalInstanceKey: (id) => String(id) },
  './terminalFontSize': { useTerminalFontSize: () => 12 },
  '@/hooks/usePtyParser': { usePtyParser: () => noop },

  // ── theme, skin, locale ────────────────────────────────────────────────────────────────────
  '@/design/skin': { useAppSkin: () => 'professional' },
  '@/design/theme': { useAppTheme: () => 'light', toggleAppTheme: noop },
  // t-773: the theme toggles mirror into config.terminalTheme through this hook. Quiet by default;
  // its own outcomes are t773-terminal-theme-mirror.test.cjs's subject.
  '@/design/useTerminalThemeMirror': { useTerminalThemeMirror: () => ({ notice: undefined, mirror: noop }) },
  '@/i18n/useDirection': { useRtl: no },
  '@/i18n/shownAccountLabel': { shownAgentAccountLabel: none },

  // ── store, identity, portraits ─────────────────────────────────────────────────────────────
  // `useStore` is the one almost every harness overrides. The default answers "no agents, nothing
  // selected" rather than throwing.
  '@/store/store': { useStore: (sel) => (typeof sel === 'function' ? sel({ agents: [], selectedId: null }) : undefined), triggerHistoryVisible: no },
  '@/hooks/useRestoreTeam': { useRestoreTeam: () => ({ restoring: false, autoRestoring: false, restoreTeam: noop }) },
  '@/scene/office/pickableCast': { drawnCharacterFor: (_theme, agent) => agent && agent.character },
  '@/scene/office/portraitArt': { PORTRAIT_W: 16 },
  '@shared/fork': { FORK_NAME: 'MSPC' }
};

/**
 * The same defaults keyed by EXPORT NAME, for a harness whose shim answers every import from one
 * flat table (t704). Built from FT_STUBS, so it cannot fall behind it. `react-dom` is left out: a
 * flat table's jsx-runtime shim never reaches it.
 */
function ftBindings() {
  const flat = {};
  for (const [spec, mod] of Object.entries(FT_STUBS)) {
    if (spec === 'react-dom') continue;
    Object.assign(flat, mod);
  }
  return flat;
}

module.exports = { FT_STUBS, ftBindings };
