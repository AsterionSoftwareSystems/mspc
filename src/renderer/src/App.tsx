import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore, selectedAgent } from '@/store/store';
import { startMockLoop, stopMockLoop } from '@/store/mockEvents';
import type { HarnessConfig } from '@/store/config';
import { DEFAULT_ORG_TRIGGER_VIEW } from '@shared/triggers';
import type { RedactedHarnessConfig } from '@shared/redactConfig';
import { useHive } from '@/hooks/useHive';
import { useResolvedGodName } from '@/hooks/useResolvedGodName';
import { useGodNameSync } from '@/i18n/useGodNameSync';
import { useDirectionSync } from '@/i18n/useDirection';
import { useArabicTerminalSync } from '@/terminal/useArabicTerminalSync';
import { MemoryPanel } from '@/components/MemoryPanel';
import { AgentDetailPanel } from '@/components/AgentDetailPanel';
import { AgentStrip } from '@/components/AgentStrip';
import { AddAgentModal } from '@/components/AddAgentModal';
import { PairingConfirmDialog } from '@/components/PairingConfirmDialog';
import { TeamsSidebarSection } from '@/components/TeamsSidebarSection';
import { MichaelBooting } from '@/components/MichaelBooting';
import { ProStarting } from '@/components/ProStarting';
import { OnboardingWizard } from '@/components/OnboardingWizard';
import { HivePicker } from '@/components/HivePicker';
import { runStartupHive, checkHiveLockOnly } from '@shared/hiveAtStartup';
import type { HiveOpenGate } from '@shared/hiveLock';
import { QuitWarningModal, type ClosingTimeState } from '@/components/QuitWarningModal';
import { RecoverHost } from '@/components/RecoverAgentModal';
import { CompletionToast } from '@/realtime/CompletionToast';
import { UpdateToast } from '@/components/UpdateToast';
import { AppOverlaySlot, computeOverlaySlot, type OverlayCandidate } from '@/components/AppOverlaySlot';
import { UpdateBadge } from '@/components/UpdateBadge';
import { useAppTheme, toggleAppTheme, syncThemeWithConfig } from '@/design/theme';
import { useTerminalThemeMirror } from '@/design/useTerminalThemeMirror';
import { syncSkinWithConfig, useAppSkin } from '@/design/skin';
import { setAppSkin } from '@/design/skin';
import { skinForView } from '@/store/focusMode';
import { SettingsModal, type Section as SettingsSection } from '@/components/SettingsModal';
import { PixelPanel } from '@/components/PixelPanel';
import { PixelButton } from '@/components/PixelButton';
import { Icon } from '@/components/Icon';
import { SidebarSplitter } from '@/components/SidebarSplitter';
import { acquireTerminal, notifyThemeChangeAll } from '@/components/terminalPool';
import { FullscreenTerminal } from '@/components/FullscreenTerminal';
import { TaskDetailOverlay } from '@/components/TaskDetailOverlay';
// THE MONACO CUT (t-383): IdePanel is the ONLY eager importer of the Monaco
// core — 6,428,173 B, 52.4% of the initial renderer chunk, measured twice
// (manualChunks split vs this exact cut prototyped: index 12,271,275 →
// 5,788,689 B). Lazy-loading it here defers all of that to the first IDE
// open. Safe by construction: the mount below is already conditional
// (`{ideOpen && …}`), so the Suspense fallback can only ever appear on the
// open gesture, never at boot; Monaco's workers were always separate files;
// and the floor↔IDE coordination rides the store (OfficeFloor reads ideOpen),
// not imports, so nothing else re-anchors the chunk.
const IdePanel = lazy(() => import('@/ide/IdePanel').then((m) => ({ default: m.IdePanel })));
// THE PIXI CUT (t-382): OfficeFloor is the ONLY eager importer of pixi.js
// (Application, Container, Graphics, Ticker, Texture, plus the unsafe-eval
// shim) — pixi renders nothing until it has a real WebGL context, so there is
// no way to shrink it further than "not in the boot bundle". Unlike the IDE
// panel, OfficeFloor mounts unconditionally at boot (it's the always-on main
// scene), so the Suspense fallback below *will* paint briefly on first load —
// that's expected and is the whole point of moving pixi off the critical
// path. The fallback fills the same flex:1 box OfficeFloor renders into
// (`width:100%, height:100%`) with OfficeFloor's own resting background
// (colors.ink[900] = #1a1320) so there's no flash-to-white and no layout
// jump: the parent's position:relative box already has its size before
// either child paints.
const OfficeFloor = lazy(() =>
  import('@/scene/office/OfficeFloor').then((m) => ({ default: m.OfficeFloor }))
);
import { useHoldOptionToTalk } from '@/freeflow/holdOption';
import { useStaplerInbox } from '@/stapler/useStaplerInbox';
import brandLogo from '@brand/logo.png?url';
import { FORK_NAME } from '@shared/fork';

// Injected at build time from package.json (see electron.vite.config.ts).
declare const __APP_VERSION__: string;

