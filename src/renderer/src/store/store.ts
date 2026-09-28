import { create } from 'zustand';
import type { AccentColorName } from '@/design/tokens';
import type { AgentCharacterName } from '@/scene/office/characterNames';
import type { ThemeId } from '@/scene/office/themeRegistry';
import type { StatusKind } from '@/components/PixelBadge';
import type { AgentProvider } from '@shared/agentProvider';
import type { HireManifest } from '@shared/hire';
import {
  EMPTY_HIRE_QUEUE,
  clearHireQueue,
  enqueueHires,
  finishCurrentHire,
  type HireReviewQueue
} from '@shared/hireQueue';
import { DEFAULT_ORG_TRIGGER, type WebhookTriggerView } from '@shared/triggers';
import type { OrgTriggerView } from '@shared/redactConfig';
import type { TeamsSnapshot } from '@shared/teamsIpc';
import { isCompactionCommand } from '@shared/providerAutomation';
import { preferredAgentRole } from '@shared/agentRole';
import { isInboxNudge } from '@shared/hiveNudge';
import { refocusAfterRemoval, focusOnLoad, restoreFocus, prefersFocusModeFrom, viewPreferenceToPersist } from './focusMode';
import { chooseRosterSource } from './rosterSource';
import { withWriteFailure } from './queueFailures';
import { replaceRosterSlices } from '@shared/floorPackage';
import i18n from '@/i18n';
import type { PendingAnswerNotice } from '@/components/askMeFlow';

export type ToolKind =
  | 'Read' | 'Edit' | 'Write' | 'Bash' | 'WebFetch' | 'WebSearch'
  | 'Grep' | 'Glob' | 'TodoWrite' | 'MCP';

export type StationKind =
  | 'shelf' | 'terminal' | 'web' | 'board' | 'mailbox' | 'mcp' | 'desk';

export interface BlockReason {
  summary: string;                 // short headline shown on banner
  detail: string;                  // longer explanation
  command?: string;                // verbatim command awaiting confirmation, if any
  actions: Array<{
    label: string;
    kind: 'approve' | 'deny' | 'neutral';
    /** what we'd send to the tmux pane on click */
    send?: string;
  }>;
}

export interface Agent {
  id: string;
  name: string;
  /** which character represents this agent on the floor — an Office one, or a
   *  Knight Rider one when that theme is active (t-499) */
  character: AgentCharacterName;
  accent: AccentColorName;
  /** persistent job / hire one-liner — same string as hive registry `role`.
   *  Live status belongs on `status` / `action`, never here. */
  description: string;
  /** t-634: the disk-derived role caption (fleet.json `profile`, t-620b) for an
   *  agent with no written role — "no written role — 934-line memory, …". Shown
   *  in the role caption's place, in italic, so it never reads as written. LIVE
   *  only, never persisted: main recomputes it from disk every snapshot. */
  profile?: string;
  project: string;
  /** legacy field — populated only for the seeded mock agents */
  tmuxTarget: string;
  cwd: string;
  goal?: string;
  /** User-authored private note shown and edited from the roster-card hover. */
  note?: string;
  status: StatusKind;
  action: string;
  progress: number;
  currentStation?: StationKind;
  carrying?: ToolKind;
  /** latest assistant message, streamed character-by-character in the sidebar */
  recentAssistantText?: string;
  /** epoch ms — used to drive the typewriter so identical strings still re-stream */
  recentTextTs?: number;
  /** populated when status === 'blocked' */
  blockReason?: BlockReason;
  /** present iff this agent has a real PTY in the main process */
  ptyId?: string;
  /** Incremented by Restart & Continue to remount this agent's xterm without
   * changing its durable PTY/session identity. */
  terminalGeneration?: number;
  /** the command being run in the PTY (e.g. 'claude' or 'agy') */
  command?: string;
  /** which agent CLI preset owns this PTY recipe; drives the model picker +
   *  spawn flags. Defaults to 'claude' when unset (legacy agents / inferred
   *  from command). */
  provider?: AgentProvider;
  /** the model this agent runs on (e.g. 'claude-sonnet-4-6[1m]' or 'gemini-3-pro');
   *  drives the model selector + the --model arg used when (re)spawning the agent */
  model?: string;
  /** Claude account (profile id in config.claudeProfiles, t-480). Unset = the
   *  default account. Kept apart from `command`, so no picker can drop it. */
  account?: string;
  /** the last prompt the user submitted to this agent in Claude Code —
   *  shown on the floor as a card above the seated avatar */
  lastPrompt?: string;
  /** the orchestrator ("god") agent — seated in Michael's room, runs the floor */
  isGod?: boolean;
  /** Michael's prep assistant — send-only; enriches prompts and forwards them to
   *  the god. Excluded from broadcast fan-out and from the restorable-dead sweep. */
  isAssistant?: boolean;
  /** The human has this agent 1:1 and Michael has been told to leave it alone.
   *  Mirrors `RegistryAgent.onHold`; main owns the record, this is the copy the
   *  title bar renders from. */
  onHold?: boolean;
  /** When git isolation is enabled, the dedicated worktree path the agent runs
   *  in (its own `agent/<id>` branch); undefined for shared-cwd agents. */
  worktreePath?: string;
  /** Live context size of the agent's Claude session (tokens), polled from its
   *  transcript. Drives the context gauge on the agent card. */
  contextTokens?: number;
  /** The context-window limit assumed for this agent's model (tokens). */
  contextLimit?: number;
  /** t-392c: set while the agent runs degraded (its hook bridge is missing or deaf), from
   *  hive:degraded; cleared by its first readable hook event. LIVE only, never persisted. */
  degraded?: { reason: string; message: string };
  /** True once this agent's terminal was closed. Archived agents are retained
   *  (in the store's `archivedAgents` list + the hive registry) but flagged and
   *  kept off the floor; only live-PTY agents are 'active'. */
  archived?: boolean;
  /** Hive protocol to TYPE into this agent's TUI as its first turn, set at spawn
   *  for `seedDelivery:'type-into-tui'` providers (Crush) whose bare TUI rejects a
   *  positional seed. useHive types it once after boot-grace then clears it.
   *  Ephemeral spawn state — not persisted. (ondev-b) */
  seedPrompt?: string;
}

export interface FeedEntry {
  agentId: string;
  text: string;
  ts: number;
}

/** A message the user has parked for an agent while its terminal was busy.
 *  Queued messages are drained one at a time when the agent next goes idle (see
 *  useHive's flush loop). */
export interface QueuedMessage {
  id: string;
  text: string;
  /** epoch ms the message was queued — drives ordering and the "queued 2m ago" hint */
  ts: number;
  /** Slack-originated: thread coordinates so the office can reply in-thread. */
  slack?: { channel: string; thread_ts: string };
  /** Optional override for the text actually typed into the agent's PTY. When set,
   *  the drain submits THIS instead of `text`, while UI/card surfaces keep using
   *  `text`. Used by Slack-origin work to carry the autonomy preamble to god's
   *  prompt without polluting the human-readable kanban card title (= raw `text`). */
  instruction?: string;
  /** User clicked "send now" while floor-wide auto-delivery was paused. Bypasses
   *  ONLY the pause gate in the drain loop — idle/draft/picker safety still hold,
   *  so it delivers the moment the terminal is actually free. */
  manual?: boolean;
  /** Delivery-time precondition, re-checked by the drain immediately before the
   *  message is typed; a message whose precondition no longer holds is DROPPED
   *  rather than deferred (deferring would park it at the queue head forever and
   *  starve everything behind it).
   *
   *  Exists because a queued message is evaluated at enqueue time but delivered
   *  an arbitrary interval later, and some messages are only worth sending if the
   *  world they described still exists. 'inbox-nonempty' is the inbox-wake nudge:
   *  the agent can drain its whole inbox in the same turn the nudge was queued
   *  from, and delivering it afterwards costs a full turn to discover nothing is
   *  there. Declarative (a string, not a closure) so it survives persistQueues. */
  precondition?: 'inbox-nonempty';
    /** Token count captured when a /compact was enqueued for this agent, carried
   *  through to the point of successful delivery so the "already compacted at
   *  N tokens" latch (see useHive) can be written there instead of at enqueue
   *  time. Enqueue time is too early: a /compact stuck behind an undeliverable
   *  status would otherwise latch out every future compact attempt for a
   *  compaction that never actually happened. */
  compactUsed?: number;
  /** t-751: PTY writes of this message that failed, in any launch (persisted with the queue, so the drain's
   *  MAX_SEND_ATTEMPTS is reached even when each failure kills the agent and the app restarts). */
  failedWrites?: number;
}

