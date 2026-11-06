import { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { applyTeamsAction } from '@/teams/applyChange';
import type { TFunction } from 'i18next';
import type { AgentCharacterName } from '@/scene/office/characterNames';
import { PixelPanel } from './PixelPanel';
import { PixelBadge } from './PixelBadge';
import { PixelButton } from './PixelButton';
import { ProEffectNote } from './ProEffectNote';
import { SpritePortrait } from './SpritePortrait';
import { KnightRiderInfoCard, hasKnightRiderCard } from './KnightRiderInfoCard';
import { AgentChip } from './AgentChip';
import { ProPageHeader } from './ProPageHeader';
import { drawnCharacterFor } from '@/scene/office/pickableCast';
import { PtyTerminalView } from './PtyTerminalView';
import { MessageQueueComposer } from './MessageQueueComposer';
import { TasksKanban, taskCounts, waitsOnHuman, useHiveTasks, type HiveTask } from './TasksKanban';
import { whenVisible } from '@/hooks/whenVisible';
import { useTerminalTails } from '@/hooks/useTerminalTails';
import { AskMeTab } from './AskMeTab';
import { TriggersTab } from './triggers/TriggersTab';
import { TriggerHistoryTab } from './triggers/TriggerHistoryTab';
import { WorkersTab } from './WorkersTab';
import { SkillsTab } from './SkillsTab';
import { acquireTerminal, disposeTerminal, resetTerminal } from './terminalPool';
import { terminalInstanceKey } from './terminalRecovery';
import { Icon } from './Icon';
import { MemoryGraphPanel, topicTotalOf, topicsOf } from './MemoryGraphPanel';
import type { MessageLogEntry } from './memoryGraph/buildGraph';
import { BlockedBanner } from './BlockedBanner';
import { DeleteAgentModal } from './DeleteAgentModal';
import { nextFeedScrollTop } from './feedScrollAnchor';
import { RecoverAgentModal } from './RecoverAgentModal';
import { restoreArchivedLive } from './restoreArchivedAgent';
import { StuckBanner } from './StuckBanner';
// t-709 S2: the Equipo page shows the Teams UI that already exists, rather than a second
// implementation of it. This is a NEW local import into this file, so every harness that
// transpiles CommandCenterPanel.tsx needs the stub — the same move t-704 made in
// FullscreenTerminal.tsx, and the reason its four harnesses gained a line that day.
import { TeamsSidebarSection } from './TeamsSidebarSection';
import { useFleetTelemetry, isBreakerArmed, fleetTokenTotal, totalTokens } from '@/hooks/useTelemetry';
import { roleForHiveSpawn } from '@shared/agentRole';
import { useStore, triggerHistoryVisible, type Agent } from '@/store/store';
import { usePtyParser } from '@/hooks/usePtyParser';
import {
  buildSpawnCommand,
  decodeProviderModel,
  encodeProviderModel,
  inferAgentProvider,
  isClaudeProvider,
  modelProvidersForAgent,
  modelsForProvider,
  providerCanResume,
  providerPreset,
  tokenizeCommand,
  AGENT_PROVIDER_PRESETS,
  type AgentProvider
} from '@/store/config';
import { isGodEligible } from '@shared/agentProvider';
import { isComposingKey } from '@shared/imeGuard';
import { useRtl } from '@/i18n/useDirection';
import { useAppSkin } from '@/design/skin';
import { osVariant } from '@/i18n/platformCopy';
// t-876/W1: the control itself (and the terminalFontSize store it reads/writes) moved to
// TerminalZoomControl so the worker fullscreen Header can mount the identical zoom without
// duplicating it — one source of truth: composer, terminal and every zoom control scale together.
import { TerminalZoomControl } from './TerminalZoomControl';
// t-1048: god's engine-row account picker, same source list and label helper EditAgentModal uses.
import { accountChangeStartsNewSession, ACCOUNT_DEFAULT, type ClaudeAccountConfig, type ClaudeProfile } from '@shared/claudeProfiles';
import { shownAccountLabel } from '@/i18n/shownAccountLabel';

/** Michael's control surface. Shown instead of the plain terminal/files panel
 *  when the god agent is selected: terminal + queue, the floor roster (with
 *  per-agent model + dispatch + assistant access), a memory view, and a live
 *  activity feed / board / usage meter. */

// Both the AskMe (#human) tab and the Triggers tab live here. Triggers replaced
// the old Schedules tab: schedules are now one of four trigger types, and the
// whole surface lives in ./triggers (see src/shared/triggers.ts for the contract).
type CCTab = 'terminal' | 'floor' | 'tasks' | 'human' | 'triggers' | 'trigger-history'
  | 'memory' | 'graph' | 'activity' | 'skills' | 'workers';

/** Fallback denominator for the per-agent token meter when no floor token budget
 *  is configured — so the bar reads as a budget estimate (filled + remaining)
 *  rather than being pinned to 100% for whichever agent burns the most tokens. */
const DEFAULT_TOKEN_CAP = 1_000_000;

/** A GitHub issue as returned by `window.cth.githubIssues` (labels/assignees flattened). */
interface GHIssue {
  number: number;
  title: string;
  body: string;
  url: string;
  labels: string[];
  assignees: string[];
}

/** Canonical tab order. Not every entry is always shown — see `visibleTabs`. */
const TABS: { key: CCTab; labelKey: string; icon: Parameters<typeof Icon>[0]['name'] }[] = [
  { key: 'terminal', labelKey: 'commandCenter.tabs.terminal', icon: 'terminal' },
  { key: 'floor', labelKey: 'commandCenter.tabs.floor', icon: 'floor' },
  { key: 'tasks', labelKey: 'commandCenter.tabs.tasks', icon: 'check' },
  { key: 'human', labelKey: 'commandCenter.tabs.human', icon: 'ask' },
  { key: 'triggers', labelKey: 'commandCenter.tabs.triggers', icon: 'clock' },
  { key: 'trigger-history', labelKey: 'commandCenter.tabs.history', icon: 'ledger' },
  { key: 'memory', labelKey: 'commandCenter.tabs.memory', icon: 'memory' },
  { key: 'graph', labelKey: 'commandCenter.tabs.graph', icon: 'graph' },
  { key: 'activity', labelKey: 'commandCenter.tabs.activity', icon: 'activity' },
  { key: 'skills', labelKey: 'commandCenter.tabs.skills', icon: 'skills' },
  { key: 'workers', labelKey: 'commandCenter.tabs.workers', icon: 'workers' }
];

/** The tool tabs, canonical order preserved, minus 'terminal' — that one stays
 *  each agent's own default view, never a "tool" to jump to. Exported so t-493's
 *  Pro nav rail (FullscreenTerminal.tsx) reuses this list and these icons
 *  rather than keeping a second copy that can drift from Dwight's t-495 set. */
export const GLOBAL_NAV_TABS = TABS.filter((tb) => tb.key !== 'terminal');

/** t-574 (Nicolás): the Pro pages that are not an agent (t-574b: historial too). They draw no agent strip (the page title stays). */
const NON_AGENT_TABS: CCTab[] = ['human', 'memory', 'graph', 'floor', 'activity', 'skills', 'workers', 'trigger-history'];

/** @param fullscreen this instance IS the fullscreen overlay, so it owns the pty
 *  and renders the real terminal. The docked instance renders the "open in
 *  fullscreen" placeholder instead — two live xterms on one pty fight over its
 *  cols/rows and corrupt the display. */
export function CommandCenterPanel({ agent, fullscreen = false }: {
  agent: Agent; fullscreen?: boolean;
}) {
  const { t } = useTranslation();
  const skin = useAppSkin();
  const [tab, setTab] = useState<CCTab>('terminal');
  // The trigger-history ledger has nothing to say until an outside party can
  // reach us, so its tab appears only once an org key or a webhook exists. This
  // is the first config-gated tab in the panel: TABS stays the canonical order
  // and the gate is applied at render, so nothing else has to know about it.
  // The rule itself lives in the store (`triggerHistoryVisible`) beside the two
  // mirrors it reads — a second copy here would drift from Settings.
  const showHistory = useStore(triggerHistoryVisible);
  // Never leave the panel parked on a tab that has just been hidden.
  useEffect(() => {
    if (!showHistory && tab === 'trigger-history') setTab('terminal');
  }, [showHistory, tab]);
  const visibleTabs = TABS.filter((t) => t.key !== 'trigger-history' || showHistory);

  // External tab requests (the office task board → 'tasks', the boss-room
  // calendar → 'triggers'). seq-keyed so clicking again re-opens the tab even
  // if it was already requested.
  const ccTabRequest = useStore((s) => s.ccTabRequest);
  useEffect(() => {
    if (!ccTabRequest) return;
    const key = ccTabRequest.tab as CCTab;
    if (!TABS.some((t) => t.key === key)) return;
    // Read the gate live rather than depending on it — as a dependency it would
    // re-fire a stale request the moment the tab appeared.
    if (key === 'trigger-history' && !triggerHistoryVisible(useStore.getState())) return;
    setTab(key);
  }, [ccTabRequest]);
  // A task-detail "assign" pre-fills the Floor dispatch box and jumps to it.
  // Seeded via the store one-shot (the detail overlay lives app-wide now);
  // { seq } makes every assign distinct so identical text re-seeds.
  const [dispatchSeed, setDispatchSeed] = useState<{ text: string; seq: number }>({ text: '', seq: 0 });
  const dispatchSeedRequest = useStore((s) => s.dispatchSeedRequest);
  useEffect(() => {
    if (!dispatchSeedRequest) return;
    setDispatchSeed({ text: dispatchSeedRequest.text, seq: dispatchSeedRequest.seq });
  }, [dispatchSeedRequest]);
  // Lifted so the memory-graph tab can jump to a specific agent's memory file.
  const [selectedMemoryAgent, setSelectedMemoryAgent] = useState<string | null>(null);
  // t-559 S1 (Pro): the Agents page's search. Lifted here because the page header
  // below draws the box and FloorTab filters its rows by it.
  const [agentQuery, setAgentQuery] = useState('');
  const setAddAgentOpen = useStore((s) => s.setAddAgentOpen);
  // t-502: in Pro mode (this panel as the fullscreen overlay) the god is DRAWN
  // through the theme's rule — Devon on Knight Rider. The docked panel (chill)
  // keeps drawing his own character, exactly as before.
  const officeTheme = useStore((s) => s.officeTheme);
  const drawn = fullscreen ? drawnCharacterFor(officeTheme, agent) : agent.character;
  const updateAgent = useStore((s) => s.updateAgent);
  const setFullscreen = useStore((s) => s.setFullscreen);
  const fullscreenAgentId = useStore((s) => s.fullscreenAgentId);
  const onPtyStream = usePtyParser(agent.id);
  // True only for the DOCKED panel while the overlay holds this agent.
  const isFullscreenedHere = fullscreenAgentId === agent.id && !fullscreen;
  // v0.3.4: ONE floor-wide auto-delivery switch, moved off the per-agent
  // control strips — toggling applies to every live agent, god included.
  // Seeded from the god's own control state (the floor is kept in sync by
  // this single control, so any agent's state reflects the floor's).
  const [floorDeliveryPaused, setFloorDeliveryPaused] = useState(false);
  const [recovering, setRecovering] = useState(false); // t-524: god's recover…
  useEffect(() => {
    let alive = true;
    window.cth.controlSnapshot(agent.id)
      .then((s) => { if (alive && s) setFloorDeliveryPaused(s.autoDeliveryPaused); })
      .catch(() => { /* none */ });
    return () => { alive = false; };
  }, [agent.id]);
  const toggleFloorDelivery = async () => {
    const next = !floorDeliveryPaused;
    setFloorDeliveryPaused(next);
    const all = useStore.getState().agents;
    await Promise.all(all.map((a) => window.cth.controlAutoDelivery(a.id, next).catch(() => null)));
  };

  // t-511 stage 3 (O3): live subtitles, using ONLY items Jim marked EXISTS.
  // The header is ALWAYS mounted (unlike the tab bodies, which unmount when
  // another tab is picked), so it subscribes to the shared ledger itself
  // (t-516 C1: ONE poll now serves the header and every tab), and it derives every number through the SAME exported functions
  // those tabs use (taskCounts, waitsOnHuman, isBreakerArmed), never a second
  // hand-written filter, so the header and the tab can never silently
  // disagree (see test/t511-stage3-live-subtitles.test.cjs's coherence check).
  const headerTasks: HiveTask[] = useHiveTasks(); // t-516 C1: the same ledger the tabs read
  const headerTaskCounts = taskCounts(headerTasks);
  const headerWaitingCount = headerTasks.filter(waitsOnHuman).length;
  const { breakers: headerBreakers, samples: headerSamples } = useFleetTelemetry();
  const headerAgents = useStore((s) => s.agents);
  const headerAnyBreakerArmed = headerAgents.some((a) => isBreakerArmed(headerBreakers[a.id]));
  // B3 fix (Stanley, stanley-t511s3-god-001): Object.values(headerSamples)
  // alone would also count a sample for an archived/deleted agent (telemetry
  // never prunes them) that the monitor tab's own roster loop does NOT count
  // — "same floor, two numbers." fleetTokenTotal sums by iterating the
  // roster, not the samples map, so an id outside it can never be added.
  const headerTotalTokens = fleetTokenTotal(headerAgents, headerSamples);
  const headerWebhookCount = useStore((s) => s.webhookTriggers.length);

  /** The active tab's subtitle. Static text (stage 1) for every screen with
   *  nothing live to show yet; these four read the exact same functions their
   *  own tab body does. 'triggers' shows only the endpoint count — 'slack on/
   *  off' (Jim §B) needs `config`, which this panel does not receive as a
   *  prop today; threading it through is a bigger change than a subtitle,
   *  flagged rather than silently done (see the commit message). */
  const screenSubtitle = (): string => {
    if (tab === 'tasks') {
      return t('commandCenter.screenSubtitle.tasks', { doing: headerTaskCounts.doing, blocked: headerTaskCounts.blocked });
    }
    if (tab === 'human') {
      return t('commandCenter.screenSubtitle.human', { count: headerWaitingCount });
    }
    if (tab === 'floor') {
      const base = t('commandCenter.screenSubtitle.floor', { agents: headerAgents.length, tokens: fmtTokens(headerTotalTokens) });
      return headerAnyBreakerArmed ? base + t('commandCenter.screenSubtitle.floorBreakerArmedSuffix') : base;
    }
    if (tab === 'triggers') {
      return t('commandCenter.screenSubtitle.triggers', { count: headerWebhookCount });
    }
    return t(`commandCenter.screenSubtitle.${tab}`);
  };

  // t-551 (Nicolás's markup): under Pro the Triggers tab IS the Automations screen, and its own
  // title + filter row is the page header. The agent strip and the legacy "Triggers / N endpoints"
  // title are not drawn there; every other tab, and Office on every tab, keeps both (recover… included).
  // t-566 S1: the Pro Tasks page is the same kind of screen: TasksKanban's own row is its header.
  // t-588: 'human' joins them — under Pro it is the Inbox screen (InboxScreen, own header + ASK ME
  // as its first inner tab), not the generic non-agent header below. Office keeps the plain 'ask me' tab.
  const automationsView = skin === 'professional' && (tab === 'triggers' || tab === 'tasks' || tab === 'human');
  // t-574 (Nicolás's 2026-09-13 screenshots): the agent strip (the chip, auto, IDE, recover…) belongs to an
  // agent's own view. Under Pro, the pages that are not an agent (NON_AGENT_TABS) don't draw it; their title row
  // stays. terminal (Michael's own view: auto / IDE / recover… stay reachable there) keeps it.
  const noAgentStrip = automationsView || (skin === 'professional' && NON_AGENT_TABS.includes(tab));
  // t-582 (Nicolás's 2026-09-13 screen): under Pro these pages flow without the panel's frame line, as
  // Automatizaciones already looked (its paper background covered the inset border). terminal keeps it; tasks
  // joined the flowing set in t-582b (its own t-566 header is a ProPageHeader now, cohesive with the rest).
  const pageFlows = skin === 'professional' && (tab === 'triggers' || tab === 'tasks' || NON_AGENT_TABS.includes(tab));

  // t-644 (Nicolás): the Inbox/Terminal pair is defined ONCE here and mounted TWICE - on the terminal
  // view's header row (where t-641 put it) and, through ProPageHeader's own children slot, on the Inbox
  // screen's existing header. The Inbox tab sets noAgentStrip, so the header row below is not rendered
  // there at all; without this the sidebar rail was the only way back from Inbox, which was half of what
  // he asked for. NEITHER mount adds a row: both ride a row that already exists, and ProPageHeader puts
  // its children inline beside the title, so t-582/t-582b's pinned padding is untouched.
  // THE HOVER, done the way t-471 asks: only the INACTIVE tab carries the shared hover class. That audit
  // excludes accent-filled tabs because its rule beats inline background with !important and would blank
  // the agent's accent on whichever of the pair is active; the inactive one is transparent, which is
  // exactly where the feedback reads. t-471's counter was taught to see this expression in the same card
  // (its static-attribute regex could not), so this strip is COUNTED, never slipped past the audit.
  // t-644 (Nicolás): the terminal’s − {px} + moves OFF the bar under the terminal and onto this
  // header row. Under Pro that bar carried nothing else (its live·pty label is Office/Chill only), so
  // PtyTerminalView now hides it on this page entirely and Michael’s view LOSES a row instead of
  // gaining one. Pro fullscreen and Office keep their own toolbar copy, so no context loses the
  // control and none shows it twice.
  // R1 (angela, first pass on 228addf): `&& !fullscreen` is load-bearing, not decoration. The god's
  // Pro fullscreen OVERLAY mounts a SECOND CommandCenterPanel (FullscreenTerminal.tsx), which
  // defaults to tab='terminal' so this header row renders - and that instance's PtyTerminalView gets
  // embedded={!fullscreen}=false, so the hide above does NOT fire and the foot toolbar keeps its own
  // zoom. Gating on skin alone put TWO live zoom controls for one pty on one screen. Docked only:
  // fullscreen keeps the terminal toolbar's copy, which is what this card promised all along.
  // t-697 (Nicolás): fullscreen gets the same move, and R1's invariant is kept by MOVING the control,
  // never adding one — this instance now renders the zoom here AND passes `hideToolbar` to its
  // PtyTerminalView below, so the foot toolbar is gone and exactly one zoom exists on the screen. The
  // toolbar's exit-fullscreen button came with it (he asked for both): it sits after the + here, in
  // fullscreen only, because a docked page has nothing to exit.
  // t-876/W1: the control itself now lives in TerminalZoomControl, shared with the worker
  // fullscreen Header — same gating as before (Pro only; the exit button only in fullscreen).
  const ccZoom = skin === 'professional'
    ? <TerminalZoomControl onExitFullscreen={fullscreen ? () => setFullscreen(null) : undefined} />
    : null;

  const ccNav = skin === 'professional' ? (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
      {([
        { key: 'human', labelKey: 'inboxScreen.title', icon: 'floor' },
        { key: 'terminal', labelKey: 'commandCenter.tabs.terminal', icon: 'terminal' }
      ] as { key: CCTab; labelKey: string; icon: Parameters<typeof Icon>[0]['name'] }[]).map((b) => (
        <button
          key={b.key}
          onClick={() => setTab(b.key)}
          aria-current={tab === b.key ? 'page' : undefined}
          className={tab === b.key ? undefined : 'cth-hoverable'}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 4,
            padding: '2px 8px 1px', border: 'none', cursor: 'pointer',
            background: tab === b.key ? `var(--cth-${agent.accent})` : 'transparent',
            color: tab === b.key ? 'var(--cth-on-accent)' : 'var(--cth-ink-900)',
            boxShadow: tab === b.key ? 'inset 0 0 0 1px var(--cth-ink-300)' : 'none',
            fontFamily: 'var(--cth-font-ui)', fontSize: 12
          }}
        >
          <Icon name={b.icon} /> {t(b.labelKey)}
        </button>
      ))}
    </div>
  ) : null;

  return (
    <PixelPanel
      variant="default"
      noPadding
      style={{ display: 'flex', flexDirection: 'column', height: '100%', padding: 0, overflow: 'hidden', ...(pageFlows ? { boxShadow: 'none' } : {}) }}
    >
      {/* Header */}
      {!noAgentStrip && (
      <div style={{
        display: 'flex', alignItems: 'center', gap: 8,
        padding: '6px 8px', background: 'var(--cth-cream-100)',
        borderBottom: '1px solid var(--cth-ink-700)', flexShrink: 0
      }}>
        {/* t-511 stage 2 (O3, Pro only): with a tool tab open, the whole
            avatar+title+status+runsTheFloor block below is replaced by a
            compact AgentChip — role/description/AgentControlStrip move into
            its popover, one click away. tab='terminal' (either skin) and
            skin='office' (any tab) keep the ORIGINAL block below, byte-
            identical — see test/t511-stage2-agent-chip.test.cjs. */}
        {skin === 'professional' && tab !== 'terminal' ? (
          <>
            <AgentChip agent={agent} drawn={drawn} fullscreen={fullscreen} />
            <div style={{ flex: 1, minWidth: 0 }} />
          </>
        ) : (
          <>
            {/* t-502: Pro + a Knight Rider card for the drawn character → the card
                (Nicolás's portrait, name, role) takes the sprite box's place. Any
                other case keeps the box exactly as it was. */}
            {fullscreen && hasKnightRiderCard(drawn) ? (
              <KnightRiderInfoCard character={drawn} height={32} />
            ) : (
            <div style={{
              width: 32, height: 32, background: `var(--cth-${agent.accent}-light)`,
              boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
              display: 'flex', alignItems: 'flex-end', justifyContent: 'center', overflow: 'hidden', flexShrink: 0
            }}>
              <SpritePortrait character={agent.character} scale={1} />
            </div>
            )}
            {/* Title + subtitle truncate; the control cluster never shrinks. At
                sidebar width the old header wrapped its 24-char display-font title
                onto three lines and "runs the floor" word-per-line under the two
                wide buttons — everything here is single-line by construction. */}
            {/* t-697: under Pro this row also carries the terminal zoom (and, in fullscreen, its exit), so
                below ~980px of viewport the column is squeezed past its status pill — measured, the pill
                PAINTED 20px over the Inbox button (min-width 0 lets the column shrink, but not the pill
                inside it). Clip the column instead: a clipped status pill is cosmetic, a covered button is
                not. Office's row carries none of that, and `undefined` is omitted from its markup, so its
                header stays byte-identical. */}
            <div style={{ flex: 1, minWidth: 0, overflow: skin === 'professional' ? 'hidden' : undefined }}>
              <div style={{
                fontFamily: 'var(--cth-font-display)', fontSize: 10, lineHeight: '14px', color: 'var(--cth-ink-900)',
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
              }}>{t('commandCenter.title')}</div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 1, minWidth: 0 }}>
                <PixelBadge status={agent.status} />
                <span style={{
                  fontSize: 12, color: 'var(--cth-ink-500)',
                  whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
                }}>{t('commandCenter.runsTheFloor', { name: agent.name })}</span>
              </div>
            </div>
          </>
        )}
        {/* t-644: the pair is defined ONCE above (ccNav) and mounted twice; here it rides the
            header row that already exists on Michael's terminal view, exactly as t-641 left it. */}
        {tab === 'terminal' && ccNav}
        {tab === 'terminal' && ccZoom}
        {/* v0.3.4: floor-wide auto-delivery lives HERE (one switch for every
            agent's queue), and the IDE opens from agent level, not the toolbar.
            Short labels — the tooltips carry the full explanation. */}
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexShrink: 0 }}>
          <PixelButton
            variant={floorDeliveryPaused ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => { void toggleFloorDelivery(); }}
          >
            <span
              className="cth-tip cth-tip-wrap"
              data-tip={floorDeliveryPaused
                ? t('commandCenter.deliveryPausedTitle')
                : t('commandCenter.deliveryOnTitle')}
              aria-label={floorDeliveryPaused
                ? t('commandCenter.deliveryResumeAria')
                : t('commandCenter.deliveryHoldAria')}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <Icon name={floorDeliveryPaused ? 'pause' : 'play'} />
              {floorDeliveryPaused ? t('commandCenter.deliveryPaused') : t('commandCenter.deliveryAuto')}
            </span>
          </PixelButton>
          {/* Floor-level surface with no agent of its own: the honest target is
              whoever is selected, stated explicitly rather than left to the
              IDE's fallback so the intent is visible at the call site. */}
          <PixelButton variant="secondary" size="sm" onClick={() => {
            const s = useStore.getState();
            s.setIdeOpen(true, s.selectedId);
          }}>
            <span
              className="cth-tip cth-tip-wrap"
              data-tip={t('commandCenter.ideTitle')}
              aria-label={t('commandCenter.openIdeAria')}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <Icon name="code" /> {t('commandCenter.ide')}
            </span>
          </PixelButton>
          {/* t-524 banner: only while god looks stuck (measured in main). */}
          <StuckBanner agent={agent} onRecover={() => setRecovering(true)} />
          {/* t-524 (Kelly's review of a26a945): god's own "recover…". God's view is
              this panel in BOTH skins, so the agent headers' button never reaches
              god, whose stall freezes the whole floor. */}
          <PixelButton variant="ghost" size="sm" onClick={() => setRecovering(true)} title={t('recoverAgent.buttonTip', { name: agent.name })}>
            {t('recoverAgent.button')}
          </PixelButton>
          {recovering && <RecoverAgentModal agent={agent} onClose={() => setRecovering(false)} />}
        </div>
      </div>
      )}

      {/* t-511 stage 1 (O3, Pro only): a per-screen title, coexisting with the
          header above rather than replacing anything in it yet (later stages
          may relocate pieces of that header — this stage only adds). Title
          reuses the SAME i18n key the sub-nav tab already shows (t-505 stage
          3); the subtitle is new but static — zero live data, per Jim's own
          stage-1 boundary. Office is untouched (skin gate); with tab='terminal'
          this renders nothing, so that screen (in either skin) stays exactly
          as it was before this stage — see test/t511-stage1-screen-title.test.cjs. */}
      {skin === 'professional' && tab !== 'terminal' && !automationsView && (
        tab === 'floor' ? (
          // t-559 S1 (Nicolás's markup, red): under Pro the monitor tab IS the Agents
          // page. Its header row is the title, the same live subtitle, search and add agent.
          <AgentsPageHeader subtitle={screenSubtitle()} query={agentQuery} onQuery={setAgentQuery} onAdd={() => setAddAgentOpen(true)} />
        ) : (
        // t-582 (Nicolás): Automatizaciones' page header, shared (ProPageHeader): the bold title, the subtitle beside it.
        // t-709 S2: the 'workers' tab id now opens the EQUIPO page (its content changed; the id
        // did not, so nothing downstream had to be renamed). Its header reads the same name the
        // rail says — S1 made that a rail-only override, and now the page it opens carries it too.
        // commandCenter.tabs.workers still names Office's own tab, which is untouched.
        <ProPageHeader pad capitalize title={t(tab === 'workers' ? 'fullscreenTerminal.navTeam' : TABS.find((tb) => tb.key === tab)?.labelKey ?? '')} subtitle={screenSubtitle()} />
        )
      )}

      {/* THE LAST CENTIMETRE OF A FINISHED FEATURE. usePtyParser has been
          producing `blockReason` all along — summary, detail, the approve/deny
          actions — and nothing rendered it, so an agent stuck waiting on the
          human said so only inside the terminal scrollback.

          IT MOUNTS HERE AND NOT ON AgentDetailPanel, which is measured rather
          than assumed: the parser writes blockReason ONLY for the god agent
          (usePtyParser.ts, `if (isGod)`), and AgentDetailPanel returns
          <CommandCenterPanel/> for god before it renders anything of its own.
          Mounting it there would have put the banner where the data can never
          arrive.

          THE `status === 'blocked'` GUARD IS LOAD-BEARING, not belt-and-braces.
          `updateAgent` is a shallow merge and the parser clears blockReason on
          exactly one path — the non-god arm. The four other status writes (idle,
          working ×2, blocked) leave it in place, so once the god has blocked
          once the object survives every later transition. Rendering on the
          object alone would show a banner that never goes away. Status and
          reason are written in the SAME updateAgent call and 'blocked' is set
          nowhere else, so the guard is exactly "the reason is current". */}
      {agent.status === 'blocked' && agent.blockReason && (
        <div style={{ padding: '8px 8px 0', flexShrink: 0 }}>
          <BlockedBanner
            reason={agent.blockReason}
            onAction={(label, send) => {
              void label;
              // A raw write, not a bracketed paste: these are single keystrokes
              // answering a TUI prompt that is already waiting for one.
              if (send && agent.ptyId) void window.cth.writePty(agent.ptyId, send);
            }}
          />
        </div>
      )}

      {/* Tab bar — ONE row, tabs at their natural width, scrolling only if the
          panel is genuinely too narrow for all of them.

          This was an auto-fit grid of equal-width cells, which had a failure mode
          the equal widths caused: every column is sized to the WIDEST tab, so the
          track count is set by the longest label rather than by the total width
          the labels actually need. Adding a 12th tab tipped it over at fullscreen
          width and dropped `setup` onto a second row with most of the first row's
          space still unused — the tabs need ~1320px of content and had ~1610px.

          Content-sized tabs fit all twelve on one line with room to spare, and the
          `.cth-tabbar` rules in global.css (scrollbar-width: none, ::-webkit-
          scrollbar { height: 0 }) already exist for exactly this: a single row that
          scrolls with the scrollbar hidden. The grid never scrolled, so those rules
          have been dead code since it landed.

          Trade-off, deliberate: in the NARROW docked panel the far-right tabs now
          scroll out of view instead of wrapping to a visible second row. One row
          that sometimes needs a scroll beats two rows where one is nearly empty —
          and the grid's own reason for existing (keeping wrapped rows aligned)
          stops applying the moment there is only ever one row. */}
      {/* t-528 (Nicolás's markup, Pro only): this row duplicated the rail
          (t-493/t-509) — every one of these tabs is already reachable there,
          grouped, plus 'terminal' now sits above the groups
          (FullscreenTerminal.tsx). Office has no rail at all, so this stays
          its ONLY way in, rendered exactly as it always was — the per-tab
          style below dropped its now-dead Pro branch (t-505/t-506's
          underline treatment), since skin can only be 'office' here now. */}
      {skin !== 'professional' && (
      <div className="cth-tabbar" style={{
        display: 'flex', gap: 4,
        // Docked in the sidebar the panel is narrow, so tabs WRAP: a second row
        // costs a few pixels of a tall column, while a horizontal scroll there
        // would hide half the tabs behind a gesture with no affordance.
        // In focus mode the panel is wide and vertical space is the scarce
        // resource, so it stays ONE row and scrolls instead. `.cth-tabbar` in
        // global.css already hides that scrollbar.
        flexWrap: fullscreen ? 'nowrap' : 'wrap',
        overflowX: fullscreen ? 'auto' : 'visible',
        padding: '6px 8px', background: 'var(--cth-cream-100)',
        borderBottom: '1px solid var(--cth-ink-700)', flexShrink: 0
      }}>
        {visibleTabs.map((tabDef) => (
          <button
            key={tabDef.key}
            onClick={() => setTab(tabDef.key)}
            style={{
                  whiteSpace: 'nowrap',
                  // grow to share any spare width (so the strip still spans the panel
                  // exactly as the old grid did), never shrink below the label (a
                  // squashed tab is unreadable — overflow into the scroll instead).
                  flex: '1 0 auto',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4,
                  padding: '4px 8px 3px', border: 'none', cursor: 'pointer',
                  background: tab === tabDef.key ? `var(--cth-${agent.accent})` : 'var(--cth-cream-200)',
                  // The selected tab is filled with the agent's accent, which is a
                  // LIGHT colour in both themes. ink-900 flips to near-white in dark
                  // mode, so the active tab's label was pale-on-pale — the one tab
                  // you most need to read. On-accent text is dark in both themes.
                  color: tab === tabDef.key ? 'var(--cth-on-accent)' : 'var(--cth-ink-900)',
                  boxShadow: tab === tabDef.key
                    ? 'inset 0 0 0 1px var(--cth-ink-300)'
                    : 'inset 0 0 0 1px var(--cth-ink-100)',
                  fontFamily: 'var(--cth-font-ui)', fontSize: 13
                }}
          >
            <Icon name={tabDef.icon} /> {t(tabDef.labelKey)}
          </button>
        ))}
      </div>
      )}

      {/* Body */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {tab === 'terminal' && (
          isFullscreenedHere ? (
            <Centered>{t('commandCenter.terminalFullscreen')}</Centered>
          ) : agent.ptyId ? (
            <>
              <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
                <PtyTerminalView
                  key={terminalInstanceKey(agent.ptyId, agent.terminalGeneration)}
                  ptyId={agent.ptyId}
                  onStreamData={onPtyStream}
                  onUserPrompt={(t) => {
                    updateAgent(agent.id, { lastPrompt: t });
                    if (t.trim().toLowerCase() === '/clear') {
                      updateAgent(agent.id, { contextTokens: 0, contextLimit: undefined, progress: 0 });
                    }
                    void window.cth.historyAdd({ agentId: agent.id, cwd: agent.cwd, text: t });
                  }}
                  onToggleFullscreen={() => setFullscreen(fullscreen ? null : agent.id)}
                  toolbarAtFoot={skin === 'professional'} // t-541 (G3): the live·pty row at the terminal's foot under Pro
                  fullscreen={fullscreen}
                  embedded={!fullscreen}
                  hideToolbar={skin === 'professional' && fullscreen} // t-697: this page's header row hosts the zoom + exit
                />
              </div>
              <MessageQueueComposer agent={agent} />
            </>
          ) : (
            <Centered>{t('commandCenter.noTerminal', { name: agent.name })}</Centered>
          )
        )}
        {/* t-517a: the same tasks array the header's own live subtitles read
            from (one poll, not a second one inside FloorTab — see t-516's
            C1 note about not re-quadrupling the hiveTasks poller). FloorTab
            derives its own stat-card numbers from it via the SAME exported
            taskCounts/waitsOnHuman, never a re-typed filter. */}
        {tab === 'floor' && <FloorTab seed={dispatchSeed} tasks={headerTasks} agentQuery={agentQuery} />}
        {tab === 'tasks' && <TasksKanban />}
        {/* t-588: under Pro, ASK ME lives inside the Inbox screen (its own header + inner-tab
            switcher); Office keeps the plain tab, unchanged. */}
        {tab === 'human' && skin !== 'professional' && <AskMeTab />}
        {/* t-588 (Dwight's QA B11): two CommandCenterPanel instances are mounted at once under
            Pro whenever a god's fullscreen overlay is open (this docked one, covered behind it,
            per AgentDetailPanel.tsx + FullscreenTerminal.tsx's own pre-existing design) — the
            SAME isFullscreenedHere flag the terminal tab already uses to skip its own live
            resource (PtyTerminalView) on the covered instance. InboxScreen's own poll needed
            the same gate: nothing visible is lost (the docked body is genuinely covered by the
            overlay's z-index), and the covered instance stops polling entirely. */}
        {tab === 'human' && skin === 'professional' && !isFullscreenedHere && (
          <InboxScreen
            subtitle={screenSubtitle()}
            godName={headerAgents.find((a) => a.isGod)?.name ?? t('common.orchestrator')}
            askMeWaitingCount={headerWaitingCount}
            nav={ccNav}
          />
        )}
        {tab === 'triggers' && <TriggersTab />}
        {tab === 'trigger-history' && <TriggerHistoryTab />}
        {tab === 'memory' && skin !== 'professional' && (
          <MemoryTab godId={agent.id} who={selectedMemoryAgent ?? undefined} onWho={setSelectedMemoryAgent} />
        )}
        {tab === 'graph' && skin !== 'professional' && (
          <MemoryGraphPanel
            godId={agent.id}
            onJumpToMemory={(id) => { setSelectedMemoryAgent(id); setTab('memory'); }}
          />
        )}
        {/* t-520 stage 1: under Pro, Memory and Graph are ONE screen (0.5.2 sec-05).
            One slot for both tabs, so switching views never remounts it; the
            switcher moves the tab, so the sub-nav and the view stay 1:1. The
            office skin keeps the two renders above, unchanged. */}
        {skin === 'professional' && (tab === 'memory' || tab === 'graph') && (
          <FusedMemoryScreen
            godId={agent.id}
            view={tab === 'graph' ? 'graph' : 'list'}
            onView={(v) => setTab(v === 'graph' ? 'graph' : 'memory')}
            who={selectedMemoryAgent ?? undefined}
            onWho={setSelectedMemoryAgent}
          />
        )}
        {tab === 'activity' && <ActivityTab />}
        {tab === 'skills' && <SkillsTab agentCwd={agent.cwd} />}
        {/* t-709 S2: PRO ONLY, like every other page move in this file. Under Pro the item is named
            Equipo and opens the Teams page, and the workers console moved to the Inbox screen above.
            Office has no Inbox screen, so ITS tab keeps the console exactly where it was — this skin
            gate is what keeps Office byte-identical, which its own render pins already measure. */}
        {tab === 'workers' && (skin === 'professional' ? <TeamsPage /> : <WorkersTab />)}
      </div>
    </PixelPanel>
  );
}

