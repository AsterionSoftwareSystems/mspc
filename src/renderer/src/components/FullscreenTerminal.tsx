import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { PixelBadge } from './PixelBadge';
import { PixelButton } from './PixelButton';
import { PtyTerminalView } from './PtyTerminalView';
import { terminalInstanceKey } from './terminalRecovery';
import { MessageQueueComposer } from './MessageQueueComposer';
import { AgentControlStrip } from './AgentControlStrip';
import { CommandCenterPanel, GLOBAL_NAV_TABS } from './CommandCenterPanel';
import { useHiveTasks, waitsOnHuman } from './TasksKanban';
import { EditAgentModal } from './EditAgentModal';
import { DeleteAgentModal } from './DeleteAgentModal';
import { RecoverAgentModal } from './RecoverAgentModal';
import { PixelMenu } from './PixelMenu';
import { StuckBanner } from './StuckBanner';
import { TerminalZoomControl } from './TerminalZoomControl';
import { Icon } from './Icon';
import { SpritePortrait } from './SpritePortrait';
import { KnightRiderInfoCard } from './KnightRiderInfoCard';
import { UpdateBadge } from './UpdateBadge';
import { drawnCharacterFor } from '@/scene/office/pickableCast';
import { PORTRAIT_W } from '@/scene/office/portraitArt';
import { RealtimeMichaelToggle } from './RealtimeMichaelToggle';
import { CostHud } from '@/realtime/CostHud';
import { useStore, triggerHistoryVisible, type Agent } from '@/store/store';
import { usePtyParser } from '@/hooks/usePtyParser';
import { useRestoreTeam } from '@/hooks/useRestoreTeam';
import { useTerminalFontSize } from './terminalFontSize';
import { useAppSkin } from '@/design/skin';
import { useHasTerminalDraft, disposeTerminal, reflowTerminal, notifyThemeChangeAll } from './terminalPool';
import { useAppTheme, toggleAppTheme } from '@/design/theme';
import { useTerminalThemeMirror } from '@/design/useTerminalThemeMirror';
import type { HarnessConfig } from '@/store/config';
import { useRtl } from '@/i18n/useDirection';
import { FORK_NAME } from '@shared/fork';
import { shownAgentAccountLabel } from '@/i18n/shownAccountLabel';
import { TeamsSidebarSection } from './TeamsSidebarSection';

/** Roster rail width. A fixed 232px is right on a 14" laptop but reads as a
 *  sliver on a 27" display, where names truncate for no reason — so it tracks
 *  the viewport between those two ends. */
const SIDEBAR_WIDTH = 'clamp(232px, 14vw, 340px)';
/** Remembers the roster collapse across fullscreen sessions and app restarts. */
const ROSTER_COLLAPSED_KEY = 'cth.fullscreen.rosterCollapsed';
// t-596 (Nicolás): fold just the nav SECTIONS (Work/Memory/Floor and their items),
// independently of the whole-sidebar roster collapse. Per-viewer, remembered.
const NAV_SECTIONS_COLLAPSED_KEY = 'cth.fullscreen.navSectionsCollapsed';

/** Roster type scale, derived from the shared terminal zoom so Cmd +/- resizes
 *  the whole roster along with the terminal — one knob for the whole view
 *  instead of a size that only looked right on the display it was tuned on.
 *  Each is clamped: names are a pixel display face that turns to mush when it
 *  strays too far from its native size, and the bullets have to stay subordinate
 *  to the name however far the terminal is zoomed. */
function rosterScale(zoom: number) {
  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));
  // The portrait is sized in SPRITE steps, not free pixels. The art is an 18×28
  // pixel stamp: widening the tile alone just pads it (which is what the old
  // `clamp(zoom * 1.2, 18, 40)` did past 18px — a bigger frame around the same
  // small figure), and a scale like 1.37× renders some pixel rows one device
  // pixel tall and others two. Half-steps double every other row cleanly, so
  // that is the grid the size moves on. Floor is 1.5× — 1× was too small to
  // tell two hires apart at a glance, which is the tile's whole job.
  const portraitScale = Math.min(2.5, Math.max(1.5, Math.round(zoom * 0.11 * 2) / 2));
  return {
    name: clamp(zoom * 0.48, 7, 14),
    group: clamp(zoom * 0.45, 7, 13),
    note: clamp(zoom * 0.68, 10, 20),
    portraitScale,
    portrait: Math.round(PORTRAIT_W * portraitScale)
  };
}

function basename(path: string): string {
  // Split on BOTH separators: `git:mainRepo` hands back whatever the platform
  // uses, and a Windows `C:\work\repo` contains no '/' at all — so a '/'-only
  // split returned the whole absolute path as the group's "name".
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** cwd → main-repo basename, resolved once per path and shared by every mount.
 *  An isolated agent's cwd is its own git worktree (`…/worktrees/<agent-id>`),
 *  so naming the group after that path buckets each such agent under its own id
 *  instead of the repository the user actually picked. `git:mainRepo` follows a
 *  linked worktree back to its main checkout. */
const repoRootByCwd = new Map<string, string | null>();
/** cwds with a lookup in flight, so a re-render can't start a second one. */
const repoLookupsInFlight = new Set<string>();

/** Which repository an agent belongs to — the ABSOLUTE root, so it is a real
 *  identity. Two unrelated checkouts can share a basename (`~/client-a/app` and
 *  `~/client-b/app`); keying groups on the name merged them into one section and
 *  let agents be dragged between two different repositories.
 *
 *  Falls back to the cwd itself until the async resolution lands, and for
 *  directories that aren't git repos at all. */
function repoKeyOf(agent: Agent): string {
  return repoRootByCwd.get(agent.cwd) || agent.cwd || 'unknown';
}

/** What that group is CALLED — the basename, or the project the user picked. */
function repoLabelOf(agent: Agent): string {
  const root = repoRootByCwd.get(agent.cwd);
  if (root) return basename(root);
  const project = agent.project?.trim();
  if (project) return project;
  return basename(agent.cwd) || 'unknown';
}

/** Resolve every distinct cwd's repository root, then re-render. Exactly one git
 *  call per distinct path, ever. */
function useResolvedRepoNames(agents: Agent[]): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const pending = [...new Set(agents.map(a => a.cwd).filter(Boolean))]
      // `has` (not a truthiness check) so a resolved-to-null path — a cwd that
      // is not a git repo — counts as answered. Caching only successes meant
      // every agent outside a repo re-asked on each pass, and this effect
      // depends on `agents`, which the pty parser replaces on every chunk of
      // terminal output: one such agent spawned `git rev-parse` continuously
      // for as long as it was talking. In-flight paths are skipped too, so a
      // re-render mid-lookup doesn't stack a second round of subprocesses.
      .filter(cwd => !repoRootByCwd.has(cwd) && !repoLookupsInFlight.has(cwd));
    if (pending.length === 0) return;
    pending.forEach(cwd => repoLookupsInFlight.add(cwd));
    void Promise.all(pending.map(async (cwd) => {
      try {
        repoRootByCwd.set(cwd, (await window.cth.gitMainRepo(cwd)) || null);
      } catch {
        // Record the failure as answered as well — retrying a path that throws
        // is what the unbounded-subprocess bug was made of.
        repoRootByCwd.set(cwd, null);
      } finally {
        repoLookupsInFlight.delete(cwd);
      }
    })).then(() => { if (!cancelled) setVersion(v => v + 1); });
    return () => { cancelled = true; };
  }, [agents]);
  return version;
}

/** The roster section an agent lives in — god agents share one ungrouped
 *  section, everyone else groups by repository. */
function groupKey(agent: Agent): string {
  return agent.isGod ? '__god__' : repoKeyOf(agent);
}

/** t-508 (Pro only): 0.5.2's section micro-label (sec-01 "AGENTS", sec-19
 *  "TEAM"): small neutral caps with air above instead of a rule. One style
 *  for every roster section header, so they read as one family. */
const PRO_MICRO_LABEL: CSSProperties = {
  fontFamily: 'var(--cth-font-ui)', fontSize: 11, fontWeight: 600,
  lineHeight: '16px', letterSpacing: '0.06em', textTransform: 'uppercase',
  color: 'var(--cth-ink-500)'
};

/** t-509 (Pro only, O2 from t507-pro-layout-reorg-jim.md): 0.5.2's own
 *  "short global nav + local per-screen detail" split (sec-11's grouped
 *  micro-labels — the PATTERN is cited; these 3 names/boundaries are
 *  Kevin's own proposal, confirmed by Stanley 2026-09-12, since 0.5.2's own
 *  global nav — Tasks/Inbox/Automations/Memory/Capabilities/Stapler — has
 *  no 1:1 equivalent to map onto). GLOBAL_NAV_TABS itself is UNTOUCHED —
 *  this is a separate grouping map, covering every one of its items exactly
 *  once (see test/t509-nav-groups.test.cjs's coverage assertion). skills
 *  sits in FLOOR, not WORK: in this fork a skill is configured PER WORKER
 *  (WorkersTab/SkillsTab manage the same roster), not in-progress work. */