// 'files' retired in v0.3.4 (the per-agent IDE button superseded it) — a
// persisted 'files' selection falls back to 'terminal' on load. 'git' added in
// v0.3.4: at-a-glance branch/status/log without opening the IDE.
export type SidebarTab = 'terminal' | 'messages' | 'traces' | 'git';

/** Lifecycle of the god agent ("Michael") bootstrap on launch.
 *  'booting' until his PTY is confirmed live, then 'ready' (or 'failed' if the
 *  spawn errored). The empty-floor UI shows a loader while 'booting' so users
 *  don't see the "add agent" prompt before Michael has clocked in. */
export type GodStatus = 'booting' | 'ready' | 'failed';

interface State {
  agents: Agent[];
  /** Agents whose terminal was closed — retained + flagged, kept off the active
   *  roster/floor. The hive registry retains them durably; this mirrors them for
   *  the renderer's "Archived" view. */
  archivedAgents: Agent[];
  /** Workers from the previous session whose terminal died with the app (quit /
   *  crash). Kept with their full spawn recipe (id, cwd, model, command) so the
   *  user can one-click respawn them with the SAME agent id — memory, inbox and
   *  registry entry reattach by themselves. God/assistant are excluded (they
   *  auto-respawn). */
  restorableAgents: Agent[];
  selectedId: string | null;
  feeds: Record<string, string[]>;
  addAgentOpen: boolean;
  /** t-651: null until the first `teamsSnapshot()`/`teams:changed` arrives, or when
   *  `teams.enabled` is off — the sidebar/Settings panel render nothing in either case. */
  teamsSnapshot: TeamsSnapshot | null;
  /** The team_id whose PairingConfirmDialog is open (Trust clicked, or an inbound pairing
   *  request selected), or null when no dialog is open. */
  pairingDialogTeamId: string | null;
  fullscreenAgentId: string | null;
  /** Does the user work in focus mode by default? Persisted as a boolean, and
   *  written ONLY by an explicit toggle. Kept in the store rather than read once
   *  at construction because the roster arrives after the store does. */
  prefersFocusMode: boolean;
  /** Absolute path queued for the IDE to open on next mount. Consumed-and-cleared
   *  by IdePanel, which routes it the same way a tree click would (Monaco for
   *  source, preview for markdown, the viewer for images). */
  ideInitialFile: string | null;
  /** Whether the full-window IDE panel (file manager + Monaco editor + git diff)
   *  is open. Toggled from the title-bar IDE button; a global feature surface,
   *  independent of the per-agent sidebar Files/Git tabs. */
  ideOpen: boolean;
  /** WHICH agent the IDE was opened FOR — set by whoever opens it.
   *
   *  The IDE used to infer its workspace purely from `selectedId`, which is a
   *  guess that is usually right and occasionally wrong: `setFullscreen` puts an
   *  agent's terminal on screen WITHOUT selecting it, so hitting IDE from a
   *  fullscreen terminal could open a different agent's directory than the one
   *  being looked at. That was invisible while the title said only "IDE" and the
   *  folder name; it becomes a flatly wrong agent NAME once the title names one.
   *  Callers therefore state their intent, and `selectedId` stays as the
   *  fallback for anything that genuinely has no particular agent in mind. */
  ideAgentId: string | null;
  sidebarWidth: number;
  sidebarTab: SidebarTab;
  godStatus: GodStatus;
  /** Per-agent outgoing message queue (agent id → messages awaiting delivery).
   *  Lets the user keep "talking" to a busy agent: messages park here and are
   *  drained to the terminal one-by-one once the agent is free. */
  messageQueues: Record<string, QueuedMessage[]>;
  /** Per-agent tool-call count this session — a lightweight activity/usage proxy
   *  shown in the command center (interactive sessions don't expose billed $). */
  toolCounts: Record<string, number>;
  bumpToolCount: (id: string) => void;
  setGodStatus: (status: GodStatus) => void;
  select: (id: string) => void;
  updateAgent: (id: string, patch: Partial<Agent>) => void;
  /** Copy durable hive roles onto roster descriptions (and the reverse is a
   *  no-op when the roster already has a real job string). */
  syncDescriptionsFromRoles: (roles: Record<string, string>) => void;
  /** t-634: fold the fleet.json disk-derived profile captions onto the live
   *  roster (agents only — the snapshot is live-only). An agent absent from
   *  `rows` (it gained a written role, or left the live fleet) has its profile
   *  cleared. No-op when nothing changed, so a slow poll costs no re-renders. */
  syncProfilesFromFleet: (rows: Array<{ id: string; profile?: string }>) => void;
  /** Persist a display-name change to both the hive registry and renderer roster.
   *  The agent id and all id-derived paths remain unchanged. */
  renameAgent: (id: string, name: string) => Promise<{ ok: boolean; error?: string }>;
  setAgentNote: (id: string, note: string) => void;
  pushFeed: (id: string, line: string) => void;
  addAgent: (agent: Agent) => void;
  removeAgent: (id: string) => void;
  /** Archive an agent (its terminal was closed): move it from the active roster
   *  into `archivedAgents` with its PTY cleared. Retained + flagged, NOT deleted. */
  archiveAgent: (id: string) => void;
  /** Permanently forget an archived agent (drops the renderer entry only; the
   *  hive registry keeps its record). */
  removeArchivedAgent: (id: string) => void;
  /** t-549: the agent Recover should open for (a restore whose folder is gone, from the
   *  ARCHIVED list or voice); null = none. RecoverHost (App root) renders it. */
  recoverRequest: Agent | null;
  requestRecover: (agent: Agent | null) => void;
  /** t-496: delete an agent outright, from the floor, the archive and the
   *  restorable list. Called only after main has deleted its record. */
  deleteAgent: (id: string) => void;
  /** Drop one agent from the restorable list (it was respawned or dismissed). */
  removeRestorableAgent: (id: string) => void;
  /** Floor import, stage 1 (t-477): add agents from a package as RESTORABLE — dormant
   *  records with no PTY, brought up by the existing restore flow. Merge only: an
   *  id already on this floor (live, archived or restorable) is never touched.
   *  Returns the ids actually added; nothing to add = no write at all. */
  importRestorableAgents: (agents: Agent[]) => string[];
  /** Floor Replace (t-477 stage 2): the imported agents become the dormant floor
   *  and every current dormant agent moves to the archive — retained, never
   *  deleted (replaceRosterSlices). Live agents are never touched; the caller
   *  refuses a Replace while anyone but god/the assistant is live, and writes the
   *  pre-restore backup BEFORE calling this. */
  replaceRestorableAgents: (agents: Agent[]) => { added: string[]; archived: string[]; superseded: string[] };
  reorderAgents: (fromId: string, toId: string) => void; // move agent fromId into toId's slot (AgentStrip drag-reorder) and persist the new order
  /** One-shot request to open a Command-Center tab (e.g. clicking the office
   *  task board → 'tasks'). `seq` makes repeated identical requests distinct. */
  ccTabRequest: { tab: string; seq: number } | null;
  requestCommandCenterTab: (tab: string) => void;
  /** Jump to one of the god's Command Center tabs from ANYWHERE in the app —
   *  the single call every "take me to Michael's tab X" site should share
   *  (t-493's Pro nav rail; TaskDetailOverlay's assign and SetupPanel's
   *  askMichael can both switch to this instead of hand-rolling the sequence).
   *  Guards internally against no god running (a safety net, a no-op), but a
   *  CALLER whose control can be clicked with no god live must disable that
   *  control itself — a click that silently does nothing is worse than one
   *  that cannot be made. */
  openGodTab: (tab: string) => void;
  /** The task whose detail overlay is open (rendered app-wide over the office
   *  floor — the card content grows: contracts, deps, the human Q&A trail). */
  taskDetailId: string | null;
  openTaskDetail: (id: string) => void;
  closeTaskDetail: () => void;
  /** t-895: the machine an offload was started FOR, when the operator started it from a peer
   *  card in the Teams sidebar instead of from the card itself. The dialog is hosted once, by
   *  TaskDetailOverlay; this is how the other entry point reaches it without a second copy. */
  offloadTo: string | null;
  startOffload: (cardId: string, peerId: string) => void;
  clearOffload: () => void;
  /** One-shot prefill for the Command Center's dispatch box (a task detail's
   *  "assign" from anywhere in the app). seq-keyed like ccTabRequest. */
  dispatchSeedRequest: { text: string; seq: number } | null;
  requestDispatchSeed: (text: string) => void;
  /** t-559 S5 (Pro): the agent an Agents-page card's Prompt opened. Esc and that agent's
   *  "‹ Agents" button go back to the page while it is the one in focus. Null otherwise. */
  agentsPageReturn: string | null;
  /** t-559 S5: one-shot "focus this agent's composer" (seq-keyed like ccTabRequest). The
   *  composer clears it once it has taken focus, so it can never fire again later. */
  composerFocusRequest: { agentId: string; seq: number } | null;
  /** t-559 S5: an Agents-page card's Prompt. Opens the agent (select + focus mode), asks its
   *  composer to take focus, and remembers to come back to the page. */
  openAgentFromAgentsPage: (id: string) => void;
  /** t-559 S5: back to the Agents page (god's monitor tab), forgetting the return. */
  returnToAgentsPage: () => void;
  /** t-559 S5: the composer took focus for request `seq`; clear it (only that request). */
  consumeComposerFocus: (seq: number) => void;
  /** Unsent ASK ME answer drafts, keyed by task id — so switching tabs (which
   *  unmounts the ask-me view) doesn't eat a half-typed answer. */
  answerDrafts: Record<string, string>;
  setAnswerDraft: (taskId: string, text: string) => void;
  /** t-774 (Ryan H3): answers that ARE saved on their card while the god was never told,
   *  so the card is still blocked. Kept here rather than in AskMeTab because that view
   *  unmounts on ordinary navigation, and by then the card has an answer — it no longer
   *  shows as waiting, so this record is the ONLY remaining trace of a permanently
   *  blocked task. Keyed by task id, removed only on confirmed delivery.
   *
   *  Bounded to the session on purpose: surviving a restart would mean marking the
   *  humanQA entry itself, which is a schema the god also reads. That is a decision for
   *  god, not something to slip in here. */
  pendingAnswerNotices: Record<string, PendingAnswerNotice>;
  rememberAnswerNotice: (notice: PendingAnswerNotice) => void;
  forgetAnswerNotice: (taskId: string) => void;
  /** Unsent composer drafts, per agent — so switching agents (which remounts the
   *  composer) doesn't eat what the user was typing. */
  drafts: Record<string, string>;
  setDraft: (agentId: string, text: string) => void;
  /** Mirror of config.freeflowEnabled so the composer can show/hide the Free Flow
   *  mic button reactively (set by App on config load and by Settings on save). */
  freeflowEnabled: boolean;
  setFreeflowEnabled: (on: boolean) => void;
  /** Mirror of `!!config.groqApiKey` — boolean presence ONLY; the key value never
   *  enters the store. Lets the composer show the voice button disabled (with a
   *  "add a Groq key" tooltip) instead of hiding it. Set by App on config load and
   *  by Settings on save. */
  hasGroqKey: boolean;
  setHasGroqKey: (has: boolean) => void;
  /** Mirror of BYOK OpenAI key presence (boolean only — the key lives in the main
   *  secret broker, never the store). Gates the Realtime Michael voice toggle the
   *  way hasGroqKey gates the Free Flow mic. Set by App on load via
   *  window.cth.realtimeHasOpenAiKey(). */
  hasOpenAiKey: boolean;
  setHasOpenAiKey: (has: boolean) => void;
  /** Mirror of the active office theme (set by App on config load + by Settings
   *  on switch). OfficeFloor depends on this and rebuilds the scene on change. */
  officeTheme: ThemeId;
  setOfficeTheme: (theme: ThemeId) => void;
  /** Mirror of config.webhookTriggers — the inbound HTTP endpoints. Webhooks are
   *  editable from BOTH Settings → Connections and the Triggers tab, so neither
   *  surface keeps its own copy: both render off this list and both call the
   *  setter after persisting, and the other one repaints without a refetch.
   *  Seeded by App from getConfig() (main deep-fills the field on every read).
   *
   *  t-787: it holds NO secrets. It used to, on the reasoning that "a secret is what
   *  the UI has to show for reveal/copy to mean anything" — but main now answers every
   *  webhook door with `hasSecret` instead, so the list carries presence and the one
   *  secret a renderer may legitimately hold lives in `mintedWebhookSecrets` below. */
  webhookTriggers: WebhookTriggerView[];
  setWebhookTriggers: (list: WebhookTriggerView[]) => void;
  /**
   * Secrets THIS renderer minted, by endpoint id — the only place a webhook secret may
   * live on this side. Main never hands one back, so without this the operator could not
   * copy the secret that was just generated for them. In memory only: it does not survive
   * a reload, is never persisted or logged, and no other session can see it. That is what
   * "shown once, when it is generated" means here.
   */
  mintedWebhookSecrets: Record<string, string>;
  rememberMintedSecret: (id: string, secret: string) => void;
  /**
   * WHAT IS ON DISK — never the key. Peer messaging between teammates' clone nodes.
   *
   * t-829: this was `OrgTriggerConfig`, whose `apiKey: string` was carrying TWO different facts —
   * what main has stored, and what the operator is typing right now. That conflation is what made
   * every echo ambiguous (Angela's O2 on t-825): a payload without the key could mean "no key is
   * stored" or "this transport does not carry keys", and one slot had to answer both. They are
   * two fields now: presence lives here, the typed value in `enteredOrgKey`.
   *
   * With `org:getTrigger`, `org:setTrigger` and `config:get` all answering `OrgTriggerView`, there
   * is exactly ONE shape in play, so nothing needs reconciling — the t-825 mirror is deleted
   * rather than kept as a no-op that would imply a second shape still exists.
   */
  orgTrigger: OrgTriggerView;
  setOrgTrigger: (view: OrgTriggerView) => void;
  /**
   * The organisation key THIS renderer holds, because the operator typed it here — the only place
   * one may live on this side, exactly like `mintedWebhookSecrets` above.
   *
   * In memory only: it does not survive a reload, is never persisted or logged, and no other
   * session can see it. Main answers every org door with presence, so after a reload the operator
   * sees THAT a key is set and can replace it, never read it back. That is what "shown once"
   * means for a key that is TYPED rather than generated.
   */
  enteredOrgKey: string;
  setEnteredOrgKey: (key: string) => void;
  /** t-588s S2: mirrors config.slackEnabled. Slack messages land in the same trigger
   *  ledger, so the history (and the Inbox's Outside row) shows once Slack is on. */
  slackEnabled: boolean;
  setSlackEnabled: (on: boolean) => void;
  /** Park a message for an agent. Returns nothing; the flush loop delivers it.
   *  `meta.instruction`, when set, is what gets typed into the PTY instead of
   *  `text` (UI/card surfaces still show `text`). */
    enqueueMessage: (agentId: string, text: string, meta?: { slack?: { channel: string; thread_ts: string }; instruction?: string; precondition?: QueuedMessage['precondition']; compactUsed?: number }) => void;
  /** Drop a single queued message (user removed it, or it was just delivered). */
  removeQueuedMessage: (agentId: string, messageId: string) => void;
  /** t-751: count one failed PTY write on the message (persisted); at `max` it is dropped. */
  recordQueuedWriteFailure: (agentId: string, messageId: string, max: number) => { attempts: number; dropped: boolean };
  /** "Send now" while floor auto-delivery is paused: marks the message manual
   *  (drain bypasses the pause gate for it) and moves it to the queue front. */
  releaseQueuedMessage: (agentId: string, messageId: string) => void;
  /** Clear an agent's entire pending queue. */
  clearQueue: (agentId: string) => void;
  setAddAgentOpen: (open: boolean) => void;
  setTeamsSnapshot: (snapshot: TeamsSnapshot | null) => void;
  setPairingDialogTeamId: (teamId: string | null) => void;
  /** Validated manifests waiting for one-at-a-time human review. */
  hireQueue: HireReviewQueue;
  enqueuePendingHires: (manifests: readonly HireManifest[]) => void;
  finishPendingHire: () => void;
  clearPendingHires: () => void;
  setFullscreen: (id: string | null) => void;
  /** Move focus mode WITHOUT touching the preference. For the paths that re-home
   *  a focused agent that went away: the app is following the user, not being
   *  told what the user wants. `setFullscreen` is the explicit toggle. */
  refocusFullscreen: (id: string | null) => void;
  /** Re-apply the persisted preference now that the roster has changed. */
  restoreFocusMode: () => void;
  /** t-730: write down the view preference a profile has only implicitly, once
   *  `config` proves onboarding is done. Pro is the default, so "never chose" and
   *  "works in Pro" are one state stored as nothing — and the first frame cannot
   *  tell that apart from a fresh install. No-op when a choice already exists. */
  materializeViewPreference: (onboardingComplete: boolean) => void;
  /** t-498: choose the VIEW — 'pro' (focus mode) or 'chill' (the classic floor) —
   *  from a control that has no agent in hand (Settings → Default view). Goes
   *  through `setFullscreen`, the explicit toggle; the skin follows (App.tsx). */
  setViewMode: (mode: 'pro' | 'chill') => void;
  /** Open an absolute path in the IDE — the ONE way to show a file.
   *
   *  v0.4.5 removed a second, worse file surface (a fullscreen overlay wrapping
   *  a bare Monaco). It could not scroll, had no tabs, no tree, and no git, and
   *  every file it opened was one click from "open in IDE" anyway. Everything
   *  that used to open it now comes here, so there is exactly one editor to fix
   *  when an editor bug shows up. */
  openFileInIde: (absPath: string) => void;
  /** Open/close the IDE. `agentId` names the agent whose workspace it should
   *  show; omit it only when the caller truly has no specific agent (the IDE
   *  then falls back to the selection and says so in its title). */
  setIdeOpen: (open: boolean, agentId?: string | null) => void;
  setIdeInitialFile: (path: string | null) => void;
  setSidebarWidth: (px: number) => void;
  setSidebarTab: (tab: SidebarTab) => void;
  /** Drop persisted agents whose PTY is no longer alive in the main process.
   *  Called once at startup so a renderer reload (e.g. after the laptop sleeps)
   *  restores still-running agents and only removes truly-dead ones. */
  reconcileWithLivePtys: (livePtyIds: string[]) => void;
}