// ─── Floor tab — roster, model, dispatch, dirs, assistant ────────────────────

/** An engine preset's name on screen (t-590 S12): a preset with a `labelKey` (Qwen's "local available" note,
 *  the generic "Custom") reads in the UI language; product names show as written. */
function engineName(p: { label: string; labelKey?: string }, t: TFunction): string {
  return p.labelKey ? t(p.labelKey) : p.label;
}

export function FloorTab({ seed, tasks, agentQuery = '' }: { seed: { text: string; seq: number }; tasks: HiveTask[]; agentQuery?: string }) {
  const { t } = useTranslation();
  const rtl = useRtl();
  const skin = useAppSkin();
  const agents = useStore((s) => s.agents);
  const godName = agents.find((a) => a.isGod)?.name ?? t('common.orchestrator');
  const select = useStore((s) => s.select);
  // t-532: the live terminal tail of every agent card, Pro only (see
  // useTerminalTails). Off in the other skins: no interval, no reads.
  const terminalTails = useTerminalTails(agents.flatMap((a) => (a.ptyId ? [a.ptyId] : [])), skin === 'professional');
  const updateAgent = useStore((s) => s.updateAgent);
  const toolCounts = useStore((s) => s.toolCounts);
  // Live OpenTelemetry per agent — merged into each agent card below (the old
  // standalone Fleet tab folded in here so the roster shows identity + controls
  // AND live cost/usage in one place).
  const { samples, spark, rate, lastTool, breakers } = useFleetTelemetry();
  const [repos, setRepos] = useState<string[]>([]);
  // Floor-wide token budget (drives the breaker); also the token-meter denominator.
  const [tokenCap, setTokenCap] = useState<number | undefined>(undefined);
  // Per-agent token limit (overrides the floor budget for that agent), keyed by id.
  const [agentTokenCaps, setAgentTokenCaps] = useState<Record<string, number>>({});
  const [restarting, setRestarting] = useState<string | null>(null);
  const [engineProvider, setEngineProvider] = useState<AgentProvider>('claude');
  const [engineModel, setEngineModel] = useState<string | undefined>(undefined);
  // t-1048: god's own Claude account, the same field workers already have (`Agent.account`) —
  // there was never a backend gap, only no control here to set it. Seeded once on mount from
  // god's own record, the same "seeded once, Apply is the sync point" convention engineProvider/
  // engineModel already use (seeded from config there; account lives on the agent, not config).
  const [engineAccount, setEngineAccount] = useState<string | undefined>(undefined);
  // The claudeProfiles list (for the picker's options) and the config shape
  // accountChangeStartsNewSession needs — fetched once alongside the other engine seeds below.
  const [accountCfg, setAccountCfg] = useState<ClaudeAccountConfig | undefined>(undefined);
  const [restartErrors, setRestartErrors] = useState<Record<string, string>>({});
  // t-524 stage 4: agents whose restart stopped at a missing folder, and the one being recovered.
  const [folderGone, setFolderGone] = useState<Record<string, string>>({});
  const [recoverFor, setRecoverFor] = useState<Agent | null>(null);
  // The harness's own default model (Settings → default model). Michael and every
  // new agent spawn on this, so the picker marks it — otherwise the only entry
  // reading "default" was the CLI's, which is a different thing entirely.
  const [defaultModel, setDefaultModel] = useState<string | undefined>(undefined);
  const [dispatchTo, setDispatchTo] = useState<string>(''); // '' = Michael decides
  const [dispatchText, setDispatchText] = useState('');
  const [dispatchMsg, setDispatchMsg] = useState<string | null>(null);
  // t-559 S2 (Pro): the orchestrator card's own Edit, which holds god's engine row.
  const [godEditOpen, setGodEditOpen] = useState(false);
  // t-559 S4 (Pro): which agent cards have their Edit open, and Prompt's "open this agent".
  const [cardEditOpen, setCardEditOpen] = useState<Record<string, boolean>>({});
  // t-559 S5: Prompt opens the agent with its composer focused, and Esc comes back here.
  const openAgentFromAgentsPage = useStore((s) => s.openAgentFromAgentsPage);
  // ── ISSUES section state ──
  const [issueRepo, setIssueRepo] = useState<string>('');
  const [issues, setIssues] = useState<GHIssue[]>([]);
  const [issuesLoading, setIssuesLoading] = useState(false);
  const [issuesError, setIssuesError] = useState<string | null>(null);

  useEffect(() => {
    window.cth.getConfig().then((c) => {
      setRepos(c.registeredRepos ?? []);
      setTokenCap(c.costCapTokens);
      setAgentTokenCaps(c.agentTokenCaps ?? {});
      setEngineProvider(c.godProvider ?? 'claude');
      setEngineModel(c.godModel);
      setDefaultModel(c.defaultModel);
      // t-1048: `c` already structurally satisfies ClaudeAccountConfig (claudeProfiles +
      // defaultClaudeProfileId) — the same object EditAgentModal keeps as its own `config` state.
      setAccountCfg(c);
      // Seeded RAW, same as EditAgentModal's own `setAccount(agent.account)` — deliberately
      // NOT normalized to ACCOUNT_DEFAULT here. accountChangeStartsNewSession resolves
      // `undefined` (never touched) through fallback()/defaultClaudeProfileId and compares
      // its configDir against ACCOUNT_DEFAULT's (none); if defaultClaudeProfileId names a
      // real profile, those two differ even though the human touched nothing, which would
      // show a bogus "this starts a new session" confirm on Apply for an unrelated change
      // (a model switch, say). The Select below normalizes only for WHICH OPTION DISPLAYS as
      // selected (`engineAccount ?? ACCOUNT_DEFAULT`), never for what gets compared or saved.
      setEngineAccount(agents.find((a) => a.isGod)?.account);
    }).catch(() => { /* noop */ });
  }, []);

  // Seed the dispatch box from a task-card "assign" (keyed on seq so repeat
  // assigns re-prefill). seq === 0 is the untouched initial state — skip it.
  useEffect(() => {
    if (seed.seq > 0) setDispatchText(seed.text);
  }, [seed.seq, seed.text]);

  // Restart an agent's PTY in place. `resume:true` reattaches its prior Claude
  // conversation (`--resume <sessionId>`, resolved in the main process from the
  // hive registry by agent id) — this is "Restart & Continue": a clean re-draw
  // of the TUI in a fresh process WITHOUT losing the thread, which is the escape
  // hatch for a corrupted/garbled terminal (e.g. xterm reflow after dragging the
  // window between displays of different sizes). With `resume` unset it's the
  // old behavior: a model change that starts a fresh session.
  const restartWithModel = async (
    a: Agent,
    model: string | undefined,
    opts: {
      resume?: boolean;
      provider?: AgentProvider;
      /** Resume if we can, start fresh if we can't, instead of refusing.
       *  "Restart & Continue" wants the hard failure — continuing is the entire
       *  point, so silently starting a blank session would be worse than an
       *  error. A model change wants the soft one: the user asked to change
       *  model, and an agent with no recorded session still has to get one. */
      resumeOptional?: boolean;
      /** t-1048: explicit account override, used for god's engine-row picker.
       *  `undefined` means "use `a.account` unchanged" (every existing caller);
       *  an explicit `string | undefined` here (distinguished from "not passed"
       *  by `'account' in opts`) lets the caller clear it back to the default. */
      account?: string;
    } = {}
  ) => {
    if (!a.ptyId) return;
    setRestarting(a.id);
    setRestartErrors((errors) => ({ ...errors, [a.id]: '' }));
    setFolderGone((g) => ({ ...g, [a.id]: '' })); // t-524 stage 4
    try {
      const cfg = await window.cth.getConfig();
      // Respawn on the same CLI this agent already runs on (inferred from its
      // command if not explicitly tagged) so an Antigravity/Codex worker stays
      // on its own binary. tokenizeCommand keeps quoted model labels one arg.
      // opts.provider overrides the inferred provider — used when changing GOD's engine.
      const previousProvider = inferAgentProvider(a.command, a.provider);
      const provider = opts.provider ?? previousProvider;
      let resume = opts.resume === true && provider === previousProvider;
      if (opts.resume && !resume && !opts.resumeOptional) {
        throw new Error(t('commandCenter.resumeOtherProvider'));
      }
      let resumeSessionId: string | undefined;
      if (resume) {
        // A precondition miss is fatal for an explicit "continue", and merely
        // means "start fresh" for an opportunistic one (see resumeOptional).
        const giveUpOnResume = (reason: string) => {
          if (!opts.resumeOptional) throw new Error(reason);
          resume = false;
          resumeSessionId = undefined;
        };
        const registry = await window.cth.hiveRegistry();
        resumeSessionId = registry.agents[a.id]?.sessionId;
        if (!resumeSessionId) {
          giveUpOnResume(t('commandCenter.noSessionId'));
        } else if (provider === 'claude' && !(await window.cth.resolveSessionCwd(resumeSessionId))) {
          giveUpOnResume(t('commandCenter.transcriptNotFound'));
        }
      }
      // t-524 stage 4: check the folder BEFORE anything is stopped. A restart into a
      // folder that is gone used to kill the agent first and only then fail to
      // spawn (`cwd does not exist`), turning a stuck-but-alive agent into a dead one.
      if (a.cwd) {
        const found = await window.cth.floorCwdCheck([a.cwd]).catch(() => ({} as Record<string, boolean>));
        if (found[a.cwd] === false) {
          setFolderGone((g) => ({ ...g, [a.id]: a.cwd as string }));
          throw new Error(t('commandCenter.restartFolderMissing', { path: a.cwd }));
        }
      }
      // Capture the live grid before replacing anything. Restart & Continue
      // recreates only this agent's xterm; model changes retain the old
      // in-place reset behavior.
      const oldEntry = acquireTerminal(a.ptyId);
      let cols = oldEntry.term.cols || 100;
      let rows = oldEntry.term.rows || 30;
      try {
        oldEntry.fit.fit();
        cols = oldEntry.term.cols;
        rows = oldEntry.term.rows;
      } catch { /* host not sized yet */ }

      const killed = await window.cth.killPty(a.ptyId);
      // A pty that is ALREADY gone is the state this kill was trying to reach, so
      // it is not a failure. This is the single most common way to arrive at
      // "Restart & Continue": the session died on its own — a crash, or Ctrl-C
      // twice — main dropped it from the session map, and kill then answers
      // `no pty: <id>`. Treating that as fatal aborted before the respawn and
      // turned the one situation the button exists for into a dead end.
      if (!killed.ok && !/^no pty:/.test(killed.error ?? '')) {
        throw new Error(killed.error ?? t('commandCenter.couldNotStop'));
      }
      if (resume) {
        // A blank xterm can retain corrupt renderer/DOM/subscription state even
        // after its PTY is healthy. Throw that one terminal away, acquire its
        // replacement BEFORE spawning (so startup output has a listener), then
        // bump the key so React remounts only this agent's terminal card.
        disposeTerminal(a.ptyId);
        acquireTerminal(a.ptyId);
        updateAgent(a.id, {
          terminalGeneration: (a.terminalGeneration ?? 0) + 1,
          status: 'idle',
          action: 'recreating terminal…'
        });
      } else {
        resetTerminal(a.ptyId);
      }
      const command = buildSpawnCommand(cfg, model, provider);
      const [exe, ...args] = tokenizeCommand(command.trim());
      const hive = {
        id: a.id,
        name: a.name,
        cwd: a.cwd,
        provider,
        isGod: a.isGod,
        isAssistant: a.isAssistant,
        role: roleForHiveSpawn(a)
      };
      const res = await window.cth.spawnPty({
        id: a.ptyId,
        cwd: a.cwd,
        command: exe,
        args,
        provider,
        cols,
        rows,
        hive,
        resume,
        resumeSessionId,
        requireResume: resume,
        // The agent's own account (t-480); null = explicitly the default. t-1048: an EXPLICIT
        // `account` in opts (god's engine-row picker — checked by key presence, not truthiness,
        // so picking "default" there, which passes `account: undefined`, still clears it) wins
        // over the agent's currently-persisted one; every other existing caller omits the key
        // entirely and this is unchanged for them.
        account: ('account' in opts ? opts.account : a.account) ?? null
      });
      if (!res.ok) throw new Error(res.error ?? t('commandCenter.restartFailed'));
      if (resume && res.resumed !== true) {
        throw new Error(t('commandCenter.resumeRefused'));
      }
      if (res.ok) {
        // Record the model even on a resume. A same-provider model change now
        // RESUMES the session (that is the point — you keep the conversation and
        // just swap the model), so "resume ⇒ the model is unchanged" stopped
        // being true. Skipping the patch left the live process on the new model
        // while the selector and the persisted agent kept the old one, and the
        // next restore relaunched the old command. `command` is rebuilt from the
        // selected model above, so on a genuine no-change restart this is a no-op.
        // t-1048: persist the account the SAME way `provider`/`model` already are, so the
        // record stays in sync with what just actually spawned — only when this call named one.
        const accountPatch = 'account' in opts ? { account: opts.account } : {};
        const patch = resume
          ? {
              command: command.trim(),
              provider,
              model,
              status: 'idle' as const,
              action: 'continuing…',
              ...accountPatch
            }
          : {
              command: command.trim(),
              provider,
              model,
              status: 'idle' as const,
              action: provider === previousProvider ? t('common.restarting') : t('commandCenter.switchingTo', { engine: engineName(providerPreset(provider), t) }),
              ...accountPatch
            };
        updateAgent(a.id, patch);
      }
    } catch (error) {
      setRestartErrors((errors) => ({
        ...errors,
        [a.id]: error instanceof Error ? error.message : String(error)
      }));
    } finally {
      setRestarting(null);
    }
  };

  // ALL human dispatch flows through the god — never directly into a worker's
  // inbox. Direct dispatch bypassed the orchestrator's whole job: no 4-part
  // contract, no card in tasks.json, no board awareness — and the old
  // 'broadcast' DEFAULT sent the same task to every worker at once. A worker
  // picked in the dropdown is forwarded as a SUGGESTION the god may follow.
  const dispatch = async () => {
    const body = dispatchText.trim();
    if (!body) return;
    const suggested = dispatchTo ? agents.find((a) => a.id === dispatchTo) : undefined;
    const full = suggested
      ? `${body}\n\n${t('commandCenter.dispatchSuggestion', { name: suggested.name, id: suggested.id })}`
      : body;
    try {
      const res = await window.cth.hiveSend(
        { to: 'god', act: 'request', subject: t('commandCenter.taskFromHuman'), body: full },
        'human'
      );
      setDispatchText('');
      setDispatchMsg(res.ok
        ? suggested
          ? t('commandCenter.sentToWithSuggestion', { godName, name: suggested.name })
          : t('commandCenter.sentToMichael', { godName })
        : t('commandCenter.dispatchFailed', { error: res.error ?? '?' }));
    } catch (e) {
      // hive:send's own handler can REJECT the message (see hive.ts) — an invoke
      // rejection here must still surface, not vanish as an unhandled rejection
      // (Kelly's review on 3603317, same shape as the Inbox composer's own fix).
      setDispatchMsg(t('commandCenter.dispatchFailed', { error: String(e) }));
    }
    setTimeout(() => setDispatchMsg(null), 4000);
  };

  const fetchIssues = async () => {
    const repo = issueRepo || repos[0];
    if (!repo) { setIssuesError(t('commandCenter.noRepoSelected')); return; }
    setIssuesLoading(true);
    setIssuesError(null);
    try {
      const res = await window.cth.githubIssues(repo);
      if (res.ok) {
        setIssues((res.issues ?? []).slice(0, 10));
      } else {
        setIssues([]);
        setIssuesError(res.error ?? t('commandCenter.fetchIssuesFailed'));
      }
    } catch (e) {
      setIssues([]);
      setIssuesError(e instanceof Error ? e.message : String(e));
    } finally {
      setIssuesLoading(false);
    }
  };

  const assignIssue = (issue: GHIssue) => {
    const body = (issue.body ?? '').slice(0, 200);
    setDispatchText(`GitHub Issue #${issue.number}: ${issue.title}\n\n${body}\n\nURL: ${issue.url}`);
    setDispatchTo(''); // Michael decomposes and assigns — no more broadcast blasts
  };

  // Set/clear one agent's token limit atomically in main. Renderer config objects
  // are snapshots, so persisting this whole map could clobber a cap added by the
  // hire flow after this panel loaded.
  const setAgentCap = (id: string, tokens: number | undefined) => {
    setAgentTokenCaps((current) => {
      const optimistic = { ...current };
      if (tokens && tokens > 0) optimistic[id] = tokens;
      else delete optimistic[id];
      return optimistic;
    });
    void window.cth.setAgentTokenCap(id, tokens).then((updated) => {
      setAgentTokenCaps(updated.agentTokenCaps ?? {});
    }).catch(() => {
      // Reconcile a failed optimistic edit with the persisted source of truth.
      void window.cth.getConfig().then((current) => {
        setAgentTokenCaps(current.agentTokenCaps ?? {});
      }).catch(() => { /* noop */ });
    });
  };

  // The token meter is scaled to the agent's own limit when set, else the floor
  // token budget — so each bar reads as "tokens used vs budget" with the remaining
  // headroom visible, never pinned to a useless 100%.
  const floorCap = tokenCap && tokenCap > 0 ? tokenCap : DEFAULT_TOKEN_CAP;
  // Fleet totals across the roster (for the AGENTS summary band).
  // B3 fix (Stanley, stanley-t511s3-god-001): sumTokens now comes from the
  // SAME fleetTokenTotal the header calls, instead of a second inline sum —
  // both iterate the roster, so an archived/deleted agent's stale sample
  // (useFleetTelemetry never prunes `samples`) can never be counted here but
  // not there, or vice versa.
  const sumTokens = fleetTokenTotal(agents, samples);
  let sumInput = 0, sumCacheRead = 0, sumRate = 0;
  for (const a of agents) {
    const s = samples[a.id];
    if (s) {
      sumInput += s.input + s.cacheRead + s.cacheCreation;
      sumCacheRead += s.cacheRead;
    }
    sumRate += rate[a.id] ?? 0;
  }
  const fleetCachePct = sumInput > 0 ? Math.round((sumCacheRead / sumInput) * 100) : 0;
  // t-559 S1 (Pro): the Agents page's search filters the ROWS only. Every total on
  // this tab (above and below) still counts the whole roster. Office never filters.
  const shownAgents = skin === 'professional' ? agents.filter((a) => agentMatchesQuery(a, agentQuery)) : agents;
  // t-559 S2 (Pro): the orchestrator card's head (god, its engine/model) and its task box,
  // which grows with its text from one row up to six (a seeded issue keeps every line).
  const god = agents.find((a) => a.isGod);
  const godProvider = god ? inferAgentProvider(god.command, god.provider) : undefined;
  const godModelLabel = god && godProvider
    ? (modelsForProvider(godProvider).find((m) => m.id === god.model)?.label ?? god.model)
    : undefined;
  const godModelLine = godProvider ? [engineName(providerPreset(godProvider), t), godModelLabel].filter(Boolean).join(' · ') : '';
  const taskRows = Math.min(6, Math.max(1, dispatchText.split('\n').length));
  // t-559 S2: god's engine row (provider, model, apply, restart and continue), built once.
  // Office draws it in god's roster row as before; under Pro it sits behind the card's Edit.
  const renderGodEngine = (a: Agent) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
      <span style={{ fontSize: 11, color: 'var(--cth-ink-500)', flexShrink: 0 }}>{t('commandCenter.engine')}</span>
      <Select
        value={engineProvider}
        disabled={restarting === a.id}
        onChange={(v) => {
          const p = v as AgentProvider;
          setEngineProvider(p);
          const preset = AGENT_PROVIDER_PRESETS.find((x) => x.id === p);
          setEngineModel(preset?.recommendedOrchestratorModel);
        }}
      >
        {/* isGodEligible, NOT canReceiveInbox: this Select PERSISTS godProvider
            (Apply, below), so it is one of the real god pickers. Receiving mail
            is necessary but not sufficient to run the floor. Same filter as the
            models dropdown above (modelProvidersForAgent) and the onboarding
            radios.

            THE FILTER SAYS NOTHING ABOUT ctx%. Until t-387 this comment ended
            by describing the ctx% signal as something the filter required, which
            reads as if it were enforced here; it never was. (The old sentence is
            paraphrased, not quoted: t387-reports-context (j) forbids the claim as
            a string, and a verbatim quote would trip it.) Five of the ten
            eligible engines report no context meter and every one of them is in
            this list. They stay — Nicolas' ruling — and the onboarding
            picker discloses the missing meter per engine. The same note HERE is
            deferred to t-880, where it is the SUBJECT and gets reviewed as such:
            it touches four other cards' suites, which is not something to smuggle
            through here.

            WHAT IT COSTS, MEASURED — an earlier version of this comment guessed, and
            guessed WRONG. The badge needs `contextMeterNote` taught to five stub
            tables (test/commandCenterPanelStubs.cjs plus the four private ones in
            t559-s1/s2/s3/s4), and the registered pair below extended so t532 and
            t517a reconstruct again: about six one-line edits. **Zero render hashes
            move.** The badge renders nothing when the engine HAS a meter, and the
            pinned fixtures' engine has one. What the wrong guess rested on: the first
            probe showed 14 reds that looked like broken pins and were not — they were
            `contextMeterNote is not a function`, the renders dying before any hash was
            computed. A fixture with a METERLESS engine would move a render, but that
            is a NEW pin for a new state rather than a re-record of t-559's, and it is
            probably what t-880 should add, since without it the badge lands
            unexercised by any render.

            A COMMENT here, by contrast, costs exactly two file-hash registrations —
            which is why this block is registered in t387-source-edits.cjs. */}
        {AGENT_PROVIDER_PRESETS.filter((p) => isGodEligible(p.id)).map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}{p.id === 'claude' ? ' ★' : ''}
          </option>
        ))}
      </Select>
      <Select
        value={engineModel ?? ''}
        disabled={restarting === a.id}
        onChange={(v) => setEngineModel(v || undefined)}
      >
        {modelsForProvider(engineProvider).filter((m) => m.legacy !== true).map((m) => (
          <option key={m.label} value={m.id ?? ''}>{m.label}</option>
        ))}
        {/* t-937: older models in their own group — a native select cannot hold a button. */}
        {modelsForProvider(engineProvider).some((m) => m.legacy === true) && (
          <optgroup label={t('addAgent.olderModelsGroup')}>
            {modelsForProvider(engineProvider).filter((m) => m.legacy === true).map((m) => (
              <option key={m.label} value={m.id ?? ''}>{m.label}</option>
            ))}
          </optgroup>
        )}
      </Select>
      {/* t-1048 (human request, account 1 at 97% weekly, no way to move god to account 2 from
          the UI): the SAME account picker EditAgentModal already gives every worker
          (EditAgentModal's `accountRow`, its Claude branch — same default-option shape, same
          shownAccountLabel, same source list), extended to god. Claude-only on purpose, same as
          EditAgentModal's own gate (god's spec: no Codex account picker here). */}
      {isClaudeProvider(engineProvider) && (
        <Select
          value={engineAccount ?? ACCOUNT_DEFAULT}
          disabled={restarting === a.id}
          onChange={(v) => setEngineAccount(v)}
        >
          {/* t-2116 F2 (Jim's review): the default option is the EXPLICIT ACCOUNT_DEFAULT
              sentinel, the same one Edit/Add already save (EditAgentModal.tsx,
              AddAgentModal.tsx) — never `undefined`. Picking "Default" here used to save
              `undefined`, indistinguishable from an agent that never named an account at all,
              so resolveClaudeAccount's fallback() kept re-applying defaultClaudeProfileId on
              every restart (the human's exact bug). */}
          {[{ id: ACCOUNT_DEFAULT, label: t('addAgent.accountDefault') },
            ...(accountCfg?.claudeProfiles ?? [])
          ].map((p) => (
            <option key={p.id} value={p.id}>{shownAccountLabel(p, t)}</option>
          ))}
        </Select>
      )}
      <PixelButton
        variant="secondary"
        size="sm"
        disabled={restarting === a.id}
        onClick={async () => {
          const currentProvider = inferAgentProvider(a.command, a.provider);
          if (engineProvider !== currentProvider) {
            if (!window.confirm(t('commandCenter.confirmRestartEngine', { name: a.name }))) return;
          } else if (isClaudeProvider(engineProvider) && accountCfg
            && accountChangeStartsNewSession(accountCfg, a.account, engineAccount)) {
            // t-1048: SAME confirm EditAgentModal shows for a worker's account change (a Claude
            // account change starts a NEW session — --resume cannot cross CLAUDE_CONFIG_DIRs).
            // god's memory.md persists across that (it is not session state), but the confirm
            // still has to say a new session is starting, the same way it does for a worker.
            if (!window.confirm(t('editAgent.confirmAccountChange', { name: a.name }))) return;
          }
          await window.cth.updateConfig({ godProvider: engineProvider, godModel: engineModel });
          await restartWithModel(a, engineModel, { provider: engineProvider, resume: false, account: engineAccount });
        }}
      >
        {restarting === a.id ? t('common.restarting') : t('commandCenter.apply')}
      </PixelButton>
      {/* Redraw a garbled terminal without losing the thread (resume the
          SAME engine+model). Kept here since the god has no per-agent row above. */}
      <PixelButton
        variant="secondary"
        size="sm"
        disabled={restarting === a.id}
        onClick={() => restartWithModel(a, a.model, { resume: true })}
      >
        <span title={t('commandCenter.restartContinueTitle', { name: a.name })}>
          {t('commandCenter.restartContinue')}
        </span>
      </PixelButton>
    </div>
  );
  // t-559 S4: one agent's derived numbers (budget meter, spark, model), the same lines its roster
  // row always had, shared by the row or card and, for god, by the orchestrator card's Edit.
  const viewOf = (a: Agent) => {
    const agentProvider = inferAgentProvider(a.command, a.provider);
    const agentPreset = providerPreset(agentProvider);
    const sample = samples[a.id];
    const breaker = breakers[a.id];
    const armed = isBreakerArmed(breaker);
    // t-580: the same helper the breaker's caps count with (via totalTokens).
    const tokens = sample ? totalTokens(sample) : 0;
    const agentCap = agentTokenCaps[a.id]; // per-agent limit, if set
    const denom = agentCap && agentCap > 0 ? agentCap : floorCap;
    const pct = Math.min(100, Math.round((tokens / denom) * 100));
    const meterColor = armed || pct >= 90 ? 'var(--cth-coral)' : pct >= 60 ? 'var(--cth-lemon)' : 'var(--cth-mint)';
    // Sparkline only when the agent is actually burning tokens; otherwise the
    // flat baseline is just a mystery line. Label it with the live rate.
    const sparkSeries = spark[a.id] ?? [];
    const hasSpark = sparkSeries.some((v) => v > 0);
    const rateVal = Math.round(rate[a.id] ?? 0);
    const rateLabel = rateVal > 0 ? `${fmtTokens(rateVal)}/m` : 'rate';
    const currentModelKnown = modelsForProvider(agentProvider)
      .some((model) => model.id === a.model);
    return { agentProvider, agentPreset, breaker, armed, tokens, agentCap, denom, pct, meterColor, sparkSeries, hasSpark, rateLabel, currentModelKnown };
  };
  // t-559 S3/S4: one agent's controls (Office: in its row; Pro: behind its card's Edit).
  const renderControls = (a: Agent, v: ReturnType<typeof viewOf>) => (
    <AgentFloorControls
      a={a} skin={skin}
      hasSpark={v.hasSpark} rateLabel={v.rateLabel} sparkSeries={v.sparkSeries} lastToolName={lastTool[a.id]}
      tokens={v.tokens} denom={v.denom} agentCap={v.agentCap} pct={v.pct} meterColor={v.meterColor}
      agentProvider={v.agentProvider} agentPreset={v.agentPreset} currentModelKnown={v.currentModelKnown}
      defaultModel={defaultModel} restarting={restarting} restartWithModel={restartWithModel}
      restartErrors={restartErrors} folderGone={folderGone} recoverFor={recoverFor} setRecoverFor={setRecoverFor}
      renderGodEngine={renderGodEngine}
    />
  );
  // t-559 S4 (Pro): what the Office row shows in its first lines (tool calls, token limit,
  // folder), placed in an Edit panel instead.
  const renderAgentMeta = (a: Agent, agentCap: number | undefined) => (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>
          {t('commandCenter.toolCalls', { count: toolCounts[a.id] ?? 0 })}
        </span>
        <span style={{ flex: 1 }} />
        <TokenLimitEditor value={agentCap} onSet={(tokens) => setAgentCap(a.id, tokens)} />
      </div>
      <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', wordBreak: 'break-all' }}>{a.cwd}</div>
    </>
  );

  // t-517a (B1, t512-backlog-jim.md item 4): the sec-15 orchestrator stat-
  // cards, as CONTENT cards at the top of this tab — not the header (that's
  // t-511's own subtitle). Every number below is the SAME variable or the
  // SAME exported function this tab already uses elsewhere in its own render
  // (sumTokens/floorCap feed the fleet-summary band further down; `armed`
  // is the identical isBreakerArmed(breaker) each agent row already computes;
  // taskCounts/waitsOnHuman are t-511 stage 3's own exports) — never a
  // second, independently-typed number that could silently drift.
  const anyBreakerArmed = agents.some((a) => isBreakerArmed(breakers[a.id]));
  const armedCount = agents.filter((a) => isBreakerArmed(breakers[a.id])).length;
  const floorTaskCounts = taskCounts(tasks);
  const floorWaitingCount = tasks.filter(waitsOnHuman).length;

  return (
    <Scroll>
      {/* t-517a (Pro only): 4 orchestrator stat-cards, content of this tab —
          not the header. Chill/Office render nothing here (skin gate); every
          number is read from the exact variable/export named in the comment
          above, so this can never disagree with the rest of the tab. */}
      {/* t-559 S2 (Nicolás's markup, green; 0.5.2 sec-15): under Pro the stat-cards sit in
          the orchestrator card, with god's head, god's engine behind Edit, and the task box. */}
      {skin === 'professional' && (
        <div data-orchestrator-card style={ORCH_CARD}>
          {god && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <div style={{
                width: 28, height: 28, background: `var(--cth-${god.accent}-light)`,
                boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
                display: 'flex', alignItems: 'flex-end', justifyContent: 'center', overflow: 'hidden', flexShrink: 0
              }}>
                <SpritePortrait character={god.character} scale={1} />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  <span style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 13, fontWeight: 600, color: 'var(--cth-ink-900)' }}>{god.name}</span>
                  <span style={ORCH_BADGE}>{t('commandCenter.orchestratorCard.badge')}</span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{godModelLine}</div>
              </div>
              <PixelBadge status={god.status} />
              <button
                type="button"
                data-orchestrator-edit
                aria-expanded={godEditOpen}
                aria-controls="orchestrator-engine"
                onClick={() => setGodEditOpen((open) => !open)}
                className="cth-hoverable"
                style={ORCH_EDIT_BTN}
              >{t('commandCenter.orchestratorCard.edit')}</button>
            </div>
          )}
          {god && <div style={{ fontSize: 12, color: 'var(--cth-ink-700)' }}>{t('commandCenter.runsTheFloor', { name: god.name })}</div>}
          {god && godEditOpen && (
            <div id="orchestrator-engine" data-orchestrator-engine style={{
              display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 8px',
              background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-border-hairline)'
            }}>
              {renderGodEngine(god)}
              {/* t-559 S4: god has no roster card under Pro, so the rest of his controls live here too. */}
              {renderAgentMeta(god, agentTokenCaps[god.id])}
              {renderControls(god, viewOf(god))}
            </div>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <StatCard
                label={t('commandCenter.statCards.budget')}
                value={t('commandCenter.statCards.budgetValue', { used: fmtTokens(sumTokens), cap: fmtTokens(floorCap) })}
                warn={sumTokens >= floorCap}
              />
              <StatCard
                label={t('commandCenter.statCards.breaker')}
                value={anyBreakerArmed ? t('commandCenter.statCards.breakerArmed', { count: armedCount }) : t('commandCenter.statCards.breakerOk')}
                warn={anyBreakerArmed}
              />
              <StatCard
                label={t('commandCenter.statCards.tasks')}
                value={t('commandCenter.statCards.tasksValue', { doing: floorTaskCounts.doing, blocked: floorTaskCounts.blocked })}
              />
              <StatCard
                label={t('commandCenter.statCards.waiting')}
                value={floorWaitingCount === 1
                  ? t('commandCenter.statCards.waitingValue', { count: floorWaitingCount })
                  : t('commandCenter.statCards.waitingValuePlural', { count: floorWaitingCount })}
                warn={floorWaitingCount > 0}
              />
          </div>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, flexWrap: 'wrap' }}>
            <Select value={dispatchTo} onChange={setDispatchTo} label={t('commandCenter.suggestedOwner')}>
              <option value="">{t('commandCenter.michaelDecides', { godName })}</option>
              {agents.filter((a) => !a.isGod).map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </Select>
            <textarea
              data-orchestrator-task
              dir={rtl ? 'auto' : undefined}
              value={dispatchText}
              onChange={(e) => setDispatchText(e.target.value)}
              rows={taskRows}
              placeholder={t('commandCenter.dispatchPlaceholder', { godName })}
              aria-label={t('commandCenter.dispatchPlaceholder', { godName })}
              style={{ ...textareaStyle, width: 'auto', flex: '1 1 240px', minWidth: 0 }}
            />
            <PixelButton variant="primary" size="sm" onClick={dispatch} disabled={!dispatchText.trim()}>
              {t('commandCenter.orchestratorCard.send')}
            </PixelButton>
          </div>
          {dispatchMsg && <span style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{dispatchMsg}</span>}
          {/* t-521: dispatch() only hiveSends a request to god; it writes no card and reaches no worker. */}
          <ProEffectNote style={{ marginTop: 6 }}>{t('commandCenter.dispatchEffect', { godName })}</ProEffectNote>
        </div>
      )}

      {/* t-559 S2: Office keeps its dispatch section exactly as it was; under Pro the card above holds it. */}
      {skin !== 'professional' && (
      <Section title={t('commandCenter.dispatchViaMichael', { godName: godName.toUpperCase() })}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
          <span style={{ fontFamily: 'var(--cth-font-display)', fontSize: 8, color: 'var(--cth-ink-500)', flexShrink: 0 }}>
            {t('commandCenter.suggestedOwner')}
          </span>
          <Select value={dispatchTo} onChange={setDispatchTo}>
            <option value="">{t('commandCenter.michaelDecides', { godName })}</option>
            {agents.filter((a) => !a.isGod).map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </Select>
        </div>
        <textarea
          dir={rtl ? 'auto' : undefined}
          value={dispatchText}
          onChange={(e) => setDispatchText(e.target.value)}
          rows={2}
          placeholder={t('commandCenter.dispatchPlaceholder', { godName })}
          style={textareaStyle}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
          <PixelButton variant="primary" size="sm" onClick={dispatch} disabled={!dispatchText.trim()}>
            {t('commandCenter.dispatch')}
          </PixelButton>
          {dispatchMsg && <span style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{dispatchMsg}</span>}
        </div>
      </Section>
      )}

      <Section title={t('commandCenter.agents')}>
        {skin === 'professional' && shownAgents.length === 0 && agents.length > 0 && (
          <Muted>{t('commandCenter.agentsPage.noMatch', { query: agentQuery.trim() })}</Muted>
        )}
        <AgentGrid pro={skin === 'professional'}>
        {shownAgents.map((a) => {
          // t-559 S4: under Pro, god is the orchestrator card above, not a grid card.
          if (skin === 'professional' && a.isGod) return null;
          const view = viewOf(a);
          const { breaker, armed, tokens, agentCap } = view;
          const controls = renderControls(a, view);
          const editOpen = !!cardEditOpen[a.id];
          return (
          <div key={a.id} data-agent-card={skin === 'professional' ? a.id : undefined} style={skin === 'professional' ? agentCardStyle(armed) : {
            display: 'flex', flexDirection: 'column', gap: 4,
            padding: 6, marginBottom: 6,
            background: armed ? 'var(--cth-coral-light)' : 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{
                width: 24, height: 24, background: `var(--cth-${a.accent}-light)`,
                boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
                display: 'flex', alignItems: 'flex-end', justifyContent: 'center', overflow: 'hidden', flexShrink: 0
              }}>
                <SpritePortrait character={a.character} scale={1} />
              </div>
              <button
                onClick={() => select(a.id)}
                className="cth-hoverable"
                style={{
                  border: 'none', background: 'transparent', cursor: 'pointer', padding: 0,
                  fontFamily: 'var(--cth-font-ui)', fontSize: 12, color: 'var(--cth-ink-900)'
                }}
              >{a.name}{a.isGod ? t('commandCenter.godTag') : ''}</button>
              {skin === 'professional' && <span style={{ flex: 1 }} />}
              <PixelBadge status={armed ? 'looping' : a.status} />
              {armed && <span title={breaker?.reason} style={{ color: 'var(--cth-coral)', fontSize: 12 }}>⚠</span>}
              {a.degraded && <span data-degraded title={a.degraded.message} style={{ fontFamily: 'var(--cth-font-display)', fontSize: 7, lineHeight: '11px', background: 'var(--cth-coral)', color: 'var(--cth-ink-900)', padding: '1px 4px 0', flexShrink: 0 }}>{t('agentCard.degraded')}</span>}
              {skin !== 'professional' && <>
              <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--cth-ink-500)' }}>
                {t('commandCenter.toolCalls', { count: toolCounts[a.id] ?? 0 })}
              </span>
              <TokenLimitEditor value={agentCap} onSet={(t) => setAgentCap(a.id, t)} />
              </>}
            </div>
            {/* t-559 S4 (Pro, 0.5.2 key-003): the card's subline, engine model · context size · role. */}
            {skin === 'professional' && (
              <div data-agent-subline style={{ fontSize: 11, color: 'var(--cth-ink-500)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {[modelsForProvider(view.agentProvider).find((m) => m.id === a.model)?.label ?? a.model, a.contextLimit ? fmtTokens(a.contextLimit) : undefined, a.description].filter(Boolean).join(' · ')}
              </div>
            )}
            {skin !== 'professional' && <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', wordBreak: 'break-all' }}>{a.cwd}</div>}
            {/* t-532 (Pro only): the agent's ticket in mono, the frames' "N tok" chip,
                and a live 3-line tail of its terminal, read as plain text from
                its OWN pooled xterm (keyed by its own ptyId), never a new one. */}
            {skin === 'professional' && (() => {
              const ticket = tasks.find((tk) => tk.assignee === a.id && tk.status === 'doing');
              const tail = a.ptyId ? terminalTails[a.ptyId] ?? [] : [];
              return (
                <>
                  {ticket && (
                    <div title={`${ticket.id} ${ticket.title}`} style={{
                      fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-900)',
                      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                      padding: '3px 6px', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
                    }}>{ticket.id} {ticket.title}</div>
                  )}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{
                      fontFamily: 'var(--cth-font-display)', fontSize: 9, letterSpacing: '0.04em',
                      textTransform: 'uppercase', color: 'var(--cth-ink-500)'
                    }}>{t('commandCenter.tabs.terminal')}</span>
                    <span style={{
                      marginLeft: 'auto', fontFamily: 'var(--cth-font-mono)', fontSize: 10, lineHeight: '16px',
                      padding: '0 6px', background: 'var(--cth-paper-200)',
                      boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', color: 'var(--cth-ink-700)'
                    }}>{fmtTokens(tokens)} {t('costHud.tok')}</span>
                  </div>
                  <pre style={{
                    margin: 0, height: 46, boxSizing: 'border-box', padding: '2px 6px', overflow: 'hidden',
                    fontFamily: 'var(--cth-font-mono)', fontSize: 10, lineHeight: '14px', whiteSpace: 'pre',
                    color: 'var(--cth-ink-700)', background: 'var(--cth-surface-card)',
                    boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
                  }}>{tail.join('\n')}</pre>
                </>
              );
            })()}
            {skin === 'professional' ? (
              <>
                {/* t-559 S4: the card's compact Context bar: the same numbers and colours as the full row in Edit. */}
                <AgentContextBar a={a} />
                {restarting === a.id && <div style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>{t('common.restarting')}</div>}
                {/* A failed restart must not hide behind a closed Edit: the card says so, and opens it. */}
                {restartErrors[a.id] && !editOpen && (
                  <button type="button" data-agent-restart-failed onClick={() => setCardEditOpen((open) => ({ ...open, [a.id]: true }))} style={RESTART_FAILED_BTN}>
                    {t('commandCenter.agentCard.restartFailed')}
                  </button>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 'auto' }}>
                  <span style={{ flex: 1 }} />
                  <button
                    type="button"
                    data-agent-edit
                    aria-expanded={editOpen}
                    aria-controls={`agent-edit-${a.id}`}
                    onClick={() => setCardEditOpen((open) => ({ ...open, [a.id]: !open[a.id] }))}
                    className="cth-hoverable"
                    style={ORCH_EDIT_BTN}
                  >{t('commandCenter.orchestratorCard.edit')}</button>
                  <PixelButton variant="secondary" size="sm" onClick={() => openAgentFromAgentsPage(a.id)} title={t('commandCenter.agentCard.promptTitle', { name: a.name })}>
                    {t('commandCenter.agentCard.prompt')}
                  </PixelButton>
                </div>
                {editOpen && (
                  <div id={`agent-edit-${a.id}`} data-agent-edit-panel style={AGENT_EDIT_PANEL}>
                    {renderAgentMeta(a, agentCap)}
                    {controls}
                  </div>
                )}
              </>
            ) : controls}
          </div>
          );
        })}
        </AgentGrid>
        {/* Fleet summary band */}
        <div style={{
          display: 'flex', gap: 14, marginTop: 2, padding: '6px 8px',
          background: 'var(--cth-cream-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
          fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-900)', flexWrap: 'wrap'
        }}>
          <span>Σ <strong>{fmtTokens(sumTokens)}</strong> {t('costHud.tok')}</span>
          <span style={{ color: 'var(--cth-ink-700)' }}>{t('commandCenter.fleetInputs', { value: fmtTokens(sumInput), pct: fleetCachePct })}</span>
          <span style={{ color: 'var(--cth-ink-700)' }}>{t('commandCenter.fleetRate', { value: Math.round(sumRate).toLocaleString() })}</span>
        </div>
        <div style={{ marginTop: 6 }}>
          <Muted>
            {t('commandCenter.telemetryNote', { cap: fmtTokens(floorCap) })}
            {tokenCap && tokenCap > 0 ? '' : t('commandCenter.defaultBudgetNote')}
          </Muted>
        </div>
      </Section>

      <ArchivedSection />


      <Section title={t('commandCenter.directories')}>
        {repos.length === 0 && <Muted>{t('commandCenter.noRepos')}</Muted>}
        {repos.map((r) => (
          <div key={r} style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
            <span style={{ flex: 1, fontSize: 12, color: 'var(--cth-ink-700)', wordBreak: 'break-all' }}>{r}</span>
            <button
              onClick={() => window.cth.openTerminalAt(r)}
              title={t(`commandCenter.openInTerminal${osVariant()}`)}
              className="cth-hoverable"
              style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--cth-ink-500)' }}
            ><Icon name="terminal" /></button>
          </div>
        ))}
      </Section>

      <Section title={t('commandCenter.issues')}>
        {repos.length === 0 && <Muted>{t('commandCenter.noRepos')}</Muted>}
        {repos.length > 0 && (
          <>
            <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
              <Select value={issueRepo || repos[0]} onChange={setIssueRepo}>
                {repos.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </Select>
              <PixelButton variant="primary" size="sm" onClick={fetchIssues} disabled={issuesLoading}>
                {issuesLoading ? t('commandCenter.fetching') : t('commandCenter.fetchIssues')}
              </PixelButton>
            </div>
            {issuesError && (
              <div style={{
                fontSize: 12, color: 'var(--cth-ink-700)', marginBottom: 6,
                padding: 6, background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
                wordBreak: 'break-word'
              }}>{issuesError}</div>
            )}
            {!issuesError && !issuesLoading && issues.length === 0 && <Muted>{t('commandCenter.noIssues')}</Muted>}
            {issues.map((issue) => (
              <div key={issue.number} style={{
                display: 'flex', flexDirection: 'column', gap: 4,
                padding: 6, marginBottom: 6,
                background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
              }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
                  <span style={{ fontSize: 12, color: 'var(--cth-ink-900)', flex: 1, wordBreak: 'break-word' }}>
                    <strong>#{issue.number}</strong> {issue.title}
                  </span>
                  <PixelButton variant="secondary" size="sm" onClick={() => assignIssue(issue)}>
                    {t('commandCenter.assign')}
                  </PixelButton>
                </div>
                {issue.labels.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {issue.labels.map((label) => (
                      <span key={label} style={{
                        fontSize: 10, lineHeight: '14px', padding: '0 5px',
                        background: 'var(--cth-cream-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
                        color: 'var(--cth-ink-700)'
                      }}>{label}</span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </>
        )}
      </Section>
    </Scroll>
  );
}

// ─── t-559 S1: the Pro Agents page header ────────────────────────────────────

/** t-559 S1: does `a` match the Agents page search? Case-insensitive, over the
 *  name, the description and the model id. A blank query matches everyone. */
export function agentMatchesQuery(a: Pick<Agent, 'name' | 'description' | 'model'>, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [a.name, a.description, a.model].some((field) => (field ?? '').toLowerCase().includes(q));
}

/** t-559 S1 (Nicolás's markup, red; 0.5.2 sec-15): the Pro Agents page's header row.
 *  The title, then the SAME live subtitle the monitor showed (N agents · T tok, plus
 *  the breaker suffix), then the search box and add agent (the roster "+"'s own
 *  handler). CommandCenterPanel draws it only for tab 'floor' under Pro. */
function AgentsPageHeader({ subtitle, query, onQuery, onAdd }: {
  subtitle: string; query: string; onQuery: (q: string) => void; onAdd: () => void;
}) {
  const { t } = useTranslation();
  return (
    // t-582: the shared Pro page header (Automatizaciones' bold title), with the search and add agent inline.
    <ProPageHeader pad data-agents-header title={t('commandCenter.agentsPage.title')} subtitle={subtitle}>
      <span style={{ flex: 1 }} />
      <input
        data-agents-search
        type="search"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        placeholder={t('commandCenter.agentsPage.search')}
        aria-label={t('commandCenter.agentsPage.search')}
        style={{ ...textareaStyle, height: 30, width: 'auto', flex: '0 1 220px', minWidth: 120 }}
      />
      <PixelButton variant="primary" size="sm" onClick={onAdd}>
        {t('fullscreenTerminal.addAgent')}
      </PixelButton>
    </ProPageHeader>
  );
}

// ─── t-559 S4: the Pro agent card grid ───────────────────────────────────────

/** t-559 S4: under Pro the roster is a grid of cards (one column when the window is narrow);
 *  Office keeps its stacked rows, with no wrapper at all. */
function AgentGrid({ pro, children }: { pro: boolean; children: React.ReactNode }) {
  return pro ? <div data-agent-grid style={AGENT_GRID}>{children}</div> : <>{children}</>;
}

/** t-559 S4 (0.5.2 key-003): a card's compact Context bar. The same statusLine numbers and
 *  thresholds as the full context row (which stays in the card's Edit). */
function AgentContextBar({ a }: { a: Agent }) {
  const { t } = useTranslation();
  const known = a.contextTokens !== undefined && !!a.contextLimit;
  const cpct = known ? Math.min(100, Math.round((a.contextTokens! / a.contextLimit!) * 100)) : 0;
  const ccolor = cpct >= 88 ? 'var(--cth-coral)' : cpct >= 75 ? 'var(--cth-lemon)' : `var(--cth-${a.accent})`;
  return (
    <div data-agent-context style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <span style={{ fontSize: 11, color: 'var(--cth-ink-500)', flexShrink: 0 }}>{t('commandCenter.agentCard.context')}</span>
      <div
        title={known
          ? t('commandCenter.contextTitle', { used: a.contextTokens!.toLocaleString(), limit: a.contextLimit!.toLocaleString(), pct: cpct })
          : t('commandCenter.noStatusTick')}
        style={{ flex: 1, height: 4, background: 'var(--cth-cream-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)' }}
      >
        <div style={{ width: `${cpct}%`, height: '100%', background: ccolor }} />
      </div>
      <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-500)', width: 34, textAlign: 'right' }}>
        {known ? `${cpct}%` : '—'}
      </span>
    </div>
  );
}

// ─── t-559 S3: one agent's floor controls ────────────────────────────────────

/** FloorTab's restartWithModel, as AgentFloorControls receives it. */
type RestartWithModel = (
  a: Agent,
  model: string | undefined,
  opts?: { resume?: boolean; provider?: AgentProvider; resumeOptional?: boolean }
) => Promise<void>;

/** t-559 S3 (pure refactor): one agent's floor controls, lifted out of FloorTab's roster
 *  row so stage 4 can host them behind a card's Edit. They are the live telemetry (rate,
 *  last tool, budget meter), the context row, the model picker with restart and
 *  continue, the restart error with its folder recovery, and god's engine row. The
 *  markup is unchanged in both skins. All state and handlers stay in FloorTab and
 *  arrive as props; the numbers are the row's own. */
function AgentFloorControls({
  a, skin, hasSpark, rateLabel, sparkSeries, lastToolName, tokens, denom, agentCap, pct, meterColor,
  agentProvider, agentPreset, currentModelKnown, defaultModel, restarting, restartWithModel,
  restartErrors, folderGone, recoverFor, setRecoverFor, renderGodEngine
}: {
  a: Agent; skin: string; hasSpark: boolean; rateLabel: string; sparkSeries: number[]; lastToolName: string | undefined;
  tokens: number; denom: number; agentCap: number | undefined; pct: number; meterColor: string;
  agentProvider: AgentProvider; agentPreset: ReturnType<typeof providerPreset>; currentModelKnown: boolean;
  defaultModel: string | undefined; restarting: string | null; restartWithModel: RestartWithModel;
  restartErrors: Record<string, string>; folderGone: Record<string, string>;
  recoverFor: Agent | null; setRecoverFor: (a: Agent | null) => void;
  renderGodEngine: (a: Agent) => React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <>
      {/* Live telemetry (folded in from the old Fleet tab) */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {hasSpark ? (
          <span style={{ flex: 1, minWidth: 0, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 10, color: 'var(--cth-ink-500)', flexShrink: 0 }}>{rateLabel}</span>
            <Sparkline series={sparkSeries} />
          </span>
        ) : (
          <span style={{ flex: 1 }} />
        )}
        {lastToolName && (
          <span style={{
            fontSize: 10, lineHeight: '14px', padding: '0 5px', flexShrink: 0,
            background: 'var(--cth-paper-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', color: 'var(--cth-ink-700)'
          }}>{lastToolName}</span>
        )}
        <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 10, color: 'var(--cth-ink-300)', flexShrink: 0 }}>{t('commandCenter.budget')}</span>
        <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-900)', width: 56, textAlign: 'right' }}>{fmtTokens(tokens)}</span>
        <div
          title={t('commandCenter.meterTitle', {
            used: tokens.toLocaleString(),
            limit: denom.toLocaleString(),
            note: agentCap ? t('commandCenter.agentLimit') : t('commandCenter.floorBudget')
          })}
          style={{ width: 96, height: 8, background: 'var(--cth-cream-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', flexShrink: 0 }}
        >
          <div style={{ width: `${pct}%`, height: '100%', background: meterColor }} />
        </div>
        <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-500)', width: 30, textAlign: 'right' }}>{pct}%</span>
      </div>
      {/* Context window — the SAME exact statusLine-fed numbers as the
          avatar-card gauge (tokens currently in the window vs the real
          200k/1M size). Distinct from the cumulative budget meter above,
          which keeps growing forever and pins at 100% — that one is
          spend, this one is headroom before compaction. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ flex: 1 }} />
        <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 10, color: 'var(--cth-ink-300)', flexShrink: 0 }}>{t('commandCenter.ctx')}</span>
        {a.contextTokens !== undefined && a.contextLimit ? (() => {
          const cpct = Math.min(100, Math.round((a.contextTokens! / a.contextLimit!) * 100));
          const ccolor = cpct >= 88 ? 'var(--cth-coral)' : cpct >= 75 ? 'var(--cth-lemon)' : `var(--cth-${a.accent})`;
          return (
            <>
              <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-900)', width: 56, textAlign: 'right' }}>
                {fmtTokens(a.contextTokens!)}
              </span>
              <div
                title={t('commandCenter.contextTitle', {
                  used: a.contextTokens!.toLocaleString(),
                  limit: a.contextLimit!.toLocaleString(),
                  pct: cpct
                })}
                style={{ width: 96, height: 8, background: 'var(--cth-cream-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', flexShrink: 0 }}
              >
                <div style={{ width: `${cpct}%`, height: '100%', background: ccolor }} />
              </div>
              <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-500)', width: 30, textAlign: 'right' }}>{cpct}%</span>
            </>
          );
        })() : (
          <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-300)' }}>
            {t('commandCenter.noStatusTick')}
          </span>
        )}
      </div>
      {/* Non-god agents get the cross-provider model picker + restart controls
          here. The GOD agent's model lives in the engine row below
          (provider+model+apply), so we DON'T render this second selector for
          it — one model picker, not two. */}
      {!a.isGod && (
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <Select
          value={encodeProviderModel(agentProvider, a.model)}
          disabled={restarting === a.id}
          onChange={(value) => {
            const choice = decodeProviderModel(value);
            if (!choice) return;
            // Switching model within the SAME provider continues the
            // conversation — that's the whole point of switching mid-task
            // ("this got hard, go up a tier"), and starting fresh threw
            // away the context that made the switch necessary.
            // `resume` is best-effort: restartWithModel already refuses it
            // across providers, and falls back to a fresh session when no
            // session id or transcript is recorded.
            void restartWithModel(a, choice.model, {
              provider: choice.provider,
              resume: choice.provider === agentProvider,
              resumeOptional: true
            });
          }}
        >
          {(!agentPreset.supportsModel || !currentModelKnown) && (
            <option value={encodeProviderModel(agentProvider, a.model)}>
              {agentPreset.label} · {a.model ?? t('commandCenter.current')}
            </option>
          )}
          {modelProvidersForAgent(a.isGod).flatMap((preset) => [false, true].map((older) => {
            // t-937: per engine, current models first and the older ones in a second group
            // (optgroups cannot nest, so "<engine> · older" is its own group). Nothing removed.
            const models = modelsForProvider(preset.id).filter((m) => (m.legacy === true) === older);
            if (older && models.length === 0) return null;
            return (
            <optgroup key={`${preset.id}:${older ? 'older' : 'current'}`}
              label={older ? `${engineName(preset, t)} · ${t('addAgent.olderModelsGroup')}` : engineName(preset, t)}>
              {models.map((model) => {
                // `defaultModel` is a Claude model id, so it can only mark
                // an entry in the Claude group.
                const isHarnessDefault = preset.id === 'claude'
                  && !!defaultModel && model.id === defaultModel;
                return (
                  <option
                    key={`${preset.id}:${model.id ?? 'cli-default'}`}
                    value={encodeProviderModel(preset.id, model.id)}
                  >
                    {model.label}{isHarnessDefault ? ` · ${t('commandCenter.harnessDefault')}` : ''}
                  </option>
                );
              })}
            </optgroup>
            );
          }))}
        </Select>
        <span style={{ fontSize: 11, color: 'var(--cth-ink-500)' }}>
          {restarting === a.id
            ? t('common.restarting')
            : t('commandCenter.modelRestarts', { provider: agentPreset.label })}
        </span>
        {/* Restart & Continue — kill + respawn keeping the SAME model and
            resuming the prior conversation (--resume). Use this to redraw a
            garbled TUI (e.g. after dragging the window across displays)
            without losing the thread. */}
        {providerCanResume(agentProvider) && <>
          <span style={{ flex: 1 }} />
          <PixelButton
            variant="secondary"
            size="sm"
            disabled={restarting === a.id}
            onClick={() => restartWithModel(a, a.model, { resume: true })}
          >
            <span title={t('commandCenter.restartContinueTitle')}>
              {t('commandCenter.restartContinue')}
            </span>
          </PixelButton>
        </>}
      </div>
      )}
      {restartErrors[a.id] && (
        <div style={{ fontSize: 11, color: 'var(--cth-coral)' }}>
          {restartErrors[a.id]}
          {/* t-524 stage 4: its folder is gone and nothing was stopped: change it here. */}
          {folderGone[a.id] && (
            <PixelButton variant="ghost" size="sm" onClick={() => setRecoverFor(a)}>
              {t('commandCenter.restartChangeFolder')}
            </PixelButton>
          )}
          {recoverFor?.id === a.id && <RecoverAgentModal agent={a} onClose={() => setRecoverFor(null)} />}
        </div>
      )}
      {/* t-559 S2: under Pro god's engine lives behind the orchestrator card's Edit. */}
      {a.isGod && skin !== 'professional' && renderGodEngine(a)}
    </>
  );
}

// ─── Archived agents — retained + flagged, kept off the floor ────────────────

function ArchivedSection() {
  const { t } = useTranslation();
  const archivedAgents = useStore((s) => s.archivedAgents);
  const removeArchivedAgent = useStore((s) => s.removeArchivedAgent);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<Agent | null>(null);
  // t-549: restore brings an archived agent back with its own folder, model and command
  // (restoreArchivedAgent.ts: spawnPty → ensureAgent); a folder that is gone opens Recover.
  const addAgent = useStore((s) => s.addAgent);
  const requestRecover = useStore((s) => s.requestRecover);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [restoreErrors, setRestoreErrors] = useState<Record<string, string>>({});
  const restore = async (a: Agent) => {
    setRestoring(a.id);
    setRestoreErrors((e) => ({ ...e, [a.id]: '' }));
    const r = await restoreArchivedLive(a, { addAgent, requestRecover });
    setRestoring(null);
    if (!r.ok && 'error' in r) setRestoreErrors((e) => ({ ...e, [a.id]: t('commandCenter.restoreArchivedFailed', { name: a.name, error: r.error }) }));
  };
  if (archivedAgents.length === 0) return null;
  return (
    <Section title={t('commandCenter.archived', { count: archivedAgents.length })}>
      <button
        onClick={() => setOpen((v) => !v)}
        className="cth-hoverable"
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 4,
          padding: '2px 8px 1px', border: 'none', cursor: 'pointer',
          background: 'var(--cth-cream-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
          fontFamily: 'var(--cth-font-ui)', fontSize: 12, color: 'var(--cth-ink-900)',
          marginBottom: open ? 6 : 0
        }}
      >{open ? '▾' : '▸'} {open ? t('commandCenter.hideClosed') : t('commandCenter.showClosed')}</button>
      {open && archivedAgents.map((a) => (
        <div key={a.id} style={{
          display: 'flex', alignItems: 'center', gap: 8,
          padding: 6, marginBottom: 6, opacity: 0.7,
          background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
        }}>
          <div style={{
            width: 24, height: 24, background: `var(--cth-${a.accent}-light)`,
            boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
            display: 'flex', alignItems: 'flex-end', justifyContent: 'center', overflow: 'hidden', flexShrink: 0
          }}>
            <SpritePortrait character={a.character} scale={1} />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 12, color: 'var(--cth-ink-700)' }}>{a.name}</div>
            <div style={{ fontSize: 11, color: 'var(--cth-ink-500)', wordBreak: 'break-all' }}>{a.cwd}</div>
          </div>
          {restoreErrors[a.id] && <span style={{ fontSize: 11, color: 'var(--cth-ink-900)', maxWidth: 220, wordBreak: 'break-word' }}>{restoreErrors[a.id]}</span>}
          {!a.isAssistant && (
            <PixelButton variant="ghost" size="sm" disabled={restoring === a.id} onClick={() => void restore(a)} title={t('commandCenter.restoreArchivedTip', { name: a.name })}>
              {t('commandCenter.restoreArchived')}
            </PixelButton>
          )}
          {!a.isGod && !a.isAssistant && (
            <PixelButton variant="ghost" size="sm" onClick={() => setDeleting(a)} title={t('deleteAgent.buttonTip', { name: a.name })}>
              {t('deleteAgent.button')}
            </PixelButton>
          )}
          <button
            onClick={() => removeArchivedAgent(a.id)}
            title={t('commandCenter.archivedHideTip', { name: a.name })}
            aria-label={t('commandCenter.archivedHideTip', { name: a.name })}
            className="cth-hoverable"
            style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--cth-ink-500)', flexShrink: 0 }}
          ><Icon name="x" /></button>
        </div>
      ))}
      {deleting && <DeleteAgentModal agent={deleting} onClose={() => setDeleting(null)} />}
    </Section>
  );
}