const RAIL_GROUPS: { labelKey: string; keys: string[] }[] = [
  { labelKey: 'fullscreenTerminal.navGroupWork', keys: ['tasks', 'human', 'triggers', 'trigger-history'] },
  // t-708 (Nicolás's markup, red cross): MEMORY holds ONE rail item now. Under Pro,
  // memory and graph were always the SAME screen with a view switcher (t-520 stage 1,
  // FusedMemoryScreen), so two rail items opened one page twice. The surviving item is
  // named for both views (navMemoryGraph) and the graph view is reached by that screen's
  // own switcher. 'graph' is still a tab in GLOBAL_NAV_TABS — Office keeps its own graph
  // tab, untouched — it is just INTENTIONALLY in no rail group, like t-596's 'floor'.
  { labelKey: 'fullscreenTerminal.navGroupMemory', keys: ['memory'] },
  // t-596: 'floor' (the old "Agentes" rail item) removed — it duplicated the Agents page
  // that clicking the AGENTES section header already opens (openGodTab('floor') below).
  { labelKey: 'fullscreenTerminal.navGroupFloor', keys: ['activity', 'workers', 'skills'] }
];

/** Drag-reorder wiring handed down to each row. */
interface RowDrag {
  dragId: string | null;
  overId: string | null;
  start: (id: string) => void;
  over: (id: string) => void;
  leave: (id: string) => void;
  drop: (id: string) => void;
  end: () => void;
}

export interface FullscreenTerminalProps {
  /** Only needed to rebuild a spawn command for a restorable agent saved before
   *  the `command` field existed — same role as in AgentStrip. */
  config?: HarnessConfig | null;
}