const LS_SIDEBAR_WIDTH = 'cth.sidebarWidth';
const LS_SIDEBAR_TAB = 'cth.sidebarTab';
const LS_AGENTS = 'cth.agents';
const LS_ARCHIVED = 'cth.archivedAgents';
const LS_RESTORABLE = 'cth.restorableAgents';
const LS_SELECTED = 'cth.selectedId';
const LS_QUEUES = 'cth.messageQueues';
/** Which hive this origin's roster keys were last written for. See rosterSource.ts. */
const LS_ROSTER_HOME = 'cth.rosterHome';
const LS_FOCUS_MODE = 'cth.prefersFocusMode';

// Fields that are large or transient — not worth persisting across reloads.
// contextTokens/contextLimit describe a LIVE session; persisting them showed a
// dead session's context gauge after a restart until the poll caught up.
// t-634: profile is main's disk-derived caption, recomputed every fleet snapshot
// — a persisted copy would go stale within the hour.
type PersistedAgent = Omit<Agent, 'profile' | 'recentAssistantText' | 'recentTextTs' | 'blockReason' | 'contextTokens' | 'contextLimit' | 'seedPrompt' | 'degraded'>;

// ─── The roster mirror ──────────────────────────────────────────────────────
//
// localStorage is partitioned by ORIGIN, and the two ways this app runs do not
// share one: `npm run dev` serves the renderer from http://localhost:5173, a
// packaged build loads it from file://. So the roster — agents, their private
// notes, worktree paths, archived entries, parked queues — was invisible to
// whichever of the two you were not currently in, even though the hive on disk
// (sessions, memory, inboxes, tasks) was shared and intact the whole time.
//
// So we also mirror it to <harnessHome>/roster.json, which both sides reach by
// path. localStorage keeps being written byte-for-byte as before: it is the
// fallback when there is no file yet, and a standing backup afterwards. Main
// keeps every previous version of the file under roster-backups/.
const fileRoster = (() => {
  try { return window.cth?.rosterReadSync?.() ?? null; } catch { return null; }
})();