// ─── Memory tab ──────────────────────────────────────────────────────────────

/** t-520 stage 1 (hive/research/munder-difflin/t520-memory-fusion-jim.md §C, §D.1):
 *  Pro's Memory screen. It wraps the EXISTING graph panel and memory tab as two
 *  views behind a Graph | List switcher (0.5.2 frame sec-05); nothing is
 *  rewritten or removed. Entering from the `memory` tab shows List, from `graph`
 *  shows Graph. The message-log poll lives here (§C.5), running only while the
 *  Graph view is up: the List view never polled, so it still does not, and
 *  switching back to Graph shows the last log at once.
 *  Defined here beside MemoryTab rather than in a new file: several test
 *  harnesses render this panel with every child import stubbed, and a new
 *  import would break each of them. */
export function FusedMemoryScreen({ godId, view: tabView, onView: onTabView, who, onWho }: {
  godId: string;
  view: 'graph' | 'list';
  onView: (view: 'graph' | 'list') => void;
  who?: string;
  onWho: (id: string | null) => void;
}) {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  // t-520 stage 2 (§D.2): every agent's memory, loaded ONCE per visit (again only
  // when the roster changes) into one cache that the header count and the
  // graph's topic layer both read. Nothing is shown until it has loaded, never a
  // confident 0.
  const [memories, setMemories] = useState<Record<string, string>>({});
  const [memoriesLoaded, setMemoriesLoaded] = useState(false);
  const agentIds = agents.map((a) => a.id).join('\n');
  useEffect(() => {
    let alive = true;
    const ids = agentIds ? agentIds.split('\n') : [];
    Promise.all(ids.map((id) => window.cth.hiveMemory(id).then((text) => [id, text ?? ''] as const, () => [id, ''] as const)))
      .then((pairs) => { if (alive) { setMemories(Object.fromEntries(pairs)); setMemoriesLoaded(true); } });
    return () => { alive = false; };
  }, [agentIds]);
  // t-520 stage 3 (§D.3): Results is the third view. It is not a tab: the
  // header's one search box opens it, and Graph or List (the rail's two tabs)
  // close it, so the tabs and those two views stay 1:1.
  const [resultsOpen, setResultsOpen] = useState(false);
  useEffect(() => { setResultsOpen(false); }, [tabView]);
  const view: 'graph' | 'list' | 'results' = resultsOpen ? 'results' : tabView;
  const onView = (v: 'graph' | 'list' | 'results') => {
    if (v === 'results') { setResultsOpen(true); return; }
    setResultsOpen(false);
    onTabView(v);
  };
  // t-520 stage 5 (§D.5): the TOPICS panel's cards, from the same cache and the same
  // extractTopics call as the header count. A picked topic is highlighted in the
  // graph; picking an agent (chip, Select or a graph node) clears it.
  const topicList = memoriesLoaded ? topicsOf(memories) : null;
  const [topicId, setTopicId] = useState<string | null>(null);
  const setWho = (id: string | null) => { setTopicId(null); onWho(id); };
  // The one box fires BOTH existing engines, the same two MemoryTab runs.
  const [query, setQuery] = useState('');
  const text = useTextSearch();
  const semantic = useSemanticSearch();
  const searchAll = () => {
    if (!query.trim()) return;
    setResultsOpen(true);
    text.run(query);
    semantic.run(query);
  };
  const [log, setLog] = useState<MessageLogEntry[]>([]);
  const refreshLog = useCallback(async () => {
    try { setLog((await window.cth.hiveLog(200)) as MessageLogEntry[]); } catch { /* keep the last log */ }
  }, []);
  useEffect(() => {
    if (view !== 'graph') return;
    refreshLog();
    const timer = setInterval(whenVisible(refreshLog), 5000);
    return () => clearInterval(timer);
  }, [view, refreshLog]);
  const views: Array<{ key: 'graph' | 'list' | 'results'; label: string }> = [
    { key: 'graph', label: t('commandCenter.memoryViews.graph') },
    { key: 'list', label: t('commandCenter.memoryViews.list') },
    { key: 'results', label: t('commandCenter.memoryViews.results') }
  ];
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '6px 8px', flexShrink: 0 }}>
        <span data-memory-counts style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>
          {memoriesLoaded ? t('commandCenter.memoryHeader', { topics: topicTotalOf(memories), agents: agents.length }) : ''}
        </span>
        <div style={{ display: 'flex', gap: 6, flex: 1, maxWidth: 420 }}>
          <input
            data-memory-search
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (isComposingKey(e)) return; if (e.key === 'Enter') searchAll(); }}
            placeholder={t('commandCenter.memoryViews.searchPlaceholder')}
            aria-label={t('commandCenter.memoryViews.searchPlaceholder')}
            style={{ ...textareaStyle, height: 30 }}
          />
          <PixelButton variant="primary" size="sm" onClick={searchAll} disabled={text.busy || semantic.busy || !query.trim()}>
            {text.busy || semantic.busy ? '…' : t('common.search')}
          </PixelButton>
        </div>
        <div role="tablist" aria-label={t('commandCenter.memoryViews.label')} style={memoryViewSwitcher}>
          {views.map((v) => (
            <button
              key={v.key}
              type="button"
              role="tab"
              aria-selected={view === v.key}
              data-memory-view={v.key}
              onClick={() => onView(v.key)}
              style={view === v.key ? memoryViewOn : memoryViewOff}
            >
              {v.label}
            </button>
          ))}
        </div>
      </div>
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
      <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {view === 'graph' ? (
        <MemoryGraphPanel
          godId={godId}
          log={log}
          onRefreshLog={refreshLog}
          memories={memoriesLoaded ? memories : undefined}
          highlightId={topicId ?? who}
          onJumpToMemory={(id) => { setWho(id); onView('list'); }}
        />
      ) : view === 'list' ? (
        <MemoryTab godId={godId} who={who} onWho={setWho} />
      ) : (
        <Scroll>
          {/* Each engine's results under its own label, the labels MemoryTab uses. */}
          <div data-results-engine="text">
            <Section title={t('commandCenter.textSearch')}>
              {text.busy ? <Muted>…</Muted> : !text.searched && <Muted>{t('commandCenter.textSearchPlaceholder')}</Muted>}
              <TextSearchResults results={text.results} searched={text.searched} />
            </Section>
          </div>
          <div data-results-engine="semantic">
            <Section title={t('commandCenter.semanticSearch')}>
              {semantic.busy ? <Muted>…</Muted> : !semantic.out && <Muted>{t('commandCenter.semanticPlaceholder')}</Muted>}
              {semantic.out && <Pre>{semantic.out}</Pre>}
            </Section>
          </div>
        </Scroll>
      )}
      </div>
      {view !== 'results' && (
        <WhoseMemoryChips godId={godId} who={who} onWho={setWho} withEveryone={view === 'graph'}>
          {view === 'graph' && topicList && (
            <TopicsPanel topics={topicList} active={topicId} onPick={(id) => setTopicId((cur) => (cur === id ? null : id))} />
          )}
        </WhoseMemoryChips>
      )}
      </div>
    </div>
  );
}