export function FullscreenTerminal({ config }: FullscreenTerminalProps) {
  const { t } = useTranslation();
  // t-493 stage 2 (Professional only): AgentControlStrip visually fuses with
  // the Header row above it instead of reading as separate body chrome.
  const skin = useAppSkin();
  const agents = useStore(s => s.agents);
  const restorableAgents = useStore(s => s.restorableAgents);
  const fullscreenAgentId = useStore(s => s.fullscreenAgentId);
  const setFullscreen = useStore(s => s.setFullscreen);
  const select = useStore(s => s.select);
  const setAddAgentOpen = useStore(s => s.setAddAgentOpen);
  const addAgentOpen = useStore(s => s.addAgentOpen);
  // t-493 stage B (Pro nav rail): jump to one of the god's Command Center
  // tabs from here regardless of which agent is currently focused. Reads
  // `triggerHistoryVisible` the SAME way CommandCenterPanel does — the live
  // store selector, never a copy of the rule — so the rail's own trigger-
  // history item appears/disappears in lockstep with CC's own tab.
  const openGodTab = useStore(s => s.openGodTab);
  const showTriggerHistory = useStore(triggerHistoryVisible);
  // t-533 (B3, t512-backlog-jim.md item 6): the rail's own "ask me" badge —
  // the SAME shared ledger subscription CommandCenterPanel's header already
  // holds (t-516's refcounted interval: one more subscriber, not a new
  // poller) and the SAME waitsOnHuman predicate t-511 stage 3 exports.
  // t-533b (Angela's review): enabled=false under Office — the badge never
  // draws there (the whole rail is Pro-only), so an Office session with no
  // OTHER subscriber must not start the shared 5s poll just for this.
  const railTasks = useHiveTasks(skin === 'professional');
  const railWaitingCount = railTasks.filter(waitsOnHuman).length;
  const railRtl = useRtl(); // t-596: the nav-sections fold chevron mirrors in RTL
  // Owned HERE, not in Header, purely so the Esc handler below can see it:
  // Esc closing the dialog must not also throw you out of focus mode.
  // t-479: an id, not a boolean — the roster's quick edit opens ANY row's
  // agent, not only the focused one (the header's edit passes the focused id).
  const [editAgentId, setEditAgentId] = useState<string | null>(null);
  const setAgentNote = useStore(s => s.setAgentNote);
  const updateAgent = useStore(s => s.updateAgent);
  // The floor strip (and with it the restore button) is hidden behind the
  // overlay, so the roster carries restore too.
  const { restoring, autoRestoring, restoreTeam } = useRestoreTeam(config);
  const appThemeNow = useAppTheme();
  // t-773 phase 2: same mirror as the title-bar toggle — one decision, two callers.
  const terminalThemeMirror = useTerminalThemeMirror();

  const agent = agents.find(a => a.id === fullscreenAgentId);
  const parser = usePtyParser(agent?.id ?? '__none__');
  // t-493 stage B: the nav rail disables itself with NO god running rather
  // than firing a click that silently does nothing (a cold boot, or god
  // archived — openGodTab itself also no-ops here as a safety net, but the
  // control must never look clickable when it cannot do anything).
  const godAgent = agents.find(a => a.isGod);

  const repoVersion = useResolvedRepoNames(agents);
  const scale = rosterScale(useTerminalFontSize());

  // Drag-to-reorder, same as the floor strip (native HTML5 DnD, no dep). A plain
  // click still selects — a drag only starts on movement. Drops are confined to
  // the dragged agent's OWN group: the repo header comes from its cwd, so a
  // cross-group drop would reorder the array and then snap the row straight back
  // under its own header, which just reads as "reordering is broken".
  const reorderAgents = useStore(s => s.reorderAgents);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  // Roster collapse. Persisted because it is a working preference, not a mode:
  // someone who hides the rail to read wide terminal output wants it still hidden
  // the next time they go fullscreen, not to re-hide it every single time.
  const [rosterCollapsed, setRosterCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem(ROSTER_COLLAPSED_KEY) === '1'; } catch { return false; }
  });
  const toggleRoster = (): void => {
    setRosterCollapsed((v) => {
      const next = !v;
      try { localStorage.setItem(ROSTER_COLLAPSED_KEY, next ? '1' : '0'); } catch { /* private mode */ }
      return next;
    });
  };
  // t-596 (Nicolás): fold the nav SECTIONS (Work/Memory/Floor). Independent of the
  // roster collapse above, and remembered per-viewer. Reads correctly if storage throws.
  const [sectionsCollapsed, setSectionsCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem(NAV_SECTIONS_COLLAPSED_KEY) === '1'; } catch { return false; }
  });
  const toggleSections = (): void => {
    setSectionsCollapsed((v) => {
      const next = !v;
      try { localStorage.setItem(NAV_SECTIONS_COLLAPSED_KEY, next ? '1' : '0'); } catch { /* private mode */ }
      return next;
    });
  };
  const drag: RowDrag = {
    dragId,
    overId,
    start: (id) => setDragId(id),
    over: (id) => setOverId((prev) => (prev === id ? prev : id)),
    leave: (id) => setOverId((prev) => (prev === id ? null : prev)),
    drop: (id) => {
      if (dragId && dragId !== id) {
        const from = agents.find(a => a.id === dragId);
        const to = agents.find(a => a.id === id);
        if (from && to && groupKey(from) === groupKey(to)) reorderAgents(dragId, id);
      }
      setDragId(null);
      setOverId(null);
    },
    end: () => { setDragId(null); setOverId(null); }
  };

  // Roster: god agents first and ungrouped, everyone else bucketed by repo.
  // Insertion order is preserved inside each bucket (it's the user's own
  // drag-reorder from the floor strip) and buckets appear in first-seen order,
  // so the list doesn't reshuffle as statuses change.
  const { gods, groups } = useMemo(() => {
    const godList: Agent[] = [];
    // Keyed by absolute repo root (identity); the label is carried alongside so
    // two same-named repos stay two groups but still read by name.
    const byRepo = new Map<string, { label: string; members: Agent[] }>();
    for (const a of agents) {
      if (a.isGod) { godList.push(a); continue; }
      const key = repoKeyOf(a);
      const bucket = byRepo.get(key);
      if (bucket) bucket.members.push(a);
      else byRepo.set(key, { label: repoLabelOf(a), members: [a] });
    }
    return { gods: godList, groups: [...byRepo.entries()] };
    // repoVersion: rebucket once the async main-repo lookups land.
  }, [agents, repoVersion]);

  // Focus mode: adding (or removing) an agent changes the layout around the
  // focused terminal, but nothing re-fits it, so the grid stays wrong until the
  // user switches agent and back (a remount, hence a fresh fit). Re-fit on
  // every roster change. reflowTerminal only pokes the pty when cols/rows
  // actually moved and never scrolls, so a no-op roster change costs nothing.
  // Two passes: one after layout settles, one after the roster row has painted.
  const rosterKey = agents.map(a => a.id).join('\n');
  const focusedPtyId = agent?.ptyId;
  useEffect(() => {
    if (!focusedPtyId) return;
    const raf = requestAnimationFrame(() => requestAnimationFrame(() => reflowTerminal(focusedPtyId)));
    const late = setTimeout(() => reflowTerminal(focusedPtyId), 240);
    return () => { cancelAnimationFrame(raf); clearTimeout(late); };
  }, [rosterKey, focusedPtyId]);

  // Esc exits fullscreen
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // A modal above fullscreen owns the interaction until it closes. Without
        // this guard, Esc from the Add Agent form unexpectedly exits fullscreen.
        if (addAgentOpen || editAgentId) return;
        e.preventDefault();
        // t-559 S5 (Pro): an agent opened from the Agents page's Prompt goes back to that page.
        const st = useStore.getState();
        if (skin === 'professional' && st.agentsPageReturn && st.agentsPageReturn === st.fullscreenAgentId) {
          st.returnToAgentsPage();
          return;
        }
        setFullscreen(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [addAgentOpen, editAgentId, setFullscreen, skin]);

  // Focus mode is pointing at something we cannot render. Re-home to another live
  // agent rather than dropping the user out; leave only when nothing is left.
  // In an effect, not in render: setState during render is a React anti-pattern,
  // and hard-nulling here defeated the store's re-homing the same way onKill did.
  // `refocusFullscreen`, NOT `setFullscreen`: this is the app following the user,
  // not the user telling the app what they want. Going through the explicit
  // toggle here wrote `prefersFocusMode = false` every time an agent went away,
  // which is the same "fix the store, then overwrite it from a call site" trap
  // that broke closing an agent in focus mode.
  useEffect(() => {
    if (agent && agent.ptyId) return;
    const s = useStore.getState();
    const next = s.agents.find((a) => a.id !== agent?.id && a.ptyId);
    s.refocusFullscreen(next?.id ?? null);
  }, [agent]);

  if (!agent || !agent.ptyId) return null;

  // No kill button here on purpose. Killing an agent is a destructive action
  // that belongs with the rest of its lifecycle controls in the docked panel;
  // sitting inches from the tab you click to switch agents, it was only ever a
  // mis-click waiting to happen. Exiting fullscreen is likewise already covered
  // twice over (Esc, and the terminal toolbar's own fullscreen toggle).
  return (
    <div style={{
      position: 'fixed', inset: 0,
      background: 'var(--cth-cream-100)',
      zIndex: 250,
      display: 'flex',
      flexDirection: 'column',
      paddingTop: 36  // leave room for macOS traffic lights / drag region
    }}>
      {/* Title bar drag region (so the user can still move the window) */}
      <div
        className="cth-titlebar-drag"
        style={{
          position: 'absolute', top: 0, left: 0, right: 0, height: 36,
          // t-515b (Jim's ruling on t-515): Pro sits on the measured floor, --cth-paper (Pro-dark #131016 via cream-50,
          // Pro-light #F3F1EB, t-504 §A.1/§A.6). Office keeps its gradient byte-identical; cream-200 does not move.
          background: skin === 'professional' ? 'var(--cth-paper)' : 'linear-gradient(180deg, var(--cth-cream-100) 0%, var(--cth-cream-200) 100%)',
          borderBottom: '1px solid var(--cth-ink-300)',
          display: 'flex', alignItems: 'center',
          // t-528 (Nicolás's markup): Pro's own strip carries no OS traffic
          // lights on this build, so the 96px reserved for them was a dead
          // ~120px indent — flush left instead. Office's title bar (App.tsx)
          // is untouched; this is a SEPARATE occurrence of the same number.
          paddingLeft: skin === 'professional' ? 12 : 96, paddingRight: 12, gap: 12,
          userSelect: 'none'
        }}
      >
        <span style={{
          fontFamily: 'var(--cth-font-display)', fontSize: 12, lineHeight: '20px',
          color: 'var(--cth-ink-900)'
        }}>{FORK_NAME.toUpperCase()} · {t('fullscreenTerminal.proModeTag')}</span>
        {/* t-518 (0.5.2 sec-01's version pill): this strip covers the app title bar, and with it the version.
            The SAME UpdateBadge, not a copy — the running version (__APP_VERSION__) and the update control come
            with it. No 'connected' dot: we have no such global state to show.
            Pro only: Office's own render of this component stays byte-identical (t-508's SSR hash pins it). */}
        {skin === 'professional' && (
          <span className="cth-titlebar-nodrag" style={{ display: 'inline-flex' }}><UpdateBadge /></span>
        )}
        {/* Same top-right controls as the main title bar — fullscreen covers
            it, so theme / exit-fullscreen / IDE must live here too. */}
        <div className="cth-titlebar-nodrag" style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 12 }}>
          {/* t-528 (Nicolás's markup, point D): this control moves into each
              agent's OWN header for Pro (CC's, after auto/IDE; the non-god
              Header's own right cluster) — see below. Office has neither of
              those headers built for this, so it keeps this exact copy,
              unconditionally, with no empty box left behind for Pro. */}
          {skin !== 'professional' && (
          <button
            onClick={toggleRoster}
            title={rosterCollapsed ? t('fullscreenTerminal.showAgentList') : t('fullscreenTerminal.hideAgentList')}
            aria-label={rosterCollapsed ? t('fullscreenTerminal.showAgentList') : t('fullscreenTerminal.hideAgentList')}
            aria-pressed={rosterCollapsed}
            className="cth-hoverable"
            style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              width: 28, height: 28, padding: 0,
              // Pressed-in when collapsed, so the rail's absence reads as a state
              // this button is holding rather than something that broke.
              background: rosterCollapsed ? 'var(--cth-lemon)' : 'var(--cth-paper-100)',
              boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
              border: 'none', borderRadius: 'var(--cth-radius-header-btn, 2px)', cursor: 'pointer',
              color: rosterCollapsed ? 'var(--cth-ink-900)' : 'var(--cth-ink-900)'
            }}
          >
            <Icon name="sidebar" size={1} style={{ width: 16, height: 16 }} />
          </button>
          )}
          <button
            onClick={() => {
              const next = toggleAppTheme();
              // t-773 phase 2: reports, and re-reads the config on a refusal. Shares the
              // hook with App.tsx's toggle so the two entry points cannot drift.
              terminalThemeMirror.mirror(next);
              // Focus mode has its OWN theme button, so notifying only from the
              // title-bar toggle meant a flip made from in here never reached a
              // running TUI. Both entry points must tell them.
              notifyThemeChangeAll(next === 'dark' ? 'dark' : 'light');
            }}
            title={terminalThemeMirror.notice
              ?? (appThemeNow === 'dark' ? t('fullscreenTerminal.lightTheme') : t('fullscreenTerminal.darkTheme'))}
            aria-label={t('fullscreenTerminal.toggleTheme')}
            data-cth-mirror={terminalThemeMirror.notice ? 'refused' : undefined}
            className="cth-hoverable"
            style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              width: 28, height: 28, padding: 0,
              background: 'var(--cth-paper-100)',
              boxShadow: terminalThemeMirror.notice
                ? 'inset 0 0 0 2px var(--cth-status-warning, #b26a00)'
                : 'inset 0 0 0 1px var(--cth-ink-300)',
              border: 'none', borderRadius: 'var(--cth-radius-header-btn, 2px)', cursor: 'pointer',
              color: 'var(--cth-ink-900)', fontSize: 13, lineHeight: 1
            }}
          >
            <Icon name={appThemeNow === 'dark' ? 'theme-light' : 'theme-dark'} />
          </button>
          {terminalThemeMirror.notice && (
            /* The ring says SOMETHING is wrong and the tip says what; neither reaches a
               screen reader. This does, and it renders nothing at all while the mirror is
               fine, so no existing markup changes. */
            <span role="status" style={{
              position: 'absolute', width: 1, height: 1, overflow: 'hidden',
              clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap'
            }}>{terminalThemeMirror.notice}</span>
          )}
          {/* Settings — the main title bar has it, so fullscreen must too:
              anything reachable in one mode and not the other is a trap. Uses
              App's existing `cth:open-settings` event rather than a new store
              action, because this overlay is not a child of App. */}
          <button
            className="cth-settings-btn"
            onClick={() => window.dispatchEvent(new CustomEvent('cth:open-settings'))}
            title={t('appShell.header.settings')}
            aria-label={t('appShell.header.settings')}
            style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              width: 28, height: 28, padding: 0,
              background: 'var(--cth-paper-100)',
              boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
              border: 'none', borderRadius: 'var(--cth-radius-header-btn, 2px)', cursor: 'pointer',
              color: 'var(--cth-ink-900)'
            }}
          >
            <Icon name="settings" />
          </button>
          <button
            onClick={() => setFullscreen(null)}
            title={t('fullscreenTerminal.exitFullscreen')}
            aria-label={t('fullscreenTerminal.exitFullscreen')}
            className="cth-hoverable"
            style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              width: 28, height: 28, padding: 0,
              background: 'var(--cth-paper-100)',
              boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
              border: 'none', borderRadius: 'var(--cth-radius-header-btn, 2px)', cursor: 'pointer',
              color: 'var(--cth-ink-900)'
            }}
          >
            <Icon name="minimize" size={1} style={{ width: 16, height: 16 }} />
          </button>
          {/* v0.3.4: IDE moved to agent level — it lives in each agent's
              header (see Header below), not in this global bar. */}
        </div>
      </div>

      {/* Body — roster on the left, the focused agent's terminal on the right.
          A vertical list scales past the handful of agents a horizontal tab bar
          could show, and grouping by repository is how the user actually thinks
          about the fleet. */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        {/* Unmounted rather than width:0 when collapsed — the roster renders a row
            per agent with live status, and keeping a hidden copy mounted would go
            on doing that work for a rail nobody can see. Remounting is cheap; the
            terminals live in the pool and are untouched by this. */}
        {!rosterCollapsed && (
        <aside style={{
          width: SIDEBAR_WIDTH, flexShrink: 0,
          display: 'flex', flexDirection: 'column',
          background: 'var(--cth-cream-200)',
          borderRight: '1px solid var(--cth-ink-300)'
        }}>
          {/* Pro only (t-493 stage A, brand text dropped in t-528 per
              Nicolás's markup — it duplicated the title strip's own name,
              which t-528 moved flush left). The chevron stays: it's still
              the roster's own in-place collapse control, additive to the
              title bar's toggle (untouched for chill; see t-528's other
              change for Pro's own copy of that toggle). */}
          {skin === 'professional' && (
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'flex-end',
              padding: '8px 10px', borderBottom: '1px solid var(--cth-ink-300)'
            }}>
              {/* t-596 (Nicolás's markup): the nav-sections fold toggle sits in the header,
                  just left of the roster '‹'. While folded it carries the Inbox waiting-asks
                  count, which is otherwise hidden away with the sections. The chevron points
                  down when open and toward the collapsed content when shut (mirrored in RTL). */}
              {sectionsCollapsed && railWaitingCount > 0 && (
                <span
                  aria-label={railWaitingCount === 1
                    ? t('fullscreenTerminal.askMeWaitingAria', { count: railWaitingCount })
                    : t('fullscreenTerminal.askMeWaitingAriaPlural', { count: railWaitingCount })}
                  style={{
                    minWidth: 16, height: 16, padding: '0 4px', marginInlineEnd: 4,
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                    borderRadius: 'var(--cth-radius-pill, 999px)',
                    background: 'var(--cth-coral)', color: 'var(--cth-on-accent)',
                    fontFamily: 'var(--cth-font-ui)', fontSize: 10, fontWeight: 700, lineHeight: 1
                  }}
                >{railWaitingCount}</span>
              )}
              <button
                onClick={toggleSections}
                aria-expanded={!sectionsCollapsed}
                aria-controls="cth-nav-sections"
                title={sectionsCollapsed ? t('fullscreenTerminal.expandSections') : t('fullscreenTerminal.collapseSections')}
                aria-label={sectionsCollapsed ? t('fullscreenTerminal.expandSections') : t('fullscreenTerminal.collapseSections')}
                className="cth-hoverable"
                style={{
                  flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  width: 22, height: 22, padding: 0, marginInlineEnd: 4, background: 'transparent',
                  border: 'none', borderRadius: 'var(--cth-radius-header-btn, 2px)', cursor: 'pointer',
                  color: 'var(--cth-ink-700)', fontSize: 12, lineHeight: 1
                }}
              >{sectionsCollapsed ? (railRtl ? '◂' : '▸') : '▾'}</button>
              <button
                onClick={toggleRoster}
                title={t('fullscreenTerminal.hideAgentList')}
                aria-label={t('fullscreenTerminal.hideAgentList')}
                className="cth-hoverable"
                style={{
                  flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  width: 22, height: 22, padding: 0,
                  background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
                  border: 'none', borderRadius: 'var(--cth-radius-header-btn, 2px)', cursor: 'pointer',
                  color: 'var(--cth-ink-900)', fontSize: 12, lineHeight: 1
                }}
              >‹</button>
            </div>
          )}
          {/* Pro nav rail (t-493 stage B): reach any of the god's Command
              Center tabs regardless of which agent is currently focused.
              REDIRECT design, not a combined view — each click is exactly
              TaskDetailOverlay's/OfficeFloor's own "jump to Michael on tab X"
              sequence (select → setFullscreen → requestCommandCenterTab,
              request LAST because select() clears it), now shared as the
              store's openGodTab so nobody has to get that order right by
              hand. CommandCenterPanel and the god-selected branch below are
              UNCHANGED — when god is already focused, this simply asks his
              already-mounted panel to switch its own tab; when he isn't, it
              also brings him into focus. No 'active' item is highlighted:
              CC keeps its OWN tab in local state, so this rail has no way to
              know which one is currently open without pretending. */}
          {skin === 'professional' && (
            <div style={{ display: 'flex', flexDirection: 'column', padding: '4px 6px', borderBottom: '1px solid var(--cth-ink-300)' }}>
              {/* t-528 (Nicolás's markup): 'terminal' as the rail's own first
                  item, above every group — it was excluded from
                  GLOBAL_NAV_TABS on purpose (CommandCenterPanel.tsx: "that
                  one stays each agent's own default view, never a 'tool' to
                  jump to"), so this button is NOT a GLOBAL_NAV_TABS entry and
                  does not go through openGodTab's always-redirect-to-god
                  semantics. It shows whichever agent is ALREADY focused
                  here — for god, that means CC's own tab='terminal'
                  (openGodTab('terminal') on an already-focused god just asks
                  his mounted panel to switch tab, same as every other rail
                  click); for anyone else, that agent's terminal is what
                  Header()+PtyTerminalView already renders, so the click is a
                  no-op rather than a redirect away from them. */}
              {/* t-596: the rail's own 'terminal' item, renamed 'Command center' via a
                  RAIL-ONLY key (fullscreenTerminal.commandCenter) — the shared
                  commandCenter.tabs.terminal keeps naming Office's tab strip and the Pro
                  agent-card label, untouched. */}
              <button
                onClick={() => { if (agent.isGod) openGodTab('terminal'); }}
                className="cth-hoverable"
                style={{
                  display: 'flex', alignItems: 'center', gap: 6,
                  width: '100%', padding: '5px 6px', border: 'none', background: 'transparent',
                  fontFamily: 'var(--cth-font-ui)', fontSize: 12, textAlign: 'left',
                  color: 'var(--cth-ink-900)', cursor: 'pointer'
                }}
              >
                <Icon name="terminal" /> {t('fullscreenTerminal.commandCenter')}
              </button>
              {/* t-596: the nav SECTIONS (Work/Memory/Floor). The fold toggle lives in the
                  sidebar header (next to the roster '‹'); it controls this region by id. */}
              <div id="cth-nav-sections">
              {!sectionsCollapsed && RAIL_GROUPS.map(({ labelKey, keys }) => {
                const items = GLOBAL_NAV_TABS
                  .filter((tb) => keys.includes(tb.key))
                  .filter((tb) => tb.key !== 'trigger-history' || showTriggerHistory);
                // A group that empties out (only trigger-history's own
                // visibility can do that today, and WORK also always has
                // `tasks`, so it never actually happens) must never leave an
                // orphan label with nothing under it.
                if (items.length === 0) return null;
                return (
                  <div key={labelKey} style={{ marginTop: 4 }}>
                    {/* Reuses Oscar's t-508 micro-label style verbatim (same
                        family as the roster's own AGENTS/repo-group labels) —
                        not a button: no onClick, no hover class, no tab role. */}
                    <div style={{ padding: '4px 6px 2px', ...PRO_MICRO_LABEL }}>{t(labelKey)}</div>
                    {items.map((tb) => (
                      <button
                        key={tb.key}
                        onClick={() => openGodTab(tb.key)}
                        disabled={!godAgent}
                        title={godAgent ? undefined : t('fullscreenTerminal.noGodForNav')}
                        className="cth-hoverable"
                        style={{
                          display: 'flex', alignItems: 'center', gap: 6,
                          width: '100%', padding: '5px 6px', border: 'none', background: 'transparent',
                          fontFamily: 'var(--cth-font-ui)', fontSize: 12, textAlign: 'left',
                          color: 'var(--cth-ink-900)',
                          cursor: godAgent ? 'pointer' : 'not-allowed',
                          opacity: godAgent ? 1 : 0.4
                        }}
                      >
                        {/* t-559 S1: under Pro the monitor tab is the Agents page, so the rail says so. t-576 (Nicolás): the
                            triggers item says what its screen's own header says (t-551), "Automations" (triggersTab.automations);
                            the shared commandCenter.tabs.triggers keeps naming Office's tab. Same tab id, same click.
                            t-588: 'human' gets the same treatment — the rail says "Inbox" (inboxScreen.title) while
                            commandCenter.tabs.human keeps naming Office's plain 'ask me' tab. Same tab id, same click. */}
                        {/* t-709 (Nicolás's markup, green): the FLOOR rail item reads "Equipo" — he
                            struck out "trabajadores" and wrote the new name beside it. RAIL-ONLY, the same
                            way the three overrides below are: commandCenter.tabs.workers keeps naming
                            Office's own tab, and the page this opens is unchanged by THIS commit.
                            Measured and declared, not silently resolved: the app already names this
                            feature `teams.navTitle` = "Teams" / "Equipos" (plural). His markup says the
                            singular "Equipo", and his markup is the specification, so that is what ships
                            here — one word for him to flip if he meant the app's existing plural. */}
                        {/* t-708 (Nicolás): the memory rail item is named for BOTH views it opens
                            ("memory & graph"). A RAIL-ONLY override, same as the two above: the shared
                            commandCenter.tabs.memory keeps naming Office's own memory tab. Same tab id,
                            same click — the graph view lives one level in, on that screen's switcher. */}
                        {/* t-596 (Nicolás): the Inbox rail item takes the old Agentes tray/box
                            icon ('floor'), off its default 'ask'/? — a RAIL-ONLY override, so the
                            shared TABS icon and the Office skin's own tab row are untouched. */}
                        <Icon name={tb.key === 'human' ? 'floor' : tb.icon} /> {t(tb.key === 'triggers' ? 'triggersTab.automations' : tb.key === 'human' ? 'inboxScreen.title' : tb.key === 'memory' ? 'fullscreenTerminal.navMemoryGraph' : tb.key === 'workers' ? 'fullscreenTerminal.navTeam' : tb.labelKey)}
                        {/* t-533: the ask-me rail item's own count badge — sec-04's "Ask me · N" pattern.
                            t-588: the item itself is now named Inbox (see the rename above); the badge counts
                            the same waiting asks, now shown one level in as Inbox's first (ASK ME) tab. */}
                        {tb.key === 'human' && railWaitingCount > 0 && (
                          <span
                            aria-label={railWaitingCount === 1
                              ? t('fullscreenTerminal.askMeWaitingAria', { count: railWaitingCount })
                              : t('fullscreenTerminal.askMeWaitingAriaPlural', { count: railWaitingCount })}
                            style={{
                              marginLeft: 'auto', minWidth: 16, height: 16, padding: '0 4px',
                              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                              borderRadius: 'var(--cth-radius-pill, 999px)',
                              background: 'var(--cth-coral)', color: 'var(--cth-on-accent)',
                              fontFamily: 'var(--cth-font-ui)', fontSize: 10, fontWeight: 700, lineHeight: 1
                            }}
                          >
                            {railWaitingCount}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                );
              })}
              </div>
            </div>
          )}
          {skin === 'professional' ? (
            // t-508 (Pro): the big "+ add agent" no longer splits the column. It
            // becomes the roster section's own small "+" (0.5.2 sec-01, beside the
            // AGENTS micro-label): same handler, same Add flow, and the full text
            // lives on as its aria-label and tooltip. Office keeps its button.
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '10px 8px 4px 10px' }}>
              {/* t-559 S1 (Nicolás's markup, red, and his clarification): the word AGENTS
                  itself is the way in. Clicking it opens the Pro Agents page (god's monitor
                  tab) through the rail's own openGodTab and no-god guard. A native button, so
                  Enter/Space and focus come with it; the "+" beside it is a separate button
                  and still only adds an agent. */}
              <button
                type="button"
                data-agents-page-entry
                onClick={() => openGodTab('floor')}
                disabled={!godAgent}
                title={godAgent ? t('commandCenter.agentsPage.open') : t('fullscreenTerminal.noGodForNav')}
                aria-label={t('commandCenter.agentsPage.open')}
                className="cth-hoverable"
                style={{
                  flex: 1, minWidth: 0, display: 'flex', padding: 0, border: 'none', background: 'transparent',
                  textAlign: 'start', cursor: godAgent ? 'pointer' : 'not-allowed'
                }}
              >
                <span style={{ ...PRO_MICRO_LABEL, flex: 1, minWidth: 0 }}>{t('commandCenter.agents')}</span>
              </button>
              <button
                onClick={() => setAddAgentOpen(true)}
                title={t('fullscreenTerminal.addAgent')}
                aria-label={t('agentStrip.addAgent')}
                className="cth-hoverable"
                style={{
                  flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  width: 22, height: 22, padding: 0,
                  background: 'transparent', boxShadow: 'inset 0 0 0 1px var(--cth-border-hairline)',
                  border: 'none', borderRadius: 'var(--cth-radius-control)', cursor: 'pointer',
                  color: 'var(--cth-ink-700)'
                }}
              >
                <Icon name="plus" />
              </button>
            </div>
          ) : (
          <div style={{ padding: 8, borderBottom: '1px solid var(--cth-ink-300)' }}>
            <button
              onClick={() => setAddAgentOpen(true)}
              title={t('fullscreenTerminal.addAgent')}
              className="cth-hoverable"
              style={{
                width: '100%', height: 32,
                background: 'var(--cth-cream-100)',
                border: 'none',
                boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
                fontFamily: 'var(--cth-font-ui)',
                fontSize: 'clamp(14px, 0.7vw, 15px)',
                color: 'var(--cth-ink-900)',
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4,
                cursor: 'pointer'
              }}
            >
              <Icon name="plus" /> {t('agentStrip.addAgent')}
            </button>
          </div>
          )}

          <div className="cth-scroll-hidden" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '6px 0' }}>
            {/* The god agent runs the floor rather than a checkout, so it gets no
                repository header — it sits alone at the top of the roster. */}
            {gods.map(a => (
              <SidebarRow
                key={a.id}
                agent={a}
                active={a.id === agent.id}
                onClick={() => { select(a.id); setFullscreen(a.id); }}
                onNoteChange={(note) => setAgentNote(a.id, note)}
                onEdit={a.isGod ? undefined : () => setEditAgentId(a.id)}
                drag={drag}
                scale={scale}
                accountLabel={shownAgentAccountLabel(a, config, t)}
              />
            ))}
            {groups.map(([repoKey, { label, members }]) => (
              // Repos are the roster's real structure, so they get real
              // separation — a hairline plus air above, not just a label.
              // t-508 (Pro): 0.5.2's micro-label section (sec-19) — air above, no
              // rule. Grouping is untouched; Office keeps its hairline.
              <div key={repoKey} style={skin === 'professional' ? { marginTop: 12 } : { marginTop: 16, paddingTop: 10, borderTop: '1px solid var(--cth-ink-300)' }}>
                <div
                  title={repoKey}
                  style={skin === 'professional' ? {
                    display: 'flex', alignItems: 'center', gap: 6,
                    padding: '0 10px 4px',
                    ...PRO_MICRO_LABEL
                  } : {
                    display: 'flex', alignItems: 'center', gap: 6,
                    padding: '0 10px 6px',
                    fontFamily: 'var(--cth-font-display)',
                    fontSize: scale.group, lineHeight: 1.5,
                    color: 'var(--cth-ink-500)'
                  }}
                >
                  {/* Native 16px, never a fraction of it: this is pixel art on
                      a 16-unit grid, so squeezing it to match a 7px label
                      merged the outline into mush. Dimmed instead of shrunk. */}
                  <span style={{ flexShrink: 0, display: 'inline-flex', opacity: 0.7 }}>
                    <Icon name="folder" size={scale.group >= 13 ? 2 : 1} />
                  </span>
                  <span style={{
                    minWidth: 0,
                    whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
                  }}>{label.toUpperCase()}</span>
                </div>
                {members.map(a => (
                  <SidebarRow
                    key={a.id}
                    agent={a}
                    active={a.id === agent.id}
                    onClick={() => { select(a.id); setFullscreen(a.id); }}
                    onNoteChange={(note) => setAgentNote(a.id, note)}
                    onEdit={a.isGod ? undefined : () => setEditAgentId(a.id)}
                    drag={drag}
                    scale={scale}
                    accountLabel={shownAgentAccountLabel(a, config, t)}
                  />
                ))}
              </div>
            ))}
            {/* The fullscreen overlay covers App's roster mounts, so its own rail
                must expose the same store-backed Teams section. Keep it inside
                this existing scroll region: long rosters and long candidate
                lists share one scrollbar instead of creating nested state/UI. */}
            {skin === 'professional' && (
              <div style={{ padding: '0 10px 6px' }}><TeamsSidebarSection /></div>
            )}
          </div>

          {/* Last session's team, same as the floor strip — pinned to the bottom
              so it can't be scrolled out of reach behind a long roster. */}
          {(restorableAgents.length > 0 || autoRestoring) && (
            <div style={{
              flexShrink: 0, padding: 8, display: 'flex', flexDirection: 'column', gap: 6,
              borderTop: '1px solid var(--cth-ink-300)'
            }}>
              {autoRestoring && (
                // Same banner as the floor strip: terminals that open by
                // themselves need to say why.
                <div style={{
                  display: 'flex', alignItems: 'center', gap: 6,
                  padding: '4px 8px',
                  fontFamily: 'var(--cth-font-ui)', fontSize: 11,
                  color: 'var(--cth-ink-900)',
                  background: 'var(--cth-status-working)',
                  boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
                }}>
                  <Icon name="play" /> {t('agentStrip.restoringTeam')}
                </div>
              )}
              {!autoRestoring && restorableAgents.length > 0 && (
                <PixelButton
                  variant="primary"
                  size="sm"
                  onClick={restoreTeam}
                  disabled={restoring}
                  style={{ width: '100%' }}
                  title={t('fullscreenTerminal.respawnTitle', { names: restorableAgents.map((a: Agent) => a.name).join(', ') })}
                >
                  <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                    <Icon name="play" /> {restoring ? t('agentStrip.restoringTeam') : t('agentStrip.restoreTeam', { count: restorableAgents.length })}
                  </span>
                </PixelButton>
              )}
              {!autoRestoring && restorableAgents.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {restorableAgents.map((a: Agent) => (
                    <span
                      key={a.id}
                      title={t('agentStrip.restorable', { name: a.name })}
                      style={{
                        display: 'inline-flex', alignItems: 'center', gap: 2,
                        height: 20, padding: '0 2px 0 6px',
                        fontFamily: 'var(--cth-font-ui)', fontSize: 11,
                        color: 'var(--cth-ink-700)', background: 'var(--cth-paper-100)',
                        boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)'
                      }}
                    >
                      {a.name}
                      <button
                        onClick={() => useStore.getState().removeRestorableAgent(a.id)}
                        title={t('agentStrip.dismiss', { name: a.name })}
                        aria-label={t('agentStrip.dismissAria', { name: a.name })}
                        className="cth-hoverable"
                        style={{
                          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                          width: 14, height: 14, padding: 0, lineHeight: 1,
                          fontFamily: 'var(--cth-font-ui)', fontSize: 11,
                          color: 'var(--cth-ink-500)', background: 'transparent',
                          border: 'none', cursor: 'pointer'
                        }}
                      >✕</button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </aside>
        )}
        {/* t-541 (Nicolás's markup #2, R1): ⧉ left the Pro headers because the
            rail's own chevron does the same thing. With the rail collapsed that
            chevron is gone with it, so the rail keeps a thin edge holding the SAME
            control, pointing the other way: a real <button>, reachable by
            keyboard, so a collapsed roster always has a way back. Office keeps
            its title-bar ⧉ and gets no edge. */}
        {rosterCollapsed && skin === 'professional' && (
          <aside style={{
            flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'center',
            padding: '8px 4px', background: 'var(--cth-cream-200)',
            borderRight: '1px solid var(--cth-ink-300)'
          }}>
            <button
              onClick={toggleRoster}
              title={t('fullscreenTerminal.showAgentList')}
              aria-label={t('fullscreenTerminal.showAgentList')}
              aria-expanded={false}
              className="cth-hoverable"
              style={{
                flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                width: 22, height: 22, padding: 0,
                background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
                border: 'none', borderRadius: 'var(--cth-radius-header-btn, 2px)', cursor: 'pointer',
                color: 'var(--cth-ink-900)', fontSize: 12, lineHeight: 1
              }}
            >›</button>
          </aside>
        )}

        <div style={{
          flex: 1, minWidth: 0, minHeight: 0,
          display: 'flex', flexDirection: 'column',
          // t-641 #4 (Nicolás): "use the width" — 12px of side gutter on top of every inner
          // element's own padding was dead space on both edges; the god page dropped it to 4.
          // GOD ONLY: this container also wraps the worker branch below, and t-641 is the god
          // page alone, so a worker's fullscreen keeps its 12. The vertical rhythm (12) and
          // gap (10) are kept either way.
          // t-876 (T1+G1+W3, Jim's t875 investigation — PRO ONLY: his whole report is the Pro
          // Command Center / fullscreen shell, and t-508 pins Office's fullscreen byte-for-byte
          // untouched by any Pro-only card): under Pro, the worker branch gets the same side
          // gutter the god page already had (was still 12), AND both branches drop their TOP
          // padding from 12 to 4 — it was most of the ~18-20px gap between the MODE PRO bar and
          // the header/avatar, measured with nothing hidden underneath it. Bottom stays 12 so
          // the composer keeps its own rhythm. Only `gap` still differs: the god branch has a
          // single child so its value is inert (kept for symmetry), the worker's multi-child
          // column actually uses it (10 → 6, same card, same "trim the dead air" reasoning).
          padding: skin === 'professional' ? '4px 4px 12px' : (agent.isGod ? '12px 4px' : 12),
          gap: skin === 'professional' ? (agent.isGod ? 10 : 6) : 10
        }}>
          {agent.isGod ? (
            // Michael runs the floor from the command center — its tabs (tasks,
            // ask me, triggers, memory, graph…) are the whole point of selecting
            // him, and fullscreen used to drop them for a bare terminal.
            // Column so the panel's `height: 100%` resolves against a definite
            // height and `align-items: stretch` gives it the full width.
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              <CommandCenterPanel agent={agent} fullscreen />
            </div>
          ) : (
            <>
              {/* The dialog itself renders once, at the root (t-479). */}
              <Header agent={agent} onEdit={() => setEditAgentId(agent.id)} onToggleFullscreen={() => setFullscreen(null)} />

              {/* #7C — pause / halt / steer. These only existed in the docked
                  sidebar, so going fullscreen took the operator controls away.
                  Pro (t-493 stage 2): same background + ring as Header right
                  above it, so the two read as one header block with two rows —
                  Office's own strip (paper-100, its own border) is untouched. */}
              {/* t-541: under Pro its buttons moved INTO the Header row above and the
                  note/steer row is gone (Nicolás's markup #2, R2). Office keeps the
                  whole strip here, exactly as before. */}
              {skin !== 'professional' && (
                <AgentControlStrip key={agent.id} agentId={agent.id} />
              )}

              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
                  <PtyTerminalView
                    key={terminalInstanceKey(agent.ptyId, agent.terminalGeneration)}
                    ptyId={agent.ptyId}
                    onStreamData={parser}
                    onUserPrompt={(t) => {
                      updateAgent(agent.id, { lastPrompt: t });
                      if (t.trim().toLowerCase() === '/clear') {
                        updateAgent(agent.id, { contextTokens: 0, contextLimit: undefined, progress: 0 });
                      }
                      void window.cth.historyAdd({ agentId: agent.id, cwd: agent.cwd, text: t });
                    }}
                    onToggleFullscreen={() => setFullscreen(null)}
                    fullscreen
                    toolbarAtFoot={skin === 'professional'}
                    // t-876/W1: same move t-697 already made for the god page — the zoom
                    // (+ exit-fullscreen) now lives in this Header's own right-hand group
                    // instead of the foot toolbar, so the toolbar has nothing left to show.
                    hideToolbar={skin === 'professional'}
                    // t-876/G2: this call is worker-only (CommandCenterPanel's own fullscreen
                    // mount is a separate call site, untouched), so this can shrink without
                    // touching the god page or the docked/embedded alignment invariant t-641
                    // and t-697 already pinned.
                    compactPadding
                  />
                </div>
                <MessageQueueComposer agent={agent} trailing={skin === 'professional' ? <RealtimeMichaelToggle /> : undefined} />
              </div>
            </>
          )}
        </div>
      </div>
      {/* t-479: focus mode's one EditAgentModal, at the root so it opens from
          the header's edit AND from any roster row's quick edit — whichever
          agent (Michael or a worker) the view is showing. Looked up live. */}
      {(() => {
        const editing = editAgentId ? agents.find((x) => x.id === editAgentId) : undefined;
        return editing ? <EditAgentModal agent={editing} onClose={() => setEditAgentId(null)} /> : null;
      })()}
    </div>
  );
}

/** Model ids are long and mostly boilerplate ("claude-opus-4-8[1m]",
 *  "anthropic/claude-sonnet-4-5"). The roster has ~120px, so show the part that
 *  distinguishes one agent from another and keep the full id in the tooltip. */
function shortModel(model?: string): string | null {
  if (!model || !model.trim()) return null;
  const tail = model.split('/').pop() ?? model;
  return tail
    .replace(/^claude-/i, '')
    .replace(/-\d{8}$/, '')          // trailing date stamps
    .replace(/\[(\d+)m\]/i, ' $1m') // [1m] → 1m
    .replace(/-/g, ' ')
    .trim();
}

/** Context fullness as a 3px rail. Colour tracks pressure rather than identity —
 *  an agent at 85% is about to compact, and that matters more than its accent. */
function ContextBar({ tokens, limit, accent }: { tokens?: number; limit?: number; accent: string }) {
  const { t } = useTranslation();
  if (tokens === undefined || !limit) return null;
  const pct = Math.max(0, Math.min(100, Math.round((tokens / limit) * 100)));
  const color = pct >= 85 ? 'var(--cth-coral)' : pct >= 65 ? 'var(--cth-lemon)' : `var(--cth-${accent})`;
  const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
  return (
    <div
      title={t('fullscreenTerminal.contextTitle', { used: k(tokens), limit: k(limit), pct })}
      style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}
    >
      <span style={{
        flex: 1, minWidth: 0, height: 3,
        background: 'var(--cth-ink-100)', overflow: 'hidden'
      }}>
        <span style={{ display: 'block', width: `${pct}%`, height: '100%', background: color }} />
      </span>
      <span style={{ flexShrink: 0, fontSize: 9, color: 'var(--cth-ink-500)' }}>{pct}%</span>
    </div>
  );
}

function SidebarRow({
  agent,
  active,
  onClick,
  onNoteChange,
  onEdit,
  drag,
  scale,
  accountLabel
}: {
  agent: Agent;
  active: boolean;
  onClick: () => void;
  onNoteChange: (note: string) => void;
  /** t-479: double-clicking the portrait opens EditAgentModal for this row's
   *  agent (the header's edit button is the keyboard path). Unset for god. */
  onEdit?: () => void;
  drag: RowDrag;
  scale: ReturnType<typeof rosterScale>;
  /** Claude account (t-481 follow-up), already resolved by the caller via
   *  shownAgentAccountLabel (in the UI language, t-590 S16) — undefined for the default/unset account, so this
   *  row looks exactly as it did before the feature existed. */
  accountLabel?: string;
}) {
  const { t } = useTranslation();
  const rtl = useRtl();
  // t-502: the god is drawn through the theme's rule (Devon on Knight Rider).
  const officeTheme = useStore((s) => s.officeTheme);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLDivElement>(null);
  const [notePosition, setNotePosition] = useState<{ left: number; top: number } | null>(null);

  // The editor rides the terminal's zoom, capped — it's a short note, not a
  // reading pane, and following the terminal all the way up turned it into a
  // banner wider than the roster itself.
  const noteFontSize = Math.min(useTerminalFontSize(), 14);
  const noteLabelSize = Math.max(8, Math.round(noteFontSize * 0.6));
  const noteWidth = Math.min(300, Math.round(noteFontSize * 20));
  const noteHeight = Math.round(noteFontSize * 9);
  // Total popover height, used only to keep it on screen near the bottom edge:
  // the note textarea plus its label, the hint and the padding.
  const popoverHeight = noteHeight + noteLabelSize * 2 + 40;

  // One line of the note = one bullet on the row.
  const bullets = (agent.note ?? '').split('\n').map(s => s.trim()).filter(Boolean);

  const typing = useHasTerminalDraft(agent.ptyId);

  /** The ✎ button opens the editor beside the row — the bullets on the row are
   *  the summary, this is where you write them. EXPLICIT open only (v0.3.4):
   *  hovering the roster no longer pops editors under the pointer. */
  const toggleEditor = () => {
    if (notePosition) { setNotePosition(null); return; }
    // An editor popping up mid-drag just gets in the way.
    if (drag.dragId) return;
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    // The roster is a left rail, so the editor opens to the RIGHT of its row.
    // Clamp so rows near an edge stay fully on screen.
    setNotePosition({
      left: Math.min(rect.right + 6, window.innerWidth - noteWidth - 8),
      top: Math.max(8, Math.min(rect.top, window.innerHeight - popoverHeight - 8))
    });
  };

  return (
    <>
      <button
        ref={buttonRef}
        draggable
        onDragStart={(e) => { drag.start(agent.id); e.dataTransfer.effectAllowed = 'move'; }}
        onDragOver={(e) => {
          if (!drag.dragId || drag.dragId === agent.id) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          drag.over(agent.id);
        }}
        onDragLeave={() => drag.leave(agent.id)}
        onDrop={(e) => { e.preventDefault(); drag.drop(agent.id); }}
        onDragEnd={drag.end}
        // The 2nd click of a double-click (detail 2) is dropped: the portrait's
        // double-click opens the editor (t-479), and re-running select +
        // setFullscreen for the same row adds nothing. Keyboard clicks have
        // detail 0, so Enter/Space on the row still focus the agent.
        onClick={(e) => { if (e.detail > 1) return; onClick(); }}
        aria-label={`${agent.name} · ${agent.project}`}
        aria-current={active ? 'true' : undefined}
        style={{
          width: '100%',
          padding: '6px 8px',
          background: active ? 'var(--cth-cream-100)' : 'transparent',
          border: 'none',
          boxShadow: active
            ? 'inset 3px 0 0 var(--cth-ink-900), inset 0 0 0 1px var(--cth-ink-100)'
            // Insertion cue on the hovered drop target.
            : drag.overId === agent.id && drag.dragId && drag.dragId !== agent.id
            ? 'inset 0 2px 0 var(--cth-ink-900)'
            : 'none',
          opacity: drag.dragId === agent.id ? 0.4 : 1,
          display: 'flex', alignItems: 'flex-start', gap: 8,
          cursor: drag.dragId ? 'grabbing' : 'grab',
          position: 'relative',
          textAlign: 'left',
          fontFamily: 'var(--cth-font-ui)', fontSize: 13,
          color: 'var(--cth-ink-900)',
          transition: 'opacity 120ms ease'
        }}
      >
        <div onDoubleClick={onEdit ? (e) => { e.stopPropagation(); onEdit(); } : undefined} style={{
          width: scale.portrait, height: Math.round(scale.portrait * 1.3), flexShrink: 0,
          background: `var(--cth-${agent.accent}-light)`,
          boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
          // Anchor the sprite's TOP: the portrait is taller than this tile, and
          // bottom-anchoring cropped the head — crop feet, not face (v0.3.4).
          display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
          overflow: 'hidden'
        }}>
          {/* The sprite is drawn at exactly the tile's width, so the figure
              grows with the tile instead of floating in it. */}
          {/* t-499: Pro mode shows Nicolás's card art for a Knight Rider character;
              t-502: the god through the theme's rule (Devon on Knight Rider). */}
          <SpritePortrait character={drawnCharacterFor(officeTheme, agent)} scale={scale.portraitScale} art />
        </div>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span style={{
              flex: 1, minWidth: 0,
              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              fontFamily: 'var(--cth-font-display)',
              fontSize: scale.name, lineHeight: 1.5
            }}>{agent.name.toUpperCase()}</span>
            {/* Your unsent text outranks the agent's own state here: an idle
                agent with a draft on its prompt is not idle-and-free, it is
                idle-and-held, and nothing else on screen said so. */}
            <PixelBadge status={typing ? 'typing' : agent.status} />
            {/* Explicit note edit — a real control instead of a hover surprise.
                A span, not a <button>: we're inside the row's button element. */}
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => { e.stopPropagation(); toggleEditor(); }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); toggleEditor(); }
              }}
              title={agent.note ? t('agentCard.editNote') : t('agentCard.addNote')}
              aria-label={t('agentCard.editNoteAria', { name: agent.name })}
              className="cth-hoverable"
              style={{
                flexShrink: 0, width: 20, height: 20,
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 12, lineHeight: 1, color: 'var(--cth-ink-500)',
                background: notePosition ? 'var(--cth-cream-200)' : 'var(--cth-paper-100)',
                boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
                cursor: 'pointer'
              }}
            >✎</span>
          </div>
          {/* WHAT this agent is, at a glance. The roster used to carry only a
              name, a portrait and a status dot — enough to tell rows apart, not
              enough to answer "which model is this on, where is it working, and
              how full is its context", which is exactly what you need when the
              terminal is the whole screen and the sidebar is your only index. */}
          <div style={{
            display: 'flex', alignItems: 'center', gap: 6, minWidth: 0,
            fontSize: Math.max(9, scale.name - 3), lineHeight: 1.4,
            color: 'var(--cth-ink-500)'
          }}>
            <span style={{
              flexShrink: 0, maxWidth: '52%',
              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
            }} title={agent.model ? t('fullscreenTerminal.modelTitle', { model: agent.model }) : t('fullscreenTerminal.cliDefault')}>
              {shortModel(agent.model) ?? t('fullscreenTerminal.cliDefault')}
            </span>
            <span style={{ flexShrink: 0, opacity: 0.5 }}>·</span>
            <span style={{
              flex: 1, minWidth: 0,
              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
            }} title={agent.worktreePath || agent.cwd}>
              {basename(agent.worktreePath || agent.cwd) || agent.project}{accountLabel ? ` · ${accountLabel}` : ''}
            </span>
          </div>
          <ContextBar tokens={agent.contextTokens} limit={agent.contextLimit} accent={agent.accent} />
          {/* Every line of every agent, always on screen — the roster's job is
              to answer "who is on what" without a single interaction. */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {bullets.map((line, i) => (
              <span
                key={i}
                title={line}
                style={{
                  display: 'flex', gap: 5, alignItems: 'baseline',
                  fontSize: scale.note, lineHeight: 1.35,
                  color: 'var(--cth-ink-500)'
                }}
              >
                <span style={{ flexShrink: 0, color: 'var(--cth-ink-300)' }}>•</span>
                {/* Exactly one line per bullet — a wrapping row would make the
                    roster's height jump around as notes are typed. The full
                    text is on hover (title, and the editor beside it). */}
                <span style={{
                  whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
                }}>{line}</span>
              </span>
            ))}
            {bullets.length === 0 && (
              <span style={{
                fontSize: scale.note, lineHeight: 1.35,
                color: 'var(--cth-ink-300)', fontStyle: 'italic'
              }}>{t('agentStrip.noNote')}</span>
            )}
          </div>
        </div>
      </button>
      {notePosition && createPortal(
        <>
        {/* click-away backdrop — the editor stays until dismissed on purpose */}
        <div
          onClick={() => setNotePosition(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 449, background: 'transparent' }}
        />
        <div
          ref={noteRef}
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: notePosition.left,
            top: notePosition.top,
            width: noteWidth,
            zIndex: 450,
            padding: 8,
            background: 'var(--cth-paper-100)',
            boxShadow: 'inset 0 0 0 1.5px var(--cth-ink-500), 4px 4px 0 rgba(26,19,32,0.25)',
            boxSizing: 'border-box'
          }}
        >
          <div style={{
            marginBottom: 6,
            fontFamily: 'var(--cth-font-display)',
            fontSize: noteLabelSize,
            lineHeight: `${Math.round(noteLabelSize * 1.5)}px`,
            color: 'var(--cth-ink-700)'
          }}>{t('agentStrip.privateNoteHeading')}</div>
          {/* A textarea, not an input: the note is a bullet list, so Enter has
              to make a new line rather than doing nothing. autoFocus is safe
              now that opening is an explicit click, not a pointer fly-by. */}
          <textarea
            dir={rtl ? 'auto' : undefined}
            autoFocus
            value={agent.note ?? ''}
            onChange={(e) => onNoteChange(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation(); // don't let Esc/typing reach the fullscreen handler
              if (e.key === 'Escape') {
                setNotePosition(null);
                buttonRef.current?.focus();
              }
            }}
            placeholder={t('agentStrip.notePlaceholder')}
            aria-label={t('agentCard.noteAria', { name: agent.name })}
            style={{
              width: '100%',
              height: noteHeight,
              padding: '5px 7px',
              border: 'none',
              outline: 'none',
              resize: 'vertical',
              boxSizing: 'border-box',
              background: 'var(--cth-cream-100)',
              boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',
              fontFamily: 'var(--cth-font-mono)',
              fontSize: noteFontSize,
              lineHeight: `${Math.round(noteFontSize * 1.6)}px`,
              color: 'var(--cth-ink-900)'
            }}
          />
          <div style={{
            marginTop: 5, fontSize: 10, color: 'var(--cth-ink-500)'
          }}>{t('agentStrip.oneLineOneBullet')}</div>
        </div>
        </>,
        document.body
      )}
    </>
  );
}