export function App() {
  const { t } = useTranslation();
  // Point every {{godName}} string at the orchestrator's real, renameable name.
  useGodNameSync();
  // Mirror the document only for a user who has picked an RTL app language.
  useDirectionSync();
  // Let terminals that are ALREADY open follow a language switch too.
  useArabicTerminalSync();
  const agent = useStore(selectedAgent);
  const agents = useStore(s => s.agents);
  const agentCount = agents.length;
  const bootingGodName = useResolvedGodName();
  const addAgentOpen = useStore(s => s.addAgentOpen);
  const setAddAgentOpen = useStore(s => s.setAddAgentOpen);
  const pairingDialogTeamId = useStore(s => s.pairingDialogTeamId);
  const setPairingDialogTeamId = useStore(s => s.setPairingDialogTeamId);
  const setTeamsSnapshot = useStore(s => s.setTeamsSnapshot);
  const clearPendingHires = useStore(s => s.clearPendingHires);
  const godStatus = useStore(s => s.godStatus);
  const fullscreenAgentId = useStore(s => s.fullscreenAgentId);
  const prefersFocusMode = useStore(s => s.prefersFocusMode);
  const appThemeNow = useAppTheme();
  // t-773 phase 2: the terminalTheme mirror reports instead of being voided.
  const terminalThemeMirror = useTerminalThemeMirror();
  // t-493 stage 1: the roster moves from a bottom horizontal strip (Office,
  // unchanged) to a left vertical sidebar column, Professional skin only —
  // the "cousin" layout's zone A. Office's <AgentStrip> render below is
  // untouched; this only decides WHICH of the two render sites is used.
  const skin = useAppSkin();

  // t-730: ONE predicate for "the app is in Pro", so every layer agrees about it.
  // The shell already gated on the view AND the skin (the AgentStrip lines below
  // say why: the skin catches up with the view an effect late). The MODAL layer
  // gated on the skin alone, so in that same window dialogs mounted through the
  // Office branch while the shell was Pro — which is how the Teams pairing dialog
  // turned up "in Chill" for someone working in Pro. Two layers keyed on two
  // different predicates is the defect; naming it once is the fix.
  const proView = prefersFocusMode && skin === 'professional';
  const sidebarWidth = useStore(s => s.sidebarWidth);
  const setSidebarWidth = useStore(s => s.setSidebarWidth);
  const ideOpen = useStore(s => s.ideOpen);
  const setIdeOpen = useStore(s => s.setIdeOpen);

  const [config, setConfig] = useState<HarnessConfig | null>(null);
  // Whether the user has passed the launch-time hive picker this session. Undecided
  // (null) until the startup effect below resolves it — it always ends in true (open)
  // or false (picker), never left synchronously true, because t-564 added a hive-lock
  // check that must run even on the fast "we just switched here" path (skipStartupProbe).
  const [hiveOpened, setHiveOpened] = useState<boolean | null>(null);
  /** t-564: set only when hiveOpened lands on false BECAUSE the hive is locked by
   *  another app instance (vs. the ordinary "no home configured"/"ask" picker reasons) —
   *  HivePicker shows the dedicated locked screen when this is non-null. */
  const [hiveLockGate, setHiveLockGate] = useState<HiveOpenGate | null>(null);
  // t-560: right after a hive SWITCH, changeHome relaunches and leaves a one-shot
  // localStorage flag so the startup effect below skips decideStartupHive's probe (we
  // already know the answer is 'open') — but it must still run the t-564 lock check.
  const [skipStartupProbe] = useState<boolean>(() => {
    try {
      if (window.localStorage.getItem('cth.skipHivePickerOnce')) {
        window.localStorage.removeItem('cth.skipHivePickerOnce');
        return true;
      }
    } catch { /* localStorage unavailable */ }
    return false;
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** Which tab Settings opens on. Set by a `cth:open-settings` deep link, reset
   *  to undefined (→ General) whenever the modal is opened the normal way. */
  const [settingsSection, setSettingsSection] = useState<SettingsSection | undefined>(undefined);
  const [quitWarn, setQuitWarn] = useState<{ ptyCount: number } | null>(null);
  const [closing, setClosing] = useState<ClosingTimeState | null>(null);
  const [vpWidth, setVpWidth] = useState<number>(window.innerWidth);

  // Deep link into Settings from anywhere in the tree. Settings' open state is
  // local to App, so a nested control (e.g. "set it now" beside a disabled Talk
  // button) has no path to it without threading a prop through every layer
  // between; a window event keeps that plumbing out of the components in
  // between, matching the existing `cth:` CustomEvent convention.
  useEffect(() => {
    const onOpenSettings = (e: Event): void => {
      const section = (e as CustomEvent<{ section?: SettingsSection }>).detail?.section;
      setSettingsSection(section);
      setSettingsOpen(true);
    };
    window.addEventListener('cth:open-settings', onOpenSettings);
    return () => window.removeEventListener('cth:open-settings', onOpenSettings);
  }, []);

  // Initial config load
  useEffect(() => {
    let cancelled = false;
    window.cth.getConfig().then(c => {
      if (cancelled) return;
      setConfig(c);
      // Skin + theme live in config.json since t-477 (D5): adopt what it says, or
      // migrate this origin's localStorage choice into it once.
      syncSkinWithConfig(c);
      syncThemeWithConfig(c);
      // Mirror the Free Flow flag into the store so the composer mic button shows
      // only when enabled (Settings keeps this in sync on save).
      useStore.getState().setFreeflowEnabled(!!c.freeflowEnabled);
      // Mirror boolean key-presence ONLY (never the key value) so the composer can
      // show the voice button disabled-with-tooltip when Free Flow is on but no
      // Groq key is set (Settings keeps this in sync on save).
      useStore.getState().setHasGroqKey(c.hasGroqApiKey === true);
      // Mirror the active office theme so OfficeFloor renders it (gated on the
      // tvShowOffices flag; off = always the office). Settings keeps this synced.
      useStore.getState().setOfficeTheme(c.tvShowOffices ? (c.officeTheme ?? 'office') : 'office');
      // Mirror the triggers so Settings → Connections and the Command Center's
      // Triggers tab read one list, not two copies that drift — whichever surface
      // saves calls these same setters and the other repaints. No extra IPC: main
      // deep-fills both fields on every config read (withTriggerDefaults), so
      // getConfig() already serves what listWebhooks()/getOrgTrigger() would.
      // t-825/t-829: this used to cast to the PRELOAD's unredacted `HarnessConfig`, and that cast
      // is precisely what took the renderer down at boot — it asserted an `apiKey` the payload had
      // stopped carrying, and `triggerHistoryVisible` trimmed the `undefined`. The payload IS a
      // RedactedHarnessConfig, so it says so now and tsc checks the rest.
      const withTriggers = c as RedactedHarnessConfig;
      useStore.getState().setWebhookTriggers(withTriggers.webhookTriggers ?? []);
      // t-829: `config:get` answers `OrgTriggerView` (presence, never the key). The `??` default
      // stays for a config that has no orgTrigger at all — which is exactly the case the updater's
      // smoke seeds, and exactly the case that hid t-825 until a real machine ran it.
      useStore.getState().setOrgTrigger(withTriggers.orgTrigger ?? DEFAULT_ORG_TRIGGER_VIEW);
      useStore.getState().setSlackEnabled(withTriggers.slackEnabled === true); // t-588s S2
    });
    // Mirror BYOK OpenAI key presence (boolean only; the key never leaves main) so the
    // Realtime Michael voice toggle can gate on it. Lives in the secret broker, not
    // config — so fetch it rather than derive from c.
    window.cth.realtimeHasOpenAiKey().then(has => {
      if (!cancelled) useStore.getState().setHasOpenAiKey(has);
    });
    return () => { cancelled = true; };
  }, []);

  // Free Flow entry point B — hold-Option (⌥) to talk. In-renderer push-to-talk
  // for whichever agent the user is viewing; gated on the flag, terminal-safe
  // (solo-hold threshold, aborts on any other key). See freeflow/holdOption.ts.
  useHoldOptionToTalk();

  // t-589: a Stapler capture arrives from main → queue it for Michael (stapler/useStaplerInbox.ts).
  useStaplerInbox();

  // Config subscription — the copy loaded above would otherwise go stale the
  // moment anything saves a setting.
  // A write from any window — or a floor Replace — can carry a new skin/theme.
  useEffect(() => window.cth.onConfigChanged((c) => {
    setConfig(c);
    syncSkinWithConfig(c);
    syncThemeWithConfig(c);
  }), []);
  // t-651: LAN Teams — one initial fetch, then live pushes on every discovery/pairing/rename
  // step (same idiom as config:changed above). `enabled:false` while the layer is off, so the
  // sidebar/Settings panel simply render nothing until the operator turns it on.
  useEffect(() => {
    window.cth.teamsSnapshot().then(setTeamsSnapshot).catch(() => {});
    return window.cth.onTeamsChanged(setTeamsSnapshot);
  }, [setTeamsSnapshot]);
  // t-588s (Kelly on 222892c): the trigger mirrors follow a write from ANY window or a voice toggle,
  // not only this window's first load, or History and the Inbox's Outside row show the wrong state.
  // A SECOND subscriber, so the skin/theme listener above stays exactly as floor-backup-e2 pins it.
  // Each mirror is refreshed only when the payload carries its field: a partial payload never wipes one.
  useEffect(() => window.cth.onConfigChanged((cfg) => {
    const withTriggers = cfg as RedactedHarnessConfig;
    if (Array.isArray(withTriggers.webhookTriggers)) useStore.getState().setWebhookTriggers(withTriggers.webhookTriggers);
    if (withTriggers.orgTrigger) useStore.getState().setOrgTrigger(withTriggers.orgTrigger);
    if (typeof withTriggers.slackEnabled === 'boolean') useStore.getState().setSlackEnabled(withTriggers.slackEnabled);
  }), []);

  // Quit warning subscription
  useEffect(() => window.cth.onCloseRequested((info) => setQuitWarn(info)), []);

  // Shareable hires: a validated manifest arriving via the munderdifflin://
  // deep link (or file import) pre-fills the Add-Agent modal. Never spawns by itself.
  const enqueuePendingHires = useStore(s => s.enqueuePendingHires);
  const closeAddAgentReview = () => {
    clearPendingHires();
    setAddAgentOpen(false);
  };
  useEffect(() => {
    const unsub = window.cth.onHireImport?.((m) => {
      enqueuePendingHires([m]);
      setAddAgentOpen(true);
    });
    // Pull anything that arrived before this subscription existed (cold-start
    // deep links; packaged renderers load too fast for push-on-load).
    void window.cth.drainPendingHires?.().then((queued) => {
      if (queued && queued.length > 0) {
        enqueuePendingHires(queued);
        setAddAgentOpen(true);
      }
    });
    return unsub;
  }, [enqueuePendingHires, setAddAgentOpen]);
  useEffect(() => window.cth.onHireError?.((info) => {
    console.error('[hire] import failed:', info.error);
  }), []);

  // Closing-time progress: drives the quit dialog's "wrapping up" view. The
  // dialog stays up through the whole protocol; on 'complete' the main process
  // tears down and quits by itself moments later.
  useEffect(() => window.cth.onClosingTime?.((ev) => {
    if (ev.phase === 'cancelled') { setClosing(null); return; }
    setClosing({ phase: ev.phase, acked: ev.acked, total: ev.total, excused: ev.excused });
    if (ev.phase === 'started' || ev.phase === 'progress') setQuitWarn((w) => w ?? { ptyCount: 0 });
  }), []);

  const startClosingTime = async () => {
    const res = await window.cth.startClosingTime();
    if (!res.ok) setClosing({ phase: 'error', acked: 0, total: 0, error: res.error });
  };
  const cancelClosingTime = () => {
    void window.cth.cancelClosingTime();
    setClosing(null);
  };

  // The hive: god-agent bootstrap, hook-driven avatars, idle-agent waking. Held
  // off until the user opens a hive in the launch picker (passing null no-ops the
  // hook) so Michael doesn't boot against the current home while the user may be
  // about to switch to a different one.
  useHive(hiveOpened ? config : null);

  // Pre-warm a persistent terminal for every live agent so its output is
  // buffered from spawn. Switching agents then re-attaches an already-rendered
  // terminal instantly (with full history) instead of building a blank one.
  useEffect(() => {
    for (const a of agents) if (a.ptyId) acquireTerminal(a.ptyId);
  }, [agents]);

  // Synthetic demo loop — CAGED (#5B). It must never animate alongside a live
  // hive (it would fire fake envelope handoffs and step seeded agents). Run it
  // only as an explicit showcase (VITE_CTH_DEMO=1 in dev) or on a genuinely
  // empty floor, and stop it the instant the first real PTY agent appears
  // (Michael always spawns, so in normal operation it effectively never runs).
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    const DEMO = import.meta.env.DEV && import.meta.env.VITE_CTH_DEMO === '1';
    const evaluate = () => {
      const hasLive = useStore.getState().agents.some((a) => a.ptyId);
      if (DEMO || !hasLive) startMockLoop();
      else stopMockLoop();
    };
    evaluate();
    const unsub = useStore.subscribe(evaluate);
    return () => { unsub(); stopMockLoop(); };
  }, [config?.onboardingComplete]);

  // Reconcile restored agents against the PTYs still alive in the main process.
  // After a renderer reload (e.g. the laptop slept and Vite reloaded the page),
  // this keeps agents whose process survived and drops any that truly died.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    let cancelled = false;
    window.cth.listPtys().then((list) => {
      if (cancelled) return;
      useStore.getState().reconcileWithLivePtys(list.map((p) => p.id));
    }).catch(() => { /* ignore — keep restored agents as-is */ });
    return () => { cancelled = true; };
  }, [config?.onboardingComplete]);

  // t-556a: say in the hive log when the renderer is ready (config loaded) and when the
  // hive picker is waiting, so a boot that restores nobody says where it stopped.
  const bootLogged = useRef({ ready: false, picker: false });
  useEffect(() => {
    if (!config || bootLogged.current.ready) return;
    bootLogged.current.ready = true;
    void window.cth.hiveBootEvent?.('renderer-ready').catch(() => {});
  }, [config]);
  useEffect(() => {
    if (!config?.onboardingComplete || hiveOpened !== false || bootLogged.current.picker) return;
    bootLogged.current.picker = true;
    void window.cth.hiveBootEvent?.('hive-picker-open').catch(() => {});
  }, [config?.onboardingComplete, hiveOpened]);

  // t-560 (Nicolás): at startup open the last hive, or the one saved in Settings → Hive at
  // startup, without the picker, so the god bootstrap and the auto-restore (useHive) run
  // without a click. 'ask', or a hive that is gone or is not a hive, shows the picker. Once
  // per launch (a ref, so a dev StrictMode re-run cannot start a second switch).
  const startupDecided = useRef(false);
  useEffect(() => {
    if (!config?.onboardingComplete || hiveOpened !== null || startupDecided.current) return;
    startupDecided.current = true;
    // t-564: right after a switch-relaunch, skip decideStartupHive's probe (we already
    // know the answer) but still run the lock check — a hive that's locked must show the
    // locked screen, not the normal app shell over a hive that will silently no-op.
    if (skipStartupProbe) {
      void checkHiveLockOnly({ lockStatus: () => window.cth.hiveLockStatus() }).then((r) => {
        if (r === 'locked') {
          void window.cth.hiveLockStatus().then(setHiveLockGate).catch(() => {});
          setHiveOpened(false);
          return;
        }
        setHiveOpened(true);
      });
      return;
    }
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { /* no storage: a switch shows the picker once */ }
    void runStartupHive(config.hiveAtStartup, config.harnessHome, {
      probe: () => window.cth.hiveStartupProbe(),
      lockStatus: () => window.cth.hiveLockStatus(),
      changeHome: (home, mode) => window.cth.changeHome(home, mode),
      storage
    }).then((r) => {
      if (r === 'switching') return;
      if (r === 'locked') {
        void window.cth.hiveLockStatus().then(setHiveLockGate).catch(() => {});
        setHiveOpened(false);
        return;
      }
      setHiveOpened(r === 'open');
    });
  }, [config?.onboardingComplete, hiveOpened, skipStartupProbe]);

  // Re-apply the persisted focus-mode preference as the roster fills in.
  //
  // Not a one-shot at store construction: at launch every restored agent still
  // carries the PREVIOUS session's PTY id, so the reconcile above prunes the lot
  // and correctly drops focus mode to null before god has respawned. The
  // preference therefore has to be re-checked once agents with live terminals
  // actually exist. `restoreFocusMode` is a no-op unless the preference is on and
  // focus mode is currently off, so re-running it on every roster change is safe
  // and pressing Esc stays sticky.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    useStore.getState().restoreFocusMode();
  }, [config?.onboardingComplete, agents]);

  // t-498 (Nicolás): the SKIN FOLLOWS THE VIEW — Pro mode wears Professional,
  // Chill mode wears the Office pixel skin. One rule in one place, enforced as an
  // invariant rather than set once on a toggle, so a skin that arrives from
  // anywhere else (config adoption at boot, a floor package) is brought back in
  // line with the view the user chose. setAppSkin is the existing skin switch —
  // tokens only, nothing is stopped or archived (that is the office THEME switch,
  // officeThemeSwitch.ts, which this never touches). Gated on onboarding like the
  // focus restore above, so the wizard renders exactly as before.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    const want = skinForView(prefersFocusMode);
    if (skin !== want) setAppSkin(want);
  }, [config?.onboardingComplete, prefersFocusMode, skin]);

  // t-730: the same gate, for the same reason, one step further. The effect above
  // MOVES an onboarded profile to Pro a frame after Office was painted; this one
  // writes that choice down so the next launch never paints Office at all. It has
  // to live behind `onboardingComplete` because that is the only thing that tells
  // a returning user from a fresh install — the distinction the first frame lacks.
  // No-op once a choice exists, so an explicit Chill is never overwritten.
  useEffect(() => {
    // No early return here on purpose: the onboarding condition belongs to the
    // rule (focusMode.ts), not to this call site, so a second caller added later
    // cannot bypass it by forgetting the gate. This one only reports the fact.
    useStore.getState().materializeViewPreference(config?.onboardingComplete === true);
  }, [config?.onboardingComplete, prefersFocusMode]);

  // Track viewport width for splitter clamping
  useEffect(() => {
    const onResize = () => setVpWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  if (!config) {
    return <div style={{ width: '100vw', height: '100vh', background: 'var(--cth-cream-100)' }} />;
  }

  if (!config.onboardingComplete) {
    // Just-onboarded users go straight into the hive they set up — skip the picker.
    // t-562m: onboarding bootstraps the hive inside config:update, and a refused or failed
    // bootstrap was silent. Ask the gate like every other open: not ok → the locked screen
    // and its Try again; ok → straight into the hive, as before.
    return <OnboardingWizard onComplete={(next) => {
      setConfig(next);
      void window.cth.hiveLockStatus().then((gate) => {
        if (gate.ok) { setHiveLockGate(null); setHiveOpened(true); }
        else { setHiveLockGate(gate); setHiveOpened(false); }
      }).catch(() => setHiveOpened(true));
    }} />;
  }

  // Launch-time hive picker: on reopen, let the user open their current hive,
  // switch to a recent one, or open/create another. Skipped right after onboarding
  // and right after a switch-relaunch (see hiveOpened init).
  // t-560: deciding which hive opens (one IPC round-trip; a switch relaunches from here).
  if (hiveOpened === null) {
    return <div style={{ width: '100vw', height: '100vh', background: 'var(--cth-cream-100)' }} />;
  }
  if (!hiveOpened) {
    return (
      <HivePicker
        config={config}
        onOpenCurrent={() => setHiveOpened(true)}
        lockGate={hiveLockGate}
        onRetryLock={() => {
          void window.cth.hiveLockStatus().then((gate) => {
            if (gate.ok) { setHiveLockGate(null); setHiveOpened(true); }
            else setHiveLockGate(gate);
          });
        }}
      />
    );
  }

  return (
    <div style={{
      display: 'flex', flexDirection: 'column',
      width: '100vw', height: '100vh',
      overflow: 'hidden'
    }}>
      {/* t-579: under Pro, these route through the single overlay slot further
          below (with the modals) instead of self-positioning here — a modal
          takes the whole slot and hides the transient column, the same rule
          0.5.2 documents for its own AppOverlaySlot. Office is unchanged:
          both toasts keep self-positioning exactly as before, right here. */}
      {/* t-730: `!proView`, not `skin !== 'professional'`. These toasts are the
          Office-side half of a pair whose Pro half lives in the overlay slot
          below, so the two gates have to be the SAME predicate or a state exists
          with neither: professional skin + Chill view would hide these AND route
          the modal layer down the Office branch, which renders no transients.
          One predicate, one place — see `proView`. */}
      {!proView && (
        <>
          {/* rt-12: global fixed-overlay toast for voice-Michael completions ("Oscar
              finished X"). Self-positions bottom-right; renders null until one arrives. */}
          <CompletionToast />
          {/* v0.3.4: background-update toast ("restart to update"); renders null until
              main's updater pushes a status. */}
          <UpdateToast />
        </>
      )}
      {/* Title bar */}
      <div
        className="cth-titlebar-drag"
        style={{
          height: 36, minHeight: 36,
          // t-515b (Jim's ruling on t-515): Pro sits on the measured floor, --cth-paper (Pro-dark #131016 via cream-50,
          // Pro-light #F3F1EB, t-504 §A.1/§A.6). Office keeps its gradient byte-identical; cream-200 does not move.
          background: skin === 'professional' ? 'var(--cth-paper)' : 'linear-gradient(180deg, var(--cth-cream-100) 0%, var(--cth-cream-200) 100%)',
          borderBottom: '1px solid var(--cth-ink-300)',
          display: 'flex',
          alignItems: 'center',
          paddingLeft: 96,
          paddingRight: 12,
          gap: 12,
          userSelect: 'none'
        }}
      >
        <img
          src={brandLogo}
          alt={FORK_NAME}
          style={{ height: 20, width: 'auto', display: 'block' }}
        />
        {/* v0.3.7: the version is no longer inert text — it doubles as the
            update control (check / download / restart to update). */}
        <UpdateBadge />
        <span style={{
          fontFamily: 'var(--cth-font-ui)',
          fontSize: 13,
          color: 'var(--cth-ink-500)'
        }}>
          {config.autoMode ? t('appShell.header.autoModeOn') : t('appShell.header.autoModeOff')}
        </span>
        {/* v0.3.4: theme + fullscreen live HERE (top right), not buried in the
            terminal header — and the theme darkens the whole app, terminals
            included (design/theme.ts + tokens.css dark block). */}
        <button
          className="cth-titlebar-nodrag cth-tip"
          onClick={() => {
            const next = toggleAppTheme();
            // Tell every RUNNING program the theme flipped. xterm repaints its own
            // cells, but a TUI that painted its panels with explicit colours keeps
            // them until it redraws, which left OpenCode's boxes in the old palette
            // until the agent restarted. Only programs that enabled DEC mode 2031
            // are told, and it is every pooled terminal rather than the visible one,
            // so a background agent is not stale when you switch to it.
            notifyThemeChangeAll(next === 'dark' ? 'dark' : 'light');
            // Mirror into the harness config: every agent (re)spawned from now
            // on gets the matching `theme` in its per-session Claude settings,
            // so the TUI's truecolor palette fits the terminal. Scoped to
            // harness agents — the user's global Claude theme is never touched.
            // t-773 phase 2: a bare `void` made a refused mirror look exactly like a
            // landed one. This reports, and on a refusal it RE-READS the config to say
            // which palette new agents will actually get — the rejection carries an
            // Error, never the config, so it cannot be answered from the failure alone.
            terminalThemeMirror.mirror(next);
          }}
          data-tip={terminalThemeMirror.notice
            ?? (appThemeNow === 'dark' ? t('appShell.header.lightTheme') : t('appShell.header.darkTheme'))}
          data-cth-mirror={terminalThemeMirror.notice ? 'refused' : undefined}
          aria-label={t('appShell.header.toggleTheme')}
          style={{
            marginLeft: 'auto',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            width: 28, height: 28, padding: 0,
            background: 'var(--cth-paper-100)',
            // The ring is the non-hover half of the report: a reason that only exists
            // in a tooltip is a reason nobody reads.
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
        {/* v0.3.4: the IDE button moved to agent level — every agent's header
            (sidebar detail, god Command Center, fullscreen) carries it. */}
        <button
          className="cth-titlebar-nodrag cth-settings-btn cth-tip"
          onClick={() => { setSettingsSection(undefined); setSettingsOpen(true); }}
          data-tip={t('appShell.header.settings')}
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
          <GearGlyph />
        </button>
        {/* Fullscreen. The title bar is chrome, not canvas, so these two use
            clean stroke icons rather than the 16x16 pixel set the rest of the UI
            is drawn in — at 16-18px a pixel-grid glyph reads as a rendering
            artifact next to the OS window controls, not as a style choice. */}
        <button
          className="cth-titlebar-nodrag cth-tip"
          onClick={() => {
            if (fullscreenAgentId) { useStore.getState().setFullscreen(null); return; }
            const all = useStore.getState().agents;
            const target = all.find((x) => x.id === useStore.getState().selectedId && x.ptyId)
              ?? all.find((x) => x.isGod && x.ptyId)
              ?? all.find((x) => x.ptyId);
            if (target) useStore.getState().setFullscreen(target.id);
          }}
          data-tip={fullscreenAgentId ? t('appShell.header.exitFocus') : t('appShell.header.focusMode')}
          aria-label={t('appShell.header.toggleFocus')}
          style={{
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            width: 28, height: 28, padding: 0,
            background: 'var(--cth-paper-100)',
            boxShadow: 'inset 0 0 0 1px var(--cth-ink-300)',
            border: 'none', borderRadius: 'var(--cth-radius-header-btn, 2px)', cursor: 'pointer',
            color: 'var(--cth-ink-900)'
          }}
        >
          {fullscreenAgentId ? <CollapseGlyph /> : <ExpandGlyph />}
        </button>

      </div>

      <div style={{
        flex: 1, minHeight: 0,
        display: 'flex',
        padding: 16,
        gap: 0
      }}>
        {/* t-493 stage 1 (Professional only): the roster as a fixed-width left
            column instead of Office's bottom strip. Same <AgentStrip>, same
            props, only the container's flex axis differs — see AgentStrip's
            `orientation` prop. */}
        {prefersFocusMode && skin === 'professional' && (
          <div style={{ flexShrink: 0, minHeight: 0, marginRight: 16, overflowY: 'auto' }}>
            <AgentStrip config={config} orientation="vertical" />
            <TeamsSidebarSection />
          </div>
        )}
        <div style={{ flex: 1, minHeight: 0, minWidth: 0, position: 'relative' }}>
          {/* t-730: in Pro, before a terminal is live, show the Pro shell's own
              waiting state — never the classic floor, which is the other view.
              `agentCount === 0 && !booting` is left OUT on purpose: an empty
              floor still needs its "add an agent" call to action, and hiding it
              behind a wait that will never end would be a worse bug than the one
              this fixes. OfficeFloor is not mounted here at all (it is lazy, and
              mounting it is what paints Chill). */}
          {proView && !fullscreenAgentId && (godStatus === 'booting' || agentCount > 0) ? (
            <ProStarting />
          ) : (<>
          <Suspense
            fallback={
              <div style={{
                width: '100%', height: '100%',
                boxShadow: 'var(--cth-panel-border)',
                background: '#1a1320'
              }} />
            }
          >
            <OfficeFloor />
          </Suspense>
          <MemoryPanel />
          {agentCount === 0 && godStatus === 'booting' && <MichaelBooting />}
          {agentCount === 0 && godStatus !== 'booting' && (
            <div style={{
              position: 'absolute', inset: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              pointerEvents: 'none'
            }}>
              <div style={{ pointerEvents: 'auto', width: 360 }}>
                <PixelPanel variant="dialog" title={t('appShell.emptyFloor.title')} noPadding>
                  <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <p style={{ margin: 0, fontSize: 13, lineHeight: '20px' }}>
                      {t('appShell.emptyFloor.body')}
                    </p>
                    <PixelButton variant="primary" size="md" onClick={() => setAddAgentOpen(true)}>
                      <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                        <Icon name="plus" /> {t('agentStrip.addAgent')}
                      </span>
                    </PixelButton>
                  </div>
                </PixelPanel>
              </div>
            </div>
          )}
          </>)}
        </div>

        <SidebarSplitter
          width={sidebarWidth}
          onChange={setSidebarWidth}
          viewportWidth={vpWidth}
        />

        <div style={{
          width: sidebarWidth, flexShrink: 0,
          minHeight: 0, display: 'flex', flexDirection: 'column'
        }}>
          {agent ? (
            <AgentDetailPanel agent={agent} />
          ) : godStatus === 'booting' ? (
            <PixelPanel variant="default" noPadding style={{
              padding: 16, height: '100%',
              display: 'flex', flexDirection: 'column',
              justifyContent: 'center', alignItems: 'center', gap: 12
            }}>
              <div style={{
                fontFamily: 'var(--cth-font-display)', fontSize: 10, lineHeight: '14px',
                color: 'var(--cth-ink-500)'
              }}>{t('appShell.waking.title')}</div>
              <p style={{ margin: 0, fontSize: 13, textAlign: 'center', color: 'var(--cth-ink-700)' }}>
                {t('appShell.waking.line1', { godName: bootingGodName })}<br />
                {t('appShell.waking.line2')}
              </p>
            </PixelPanel>
          ) : (
            <PixelPanel variant="default" noPadding style={{
              padding: 16, height: '100%',
              display: 'flex', flexDirection: 'column',
              justifyContent: 'center', alignItems: 'center', gap: 12
            }}>
              <div style={{
                fontFamily: 'var(--cth-font-display)', fontSize: 10, lineHeight: '14px',
                color: 'var(--cth-ink-500)'
              }}>{t('appShell.noAgent.title')}</div>
              <p style={{ margin: 0, fontSize: 13, textAlign: 'center', color: 'var(--cth-ink-700)' }}>
                {t('appShell.noAgent.line1')}<br />
                {t('appShell.noAgent.line2')}
              </p>
              <PixelButton variant="secondary" size="md" onClick={() => setAddAgentOpen(true)}>
                <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                  <Icon name="plus" /> {t('agentStrip.addAgent')}
                </span>
              </PixelButton>
            </PixelPanel>
          )}
        </div>
      </div>

      {/* t-498 (Nicolás): Chill mode is always this bottom strip, Pro mode alone gets the
          left column. Gated on the VIEW as well as the skin because the skin catches up
          with the view in an effect, one painted frame late. */}
      {(skin !== 'professional' || !prefersFocusMode) && <AgentStrip config={config} />}
      {/* t-651: a separate expression, deliberately NOT wrapped around the AgentStrip mount
          above — test/t493-stage1-vertical-roster.test.cjs and test/chill-mode.test.cjs both
          source-match that exact literal line to pin Office's render site byte-for-byte. */}
      {(skin !== 'professional' || !prefersFocusMode) && (
        <div style={{ padding: '0 16px 12px' }}><TeamsSidebarSection /></div>
      )}

      {/* t-579 (G6): `onCloseRequested` (main asking to quit) can fire at ANY
          time, including while Settings or Add-agent is already open — nothing
          here ever closed one when the other opened, so under Office all
          three can genuinely be mounted, and visible, together (each keeps its
          own independent boolean). Under Pro they go through the single
          overlay slot: highest priority requested one shows, the rest stay
          requested (their state is untouched) and appear on their own the
          moment they are the only — or highest — one left. Priority mirrors
          today's z-index intent (QuitWarningModal's own comment: must outrank
          every other modal; AddAgentModal's existing 500 already outranks
          SettingsModal's 300). Office is unchanged: all three still render
          independently, exactly as before. */}
      {proView ? (() => {
        const candidates: OverlayCandidate[] = [];
        if (quitWarn) {
          candidates.push({
            id: 'quit', priority: 3,
            node: (
              <QuitWarningModal
                ptyCount={quitWarn.ptyCount}
                closing={closing}
                onCancel={() => {
                  if (closing) cancelClosingTime();
                  window.cth.cancelClose();
                  setQuitWarn(null);
                }}
                onConfirm={async () => { await window.cth.confirmClose(); }}
                onClosingTime={startClosingTime}
              />
            )
          });
        }
        if (addAgentOpen) {
          candidates.push({
            id: 'addAgent', priority: 2,
            node: <AddAgentModal onClose={closeAddAgentReview} config={config} onConfigChange={setConfig} />
          });
        }
        if (pairingDialogTeamId) {
          candidates.push({
            id: 'pairingConfirm', priority: 2,
            node: <PairingConfirmDialog teamId={pairingDialogTeamId} onClose={() => setPairingDialogTeamId(null)} />
          });
        }
        if (settingsOpen) {
          candidates.push({
            id: 'settings', priority: 1,
            node: (
              <SettingsModal
                config={config}
                initialSection={settingsSection}
                onClose={() => { setSettingsOpen(false); setSettingsSection(undefined); }}
              />
            )
          });
        }
        const { shownId } = computeOverlaySlot(candidates);
        const shownModal = candidates.find((c) => c.id === shownId)?.node ?? null;
        return (
          <AppOverlaySlot
            modal={shownModal}
            transients={[
              <CompletionToast key="completion" slotted />,
              <UpdateToast key="update" slotted />
            ]}
          />
        );
      })() : (
        <>
          {addAgentOpen && (
            <AddAgentModal
              onClose={closeAddAgentReview}
              config={config}
              onConfigChange={setConfig}
            />
          )}
          {pairingDialogTeamId && (
            <PairingConfirmDialog teamId={pairingDialogTeamId} onClose={() => setPairingDialogTeamId(null)} />
          )}

          {settingsOpen && (
            <SettingsModal
              config={config}
              initialSection={settingsSection}
              onClose={() => { setSettingsOpen(false); setSettingsSection(undefined); }}
            />
          )}

          {quitWarn && (
            <QuitWarningModal
              ptyCount={quitWarn.ptyCount}
              closing={closing}
              onCancel={() => {
                if (closing) cancelClosingTime();
                window.cth.cancelClose();
                setQuitWarn(null);
              }}
              onConfirm={async () => { await window.cth.confirmClose(); }}
              onClosingTime={startClosingTime}
            />
          )}
        </>
      )}

      {fullscreenAgentId && <FullscreenTerminal config={config} />}
      <RecoverHost />
      {ideOpen && (
        // The fallback mirrors IdePanel's own shell (fixed, inset 0, z 290,
        // cream ground) so the first open paints the panel's canvas at once
        // and the editor lands into it — never a naked flash of the floor.
        <Suspense
          fallback={
            <div style={{
              position: 'fixed', inset: 0, zIndex: 290,
              background: 'var(--cth-cream-100)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontFamily: 'var(--cth-font-ui)', fontSize: 13,
              color: 'var(--cth-ink-500)'
            }}>
              {t('appShell.loadingIde')}
            </div>
          }
        >
          <IdePanel />
        </Suspense>
      )}
      <TaskDetailOverlay />
    </div>
  );
}

/* ── Title-bar glyphs ────────────────────────────────────────────────────────
   Stroke icons on a 16 unit box, inheriting `currentColor` so they follow the
   theme exactly as the pixel set does. They sit beside the OS traffic lights,
   where the pixel identity reads as a blurry asset rather than a decision, so
   Office draws them as strokes, not pixels. Since t-495 they live in
   components/Icon.tsx as the chrome names (`focus-enter`, `focus-exit`,
   `settings`): Office keeps these exact strokes and Professional draws the Lucide
   set, one skin switch in one place instead of one per button. */

/** Four outward corner brackets — enter fullscreen. */
function ExpandGlyph() {
  return <Icon name="focus-enter" />;
}

/** The same brackets turned inward — leave fullscreen. */
function CollapseGlyph() {
  return <Icon name="focus-exit" />;
}

/** A wrench, not a cog: a cog at 18px is a sun's twin, and it sits beside the
 *  theme toggle whose light-mode icon IS a sun. */
function GearGlyph() {
  return <Icon name="settings" />;
}