// ─── Inbox (Pro) ─────────────────────────────────────────────────────────────

/** t-588 (Nicolás, 0.5.2's Inbox page): under Pro, ASK ME becomes the Inbox screen's
 *  FIRST inner tab instead of its own nav entry — same 'human' CCTab id, same click
 *  (the rail keeps naming Office's plain tab commandCenter.tabs.human; its OWN item
 *  reads inboxScreen.title instead — the same "same tab id, same click" rename t-576
 *  already used for triggers → Automations). Office is untouched: it keeps the plain
 *  'ask me' tab and the bare AskMeTab body exactly as before.
 *  Stage 2a (research/munder-difflin/t587-inbox-052-jim.md + its addendum): the
 *  EVERYONE / "All routed messages" queue joins ASK ME as the second tab — a real,
 *  merged, read-only feed of every hive message, newest first. Stage 2b (FOR YOU's
 *  direct threads, YOUR TEAM per-agent, search, day grouping, empty states) and
 *  stage 2c (OUTSIDE, the composer) land in later commits, reusing this same
 *  INBOX_TABS switcher (the markup AutomationsScreen's own filter bar uses, t-546).
 *  Defined here beside FusedMemoryScreen rather than in a new file, same reason as
 *  that screen: several test harnesses render this panel with every child import
 *  stubbed, and a new import would break each of them.
 *  A3 (Kelly's QA-r1 review): the inner tab does NOT reuse commandCenter.tabs.human
 *  ("preguntame", lowercase, Office's own casing convention) — it reads its OWN
 *  inboxScreen.tabs.askMe ("Ask me", capitalized) so it matches EVERYONE's casing
 *  instead of reading as a stray lowercase label beside it.
 *  Layout (Nicolás's t588-inbox-layout-nicolas-2.png, base of stage 2b): the
 *  horizontal tab bar became a LEFT queue-list column (0.5.2's own shape: a
 *  narrow rail, section-grouped, each row its label + a live one-line status +
 *  a count badge where one applies) with the selected queue's own title +
 *  status on the RIGHT, above its body. The outer ProPageHeader's subtitle
 *  stays ASK ME's "N waiting on you" always (a page-level status, not tied to
 *  whichever queue happens to be selected) — `inboxScreen.everyoneSubtitle`
 *  lives in the RIGHT column's own per-queue header instead, so it is no
 *  longer a dead key without the outer header needing to change meaning.
 *  `section` on each INBOX_TABS entry groups the left column exactly like
 *  0.5.2's FOR YOU/YOUR TEAM/EVERYONE/OUTSIDE — YOUR TEAM and OUTSIDE gain
 *  their own rows once stage 2b/2c give them real data; the section renders
 *  only once it has at least one row, so an empty section never shows as a
 *  bare label over nothing.
 *  t-588t: YOUR TEAM (one row per live agent, the orchestrator first; selecting
 *  one shows that agent's own thread — every routed message from or to it) and
 *  "Buscar mensajes" (a search box at the top of the column that narrows
 *  whichever feed is showing; typed from ASK ME, which is not a feed, it moves
 *  to EVERYONE). Both filter the same routed feed in the renderer
 *  (filterRoutedFeed) — hive.ts's routedMessagesFeed is untouched.
 *  t-588 stage 2c: OUTSIDE (webhooks + organisation, Approve/Reject) joins as
 *  the 4th and last section, matching 0.5.2's own FOR YOU/YOUR TEAM/EVERYONE/
 *  OUTSIDE order. */