function Header({ agent, onEdit, onToggleFullscreen }: {
  agent: Agent; onEdit: () => void; onToggleFullscreen: () => void;
}) {
  const { t } = useTranslation();
  const skin = useAppSkin();
  const typing = useHasTerminalDraft(agent.ptyId);
  const archiveAgent = useStore((st) => st.archiveAgent);
  // t-559 S5: opened from the Agents page's Prompt → a way back (Esc does the same).
  const agentsPageReturn = useStore((st) => st.agentsPageReturn);
  const returnToAgentsPage = useStore((st) => st.returnToAgentsPage);
  const [deleting, setDeleting] = useState(false);
  const [recovering, setRecovering] = useState(false); // t-524
  const [openState, setOpenState] = useState<'idle' | 'opening' | 'ok' | 'error'>('idle');

  /** Same action as the docked panel: open the OS terminal in this agent's
   *  working directory. Fullscreen had no way to do it, which is backwards —
   *  this is the mode where you are most likely to want a shell beside it. */
  const openTerminal = async () => {
    setOpenState('opening');
    try {
      const res = await window.cth.openTerminalAt(agent.worktreePath || agent.cwd);
      setOpenState(res.ok ? 'ok' : 'error');
    } catch { setOpenState('error'); }
    setTimeout(() => setOpenState('idle'), 1500);
  };

  /** Kill + archive, mirroring AgentDetailPanel. Confirmed, because it ends a
   *  running process. God is exempt: the floor respawns it immediately, so the
   *  button would read as "restart Michael" while looking like "close". */
  const onKill = async () => {
    if (!agent.ptyId) return;
    if (!confirm(t('agentDetail.killConfirm', { name: agent.name }))) return;
    await window.cth.killPty(agent.ptyId);
    disposeTerminal(agent.ptyId);
    // archiveAgent re-homes focus mode to the next agent, and only leaves it when
    // the last one is gone. Hard-nulling here threw that away, which is why
    // closing an agent from inside focus mode still dropped you to the sidebar
    // even after the store was fixed.
    archiveAgent(agent.id);
  };

  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 12,
      padding: '6px 10px',
      background: 'var(--cth-cream-50)',
      boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)'
    }}>
      {/* t-559 S5 (Pro): back to the Agents page, only for the agent its Prompt opened. */}
      {skin === 'professional' && agentsPageReturn === agent.id && (
        <button
          type="button"
          data-agents-page-back
          onClick={returnToAgentsPage}
          title={t('commandCenter.agentsPage.open')}
          aria-label={t('commandCenter.agentsPage.open')}
          className="cth-hoverable"
          style={{
            flexShrink: 0, padding: '2px 8px', border: 'none', cursor: 'pointer',
            background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
            borderRadius: 'var(--cth-radius-control)', fontFamily: 'var(--cth-font-ui)', fontSize: 12, color: 'var(--cth-ink-900)'
          }}
        >‹ {t('commandCenter.agentsPage.title')}</button>
      )}
      {/* t-499: the Knight Rider info card — Nicolás's portrait, the character's
          name and role. Renders nothing for anyone else. */}
      <KnightRiderInfoCard character={agent.character} />
      <span style={{
        fontFamily: 'var(--cth-font-display)', fontSize: 10, lineHeight: '16px',
        color: 'var(--cth-ink-900)'
      }}>{agent.name.toUpperCase()}</span>
      {/* Edit belongs with the NAME, not with the action cluster on the right:
          it changes who this agent is, and the right-hand group is things you do
          with the agent. Icon-only because it sits inside the identity line —
          the word "edit" there would push the path off. God is excluded, as
          everywhere else: his identity is the hive's, not the roster's. */}
      {!agent.isGod && (
        <PixelButton variant="secondary" size="sm" onClick={onEdit}>
          <span
            className="cth-tip cth-tip-left cth-tip-wrap"
            data-tip={t('fullscreenTerminal.editTip', { name: agent.name })}
            aria-label={t('fullscreenTerminal.editAria', { name: agent.name })}
            style={{ display: 'inline-flex', alignItems: 'center', lineHeight: 0 }}
          >
            <Icon name="edit" />
          </span>
        </PixelButton>
      )}
      <span style={{
        fontSize: 12, color: 'var(--cth-ink-500)',
        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        maxWidth: 300
      }}>{agent.cwd}</span>
      {/* t-876/W4 (Pro only, like the rest of Jim's t875 investigation — t-508 pins Office's
          fullscreen byte-for-byte, so this never touches it): no `nowrap` here wrapped a long
          quote onto a 2nd line, growing this header by ~12px and making its height depend on
          which agent is selected. */}
      <span style={{
        fontSize: 12, color: 'var(--cth-ink-700)',
        fontStyle: 'italic',
        ...(skin === 'professional'
          ? { whiteSpace: 'nowrap' as const, overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }
          : null)
      }} title={skin === 'professional' ? agent.description : undefined}>“{agent.description}”</span>
      <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
        {/* t-876/W1: same move t-697 already made for the god page (CommandCenterPanel) —
            the terminal's own foot toolbar is hidden under Pro (see the PtyTerminalView
            mount below, `hideToolbar={skin === 'professional'}`) and its zoom + exit-
            fullscreen control lives here instead, so exactly one zoom exists on screen. */}
        {skin === 'professional' && (
          <TerminalZoomControl onExitFullscreen={onToggleFullscreen} />
        )}
        {/* v0.3.4: the IDE opens from agent level — full Monaco editor + git
            diff over this agent's workspace. The id is passed EXPLICITLY:
            fullscreen does not change the selection, so leaving the IDE to infer
            its agent would open whichever agent happens to be selected in the
            sidebar rather than the one filling the screen. */}
        <PixelButton variant="secondary" size="sm" onClick={() => useStore.getState().setIdeOpen(true, agent.id)}>
          <span
            className="cth-tip cth-tip-wrap"
            data-tip={t('fullscreenTerminal.ideTip', { name: agent.name })}
            aria-label={t('fullscreenTerminal.openIdeAria')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
          >
            <Icon name="code" /> {t('commandCenter.ide')}
          </span>
        </PixelButton>
        {/* Voice toggle is ALWAYS reachable in fullscreen — it controls Michael (the
            god orchestrator) globally, not the agent in view, so users can start a
            voice session even while a worker's terminal fills the screen. The cost
            HUD stays Michael-only (it belongs to his card). */}
        {/* t-541 (Nicolás's markup #2, G1 + G2): under Pro the agent's controls
            (block tools / stop after this step / 1:1) take this spot in the
            header row, and "talk" moves down beside the composer's Send. */}
        {skin === 'professional'
          ? <AgentControlStrip key={agent.id} agentId={agent.id} buttonsOnly />
          : <RealtimeMichaelToggle />}
        {agent.isGod && <CostHud compact />}
        <PixelButton variant="secondary" size="sm" onClick={openTerminal} disabled={openState === 'opening'}>
          <span
            className="cth-tip cth-tip-wrap"
            data-tip={t('fullscreenTerminal.openTerminalTip', { cwd: agent.worktreePath || agent.cwd })}
            aria-label={t('fullscreenTerminal.openTerminalAria')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
          >
            <Icon name="terminal" />
            {openState === 'opening' ? t('agentDetail.opening') : openState === 'ok' ? t('agentDetail.ok') : openState === 'error' ? t('agentDetail.err') : t('agentDetail.open')}
          </span>
        </PixelButton>
        {/* The badge is a STATUS, not a button, but it sits in a row of them.
            Its own box is 20px (lineHeight 18 + 2px padding) against the 24px
            every size="sm" PixelButton is fixed at, so the row read as ragged.
            Sized through the badge's own style prop rather than a wrapper: a
            wrapper only centres the 20px box inside 24px, it does not make the
            visible border match. */}
        <PixelBadge
          status={typing ? 'typing' : agent.status}
          style={{ height: 24, padding: '0 8px', lineHeight: '24px' }}
        />
        {/* t-877 (t875-console-gap-jim.md 3b/M1), PRO ONLY — t-508 pins Office's focus
            view byte-for-byte, exactly like the rest of Jim's t875 investigation (it
            never once mentions Office either). Office keeps its original two separate
            buttons below, untouched. An assistant only ever offers "cerrar" (no delete),
            so its X stays a plain button — a 1-item menu would be pure friction for a
            choice that isn't one. A worker has BOTH actions: one red X now opens a menu
            between them instead of two separate buttons. The handlers are untouched:
            onKill still runs its own confirm(), setDeleting(true) still opens the same
            DeleteAgentModal below. */}
        {skin === 'professional' && !agent.isGod && agent.isAssistant && (
          <PixelButton variant="destructive" size="sm" onClick={onKill}>
            <span
              title={t('fullscreenTerminal.closeAgent', { name: agent.name })}
              style={{ display: 'inline-flex', alignItems: 'center', lineHeight: 0 }}
            >
              <Icon name="x" />
            </span>
          </PixelButton>
        )}
        {skin === 'professional' && !agent.isGod && !agent.isAssistant && (
          <PixelMenu
            align="right"
            trigger={(bind) => (
              <PixelButton
                variant="destructive"
                size="sm"
                onClick={bind.onClick}
                aria-haspopup={bind['aria-haspopup']}
                aria-expanded={bind['aria-expanded']}
              >
                <span
                  title={t('fullscreenTerminal.closeAgent', { name: agent.name })}
                  style={{ display: 'inline-flex', alignItems: 'center', lineHeight: 0 }}
                >
                  <Icon name="x" />
                </span>
              </PixelButton>
            )}
            items={[
              { key: 'close', label: t('fullscreenTerminal.closeButton'), onSelect: onKill },
              { key: 'delete', label: t('deleteAgent.button'), title: t('deleteAgent.buttonTip', { name: agent.name }), onSelect: () => setDeleting(true) }
            ]}
          />
        )}
        {skin !== 'professional' && !agent.isGod && (
          <PixelButton variant="destructive" size="sm" onClick={onKill}>
            {/* inline-flex + center: the other buttons hold TEXT, whose line box
                the button centres for free. A bare <Icon> is replaced-content
                sitting on the text baseline, so it rode low and overhung the
                24px box — the button measured the same as its neighbours while
                reading taller than them. */}
            <span
              title={t('fullscreenTerminal.closeAgent', { name: agent.name })}
              style={{ display: 'inline-flex', alignItems: 'center', lineHeight: 0 }}
            >
              <Icon name="x" />
            </span>
          </PixelButton>
        )}
        {skin !== 'professional' && !agent.isGod && !agent.isAssistant && (
          <PixelButton variant="ghost" size="sm" onClick={() => setDeleting(true)} title={t('deleteAgent.buttonTip', { name: agent.name })}>
            {t('deleteAgent.button')}
          </PixelButton>
        )}
        {/* t-524 banner: only while the agent looks stuck (measured in main). */}
        <StuckBanner agent={agent} onRecover={() => setRecovering(true)} />
        {/* t-524: recover a stuck agent (forced restart, change folder, clean
            start) without restarting the app. Every agent, god included. */}
        <PixelButton variant="ghost" size="sm" onClick={() => setRecovering(true)} title={t('recoverAgent.buttonTip', { name: agent.name })}>
          {t('recoverAgent.button')}
        </PixelButton>
        {deleting && <DeleteAgentModal agent={agent} onClose={() => setDeleting(false)} />}
        {recovering && <RecoverAgentModal agent={agent} onClose={() => setRecovering(false)} />}
      </div>
    </div>
  );
}