/** Which hive we are opening, and which one this origin's localStorage was last
 *  written for. Both read synchronously, for the same reason the roster is: the
 *  store is built at module load, so an async answer would arrive too late. */
const currentHome = (() => {
  try { return window.cth?.harnessHomeSync?.() ?? null; } catch { return null; }
})();
const storedHome = (() => {
  try { return window.localStorage.getItem(LS_ROSTER_HOME); } catch { return null; }
})();

const { useFileRoster, useLocalFallback } = chooseRosterSource({
  fileRoster,
  currentHome,
  storedHome
});

/** Claim this origin's roster keys for the hive we just opened. Written even
 *  when nothing loaded: from here on localStorage describes THIS hive, so the
 *  next hive we open knows not to adopt it. */
try {
  if (currentHome) window.localStorage.setItem(LS_ROSTER_HOME, currentHome);
} catch { /* noop */ }

/** The renderer's running copy of what should be on disk. Kept as a mutable
 *  mirror updated slice-by-slice rather than read back out of the store, because
 *  every persist* call happens INSIDE a zustand `set()` — `getState()` there
 *  still returns the pre-update state, so a snapshot built that way would
 *  reliably be one edit stale. */
const rosterMirror: {
  agents: PersistedAgent[];
  archived: PersistedAgent[];
  restorable: PersistedAgent[];
  queues: Record<string, QueuedMessage[]>;
  selectedId: string | null;
} = { agents: [], archived: [], restorable: [], queues: {}, selectedId: null };

let rosterFlush: ReturnType<typeof setTimeout> | null = null;

function flushRosterNow(): void {
  if (rosterFlush) { clearTimeout(rosterFlush); rosterFlush = null; }
  try {
    void window.cth?.rosterWrite?.({
      version: 1,
      savedAt: new Date().toISOString(),
      agents: rosterMirror.agents,
      archived: rosterMirror.archived,
      restorable: rosterMirror.restorable,
      queues: rosterMirror.queues,
      selectedId: rosterMirror.selectedId
    });
  } catch { /* the file is a mirror — localStorage already took the write */ }
}

/** Coalesce a burst of persist* calls into one disk write. Agent edits arrive in
 *  clusters (spawn writes agents + selection + queues in the same tick). */
function scheduleRosterFlush(): void {
  if (rosterFlush) return;
  rosterFlush = setTimeout(flushRosterNow, 500);
}

// Don't let a quit inside the debounce window drop the last edit. localStorage
// would still have it, but only for THIS origin — and the whole point is that
// the other origin can read it too.
try {
  window.addEventListener('beforeunload', flushRosterNow);
} catch { /* not a browser context (unit tests) */ }

function slimAgents(agents: Agent[]): PersistedAgent[] {
  return agents.map(({ profile, recentAssistantText, recentTextTs, blockReason, contextTokens, contextLimit, seedPrompt, degraded, ...rest }) => {
    void profile; void recentAssistantText; void recentTextTs; void blockReason; void contextTokens; void contextLimit; void seedPrompt; void degraded;
    return rest;
  });
}

function persistAgents(agents: Agent[], selectedId: string | null): void {
  const slim = slimAgents(agents);
  try {
    window.localStorage.setItem(LS_AGENTS, JSON.stringify(slim));
    window.localStorage.setItem(LS_SELECTED, selectedId ?? '');
  } catch { /* noop */ }
  rosterMirror.agents = slim;
  rosterMirror.selectedId = selectedId;
  scheduleRosterFlush();
}

/** Run-state an agent recomputes from its live pty on every reload. A patch made
 *  only of these is not worth a localStorage write; anything else is. Listed as
 *  the volatile set rather than the durable set on purpose — a new durable field
 *  then persists by default instead of being silently dropped. */
const VOLATILE_AGENT_FIELDS = new Set<keyof Agent>([
  'status', 'action', 'progress', 'currentStation', 'carrying',
  'recentAssistantText', 'recentTextTs', 'blockReason',
  'contextTokens', 'contextLimit', 'lastPrompt'
]);

function touchesDurableAgentField(patch: Partial<Agent>): boolean {
  return Object.keys(patch).some((k) => !VOLATILE_AGENT_FIELDS.has(k as keyof Agent));
}

/** The persisted list for one slice: the shared file when it has a roster,
 *  otherwise this origin's localStorage — but only when that localStorage was
 *  written for this hive. Returns [] on anything malformed. */