type InboxSection = 'forYou' | 'team' | 'everyone' | 'outside' | 'workers';
const INBOX_SECTIONS: ReadonlyArray<{ key: InboxSection; labelKey: string }> = [
  { key: 'forYou', labelKey: 'inboxScreen.sectionForYou' },
  { key: 'team', labelKey: 'inboxScreen.sectionTeam' }, // t-588t: its rows are the live agents (teamRows), not INBOX_TABS
  { key: 'everyone', labelKey: 'inboxScreen.sectionEveryone' },
  { key: 'outside', labelKey: 'inboxScreen.sectionOutside' },
  /* t-709 S2 (Nicolás): the Slack ephemeral-worker console moved here from its own page.
     APPENDED LAST on purpose — FOR YOU/YOUR TEAM/EVERYONE/OUTSIDE is 0.5.2's own order, cited
     by t-588, and this must not reshuffle it. Unlike OUTSIDE it is NOT conditional: the STOP
     button for a running Slack worker is the only one there is, so its row is always reachable. */
  { key: 'workers', labelKey: 'inboxScreen.sectionWorkers' }
];
type InboxSubTab = 'ask-me' | 'everyone' | 'outside' | 'workers';
const INBOX_TABS: ReadonlyArray<{ key: InboxSubTab; labelKey: string; section: InboxSection; icon: Parameters<typeof Icon>[0]['name'] }> = [
  { key: 'ask-me', labelKey: 'inboxScreen.tabs.askMe', section: 'forYou', icon: 'ask' },
  { key: 'everyone', labelKey: 'inboxScreen.everyone', section: 'everyone', icon: 'ledger' },
  // t-709 S2: the workers console's row. It reuses the SAME 'workers' Icon the old page's rail
  // item used, so the thing keeps its face while it changes address.
  { key: 'workers', labelKey: 'inboxScreen.tabs.workers', section: 'workers', icon: 'workers' }
];
/** t-588 stage 2c: OUTSIDE (webhooks + organisation peers, Approve/Reject) is its
 *  own array entry, not baked into INBOX_TABS, because unlike ASK ME/EVERYONE it
 *  is CONDITIONAL — Nicolás's spec: "Outside — only if we already have that
 *  source". `triggerHistoryVisible` (store.ts) is the EXISTING gate for this exact
 *  rule (already used to show/hide the standalone trigger-history tab); reused
 *  live here, not copied. Slack is NOT included — it has no listable, persisted
 *  history reachable from the renderer today (only a live push event and a reply
 *  call), so a real Outside row for it would need new main-process persistence.
 *  Flagged as a separate future card in research/munder-difflin/t588c-plan-kevin.md
 *  rather than built as a placeholder or silently dropped. */
const OUTSIDE_TAB: { key: InboxSubTab; labelKey: string; section: InboxSection; icon: Parameters<typeof Icon>[0]['name'] } =
  { key: 'outside', labelKey: 'inboxScreen.outside', section: 'outside', icon: 'web' };

/** t-709 S2 (Nicolás) — the EQUIPO page. The rail item was renamed in S1; this is the page it
 *  opens now. It shows the Teams management UI that ALREADY EXISTS (TeamsSidebarSection:
 *  discovered candidates with trust/ignore, pairings in flight with cancel, trusted peers with
 *  role, online/last-seen and unpair) rather than a second implementation of the same rows that
 *  could drift from it — t-704 and t-706 hardened that component, and this page inherits both.
 *
 *  WHAT IT DELIBERATELY DOES NOT SHOW: the per-team organigrama of who-is-who, and cross-team
 *  work. Measured in research/munder-difflin/t709-s2-que-puede-mostrar-la-pagina-oscar.md: the
 *  only shape the renderer can read is TeamsSnapshot, whose post-trust TeamPeerView carries
 *  team_id/team_name/codename/host_name/fingerprint/role/pairedAt/last_seen — which team and what
 *  role, never WHICH AGENTS are on it. The per-agent inventory lives only as an allowlist in C1's
 *  envelope.ts, which nothing imports yet. god's ruling (2026-09-18): that half waits for C5, and
 *  no invented data or lying placeholder stands in for it meanwhile. The one line at the bottom
 *  states the absence; it does not draw an empty organigram pretending to be one. */
/** Exported for t-772 R1/M4: the switch that turns Teams off is a surface the card names, and
 *  Ryan's first pass showed no committed test could fail when its error handling was removed.
 *  Pinning that needs the real component, so it has a name outside this file. */
export function TeamsPage() {
  const { t } = useTranslation();
  const snapshot = useStore((s) => s.teamsSnapshot);
  const enabled = !!snapshot?.enabled;
  const hint = { fontSize: 12, color: 'var(--cth-ink-500)', marginTop: 2 } as const;
  // t-772 R1/M4 (Ryan): this switch — the one on the Equipo page, which the card names — still
  // dropped its answer. Turning Teams off here could fail and leave the machine announcing, with
  // an unhandled rejection and nothing on screen. Same treatment as Settings: await, and say so.
  const [failure, setFailure] = useState('');
  const toggleTeamsEnabled = async (next: boolean) => {
    const outcome = await applyTeamsAction(
      () => window.cth.updateConfig({ teams: { enabled: next } } as Parameters<typeof window.cth.updateConfig>[0]),
      t('teams.changeFailed'));
    setFailure(outcome.ok ? '' : outcome.error);
  };
  return (
    <div data-teams-page style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 12px' }}>
      <p style={hint}>{t('teams.intro')}</p>
      {(failure || snapshot?.stopFailure) && (
        <p data-teams-page-error style={{ fontSize: 12, color: 'var(--cth-coral)' }} role="alert">{failure || snapshot?.stopFailure}</p>
      )}
      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 0' }}>
        {/* A ONE-KEY patch is safe here and does not need the whole config object: writeConfig
            (src/main/config.ts, t-629c) merges `teams` as {...DEFAULT_TEAMS_CONFIG, ...current.teams,
            ...patch.teams}, precisely so flipping one toggle cannot drop its siblings. The cast says
            that out loud — the IPC type wants a whole TeamsConfig, the writer accepts a patch. */}
        <input
          type="checkbox"
          data-teams-page-enable
          checked={enabled}
          onChange={(e) => { void toggleTeamsEnabled(e.target.checked); }}
        />
        <div>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--cth-ink-900)' }}>{t('teams.enableLabel')}</div>
          <div style={hint}>{t('teams.enableHint')}</div>
        </div>
      </label>
      {/* Renders nothing at all while the layer is off (its own `snapshot?.enabled` gate), which is
          why the toggle above is outside it: a page whose whole body vanished would look broken. */}
      <TeamsSidebarSection />
      <p style={{ ...hint, marginTop: 14 }}>{t('teams.pageInventoryPending')}</p>
    </div>
  );
}

function InboxScreen({ subtitle, godName, askMeWaitingCount, nav }: { subtitle: string; godName: string; askMeWaitingCount: number; nav?: React.ReactNode }) {
  const { t } = useTranslation();
  const [sub, setSub] = useState<InboxSubTab>('ask-me');
  // t-588t: a YOUR TEAM row (an agent id) or null for an INBOX_TABS row; and the
  // search box's text, which narrows whichever feed is showing.
  const [teamId, setTeamId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const team = teamRows(useStore((s) => s.agents));
  const teamAgent = teamId ? team.find((a) => a.id === teamId) ?? null : null;
  const showOutside = useStore(triggerHistoryVisible);
  const tabs = showOutside ? [...INBOX_TABS, OUTSIDE_TAB] : INBOX_TABS;
  // Never leave the panel parked on OUTSIDE once its own source disappears (the
  // last webhook removed, the org key cleared) — same rule CommandCenterPanel's
  // own trigger-history tab already follows for the identical reason.
  useEffect(() => {
    if (!showOutside && sub === 'outside') setSub('ask-me');
  }, [showOutside, sub]);
  const everyoneSubtitle = t('inboxScreen.everyoneSubtitle', { god: godName });
  const rowSubtitle = (key: InboxSubTab): string =>
    key === 'everyone' ? everyoneSubtitle
      : key === 'outside' ? t('inboxScreen.outsideSubtitle')
      : key === 'workers' ? t('inboxScreen.workersSubtitle')
      : subtitle;
  const activeTab = tabs.find((tb) => tb.key === sub)!;
  const onSearch = (value: string): void => {
    setQuery(value);
    // ASK ME is not a message feed: a search typed from there moves to the feed it searches.
    if (value.trim() && !teamAgent && sub === 'ask-me') setSub('everyone');
  };
  const sectionLabel = (labelKey: string) => (
    <div style={{
      padding: '6px 10px 2px', fontFamily: 'var(--cth-font-ui)', fontSize: 10, fontWeight: 600,
      letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--cth-ink-500)'
    }}>{t(labelKey)}</div>
  );
  const rowStyle = (selected: boolean): React.CSSProperties => ({
    display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
    padding: '6px 10px', border: 'none', cursor: 'pointer',
    background: selected ? 'var(--cth-cream-100)' : 'transparent',
    boxShadow: selected ? 'inset 3px 0 0 var(--cth-ink-900)' : 'none'
  });
  const lineStyle: React.CSSProperties = { display: 'block', fontSize: 11, color: 'var(--cth-ink-500)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {/* t-582 markup reused (Automatizaciones' bold title). Page-level status only —
          the segmented tab bar that used to live here is now the left queue list below. */}
      {/* t-644: the Inbox/Terminal pair rides this header's own children slot - the row already
          exists, so the Inbox screen gains the way back to the terminal without gaining a row. */}
      <ProPageHeader pad data-inbox-header title={t('inboxScreen.title')} subtitle={subtitle}>{nav}</ProPageHeader>
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <div data-inbox-queue-list style={{
          width: 220, flexShrink: 0, minHeight: 0, overflowY: 'auto', padding: '8px 0',
          boxShadow: 'inset -1px 0 0 var(--cth-ink-100)', display: 'flex', flexDirection: 'column', gap: 2
        }}>
          <div style={{ padding: '0 8px 6px' }}>
            <input
              type="search"
              data-inbox-search
              value={query}
              onChange={(e) => onSearch(e.target.value)}
              placeholder={t('inboxScreen.search')}
              aria-label={t('inboxScreen.search')}
              style={{
                width: '100%', boxSizing: 'border-box', padding: '5px 8px', border: 'none', borderRadius: 4,
                fontFamily: 'var(--cth-font-ui)', fontSize: 12, color: 'var(--cth-ink-900)',
                background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)'
              }}
            />
          </div>
          {INBOX_SECTIONS.map((section) => {
            if (section.key === 'team') {
              if (team.length === 0) return null;
              return (
                <div key={section.key} data-inbox-section={section.key}>
                  {sectionLabel(section.labelKey)}
                  {team.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      role="tab"
                      aria-selected={teamId === a.id}
                      data-inbox-team={a.id}
                      onClick={() => setTeamId(a.id)}
                      style={rowStyle(teamId === a.id)}
                    >
                      <SpritePortrait character={a.character} scale={1} />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: 'block', fontFamily: 'var(--cth-font-ui)', fontSize: 12, fontWeight: 600, color: 'var(--cth-ink-900)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</span>
                        <span style={lineStyle}>{a.isGod ? t('common.orchestrator') : (a.model ?? '')}</span>
                      </span>
                    </button>
                  ))}
                </div>
              );
            }
            const rows = tabs.filter((tb) => tb.section === section.key);
            if (rows.length === 0) return null; // t-588: a section with nothing in it draws nothing, not a bare label
            return (
              <div key={section.key} data-inbox-section={section.key}>
                {sectionLabel(section.labelKey)}
                {rows.map((tb) => (
                  <button
                    key={tb.key}
                    type="button"
                    role="tab"
                    aria-selected={!teamAgent && sub === tb.key}
                    data-inbox-tab={tb.key}
                    onClick={() => { setSub(tb.key); setTeamId(null); }}
                    style={rowStyle(!teamAgent && sub === tb.key)}
                  >
                    <Icon name={tb.icon} />
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: 'block', fontFamily: 'var(--cth-font-ui)', fontSize: 12, fontWeight: 600, color: 'var(--cth-ink-900)' }}>{t(tb.labelKey)}</span>
                      <span style={lineStyle}>{rowSubtitle(tb.key)}</span>
                    </span>
                    {tb.key === 'ask-me' && askMeWaitingCount > 0 && (
                      <span data-inbox-badge style={{
                        flexShrink: 0, minWidth: 16, height: 16, padding: '0 4px', borderRadius: 'var(--cth-radius-pill, 999px)',
                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                        background: 'var(--cth-coral)', color: 'var(--cth-on-accent)',
                        fontFamily: 'var(--cth-font-ui)', fontSize: 10, fontWeight: 700
                      }}>{askMeWaitingCount}</span>
                    )}
                  </button>
                ))}
              </div>
            );
          })}
        </div>
        <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div data-inbox-active-header style={{ padding: '8px 10px', boxShadow: 'inset 0 -1px 0 var(--cth-ink-100)', flexShrink: 0 }}>
            <div style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 13, fontWeight: 600, color: 'var(--cth-ink-900)' }}>{teamAgent ? teamAgent.name : t(activeTab.labelKey)}</div>
            <div style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 11, color: 'var(--cth-ink-500)' }}>{teamAgent ? t('inboxScreen.teamSubtitle', { name: teamAgent.name }) : rowSubtitle(sub)}</div>
          </div>
          {!teamAgent && sub === 'ask-me' && <AskMeTab />}
          {!teamAgent && sub === 'everyone' && <RoutedMessagesFeed query={query} />}
          {teamAgent && <RoutedMessagesFeed key={teamAgent.id} agent={{ id: teamAgent.id, isGod: teamAgent.isGod === true, name: teamAgent.name }} query={query} />}
          {/* t-588 stage 2c: the EXISTING trigger-history component, reused
              verbatim — it already groups by conversation, shows a decision badge,
              and wires Approve/Reject to decideTriggerHistory. No new data layer. */}
          {!teamAgent && sub === 'outside' && <TriggerHistoryTab />}
          {/* t-709 S2: the SAME WorkersTab component, whole and live — the per-worker STOP, base
              branch, uptime, idle, tokens/cap and the worktrees preserved at teardown. It is the
              existing import, already in this file, so no harness gains a stub for this move. */}
          {!teamAgent && sub === 'workers' && <WorkersTab />}
        </div>
      </div>
    </div>
  );
}