function persistedSlice(
  key: string,
  fromFile: unknown[] | undefined
): PersistedAgent[] {
  if (useFileRoster) return Array.isArray(fromFile) ? (fromFile as PersistedAgent[]) : [];
  if (!useLocalFallback) return [];
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PersistedAgent[]) : [];
  } catch {
    return [];
  }
}

function loadPersistedAgents(): Agent[] {
  try {
    const parsed = persistedSlice(LS_AGENTS, fileRoster?.agents);
    if (!parsed.length) return [];
    // Reset volatile run-state; the PTY stream / mock loop will repopulate it.
    return parsed.map((a) => ({
      ...a,
      progress: 0,
      status: 'idle',
      action: 'reconnecting…',
      currentStation: 'desk',
      carrying: undefined,
      recentTextTs: Date.now(),
    }));
  } catch {
    return [];
  }
}

function persistArchived(archived: Agent[]): void {
  const slim = slimAgents(archived);
  try {
    window.localStorage.setItem(LS_ARCHIVED, JSON.stringify(slim));
  } catch { /* noop */ }
  rosterMirror.archived = slim;
  scheduleRosterFlush();
}

function loadPersistedArchived(): Agent[] {
  try {
    const parsed = persistedSlice(LS_ARCHIVED, fileRoster?.archived);
    if (!parsed.length) return [];
    // Archived agents have no live process — force the flag + clear run-state.
    return parsed.map((a) => ({
      ...a,
      archived: true,
      status: 'idle',
      ptyId: undefined,
      carrying: undefined,
      currentStation: undefined
    }));
  } catch {
    return [];
  }
}

function persistRestorable(restorable: Agent[]): void {
  // Keeps contextTokens/contextLimit, unlike the other two: a restorable entry
  // is a spawn recipe for a session that has not been re-entered yet, so its
  // last known context size is still meaningful.
  const slim: PersistedAgent[] = restorable.map(({ recentAssistantText, recentTextTs, blockReason, seedPrompt, ...rest }) => {
    void recentAssistantText; void recentTextTs; void blockReason; void seedPrompt;
    return rest;
  });
  try {
    window.localStorage.setItem(LS_RESTORABLE, JSON.stringify(slim));
  } catch { /* noop */ }
  rosterMirror.restorable = slim;
  scheduleRosterFlush();
}

function loadPersistedRestorable(): Agent[] {
  try {
    const parsed = persistedSlice(LS_RESTORABLE, fileRoster?.restorable);
    if (!parsed.length) return [];
    // No live process — clear run-state; the spawn recipe fields are what matter.
    return parsed.map((a) => ({
      ...a,
      status: 'idle',
      carrying: undefined,
      currentStation: undefined
    }));
  } catch {
    return [];
  }
}

function persistQueues(queues: Record<string, QueuedMessage[]>): void {
  try {
    // Only keep non-empty queues so the key stays small.
    const slim: Record<string, QueuedMessage[]> = {};
    for (const [id, q] of Object.entries(queues)) if (q.length) slim[id] = q;
    window.localStorage.setItem(LS_QUEUES, JSON.stringify(slim));
    rosterMirror.queues = slim;
    scheduleRosterFlush();
  } catch { /* noop */ }
}

function loadPersistedQueues(): Record<string, QueuedMessage[]> {
  try {
    const parsed = useFileRoster
      ? (fileRoster?.queues as Record<string, QueuedMessage[]> | undefined)
      : useLocalFallback
        ? JSON.parse(window.localStorage.getItem(LS_QUEUES) ?? 'null') as Record<string, QueuedMessage[]> | null
        : null;
    if (!parsed || typeof parsed !== 'object') return {};
    // Defensively keep only well-formed entries.
    const out: Record<string, QueuedMessage[]> = {};
    for (const [id, q] of Object.entries(parsed)) {
      if (Array.isArray(q)) {
        out[id] = q.filter((m) => m && typeof m.text === 'string' && typeof m.id === 'string');
      }
    }
    return out;
  } catch {
    return {};
  }
}

function loadPersistedSelectedId(agents: Agent[]): string | null {
  try {
    const id = useFileRoster
      ? fileRoster?.selectedId
      : useLocalFallback ? window.localStorage.getItem(LS_SELECTED) : null;
    return id && agents.some((a) => a.id === id) ? id : (agents[0]?.id ?? null);
  } catch {
    return agents[0]?.id ?? null;
  }
}
const initialSidebarWidth = (() => {
  try {
    const v = window.localStorage.getItem(LS_SIDEBAR_WIDTH);
    const n = v ? parseInt(v, 10) : NaN;
    if (!Number.isNaN(n) && n >= 320 && n <= 1200) return n;
  } catch { /* noop */ }
  return 420;
})();
const initialSidebarTab: SidebarTab = (() => {
  try {
    const v = window.localStorage.getItem(LS_SIDEBAR_TAB);
    if (v === 'terminal' || v === 'messages' || v === 'traces' || v === 'git') return v;
  } catch { /* noop */ }
  return 'terminal';
})();

/** Does the user want focus mode as their default view?
 *
 *  Persisted as a BOOLEAN, deliberately not as the focused agent's id. The id is
 *  meaningless across a restart: that agent may have been closed, or its PTY may
 *  not come back, and restoring a stale one lands us straight in the dangling
 *  reference `refocusAfterRemoval` exists to prevent. The preference is "I work
 *  in focus mode", so on load we resolve it against whoever is selected now.
 *  t-498: focus mode is the default — never set means focus; only the '0' an
 *  explicit exit writes keeps the user in chill mode (see prefersFocusModeFrom). */
const initialPrefersFocusMode = (() => {
  try {
    return prefersFocusModeFrom(window.localStorage.getItem(LS_FOCUS_MODE));
  } catch { /* noop */ }
  return prefersFocusModeFrom(null);
})();


const initialAgents = loadPersistedAgents();
const initialArchivedAgents = loadPersistedArchived();
const initialRestorableAgents = loadPersistedRestorable();
const initialSelectedId = loadPersistedSelectedId(initialAgents);
const initialQueues = loadPersistedQueues();

// Prime the mirror with whatever we just loaded, so a later persist of ONE slice
// writes a complete file rather than blanking the slices it didn't touch.
rosterMirror.agents = slimAgents(initialAgents);
rosterMirror.archived = slimAgents(initialArchivedAgents);
rosterMirror.restorable = slimAgents(initialRestorableAgents);
rosterMirror.queues = initialQueues;
rosterMirror.selectedId = initialSelectedId;

// First run with the file: seed it from this origin's localStorage. Only when
// there is something to seed — writing an empty file here would hand a blank
// roster to the other side, which is precisely the outcome being designed out.
if (useLocalFallback && rosterMirror.agents.length + rosterMirror.archived.length + rosterMirror.restorable.length > 0) {
  scheduleRosterFlush();
}

let queuedSeq = 0;
/** Process-unique id for a queued message (timestamp + counter avoids collisions
 *  when several are queued within the same millisecond). */
function newQueuedId(): string {
  queuedSeq += 1;
  return `q-${Date.now()}-${queuedSeq}`;
}