/** Every hive message this floor has ever routed, from
 *  `window.cth.hiveRoutedMessagesFeed` — main's OWN reader for this feed
 *  specifically (hive.ts's `routedMessagesFeed`), content-cached by message id so
 *  a recurring 5s poll costs nothing once the floor's current history has been
 *  read once. Stage 2a first shipped this reusing `hiveMessages`/`voiceMessages`
 *  (the voice-briefing feature's reader) directly — Kelly's BLOCK on 8e551fc
 *  measured that as up to ~1s of the Electron MAIN process blocked per poll on
 *  this floor's 5,501 message files, since voiceMessages() does a full
 *  synchronous re-scan on every call. voiceMessages() itself is untouched; see
 *  routedMessagesFeed's own doc comment in hive.ts for the fix. */
type RoutedMsg = Awaited<ReturnType<Window['cth']['hiveRoutedMessagesFeed']>>[number];

const ACT_COLOR: Record<RoutedMsg['act'], string> = {
  request: 'var(--cth-sky)', query: 'var(--cth-lilac)', propose: 'var(--cth-lemon)',
  agree: 'var(--cth-mint)', done: 'var(--cth-mint)', refuse: 'var(--cth-coral)', inform: 'var(--cth-ink-300)'
};
const ACT_LABEL_KEY: Record<RoutedMsg['act'], string> = {
  request: 'inboxScreen.actRequest', inform: 'inboxScreen.actInform', propose: 'inboxScreen.actPropose',
  query: 'inboxScreen.actQuery', agree: 'inboxScreen.actAgree', refuse: 'inboxScreen.actRefuse', done: 'inboxScreen.actDone'
};
/** A message card's body is clamped to this many lines before "Show more". */
const FEED_CLAMP_LINES = 4;
/** t-588 (Dwight's QA B7): a body with no newlines at all — one long paragraph —
 *  still needs clamping; a `\n`-count alone never triggers for it. Past this many
 *  characters the CSS clamp below applies even with zero real line breaks. A
 *  rough proxy for "probably wraps past FEED_CLAMP_LINES lines at this card's
 *  width/font", not a measurement — disclosed, not pretended precise. */
const FEED_CLAMP_CHARS = 320;
/** t-588 stage 2a: files a message MENTIONS, not attaches — this hive has no
 *  attachment field, so a backtick-quoted, extension-bearing token in the body
 *  (the way every agent already writes a path in a message, per hive/PROTOCOL.md
 *  convention) is read as a file chip. Honest about being a heuristic: it can
 *  miss an unquoted path or catch a non-path `like.this`, never claimed to be a
 *  real attachment list. */