export const useStore = create<State>((set, get) => ({
  agents: initialAgents,
  archivedAgents: initialArchivedAgents,
  restorableAgents: initialRestorableAgents,
  recoverRequest: null, // t-549
  selectedId: initialSelectedId,
  feeds: {},
  addAgentOpen: false,
  teamsSnapshot: null,
  pairingDialogTeamId: null,
  ccTabRequest: null,
  requestCommandCenterTab: (tab) =>
    set((s) => ({ ccTabRequest: { tab, seq: (s.ccTabRequest?.seq ?? 0) + 1 } })),
  // t-493: select() CLEARS ccTabRequest (see select() below), so the request
  // must be set LAST — reordering this silently drops it and the click lands
  // on Michael's plain 'terminal' tab instead, with no error anywhere.
  openGodTab: (tab) => {
    const s = get();
    const god = s.agents.find((a) => a.isGod);
    if (!god) return;
    s.select(god.id);
    s.setFullscreen(god.id);
    s.requestCommandCenterTab(tab);
  },
  fullscreenAgentId: focusOnLoad(initialPrefersFocusMode, initialSelectedId),
  prefersFocusMode: initialPrefersFocusMode,
  ideInitialFile: null,
  ideOpen: false,
  ideAgentId: null,
  sidebarWidth: initialSidebarWidth,
  sidebarTab: initialSidebarTab,
  godStatus: 'booting',
  messageQueues: initialQueues,
  toolCounts: {},
  bumpToolCount: (id) =>
    set((s) => ({ toolCounts: { ...s.toolCounts, [id]: (s.toolCounts[id] ?? 0) + 1 } })),
  setGodStatus: (status) => set({ godStatus: status }),
  select: (id) => set((s) => { persistAgents(s.agents, id); return { selectedId: id, ccTabRequest: null }; }),
  updateAgent: (id, patch) =>
    set((s) => {
      // t-514 F1: a patch that changes nothing is a no-op, and returning the SAME
      // state means zustand notifies nobody. The pty parser sends
      // {status:'working'} on every stream chunk while an agent runs; each one
      // used to mint a new agents array and re-render every s.agents subscriber
      // (FullscreenTerminal, App, the roster, the Command Center…) for nothing.
      const cur = s.agents.find((a) => a.id === id);
      if (!cur || (Object.keys(patch) as Array<keyof Agent>).every((k) => Object.is(cur[k], patch[k]))) return s;
      const agents = s.agents.map(a => a.id === id ? { ...a, ...patch } : a);
      // Persist only when something DURABLE changed. `updateAgent` is also the
      // pty parser's per-chunk write (status/action/progress), so persisting
      // unconditionally would rewrite localStorage on every burst of terminal
      // output. Persisting nothing was worse: a model or command change lived
      // only in memory, so the selector snapped back to the old model on reload
      // and restore relaunched the old command.
      if (touchesDurableAgentField(patch)) persistAgents(agents, s.selectedId);
      return { agents };
    }),
  syncDescriptionsFromRoles: (roles) =>
    set((s) => {
      const apply = (list: Agent[]): Agent[] => {
        let changed = false;
        const next = list.map((a) => {
          const description = preferredAgentRole(a.description, roles[a.id], !!a.isGod);
          if (description === a.description) return a;
          changed = true;
          return { ...a, description };
        });
        return changed ? next : list;
      };
      const agents = apply(s.agents);
      const archivedAgents = apply(s.archivedAgents);
      const restorableAgents = apply(s.restorableAgents);
      if (agents === s.agents && archivedAgents === s.archivedAgents && restorableAgents === s.restorableAgents) {
        return s;
      }
      persistAgents(agents, s.selectedId);
      if (archivedAgents !== s.archivedAgents) persistArchived(archivedAgents);
      if (restorableAgents !== s.restorableAgents) persistRestorable(restorableAgents);
      return { agents, archivedAgents, restorableAgents };
    }),
  syncProfilesFromFleet: (rows) =>
    set((s) => {
      const byId = new Map<string, string | undefined>();
      for (const r of rows) {
        if (r && typeof r.id === 'string') {
          byId.set(r.id, typeof r.profile === 'string' && r.profile ? r.profile : undefined);
        }
      }
      let changed = false;
      const agents = s.agents.map((a) => {
        const profile = byId.get(a.id);
        if (profile === (a.profile ?? undefined)) return a;
        changed = true;
        return { ...a, profile };
      });
      // LIVE only, never persisted (profile is recomputed from disk every snapshot).
      return changed ? { agents } : s;
    }),
  renameAgent: async (id, name) => {
    try {
      const result = await window.cth.hiveRenameAgent(id, name);
      if (!result.ok || !result.name) return { ok: false, error: result.error ?? i18n.t('agentName.renameFailed') };
      const nextName = result.name;

      set((s) => {
        const rename = (agents: Agent[]): Agent[] =>
          agents.map((agent) => agent.id === id ? { ...agent, name: nextName } : agent);
        const agents = rename(s.agents);
        const archivedAgents = rename(s.archivedAgents);
        const restorableAgents = rename(s.restorableAgents);
        persistAgents(agents, s.selectedId);
        persistArchived(archivedAgents);
        persistRestorable(restorableAgents);
        return { agents, archivedAgents, restorableAgents };
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : i18n.t('agentName.renameFailed') };
    }
  },
  setAgentNote: (id, note) =>
    set((s) => {
      const agents = s.agents.map((a) => a.id === id ? { ...a, note } : a);
      persistAgents(agents, s.selectedId);
      return { agents };
    }),
  pushFeed: (id, line) =>
    set((s) => ({ feeds: { ...s.feeds, [id]: [...(s.feeds[id] ?? []), line] } })),
  addAgent: (agent) =>
    set((s) => {
      // Idempotent by id: a MAIN-initiated spawn broadcast (hive:agentSpawned, e.g.
      // a voice hire) and a renderer-initiated hire (AddAgentModal) can both call
      // addAgent for the same id — never render a duplicate card. The first writer
      // (richer local record) wins; the broadcast is a no-op for it.
      if (s.agents.some((a) => a.id === agent.id)) return s;
      // GOD enters at the HEAD, everyone else at the tail. Michael's position was
      // otherwise decided by a race he usually lost: useHive's bootstrap removes
      // the restored god entry, then spawns him asynchronously (a setTimeout, a
      // listPtys round-trip, and a --resume that seeds a transcript first), while
      // useRestoreTeam respawns last session's workers in parallel. Whoever
      // resolved first landed first, so a session with workers to restore put the
      // BOSS card fourth — and persistAgents() then wrote that order to disk, so
      // it stuck across restarts instead of flickering once.
      //
      // Fixed at insertion rather than by sorting in AgentStrip: the strip has
      // drag-reorder (reorderAgents) whose whole point is a persisted manual
      // order, and a god-first sort at render time would silently override the
      // user's own arrangement every frame. This just makes the head the honest
      // default; a deliberate drag still wins and still persists.
      const agents = agent.isGod ? [agent, ...s.agents] : [...s.agents, agent];
      // Re-spawning an archived agent un-archives it: an id is active xor archived.
      const archivedAgents = s.archivedAgents.filter((a) => a.id !== agent.id);
      // A live (re)spawn also consumes any restorable entry for the same id.
      const restorableAgents = s.restorableAgents.filter((a) => a.id !== agent.id);
      persistAgents(agents, agent.id);
      persistArchived(archivedAgents);
      if (restorableAgents.length !== s.restorableAgents.length) persistRestorable(restorableAgents);
      return {
        agents,
        archivedAgents,
        restorableAgents,
        selectedId: agent.id,
        feeds: { ...s.feeds, [agent.id]: s.feeds[agent.id] ?? [] }
      };
    }),
  removeAgent: (id) =>
    set((s) => {
      const agents = s.agents.filter(a => a.id !== id);
      const { [id]: _gone, ...feeds } = s.feeds;
      const { [id]: _queueGone, ...messageQueues } = s.messageQueues;
      const selectedId = s.selectedId === id ? (agents[0]?.id ?? null) : s.selectedId;
      const fullscreenAgentId = refocusAfterRemoval(s.fullscreenAgentId, agents, selectedId);
      persistAgents(agents, selectedId);
      if (_queueGone) persistQueues(messageQueues);
      return { agents, feeds, selectedId, messageQueues, fullscreenAgentId };
    }),
  archiveAgent: (id) =>
    set((s) => {
      const target = s.agents.find((a) => a.id === id);
      if (!target) return s;
      const agents = s.agents.filter((a) => a.id !== id);
      // Retain a flagged copy; the PTY is gone, so clear all live run-state.
      const archivedEntry: Agent = {
        ...target,
        archived: true,
        ptyId: undefined,
        status: 'idle',
        action: 'archived',
        carrying: undefined,
        currentStation: undefined
      };
      const archivedAgents = [...s.archivedAgents.filter((a) => a.id !== id), archivedEntry];
      const { [id]: _feedGone, ...feeds } = s.feeds;
      const { [id]: _queueGone, ...messageQueues } = s.messageQueues;
      const selectedId = s.selectedId === id ? (agents[0]?.id ?? null) : s.selectedId;
      const fullscreenAgentId = refocusAfterRemoval(s.fullscreenAgentId, agents, selectedId);
      persistAgents(agents, selectedId);
      persistArchived(archivedAgents);
      if (_queueGone) persistQueues(messageQueues);
      return { agents, archivedAgents, feeds, selectedId, messageQueues, fullscreenAgentId };
    }),
  requestRecover: (agent) => set({ recoverRequest: agent }), // t-549
  removeArchivedAgent: (id) =>
    set((s) => {
      if (!s.archivedAgents.some((a) => a.id === id)) return s;
      const archivedAgents = s.archivedAgents.filter((a) => a.id !== id);
      persistArchived(archivedAgents);
      return { archivedAgents };
    }),
  deleteAgent: (id) =>
    set((s) => {
      const agents = s.agents.filter((a) => a.id !== id);
      const archivedAgents = s.archivedAgents.filter((a) => a.id !== id);
      const restorableAgents = s.restorableAgents.filter((a) => a.id !== id);
      if (agents.length === s.agents.length && archivedAgents.length === s.archivedAgents.length
        && restorableAgents.length === s.restorableAgents.length) return s;
      const { [id]: _feedGone, ...feeds } = s.feeds;
      const { [id]: _queueGone, ...messageQueues } = s.messageQueues;
      const selectedId = s.selectedId === id ? (agents[0]?.id ?? null) : s.selectedId;
      const fullscreenAgentId = refocusAfterRemoval(s.fullscreenAgentId, agents, selectedId);
      persistAgents(agents, selectedId);
      persistArchived(archivedAgents);
      persistRestorable(restorableAgents);
      if (_queueGone) persistQueues(messageQueues);
      return { agents, archivedAgents, restorableAgents, feeds, selectedId, messageQueues, fullscreenAgentId };
    }),
  importRestorableAgents: (incoming) => {
    const s = get();
    const taken = new Set([...s.agents, ...s.archivedAgents, ...s.restorableAgents].map((a) => a.id));
    const fresh = incoming.filter((a) => !taken.has(a.id) && taken.add(a.id));
    if (!fresh.length) return [];
    const restorableAgents = [...s.restorableAgents, ...fresh];
    persistRestorable(restorableAgents);
    set({ restorableAgents });
    return fresh.map((a) => a.id);
  },
  replaceRestorableAgents: (incoming) => {
    const s = get();
    const r = replaceRosterSlices(
      { archived: s.archivedAgents, restorable: s.restorableAgents },
      incoming,
      new Set(s.agents.map((a) => a.id)),
      (a) => ({ ...a, archived: true, status: 'idle' as const, ptyId: undefined })
    );
    persistArchived(r.archived);
    persistRestorable(r.restorable);
    set({ archivedAgents: r.archived, restorableAgents: r.restorable });
    return { added: r.added, archived: r.archivedIds, superseded: r.superseded };
  },
  removeRestorableAgent: (id) =>
    set((s) => {
      if (!s.restorableAgents.some((a) => a.id === id)) return s;
      const restorableAgents = s.restorableAgents.filter((a) => a.id !== id);
      persistRestorable(restorableAgents);
      return { restorableAgents };
    }),
  reorderAgents: (fromId, toId) =>
    set((s) => {
      if (fromId === toId) return s;
      const from = s.agents.findIndex((a) => a.id === fromId);
      const to = s.agents.findIndex((a) => a.id === toId);
      if (from === -1 || to === -1) return s;
      const agents = [...s.agents];
      const [moved] = agents.splice(from, 1);
      agents.splice(to, 0, moved);
      // Persist the new roster order so it survives a reload (same slim key the
      // rest of the roster uses). selectedId is unchanged by a reorder.
      persistAgents(agents, s.selectedId);
      return { agents };
    }),
  taskDetailId: null,
  openTaskDetail: (id) => set({ taskDetailId: id }),
  // t-895: closing the card closes the offload with it. A stale peer id left behind would
  // reopen the dialog the next time ANY card is opened, seeded with a machine nobody chose.
  closeTaskDetail: () => set({ taskDetailId: null, offloadTo: null }),
  offloadTo: null,
  startOffload: (cardId, peerId) => set({ taskDetailId: cardId, offloadTo: peerId }),
  clearOffload: () => set({ offloadTo: null }),
  dispatchSeedRequest: null,
  requestDispatchSeed: (text) =>
    set((s) => ({ dispatchSeedRequest: { text, seq: (s.dispatchSeedRequest?.seq ?? 0) + 1 } })),
  agentsPageReturn: null,
  composerFocusRequest: null,
  openAgentFromAgentsPage: (id) => {
    const s = get();
    if (!s.agents.some((a) => a.id === id)) return;
    s.select(id);
    s.setFullscreen(id);
    set((st) => ({ agentsPageReturn: id, composerFocusRequest: { agentId: id, seq: (st.composerFocusRequest?.seq ?? 0) + 1 } }));
  },
  returnToAgentsPage: () => {
    set({ agentsPageReturn: null });
    get().openGodTab('floor');
  },
  consumeComposerFocus: (seq) =>
    set((s) => (s.composerFocusRequest?.seq === seq ? { composerFocusRequest: null } : s)),
  answerDrafts: {},
  setAnswerDraft: (taskId, text) =>
    set((s) => ({ answerDrafts: { ...s.answerDrafts, [taskId]: text } })),
  pendingAnswerNotices: {},
  rememberAnswerNotice: (notice) =>
    set((s) => ({ pendingAnswerNotices: { ...s.pendingAnswerNotices, [notice.id]: notice } })),
  forgetAnswerNotice: (taskId) =>
    set((s) => {
      if (!(taskId in s.pendingAnswerNotices)) return s;
      const next = { ...s.pendingAnswerNotices };
      delete next[taskId];
      return { pendingAnswerNotices: next };
    }),
  drafts: {},
  setDraft: (agentId, text) =>
    set((s) => ({ drafts: { ...s.drafts, [agentId]: text } })),
  freeflowEnabled: false,
  setFreeflowEnabled: (on) => set({ freeflowEnabled: on }),
  hasGroqKey: false,
  setHasGroqKey: (has) => set({ hasGroqKey: has }),
  hasOpenAiKey: false,
  setHasOpenAiKey: (has) => set({ hasOpenAiKey: has }),
  officeTheme: 'office',
  setOfficeTheme: (theme) => set({ officeTheme: theme }),
  webhookTriggers: [],
  setWebhookTriggers: (list) => set({ webhookTriggers: list }),
  mintedWebhookSecrets: {},
  rememberMintedSecret: (id, secret) =>
    set((s) => ({ mintedWebhookSecrets: { ...s.mintedWebhookSecrets, [id]: secret } })),
  // A copy, not the shared DEFAULT_ORG_TRIGGER instance — main takes the same
  // care (withTriggerDefaults), and handing the module-level default out is how
  // one careless mutation rewrites the default for everyone.
  // `hasApiKey: false` is the honest default: nothing measured yet, and no key held.
  orgTrigger: { enabled: DEFAULT_ORG_TRIGGER.enabled, mode: DEFAULT_ORG_TRIGGER.mode, hasApiKey: false },
  setOrgTrigger: (view) => set({ orgTrigger: view }),
  enteredOrgKey: '',
  setEnteredOrgKey: (key) => set({ enteredOrgKey: key }),
  slackEnabled: false,
  setSlackEnabled: (on) => set({ slackEnabled: on }),
  enqueueMessage: (agentId, text, meta) =>
    set((s) => {
      const trimmed = text.trim();
      if (!trimmed) return s;
      // ONE PENDING COMPACT PER AGENT. Compaction is idempotent in the worst way:
      // the first `/compact` does the work and every one behind it answers
      // "nothing to compact", so a queue that accumulates them spends a delivery
      // slot and a model round-trip per copy to achieve nothing, and buries the
      // operator's real backlog behind them.
      //
      // The invariant lives HERE rather than at the call sites because there are
      // several — the context trigger, god dispatching a work order, Slack, the
      // composer — and each one that grew its own check could still be bypassed
      // by the next path someone adds. The context trigger's own check stays as
      // cheap defence in depth, but this is the one that cannot be routed around.
      const queued = s.messageQueues[agentId] ?? [];
      if (isCompactionCommand(trimmed) && queued.some((m) => isCompactionCommand(m.text))) {
        return s;
      }
      // ONE PENDING INBOX NUDGE PER AGENT — the same property, for the same
      // reason. The first nudge makes the agent drain its WHOLE inbox, so every
      // nudge queued behind it lands on a directory that agent has already
      // emptied and answers "nothing new": a delivery slot and a model
      // round-trip each, to say nothing. Mail arriving while an agent is mid-turn
      // queues one nudge per poll, so this is the common case rather than the
      // rare one, and the floor reports it as repeated empty-inbox wakes.
      // Suppressing the copy loses nothing — the surviving nudge sends the agent
      // to the same authoritative directory, where the newer mail is waiting too.
      if (isInboxNudge(trimmed) && queued.some((m) => isInboxNudge(m.text))) {
        return s;
      }
            const msg: QueuedMessage = {
        id: newQueuedId(), text: trimmed, ts: Date.now(),
        ...(meta?.slack ? { slack: meta.slack } : {}),
        ...(meta?.instruction ? { instruction: meta.instruction } : {}),
        ...(meta?.precondition ? { precondition: meta.precondition } : {}),
        ...(meta?.compactUsed !== undefined ? { compactUsed: meta.compactUsed } : {})
      };
      const messageQueues = { ...s.messageQueues, [agentId]: [...(s.messageQueues[agentId] ?? []), msg] };
      persistQueues(messageQueues);
      return { messageQueues };
    }),
  removeQueuedMessage: (agentId, messageId) =>
    set((s) => {
      const current = s.messageQueues[agentId];
      if (!current) return s;
      const next = current.filter((m) => m.id !== messageId);
      const messageQueues = { ...s.messageQueues, [agentId]: next };
      persistQueues(messageQueues);
      return { messageQueues };
    }),
  recordQueuedWriteFailure: (agentId, messageId, max) => {
    let out = { attempts: 0, dropped: false };
    set((s) => {
      const current = s.messageQueues[agentId];
      if (!current) return s;
      const r = withWriteFailure(current, messageId, max);
      out = { attempts: r.attempts, dropped: r.dropped };
      if (r.attempts === 0) return s;
      const messageQueues = { ...s.messageQueues, [agentId]: r.queue };
      persistQueues(messageQueues);
      return { messageQueues };
    });
    return out;
  },
  releaseQueuedMessage: (agentId, messageId) =>
    set((s) => {
      const current = s.messageQueues[agentId];
      const target = current?.find((m) => m.id === messageId);
      if (!current || !target) return s;
      const next = [
        { ...target, manual: true },
        ...current.filter((m) => m.id !== messageId)
      ];
      const messageQueues = { ...s.messageQueues, [agentId]: next };
      persistQueues(messageQueues);
      return { messageQueues };
    }),
  clearQueue: (agentId) =>
    set((s) => {
      if (!s.messageQueues[agentId]?.length) return s;
      const messageQueues = { ...s.messageQueues, [agentId]: [] };
      persistQueues(messageQueues);
      return { messageQueues };
    }),
  reconcileWithLivePtys: (livePtyIds) =>
    set((s) => {
      const live = new Set(livePtyIds);
      // Keep agents with no PTY (synthetic) or whose PTY is still alive.
      const agents = s.agents.filter((a) => !a.ptyId || live.has(a.ptyId));
      if (agents.length === s.agents.length) return s;
      // Workers whose terminal died with the previous session become restorable
      // (full spawn recipe retained) instead of silently vanishing. God and the
      // prep assistant are excluded — they auto-respawn at boot.
      const dead = s.agents.filter(
        (a) => a.ptyId && !live.has(a.ptyId) && !a.isGod && !a.isAssistant
      );
      const restorableAgents = [
        ...s.restorableAgents.filter((r) => !dead.some((d) => d.id === r.id)),
        ...dead
      ];
      const feeds: Record<string, string[]> = {};
      for (const a of agents) feeds[a.id] = s.feeds[a.id] ?? [];
      const selectedId = agents.some((a) => a.id === s.selectedId)
        ? s.selectedId
        : (agents[0]?.id ?? null);
      const fullscreenAgentId = refocusAfterRemoval(s.fullscreenAgentId, agents, selectedId);
      persistAgents(agents, selectedId);
      persistRestorable(restorableAgents);
      return { agents, feeds, selectedId, restorableAgents, fullscreenAgentId };
    }),
  setAddAgentOpen: (open) => set({ addAgentOpen: open }),
  setTeamsSnapshot: (snapshot) => set({ teamsSnapshot: snapshot }),
  setPairingDialogTeamId: (teamId) => set({ pairingDialogTeamId: teamId }),
  hireQueue: EMPTY_HIRE_QUEUE,
  enqueuePendingHires: (manifests) => set((s) => ({
    hireQueue: enqueueHires(s.hireQueue, manifests)
  })),
  finishPendingHire: () => set((s) => ({
    hireQueue: finishCurrentHire(s.hireQueue)
  })),
  clearPendingHires: () => set((s) => ({
    hireQueue: clearHireQueue(s.hireQueue)
  })),
  setFullscreen: (id) => {
    // Entering focus mode makes it the default view; leaving it clears that.
    // Only an explicit toggle writes the preference, so an agent closing under
    // you never silently changes how the app opens next time. Every non-explicit
    // mover goes through `refocusFullscreen` instead.
    try { window.localStorage.setItem(LS_FOCUS_MODE, id ? '1' : '0'); } catch { /* noop */ }
    set({ fullscreenAgentId: id, prefersFocusMode: !!id });
  },
  refocusFullscreen: (id) => set({ fullscreenAgentId: id }),
  restoreFocusMode: () =>
    set((s) => {
      const id = restoreFocus(s.prefersFocusMode, s.fullscreenAgentId, s.agents, s.selectedId);
      return id === s.fullscreenAgentId ? s : { fullscreenAgentId: id };
    }),
  materializeViewPreference: (onboardingComplete) => {
    try {
      const value = viewPreferenceToPersist(
        window.localStorage.getItem(LS_FOCUS_MODE),
        get().prefersFocusMode,
        onboardingComplete
      );
      if (value !== null) window.localStorage.setItem(LS_FOCUS_MODE, value);
    } catch { /* noop */ }
  },
  setViewMode: (mode) => {
    const s = get();
    if (mode === 'chill') { s.setFullscreen(null); return; }
    if (s.fullscreenAgentId) return; // already in Pro mode
    // Same target as the launch restore: the selected agent, then Michael, then anyone live.
    const id = restoreFocus(true, null, s.agents, s.selectedId);
    if (id) { s.setFullscreen(id); return; }
    // Nothing has a terminal yet: record the choice, exactly as setFullscreen would,
    // and restoreFocusMode enters Pro mode as soon as an agent is live.
    try { window.localStorage.setItem(LS_FOCUS_MODE, '1'); } catch { /* noop */ }
    set({ prefersFocusMode: true });
  },
  openFileInIde: (absPath) => {
    const s = get();
    // Resolve the OWNING agent here rather than in each caller: a terminal link
    // or a Files-tab click often has nothing selected, and the IDE would
    // otherwise fall back to the selection and open the wrong workspace.
    const owner = s.agents.find((a) => absPath === a.cwd || absPath.startsWith(a.cwd + '/'));
    set({ ideInitialFile: absPath, ideOpen: true, ideAgentId: owner?.id ?? null });
  },
  // Closing CLEARS the target: the id is scoped to one IDE session, and a stale
  // one left behind would silently win over the selection on the next open from
  // a caller that passes nothing.
  setIdeOpen: (open, agentId) => set({ ideOpen: open, ideAgentId: open ? (agentId ?? null) : null }),
  setIdeInitialFile: (path) => set({ ideInitialFile: path }),
  setSidebarWidth: (px) => {
    const clamped = Math.min(1200, Math.max(320, Math.round(px)));
    try { window.localStorage.setItem(LS_SIDEBAR_WIDTH, String(clamped)); } catch { /* noop */ }
    set({ sidebarWidth: clamped });
  },
  setSidebarTab: (tab) => {
    try { window.localStorage.setItem(LS_SIDEBAR_TAB, tab); } catch { /* noop */ }
    set({ sidebarTab: tab });
  }
}));

export function selectedAgent(s: State): Agent | undefined {
  return s.agents.find(a => a.id === s.selectedId);
}

/** Whether the Command Center's Trigger History tab has anything to be about
 *  yet: an organisation key is set, or at least one webhook exists. Derived from
 *  the two mirrors rather than stored beside them, so it cannot fall out of step
 *  with the thing it describes. Use as `useStore(triggerHistoryVisible)`. */
export function triggerHistoryVisible(s: State): boolean {
  // t-588s S2: or Slack is on — its messages land in the same ledger.
  // t-829: a boolean, not a string to be trimmed. The t-825 boot crash lived on this exact line
  // because the field could arrive without `apiKey`; the field never carries one at all now, so
  // the class is gone by construction rather than held off by a guard at the boundary.
  return s.webhookTriggers.length > 0 || s.orgTrigger.hasApiKey || s.slackEnabled === true;
}