function filesMentionedIn(body: string): string[] {
  const out: string[] = [];
  const re = /`([\w./-]+\.[A-Za-z0-9]{1,8})`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** t-588 (Dwight's QA B4): the SAME message repeated back-to-back — the hourly
 *  ops standup is the common case, dozens of identical copies — reads as one
 *  card + a "N×" count instead of N separate cards. Grouped by identical
 *  (from,to,subject,body) CONSECUTIVE in the already-sorted (newest-first) feed
 *  ONLY: two messages that happen to share text days apart, with unrelated
 *  traffic between them, are never merged. */
interface GroupedRoutedMsg extends RoutedMsg { count: number }
function groupRepeats(messages: RoutedMsg[]): GroupedRoutedMsg[] {
  const out: GroupedRoutedMsg[] = [];
  for (const m of messages) {
    const last = out[out.length - 1];
    if (last && last.from === m.from && last.to === m.to && last.subject === m.subject && last.body === m.body) {
      last.count += 1;
    } else {
      out.push({ ...m, count: 1 });
    }
  }
  return out;
}

/** t-588 (Dwight's QA B12): a card's own relative time, exact moment on hover.
 *  Same 3-bucket shape as SchedulesSection.tsx's relTime — not imported: that
 *  file has JSX, and importing from it would need a new stub entry in every
 *  one of this panel's ~54 test harnesses (see InboxScreen's own doc comment
 *  on why this file never imports a new sibling component). */
function relativeTime(iso: string, t: TFunction): string {
  const then = new Date(iso).getTime();
  if (!isFinite(then)) return '';
  const ms = Date.now() - then;
  const a = Math.abs(ms);
  if (a < 45_000) return t('inboxScreen.timeJustNow');
  const mins = Math.round(a / 60_000);
  const unit = mins < 60 ? `${mins}m` : mins < 1440 ? `${Math.round(mins / 60)}h` : `${Math.round(mins / 1440)}d`;
  return ms >= 0 ? t('inboxScreen.timeAgo', { unit }) : t('inboxScreen.timeIn', { unit });
}

/** t-588 (Dwight's QA B5): a card showed the raw id ("scheduler", "jim-mtyxh9fm")
 *  for from/to instead of a display name + avatar. 'broadcast' gets its own
 *  translated word (never a name lookup); 'human'/'god' — the routing aliases
 *  hive.ts's resolveTo() maps to the real god agent, and the id a message can
 *  still be addressed to/from even after routing — resolve to that agent's own
 *  name, same as everywhere else on screen. Falls back to the raw id only for
 *  something truly unresolvable (an archived-and-purged agent, a typo/renamed
 *  id) — never a blank. */
function inboxWho(id: string, agents: Agent[], restorable: Agent[], t: TFunction): { name: string; character: AgentCharacterName | null } {
  if (id === 'broadcast') return { name: t('inboxScreen.broadcast'), character: null };
  if (id === 'human' || id === 'god') {
    const god = agents.find((a) => a.isGod) ?? restorable.find((a) => a.isGod);
    if (god) return { name: god.name, character: god.character };
  }
  const found = agents.find((a) => a.id === id) ?? restorable.find((a) => a.id === id);
  return { name: found?.name ?? id, character: found?.character ?? null };
}

/** t-588 (Kelly's testing note on 8e551fc): one message's card, pulled out of
 *  RoutedMessagesFeed as its OWN pure function — no hooks, no effects, just
 *  props → JSX — specifically so a test can renderToStaticMarkup it directly
 *  (the same synchronous way every other panel here is tested) and assert real
 *  behaviour (from, the act chip, "→ to", the needs-reply gate, the clamp, the
 *  file chips) instead of pinning it by source-text regex. `open`/`onExpand`
 *  are lifted to the feed (the `expanded` Set is shared across every card). */
function RoutedMessageCard({ m, open, onExpand, fromWho, toWho }: {
  m: GroupedRoutedMsg; open: boolean; onExpand: () => void;
  fromWho: { name: string; character: AgentCharacterName | null }; toWho: { name: string; character: AgentCharacterName | null };
}) {
  const { t, i18n } = useTranslation();
  // t-588 (Kelly's review nit b): the exact-moment tooltip follows the app's own
  // language, not whatever locale the OS happens to be set to, and reads as
  // nothing (not "Invalid Date") when created_at is missing — matching
  // relativeTime's own guard just below.
  const exactMoment = m.created_at ? new Date(m.created_at).toLocaleString(i18n.language) : '';
  // t-588 (Dwight's QA B7): a real CSS line-clamp (WebkitLineClamp), not a `\n`
  // count — the OLD code sliced by newline, so a single long paragraph with NO
  // newlines at all (lines.length === 1) never clamped no matter how long it
  // was. The clamp now applies to the FULL, un-sliced body whenever there are
  // either too many real lines OR the body is simply long (FEED_CLAMP_CHARS).
  // The "show more" affordance's own COUNT is exact when real newlines gave us
  // one; otherwise it reads as a plain "show more" rather than a guessed number.
  const lineCount = m.body.split('\n').length;
  const overLineCount = lineCount > FEED_CLAMP_LINES;
  const overLength = m.body.length > FEED_CLAMP_CHARS;
  const clamped = !open && (overLineCount || overLength);
  const hiddenLines = lineCount - FEED_CLAMP_LINES;
  const files = filesMentionedIn(m.body);
  return (
    <div data-routed-message={m.id} style={{
      background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
      display: 'flex', flexDirection: 'column'
    }}>
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, padding: '6px 9px', boxShadow: 'inset 0 -1px 0 var(--cth-ink-700)' }}>
        {fromWho.character && <SpritePortrait character={fromWho.character} scale={1} />}
        <span data-routed-from style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 13, fontWeight: 600, color: 'var(--cth-ink-900)' }}>{fromWho.name}</span>
        <span data-routed-act={m.act} style={{
          padding: '1px 6px', borderRadius: 999, fontFamily: 'var(--cth-font-ui)', fontSize: 10, fontWeight: 600,
          color: 'var(--cth-ink-900)', background: ACT_COLOR[m.act]
        }}>{t(ACT_LABEL_KEY[m.act])}</span>
        <span data-routed-to style={{ fontFamily: 'var(--cth-font-ui)', fontSize: 12, color: 'var(--cth-ink-500)' }}>→ {toWho.name}</span>
        {m.count > 1 && (
          <span data-routed-count title={t('inboxScreen.repeatHint')} style={{
            padding: '1px 6px', borderRadius: 999, fontFamily: 'var(--cth-font-ui)', fontSize: 10, fontWeight: 600,
            color: 'var(--cth-ink-700)', background: 'var(--cth-paper-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
          }}>{t('inboxScreen.repeatCount', { count: m.count })}</span>
        )}
        <span
          data-routed-time
          title={exactMoment}
          style={{ marginLeft: m.requires_reply ? undefined : 'auto', fontFamily: 'var(--cth-font-ui)', fontSize: 11, color: 'var(--cth-ink-300)' }}
        >{relativeTime(m.created_at, t)}</span>
        {m.requires_reply && (
          <span data-routed-needs-reply style={{
            marginLeft: 'auto', padding: '1px 6px', borderRadius: 999, fontFamily: 'var(--cth-font-ui)',
            fontSize: 10, fontWeight: 600, color: 'var(--cth-on-accent)', background: 'var(--cth-coral)'
          }}>{t('inboxScreen.needsReply')}</span>
        )}
      </div>
      <div style={{ padding: 9, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {m.subject && <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--cth-ink-900)' }}>{m.subject}</div>}
        <div style={{
          fontSize: 13, lineHeight: '17px', color: 'var(--cth-ink-900)', whiteSpace: 'pre-wrap',
          ...(clamped ? { display: '-webkit-box', WebkitLineClamp: FEED_CLAMP_LINES, WebkitBoxOrient: 'vertical', overflow: 'hidden' } : {})
        }}>{m.body}</div>
        {clamped && (
          <button
            onClick={onExpand}
            style={{ alignSelf: 'flex-start', border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, fontSize: 10, color: 'var(--cth-ink-700)', fontFamily: 'var(--cth-font-display)', textDecoration: 'underline' }}
          >
            {overLineCount ? (hiddenLines === 1 ? t('inboxScreen.showMoreLine') : t('inboxScreen.showMoreLines', { count: hiddenLines })) : t('inboxScreen.showMore')}
          </button>
        )}
        {files.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {files.map((f) => (
              <span key={f} data-routed-file={f} title={t('inboxScreen.fileMentionHint')} style={{
                display: 'inline-flex', alignItems: 'center', gap: 3, padding: '1px 6px',
                fontFamily: 'var(--cth-font-ui)', fontSize: 10, color: 'var(--cth-ink-700)',
                background: 'var(--cth-paper-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', borderRadius: 4
              }}>{f}</span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** t-588t: how many routed messages a NARROWED feed (one agent's thread, or a search)
 *  reads — the newest N of the whole floor, filtered here. The plain feed keeps 40.
 *  t-588u: main returns at most hive.ts's ROUTED_FEED_MAX_LIMIT; the two are pinned equal,
 *  and the empty states name this window ("in the latest {{n}}"), never all of history. */
const FEED_NARROW_LIMIT = 300;

/** t-588t (YOUR TEAM + search): the routed feed narrowed to one agent's thread — every
 *  message from or to it (for the orchestrator, its 'god' and 'human' aliases too: the ids
 *  inboxWho already shows under its name, t-588u) — and/or to a text
 *  query: case-insensitive, over the subject, the body, both ends' ids and their resolved
 *  names. No hooks, no JSX: pure, so a test runs it for real. */
function filterRoutedFeed(
  messages: RoutedMsg[],
  f: { agent?: { id: string; isGod: boolean } | null; query?: string; nameOf?: (id: string) => string }
): RoutedMsg[] {
  const q = (f.query ?? '').trim().toLowerCase();
  const agent = f.agent ?? null;
  return messages.filter((m) => {
    if (agent) {
      const mine = m.from === agent.id || m.to === agent.id || (agent.isGod && (m.from === 'god' || m.to === 'god' || m.from === 'human' || m.to === 'human'));
      if (!mine) return false;
    }
    if (!q) return true;
    const names = f.nameOf ? [f.nameOf(m.from), f.nameOf(m.to)] : [];
    return [m.subject, m.body, m.from, m.to, ...names].some((text) => (text ?? '').toLowerCase().includes(q));
  });
}

/** t-588t: the YOUR TEAM rows — every live (not archived) agent, the orchestrator
 *  first, then the roster's own order. */
function teamRows(agents: Agent[]): Agent[] {
  const live = agents.filter((a) => !a.archived);
  return [...live.filter((a) => a.isGod), ...live.filter((a) => !a.isGod)];
}

function RoutedMessagesFeed({ agent = null, query = '' }: { agent?: { id: string; isGod: boolean; name: string } | null; query?: string }) {
  const { t } = useTranslation();
  const feedAgents = useStore((s) => s.agents);
  const feedRestorable = useStore((s) => s.restorableAgents);
  const [messages, setMessages] = useState<RoutedMsg[] | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // t-588t: one agent's thread or a search reads further back, then filters.
  const narrowed = agent !== null || query.trim() !== '';
  const limit = narrowed ? FEED_NARROW_LIMIT : 40;
  // t-669 fix (1): the feed sorts newest-first and inserts at the top, so a
  // reader scrolled away from the top must not be shifted when new traffic
  // lands — see feedScrollAnchor.ts. `scrollRef` is the actual scroll
  // container below; `prevMetricsRef` snapshots its scrollTop/scrollHeight
  // right before a refresh replaces `messages`, and the layout effect below
  // restores the reader's position right after React re-renders the new rows.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const prevMetricsRef = useRef<{ scrollTop: number; scrollHeight: number } | null>(null);
  const refresh = useCallback(async () => {
    const el = scrollRef.current;
    prevMetricsRef.current = el ? { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight } : null;
    try { setMessages(await window.cth.hiveRoutedMessagesFeed(limit)); } catch { /* keep the last feed */ }
  }, [limit]);
  useEffect(() => {
    refresh();
    const timer = setInterval(whenVisible(refresh), 5000);
    return () => clearInterval(timer);
  }, [refresh]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const prev = prevMetricsRef.current;
    if (!el || !prev) return; // first mount, or the ref wasn't attached yet — nothing to anchor against
    // t-669 N1 (angela): `prev` is snapshotted before the poll's await, so this effect fires on
    // EVERY poll (setMessages always mints a new array). If the height didn't change, there is
    // nothing to compensate for — assigning scrollTop here would snap a reader who scrolled WHILE
    // the poll was in flight back to wherever they were when refresh() took the snapshot, which is
    // the same class of jerk this fix exists to prevent, just narrower (only during the in-flight
    // window). Leave scrollTop alone whenever the content didn't actually grow or shrink.
    if (el.scrollHeight === prev.scrollHeight) return;
    el.scrollTop = nextFeedScrollTop(prev.scrollTop, prev.scrollHeight, el.scrollHeight);
  }, [messages]);
  const shown = messages && filterRoutedFeed(messages, { agent, query, nameOf: (id) => inboxWho(id, feedAgents, feedRestorable, t).name });
  const emptyText = !narrowed
    ? t('inboxScreen.empty')
    : query.trim()
      ? t('inboxScreen.searchEmpty', { query: query.trim(), n: FEED_NARROW_LIMIT })
      : t('inboxScreen.teamEmpty', { name: agent?.name ?? '', n: FEED_NARROW_LIMIT });
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div ref={scrollRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', background: 'var(--cth-paper-200)', padding: 10, display: 'flex', flexDirection: 'column', gap: 10, fontFamily: 'var(--cth-font-mono)' }}>
        {shown && shown.length === 0 && (
          <div data-routed-empty style={{ textAlign: 'center', padding: '24px 12px', color: 'var(--cth-ink-500)', fontSize: 12 }}>
            {emptyText}
          </div>
        )}
        {shown && groupRepeats(shown).map((m) => (
          <RoutedMessageCard
            key={m.id}
            m={m}
            fromWho={inboxWho(m.from, feedAgents, feedRestorable, t)}
            toWho={inboxWho(m.to, feedAgents, feedRestorable, t)}
            open={expanded.has(m.id)}
            onExpand={() => setExpanded((s) => new Set(s).add(m.id))}
          />
        ))}
      </div>
      {/* t-588 stage 2c: "one composer to the orchestrator" — Jim's t-587 addendum
          spec ("agent/team/everyone/dm → free-text composer"; ASK ME keeps its own
          per-card answer flow; OUTSIDE gets Approve/Reject, never a composer).
          Lives at the foot of every RoutedMessagesFeed mount — EVERYONE, a team
          thread, or a search — since t-588t's `agent`/`query` narrowing is a filter
          on the SAME feed, not a different screen. */}
      <InboxComposer godAgent={feedAgents.find((a) => a.isGod)} />
    </div>
  );
}

/** t-588 stage 2c: the free-text composer at the foot of EVERYONE — "Para: {name}
 *  (lo enruta)" in Nicolás's screenshot. Routes through the SAME call FloorTab's
 *  own dispatch box already makes (`window.cth.hiveSend({ to: 'god', act:
 *  'request', ... }, 'human')`) — no new IPC, matching Jim's addendum spec exactly
 *  ("agent/team/everyone/dm → free text... posts the draft to the orchestrator,
 *  who routes it... disabled when no orchestrator is running"). */
function InboxComposer({ godAgent }: { godAgent: Agent | undefined }) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    const body = text.trim();
    if (!body || !godAgent || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await window.cth.hiveSend({ to: 'god', act: 'request', subject: t('commandCenter.taskFromHuman'), body }, 'human');
      if (res.ok) setText(''); else setError(t('commandCenter.dispatchFailed', { error: res.error ?? '?' }));
    } catch (e) {
      // hive:send's own handler can REJECT the message (see hive.ts) — an invoke
      // rejection here must still clear `sending`, or the composer stays disabled
      // for good (Kelly's review on 3603317).
      setError(t('commandCenter.dispatchFailed', { error: String(e) }));
    } finally {
      setSending(false);
    }
  };
  return (
    <div data-inbox-composer style={{ flexShrink: 0, padding: 8, display: 'flex', flexDirection: 'column', gap: 6, boxShadow: 'inset 0 1px 0 var(--cth-ink-100)' }}>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (isComposingKey(e)) return; if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send(); }}
        rows={2}
        disabled={!godAgent}
        placeholder={godAgent ? t('inboxScreen.composerPlaceholder', { name: godAgent.name }) : t('fullscreenTerminal.noGodForNav')}
        style={{
          width: '100%', boxSizing: 'border-box', padding: '6px 8px', resize: 'vertical',
          background: 'var(--cth-paper-100)', border: 'none', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
          fontFamily: 'var(--cth-font-mono)', fontSize: 13, lineHeight: '17px', color: 'var(--cth-ink-900)'
        }}
      />
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <PixelButton
          variant="primary" size="sm" onClick={() => void send()}
          disabled={!text.trim() || !godAgent || sending}
          title={godAgent ? undefined : t('fullscreenTerminal.noGodForNav')}
        >
          {godAgent ? t('inboxScreen.composerSend', { name: godAgent.name }) : t('fullscreenTerminal.noGodForNav')}
        </PixelButton>
        {error && <span style={{ fontSize: 12, color: 'var(--cth-coral)' }}>{error}</span>}
      </div>
    </div>
  );
}

/** t-520 stage 4 (§D.4, sec-05's WHOSE MEMORY panel): one chip per agent, with its
 *  avatar, over the SAME lifted selection MemoryTab's Select uses, so the two can
 *  never disagree. "Everyone" exists only in the Graph view, where it means what
 *  the graph already shows (no highlight). The List view has no "Everyone": there
 *  is no merged memory file to show, and none is invented. */
function WhoseMemoryChips({ godId, who, onWho, withEveryone, children }: {
  godId: string;
  who?: string;
  onWho: (id: string | null) => void;
  withEveryone: boolean;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  // The List view shows god's file until someone is picked (MemoryTab's own fallback).
  const active = who ?? (withEveryone ? null : godId);
  return (
    <div data-memory-whose style={{ width: 190, flexShrink: 0, overflowY: 'auto', padding: '8px 10px', borderLeft: '1px solid var(--cth-ink-300)' }}>
      <div style={{ fontSize: 11, letterSpacing: 0.6, textTransform: 'uppercase', color: 'var(--cth-ink-500)', marginBottom: 6 }}>
        {t('commandCenter.memoryViews.whose')}
      </div>
      <div role="group" aria-label={t('commandCenter.memoryViews.whose')} style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {withEveryone && (
          <button type="button" data-memory-who="everyone" aria-pressed={active === null} onClick={() => onWho(null)} style={whoseChip(active === null)}>
            {t('commandCenter.memoryViews.everyone')}
          </button>
        )}
        {agents.map((a) => (
          <button key={a.id} type="button" data-memory-who={a.id} aria-pressed={active === a.id} onClick={() => onWho(a.id)} style={whoseChip(active === a.id)}>
            <span style={{
              width: 16, height: 16, background: `var(--cth-${a.accent}-light)`, overflow: 'hidden', flexShrink: 0,
              display: 'inline-flex', alignItems: 'flex-end', justifyContent: 'center', borderRadius: 999
            }}>
              <SpritePortrait character={a.character} scale={1} />
            </span>
            {a.name}
          </button>
        ))}
      </div>
      {children}
    </div>
  );
}

/** t-520 stage 5 (§D.5, sec-05's TOPICS panel, Graph view only as in the frame):
 *  the counter and one card per shown topic, from topicsOf, the SAME extractTopics
 *  call and cap the header counts, so the two can never disagree. Each card shows
 *  the topic and the agents who share it. The frame's snippet and "Pinned" badge
 *  have no data behind them here, so neither is drawn. A card highlights its topic
 *  in the graph; clicking it again clears the highlight. */
function TopicsPanel({ topics, active, onPick }: {
  topics: ReturnType<typeof topicsOf>;
  active: string | null;
  onPick: (id: string) => void;
}) {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  const nameOf = (id: string) => agents.find((a) => a.id === id)?.name ?? id;
  return (
    <div data-memory-topics style={{ marginTop: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, letterSpacing: 0.6, textTransform: 'uppercase', color: 'var(--cth-ink-500)', marginBottom: 6 }}>
        <span>{t('memoryGraph.topics')}</span>
        <span data-topic-total>{topics.total}</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {topics.topics.map((tp) => (
          <button key={tp.id} type="button" data-topic={tp.id} aria-pressed={active === tp.id} onClick={() => onPick(tp.id)} style={topicCard(active === tp.id)}>
            <span>{tp.label}</span>
            <span data-topic-agents style={{ fontSize: 11, fontWeight: 400, color: 'var(--cth-ink-500)' }}>{tp.agentIds.map(nameOf).join(', ')}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// Same state cue as the chips (t-517c): the ring and the weight change, not fill alone.
const topicCard = (on: boolean): React.CSSProperties => ({
  display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, textAlign: 'left',
  padding: '6px 8px', borderRadius: 6, border: 'none', cursor: 'pointer',
  background: on ? 'var(--cth-chip-active)' : 'var(--cth-cream-100)',
  boxShadow: on ? 'inset 0 0 0 1px var(--cth-ink-700)' : 'inset 0 0 0 1px var(--cth-ink-300)',
  color: 'var(--cth-ink-900)', fontFamily: 'var(--cth-font-ui)', fontSize: 12, fontWeight: on ? 700 : 400
});

// The kanban agent-filter chips' look (TasksKanban FilterChip, t-517c a11y): the
// state is carried by an inset border and weight, not by fill alone.
const whoseChip = (on: boolean): React.CSSProperties => ({
  display: 'inline-flex', alignItems: 'center', gap: 5,
  padding: '3px 10px', borderRadius: 'var(--cth-radius-pill, 999px)', cursor: 'pointer', border: 'none',
  background: on ? 'var(--cth-chip-active)' : 'var(--cth-chip-inactive)',
  boxShadow: on ? 'inset 0 0 0 1px var(--cth-ink-700)' : 'none',
  color: 'var(--cth-ink-900)', fontFamily: 'var(--cth-font-ui)', fontSize: 11, fontWeight: on ? 700 : 400, whiteSpace: 'nowrap'
});

const memoryViewSwitcher: React.CSSProperties = {
  display: 'inline-flex', gap: 2, padding: 2, borderRadius: 8,
  background: 'var(--cth-paper-200)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
};
const memoryViewOff: React.CSSProperties = {
  padding: '3px 12px', border: 'none', borderRadius: 6, background: 'transparent',
  color: 'var(--cth-ink-500)', fontSize: 12, cursor: 'pointer'
};
const memoryViewOn: React.CSSProperties = {
  ...memoryViewOff, background: 'var(--cth-cream-100)', color: 'var(--cth-ink-900)', fontWeight: 600,
  boxShadow: '0 0 0 1px var(--cth-ink-300)'
};

function MemoryTab({ godId, who: controlledWho, onWho }: { godId: string; who?: string; onWho?: (id: string) => void }) {
  const { t } = useTranslation();
  const agents = useStore((s) => s.agents);
  // Selection is controllable from the graph tab; falls back to local state.
  const [internalWho, setInternalWho] = useState<string>(godId);
  const who = controlledWho ?? internalWho;
  const setWho = onWho ?? setInternalWho;
  const [mem, setMem] = useState('');
  const [query, setQuery] = useState('');
  const semantic = useSemanticSearch();
  // Full-text search across hive files (board, tasks, memory) — additive.
  const [textQuery, setTextQuery] = useState('');
  const text = useTextSearch();

  useEffect(() => {
    window.cth.hiveMemory(who).then(setMem).catch(() => setMem(''));
  }, [who]);

  const search = () => semantic.run(query);
  const textSearch = () => text.run(textQuery);

  return (
    <Scroll>
      <Section title={t('commandCenter.textSearch')}>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            value={textQuery}
            onChange={(e) => setTextQuery(e.target.value)}
            onKeyDown={(e) => { if (isComposingKey(e)) return; if (e.key === 'Enter') textSearch(); }}
            placeholder={t('commandCenter.textSearchPlaceholder')}
            style={{ ...textareaStyle, height: 30 }}
          />
          <PixelButton variant="primary" size="sm" onClick={textSearch} disabled={text.busy || !textQuery.trim()}>
            {text.busy ? '…' : t('common.search')}
          </PixelButton>
        </div>
        <TextSearchResults results={text.results} searched={text.searched} />
      </Section>

      <Section title={t('commandCenter.semanticSearch')}>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (isComposingKey(e)) return; if (e.key === 'Enter') search(); }}
            placeholder={t('commandCenter.semanticPlaceholder')}
            style={{ ...textareaStyle, height: 30 }}
          />
          <PixelButton variant="primary" size="sm" onClick={search} disabled={semantic.busy || !query.trim()}>
            {semantic.busy ? '…' : t('common.search')}
          </PixelButton>
        </div>
        {semantic.out && <Pre>{semantic.out}</Pre>}
      </Section>

      <Section title={t('commandCenter.memoryFile')}>
        <Select value={who} onChange={setWho}>
          {agents.map((a) => (<option key={a.id} value={a.id}>{a.name}</option>))}
        </Select>
        <Pre>{mem || t('commandCenter.noMemory')}</Pre>
      </Section>
    </Scroll>
  );
}

// t-520 stage 3 (§D.3): MemoryTab's two searches, moved out as they were so the
// Pro Results view can drive both from its one box. MemoryTab still renders both
// of its sections, in both skins.
function useTextSearch() {
  const [results, setResults] = useState<Array<{ source: string; excerpt: string }>>([]);
  const [searched, setSearched] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (q: string) => {
    if (!q.trim()) return;
    setBusy(true);
    try {
      const res = await window.cth.textSearch(q.trim());
      setResults(res.ok ? res.results.slice(0, 10) : []);
    } catch { setResults([]); }
    finally { setBusy(false); setSearched(true); }
  };
  return { results, searched, busy, run };
}

function useSemanticSearch() {
  const { t } = useTranslation();
  const [out, setOut] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (q: string) => {
    if (!q.trim()) return;
    setBusy(true);
    try {
      const res = await window.cth.searchMemory(q.trim());
      setOut(res.ok ? (res.output || t('commandCenter.searchNoMatch')) : `${t('commandCenter.dispatchFailed', { error: res.error })}`);
    } finally { setBusy(false); }
  };
  return { out, busy, run };
}

function TextSearchResults({ results, searched }: { results: Array<{ source: string; excerpt: string }>; searched: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      {results.length > 0 && (
        <div style={{ marginTop: 6 }}>
          {results.map((r, i) => (
            <div key={i} style={{ marginBottom: 4 }}>
              <div style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-500)' }}>{r.source}</div>
              <Pre>{r.excerpt}</Pre>
            </div>
          ))}
        </div>
      )}
      {searched && results.length === 0 && <Muted>{t('commandCenter.nothingMatched')}</Muted>}
    </>
  );
}

// ─── Fleet telemetry bits (folded into the Floor AGENTS cards) ───────────────

/** Block-character sparkline of recent token deltas — neo-brutalist mono. */
function Sparkline({ series }: { series: number[] }) {
  const blocks = '▁▂▃▄▅▆▇█';
  const max = Math.max(1, ...series);
  const text = series.length
    ? series.map((v) => blocks[Math.min(blocks.length - 1, Math.round((v / max) * (blocks.length - 1)))]).join('')
    : '▁▁▁▁▁▁';
  return (
    <span style={{ flex: 1, fontFamily: 'var(--cth-font-mono)', fontSize: 12, lineHeight: '12px', color: 'var(--cth-sky)', whiteSpace: 'nowrap', overflow: 'hidden', minWidth: 0 }}>
      {text}
    </span>
  );
}

/** Compact token count: 1K / 10K / 100K / 1M / 100M / 1B (trailing .0 trimmed). */
function fmtTokens(n: number): string {
  if (n >= 1e9) return `${+(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${+(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

/** Per-agent token-limit control (top-right of each agent card). Shows the
 *  current limit as a lemon chip, or "set limit"; click to edit a token number.
 *  Enter / ✓ / blur commit; Escape cancels. */
function TokenLimitEditor({ value, onSet }: { value?: number; onSet: (tokens: number | undefined) => void }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value != null ? String(value) : '');
  const skipBlur = useRef(false);
  const commit = () => {
    const raw = text.trim();
    const n = raw === '' ? undefined : Number(raw);
    onSet(typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined);
    setEditing(false);
  };
  if (!editing) {
    return (
      <button
        onClick={() => { setText(value != null ? String(value) : ''); setEditing(true); }}
        title={t('commandCenter.tokenLimitTitle')}
        style={{
          flexShrink: 0, padding: '1px 6px', border: 'none', cursor: 'pointer',
          background: value && value > 0 ? 'var(--cth-lemon)' : 'var(--cth-cream-200)',
          boxShadow: `inset 0 0 0 1px ${value && value > 0 ? 'var(--cth-ink-900)' : 'var(--cth-ink-700)'}`,
          fontFamily: 'var(--cth-font-ui)', fontSize: 11, color: 'var(--cth-ink-900)'
        }}
      >{value && value > 0
        ? <>{t('commandCenter.tokenLimit', { value: fmtTokens(value) })}</>
        : t('commandCenter.setLimit')}</button>
    );
  }
  return (
    <span style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <input
        type="number" min="0" step="100000" value={text} autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (isComposingKey(e)) return;
          if (e.key === 'Enter') commit();
          else if (e.key === 'Escape') { skipBlur.current = true; setEditing(false); }
        }}
        onBlur={() => { if (skipBlur.current) { skipBlur.current = false; return; } commit(); }}
        placeholder={t('common.tokens')}
        style={{
          width: 84, padding: '2px 4px', background: 'var(--cth-paper-100)', border: 'none',
          boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)', fontFamily: 'var(--cth-font-mono)',
          fontSize: 11, color: 'var(--cth-ink-900)', outline: 'none'
        }}
      />
      <button
        onMouseDown={(e) => e.preventDefault()} onClick={commit} title={t('commandCenter.saveLimit')}
        style={{ flexShrink: 0, padding: '1px 5px', border: 'none', cursor: 'pointer', background: 'var(--cth-mint)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', fontSize: 11, color: 'var(--cth-ink-900)' }}
      >✓</button>
    </span>
  );
}

// ─── Activity tab — hive event log + board ───────────────────────────────────

interface LogEntry { ts?: number; kind?: string; [k: string]: unknown }

function ActivityTab() {
  const { t } = useTranslation();
  const [log, setLog] = useState<LogEntry[]>([]);
  const [board, setBoard] = useState('');
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const refresh = async () => {
      try { setLog((await window.cth.hiveLog(60)) as LogEntry[]); } catch { /* noop */ }
      try { setBoard(await window.cth.hiveBoard()); } catch { /* noop */ }
    };
    refresh();
    timer.current = setInterval(whenVisible(refresh), 3000); // t-516 C2
    return () => { if (timer.current) clearInterval(timer.current); };
  }, []);

  const fmt = (e: LogEntry): string => {
    switch (e.kind) {
      case 'spawn': return t('commandCenter.logSpawn', { name: e.name ?? e.agentId });
      case 'message': return t('commandCenter.logMessage', { from: e.from, to: e.to, subject: e.subject || e.act });
      case 'drain': return t('commandCenter.logDrain', { agent: e.agentId, count: e.count });
      case 'escalate': return t('commandCenter.logEscalate', { subject: e.subject ?? '' });
      case 'approval': return e.approve ? t('commandCenter.logApprovalGranted') : t('commandCenter.logApprovalDenied');
      default: return JSON.stringify(e);
    }
  };

  return (
    <Scroll>
      <Section title={t('commandCenter.activity')}>
        {log.length === 0 && <Muted>{t('commandCenter.nothingYet')}</Muted>}
        {[...log].reverse().map((e, i) => (
          <div key={i} style={{ fontSize: 12, color: 'var(--cth-ink-700)', padding: '2px 0', display: 'flex', gap: 6 }}>
            <span style={{ color: 'var(--cth-ink-300)', flexShrink: 0 }}>{e.kind ?? '·'}</span>
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{fmt(e)}</span>
          </div>
        ))}
      </Section>

      <Section title={t('commandCenter.board')}>
        <Pre>{board || t('commandCenter.boardEmpty')}</Pre>
      </Section>
    </Scroll>
  );
}


// ─── small shared bits ───────────────────────────────────────────────────────

function Scroll({ children }: { children: React.ReactNode }) {
  // minWidth:0 + overflowX:hidden keep wide children (native selects, long paths,
  // budget rows) from forcing a horizontal scrollbar in the narrow sidebar — they
  // wrap/shrink instead. Vertical scroll stays.
  return <div style={{ flex: 1, minWidth: 0, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', padding: 10, background: 'var(--cth-paper-200)' }}>{children}</div>;
}

/** t-517a: one of the 4 sec-15 orchestrator stat-cards atop the monitor tab,
 *  Pro only. `--cth-surface-card`/`--cth-border-hairline` — the same soft-
 *  card tokens t-505 gave TaskCard/AgentCard — carry full Pro-dark coverage
 *  already (no new token, so the B1/B2 dark-cascade class of bug cannot
 *  apply here). `warn` tints the value coral when the card is flagging
 *  something (a full budget, an armed breaker, a real wait) — never for a
 *  merely-nonzero-but-fine number like a task count. */
function StatCard({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div style={{
      flex: '1 1 140px', minWidth: 140, padding: '8px 10px',
      background: 'var(--cth-surface-card)',
      boxShadow: 'inset 0 0 0 1px var(--cth-border-hairline)',
      borderRadius: 'var(--cth-radius-md)',
      display: 'flex', flexDirection: 'column', gap: 4
    }}>
      <span style={{
        fontFamily: 'var(--cth-font-display)', fontSize: 9, lineHeight: '12px',
        letterSpacing: '0.04em', color: 'var(--cth-ink-500)'
      }}>{label}</span>
      <span style={{
        fontFamily: 'var(--cth-font-ui)', fontSize: 14, lineHeight: '18px',
        color: warn ? 'var(--cth-coral)' : 'var(--cth-ink-900)'
      }}>{value}</span>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ fontFamily: 'var(--cth-font-display)', fontSize: 9, lineHeight: '12px', color: 'var(--cth-ink-500)', marginBottom: 6 }}>{title}</div>
      {children}
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, textAlign: 'center', color: 'var(--cth-ink-700)', fontSize: 13, background: 'var(--cth-paper-200)' }}>
      {children}
    </div>
  );
}

function Muted({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{children}</div>;
}

function Pre({ children }: { children: React.ReactNode }) {
  const rtl = useRtl();
  return (
    <pre style={{
      margin: '6px 0 0', padding: 8, maxHeight: 200, overflow: 'auto',
      background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
      fontFamily: 'var(--cth-font-mono)', fontSize: 12, lineHeight: '16px',
      color: 'var(--cth-ink-900)', whiteSpace: 'pre-wrap', wordBreak: 'break-word'
    }} dir={rtl ? 'auto' : undefined}>{children}</pre>
  );
}

const textareaStyle: React.CSSProperties = {
  flex: 1, width: '100%', resize: 'none', padding: '6px 8px',
  background: 'var(--cth-paper-100)', border: 'none',
  boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
  fontFamily: 'var(--cth-font-mono)', fontSize: 12, lineHeight: '17px',
  color: 'var(--cth-ink-900)', outline: 'none', boxSizing: 'border-box'
};

/** t-559 S2 (Pro): the orchestrator card, its badge and its Edit toggle (StatCard's tokens). */
const ORCH_CARD: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 8, padding: 10, marginBottom: 12,
  background: 'var(--cth-surface-card)', boxShadow: 'inset 0 0 0 1px var(--cth-border-hairline)',
  borderRadius: 'var(--cth-radius-md)'
};
const ORCH_BADGE: React.CSSProperties = {
  fontFamily: 'var(--cth-font-ui)', fontSize: 10, lineHeight: '14px', padding: '0 6px', flexShrink: 0,
  borderRadius: 'var(--cth-radius-pill, 999px)', background: 'var(--cth-lemon-light, var(--cth-cream-200))',
  boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)', color: 'var(--cth-ink-900)'
};
const ORCH_EDIT_BTN: React.CSSProperties = {
  flexShrink: 0, padding: '2px 8px', border: 'none', cursor: 'pointer',
  background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
  borderRadius: 'var(--cth-radius-control)', fontFamily: 'var(--cth-font-ui)', fontSize: 12, color: 'var(--cth-ink-900)'
};
/** t-559 S4 (Pro): the agent card grid, a card (coral when its breaker is armed), its Edit
 *  panel and its restart-failed notice. */
const AGENT_GRID: React.CSSProperties = {
  display: 'grid', gap: 10, marginBottom: 6,
  gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 240px), 1fr))'
};
function agentCardStyle(armed: boolean): React.CSSProperties {
  return {
    display: 'flex', flexDirection: 'column', gap: 6, padding: 10, minWidth: 0,
    background: armed ? 'var(--cth-coral-light)' : 'var(--cth-surface-card)',
    boxShadow: armed ? 'inset 0 0 0 1px var(--cth-coral)' : 'inset 0 0 0 1px var(--cth-border-hairline)',
    borderRadius: 'var(--cth-radius-md)'
  };
}
const AGENT_EDIT_PANEL: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 8px',
  background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-border-hairline)'
};
const RESTART_FAILED_BTN: React.CSSProperties = {
  alignSelf: 'flex-start', padding: '1px 6px', border: 'none', cursor: 'pointer',
  background: 'var(--cth-coral-light)', boxShadow: 'inset 0 0 0 1px var(--cth-coral)',
  fontFamily: 'var(--cth-font-ui)', fontSize: 11, color: 'var(--cth-ink-900)'
};

function Select({ value, onChange, disabled, label, children }: {
  value: string; onChange: (v: string) => void; disabled?: boolean; label?: string; children: React.ReactNode;
}) {
  return (
    <select
      value={value}
      disabled={disabled}
      aria-label={label}
      onChange={(e) => onChange(e.target.value)}
      style={{
        padding: '3px 6px', background: 'var(--cth-paper-100)',
        border: 'none', boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
        fontFamily: 'var(--cth-font-ui)', fontSize: 12, color: 'var(--cth-ink-900)', cursor: 'pointer',
        // Never let a long option name push the sidebar wider than it is.
        minWidth: 0, maxWidth: '100%'
      }}
    >{children}</select>
  );
}
