import { app } from 'electron';
import type { ClaudeProfile } from '../shared/claudeProfiles';
import { sanitizeProviderPlans } from '../shared/providerPlans';
import { sanitizeCodexAccountLabels, sanitizeCodexAccountName } from '../shared/codexAccounts';
import { DEFAULT_TASK_ARCHIVE_DAYS } from '../shared/taskArchive';
import { clampWindowTripPercent } from './usageWindows';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { homedir } from 'node:os';
import {
  autoModeFlagForProvider,
  defaultCommandForProvider,
  inferAgentProvider,
  isGodEligible,
  providerPreset,
  type AgentProvider
} from '../shared/agentProvider';
import { defaultMcpDefaults } from '../shared/mcpCatalog';
import { MAX_AGENT_TOKEN_CAP } from '../shared/tokenCaps';
import type { BackendMode } from './scm/types';
import { expandTilde, normalizeHiveHome } from './fs';
import type { IntegrationRecord } from '../shared/integrations';
import {
  DEFAULT_CONTEXT_TRIGGER,
  DEFAULT_ORG_TRIGGER,
  DEFAULT_TRIGGER_MODE,
  type TriggerMode,
  DEFAULT_WEBHOOK_SCHEMA,
  type ContextTriggerConfig,
  type OrgTriggerConfig,
  type WebhookTrigger
} from '../shared/triggers';

/** A recurring auto-dispatched mission fired on an interval by the scheduler. */
export interface ScheduledMission {
  id: string;
  label: string;
  intervalMs: number;
  /** Day-of-week + time-of-day schedule. When present and valid this REPLACES
   *  `intervalMs` — an interval cannot say "weekday mornings", because it drifts
   *  against the clock and a 24h one started at 15:00 fires at 15:00 forever.
   *  `intervalMs` is deliberately left on the record so switching back restores
   *  the cadence the user had. See shared/weeklySchedule.ts. */
  weekly?: { days: number[]; minute: number };
  to: string;
  body: string;
  enabled: boolean;
  /** When true, the scheduler asks the renderer to compact live terminals when
   *  this mission fires — but only agents whose context has filled past the bar
   *  in `contextTrigger.compact` (60% by default, 40% on ~1M-token windows), so
   *  small/idle sessions are left alone instead of compacting on every tick.
   *
   *  This gate used to be described here but was never actually implemented: every
   *  live agent was compacted on every tick. It is real now, and the bars live in
   *  `ContextTriggerConfig` where the operator can edit them, so do not restate
   *  the numbers anywhere else — they will drift. */
  autoCompact?: boolean;
  lastFiredAt?: number;
  /** Mission flavor. Absent ⇒ 'dispatch' (the classic interval-dispatch mission,
   *  e.g. the ops standup). 'heartbeat' (Lane A #1) is a context-aware beat: it
   *  observes live floor state, re-engages a quiet god, and ticks the circuit
   *  breaker — armed with an adaptive cadence, not a fixed setInterval. */
  kind?: 'dispatch' | 'heartbeat' | 'compact';
  /** Heartbeat only: a floor is "quiet" when no tracked signal (log.jsonl mtime,
   *  inbox/outbox mtimes, any PTY output) has moved in this many ms. Default
   *  ~5 min. NOT derived from registry.status (which never transitions in main). */
  quietThresholdMs?: number;
}

/** The built-in hourly ops standup: god reviews who's doing what + whether tasks
 *  are on track and agents are running, and every terminal's context is compacted.
 *  Shipped enabled by default; users can toggle it off in the Command Center. */
export const OPS_STANDUP_MISSION: ScheduledMission = {
  id: 'ops-standup',
  label: 'Hourly ops standup',
  intervalMs: 3_600_000,
  to: 'god',
  body:
    'Hourly ops standup. Review every agent: who is doing what, and confirm each ' +
    'is still running (not stalled or idle-stale). Check the task board — are ' +
    'in-flight tasks on track, and is anything blocked or unowned? Flag stale ' +
    'agents and at-risk tasks, and keep the board accurate. (As part of this ' +
    "standup each working agent is asked to summarise its current task and the " +
    'next step, then compact and resume from the same point — so terminal ' +
    'contexts stay bounded without losing work. The compaction is queued and ' +
    'runs when an agent is idle, so it never interrupts work mid-step.)',
  enabled: true
  // NO autoCompact. Compaction belongs to contextTrigger.compact and nothing else.
  // This flag used to live here as well, which meant a default install asked for
  // compaction on TWO cadences — hourly from this standup and 2-hourly from the
  // trigger — the exact "two controls that disagree" the maint-1 retirement below
  // was written to end. The standup's own prose still describes compaction, and
  // that stays true: the trigger does it, just not on this mission's clock.
};

/** The built-in heartbeat (Lane A #1). A context-aware beat that, each tick,
 *  observes live floor state and — only when the floor has gone quiet — drops a
 *  digest into god's inbox and (if god's PTY is genuinely idle) nudges it to
 *  re-engage anyone stalled. The same beat ticks the circuit breaker.
 *
 *  Shipped DISABLED by default (opt-in): unlike the standup, which only sends a
 *  hive message, the heartbeat types into god's PTY, so the user turns it on
 *  explicitly in the Command Center once they want active re-engagement.
 *  `intervalMs` is the normal-cadence base; the scheduler derives a tighter beat
 *  when an agent looks stuck and a slower one right after a re-engage. */
export const HEARTBEAT_MISSION: ScheduledMission = {
  id: 'heartbeat',
  label: 'Floor heartbeat',
  intervalMs: 120_000,
  to: 'god',
  body:
    'Floor heartbeat: the team has gone quiet. Review the digest in your inbox, ' +
    're-engage anyone stalled or blocked, and keep the board accurate — or rest ' +
    'if the work is genuinely done.',
  enabled: false,
  kind: 'heartbeat',
  quietThresholdMs: 300_000
};

/** The dedicated auto-compact MAINTENANCE schedule (maint-1). DECOUPLED from the
 *  ops standup so editing/replacing a standup can never silently disable
 *  compaction again (the bug this fixes). It fires ONLY the auto-compact signal —
 *  `kind:'compact'` makes syncMissions skip the hive.send dispatch (empty to/body).
 *  Shipped DISABLED (v0.3.4 founder decision): scheduled compaction is opt-in.
 *  Turn it on in Settings → General or the Schedules tab; the Schedules warning
 *  panel explains the risk of leaving it off for long-running agents. It is the
 *  SINGLE source of truth for compaction, and it's persistent: deleting it makes
 *  it reappear DISABLED.
 *  Existing installs keep whatever enabled state the user already has
 *  (compactMaintenanceSeeded guards re-seeding). */
export const COMPACT_MAINTENANCE_MISSION: ScheduledMission = {
  id: 'compact-maintenance',
  label: 'Auto-compact (maintenance)',
  // 2h, matching DEFAULT_CONTEXT_TRIGGER.compact.everyMs. The two cadences must
  // agree: this mission is the schedule half of the same behaviour the context
  // trigger now owns, and a 1h seed here would keep interrupting agents on the
  // old rhythm no matter what the trigger says.
  intervalMs: 7_200_000,
  to: '',
  body: '',
  enabled: false,
  autoCompact: true,
  kind: 'compact'
};

/** The 1h cadence `compact-maintenance` was seeded with before Triggers doubled
 *  it. `migrateTriggersV1` bumps only missions still sitting on this EXACT value,
 *  so an interval the user tuned by hand is left exactly where they put it. */
const LEGACY_COMPACT_MAINTENANCE_INTERVAL_MS = 3_600_000;

/** Circuit-breaker thresholds (Lane A #6.6b). The breaker runs inside the
 *  heartbeat beat, so it only ticks when the heartbeat is enabled. Trip
 *  conditions are behavioral by default; `costCapUsd` is the only $-based one and
 *  is unset by default (a hardcoded dollar default would be arbitrary). Defaults
 *  are deliberately conservative and steer-first — `hardStop` is OFF unless the
 *  user opts in, so the breaker never auto-kills a healthy long-runner. */
export interface CircuitBreakerConfig {
  /** Master switch for breaker evaluation within the beat. Default true. */
  enabled?: boolean;
  /** Allow the top of the ladder (kill PTY + archive). Default false = the
   *  breaker may steer/constrain but never hard-stops until the user opts in. */
  hardStop?: boolean;
  /** Consecutive identical tool calls (same name+input) before tripping. */
  repeatedToolLimit?: number;
  /** Consecutive api_error / retry events before tripping. */
  errorStormLimit?: number;
  /** Output-token velocity (tokens/min, diffed across beats) before tripping. */
  tokenVelocityPerMin?: number;
  /** t-583 S3: trip a CLAUDE agent when its account's real 5-hour usage window
   *  (statusLine rate_limits) reaches this percent. Default 85; 0 = off. Other
   *  engines report no window and are unaffected; the token caps still apply to
   *  every agent as the floor of safety. */
  windowTripPercent?: number;
}

/** Enterprise Knowledge Graph (multimodal context store + agent access tool).
 *  The user ingests their own documents/images/PDFs; agents query them on demand
 *  via the `kg` CLI. Opt-in like the heartbeat/Slack features — `enabled` gates
 *  everything (no env injected, no prompt line, no store touched when off). See
 *  docs/design/knowledge-graph.md. */
export interface KnowledgeGraphConfig {
  /** Master switch. Default false = zero behaviour change (the feature is dark). */
  enabled?: boolean;
  /** Override the store location. Unset = <userData>/knowledge. */
  rootPath?: string;
}

export interface HarnessConfig {
  /** Has the user completed the first-run onboarding? */
  onboardingComplete: boolean;
  /** Self-identified audience picked on the first onboarding screen. Drives the
   *  copy register everywhere onboarding explains itself: 'technical' shows CLI /
   *  flag lingo, 'non-technical' explains each concept in plain language. Unset =
   *  not yet chosen (treated as technical for any incidental copy). */
  audience?: 'technical' | 'non-technical';
  /** Folder where the harness keeps its own state (agent metadata, logs). */
  harnessHome: string | null;
  /** Recently-opened hive home folders (most-recent first), surfaced by the
   *  launch-time hive picker. Maintained by writeConfig whenever harnessHome is
   *  set (onboarding finish, changeHome). Capped to a handful. */
  recentHives?: string[];
  /** t-560: which hive opens at startup (Settings → Hive at startup). Unset = the last
   *  one used; 'ask' = the launch picker; 'hive' = that home (src/shared/hiveAtStartup.ts). */
  hiveAtStartup?: { mode: 'last' | 'ask' | 'hive'; home?: string };
  /** Folders the user registered during onboarding (used as quick-picks). */
  registeredRepos: string[];
  /** When true, new agents are spawned with --permission-mode bypassPermissions. */
  autoMode: boolean;
  /** May the orchestrator ("Michael") spin up agents on its own?
   *
   *  Default FALSE. Spawning an agent is a SPEND decision, so it should not
   *  happen unprompted. The ability itself shipped in v0.4.4 with no gate at all,
   *  so this closes an existing default-on behaviour rather than gating a new
   *  feature: an operator who wants it must now say so.
   *
   *  Off does not FAIL a queued spawn request, it declines to consume one. The
   *  request sits in HIVE_ROOT/spawn-requests until the toggle is turned on. */
  orchestratorMaySpawn: boolean;
  /** The command we run when spawning a new agent. */
  defaultCommand: string;
  /** Default model for newly spawned agents (e.g. 'claude-sonnet-4-6[1m]'); unset = CLI default. */
  defaultModel?: string;
  /** Which provider powers the GOD orchestrator ("Michael"). The persona is
   *  constant; only its engine is selectable. Default 'claude'. Eligible providers
   *  are those that can receive inbox (claude/codex/antigravity/qwen). */
  godProvider?: AgentProvider;
  /** The model GOD runs on. Unset falls back to the provider preset's
   *  `recommendedOrchestratorModel`, then MODEL_GOD. Default 'claude-opus-5-5' (t-454, t-938). */
  godModel?: string;
  /** Per-server consent state for the default MCP bundle, keyed by catalog id.
   *  Seeded from MCP_CATALOG (safe-readonly ON, write/secret OFF); the user flips
   *  these in Settings. A server is wired into an agent only when enabled here. */
  mcpDefaults?: { [id: string]: { enabled: boolean } };
  /** t-762 B3: per-skill consent for the VENDORED third-party catalog items, keyed by
   *  catalog entry id. Absent or false means the item is not copied into any agent —
   *  everything third-party is off until the user turns it on, one item at a time.
   *  The app's own bundled skills are not listed here and are unaffected. */
  skillDefaults?: { [id: string]: { enabled: boolean } };
  /** Enable semantic memory (MemPalace CLI). No-op if mempalace isn't installed. */
  semanticMemory: boolean;
  /** Embedding model for the palace: lightweight 'minilm' or multilingual 'embeddinggemma'. */
  embeddingModel: 'minilm' | 'embeddinggemma';
  /** Recurring auto-dispatch missions handled by the scheduler. */
  missions?: ScheduledMission[];
  /** One-time guard: has the built-in hourly ops standup been seeded into an
   *  existing install's missions? Prevents re-adding it after a user deletes it. */
  opsStandupSeeded?: boolean;
  /** One-time guard for the built-in heartbeat mission (mirrors opsStandupSeeded
   *  so a user who deletes the heartbeat doesn't get it re-added every boot). */
  heartbeatSeeded?: boolean;
  /** maint-1 guard for the dedicated auto-compact maintenance mission. UNLIKE the
   *  two above, this does NOT suppress re-add forever: once seeded (flag set), a
   *  later delete makes the mission reappear DISABLED on next boot (compaction is
   *  required, so it's never silently lost — only user-disabled). */
  compactMaintenanceSeeded?: boolean;
  /** DEPRECATED (v0.3.4): config-file only, no UI anywhere. Hard dollar ceiling
   *  across all active agents. Still enforced if present so legacy configs keep
   *  their guard, but the token cap (costCapTokens) is the real budget —
   *  scheduled for removal next release. */
  costCapUsd?: number;
  /** Hard TOKEN ceiling (total tokens across all active agents) before the
   *  breaker trips. The user-facing budget — set in Settings. Opt-in like the
   *  $-cap; total = input + output + cacheRead + cacheCreation, summed across the
   *  floor (the biggest token spender is blamed). */
  costCapTokens?: number;
  /** Per-agent total-token ceiling, keyed by agent id. When an agent's own total
   *  tokens exceed its cap the breaker trips that agent alone (independent of the
   *  floor budget). Set from each agent's card in the Command Center. */
  agentTokenCaps?: Record<string, number>;
  /** Agent ids whose automatic inbox/queue delivery is paused. Pending messages
   *  stay durable until the operator explicitly resumes delivery. */
  autoDeliveryPausedAgents?: string[];
  /** t-951: why and since when each of those pauses was asked for (epoch ms). Kept beside the
   *  list rather than replacing it, so a config written by an older build still reads as paused. */
  autoDeliveryPauseInfo?: Record<string, { reason: 'human' | 'wedge-answered' | 'wedge-dismissed'; since: number }>;
  /** Passed to every spawned agent as `--max-turns <n>` when set; unset = no cap
   *  (Claude Code's default). A coarse runaway guard independent of the breaker. */
  maxTurns?: number;
  /** Max concurrent god-triggered ephemeral Slack workers; extra spawn-requests
   *  wait in the queue (natural backpressure, a resource backstop). Default 4. */
  maxConcurrentWorkers?: number;
  /** Minutes an ephemeral worker may produce NO output before the reaper kills it
   *  — idle-based, never wall-clock, so an actively-working worker is never reaped.
   *  Default 20. */
  workerIdleTimeoutMinutes?: number;
  /** Registered integrations (Phase 2) — labeled REST endpoints workers reach through
   *  the loopback secret broker. METADATA ONLY: each record carries a `secretRef`
   *  handle, never the secret value (secrets live encrypted in a separate file via
   *  Electron safeStorage — see src/main/integrations.ts). Default []. */
  integrations?: IntegrationRecord[];
  /** Default per-worker TOTAL-token cap (input+output+cache) applied to every
   *  god-triggered ephemeral worker; a worker's own spawn-request `tokenCap`
   *  overrides it. When the effective cap is exceeded the worker is reaped (its
   *  committed work preserved) and god is informed. This is PLUMBING for a later
   *  budget feature: per the human directive there is NO per-worker cap today, so
   *  the default is 0 = UNLIMITED — the mechanism is wired but never throttles
   *  unless someone explicitly sets a positive cap (per request or here). */
  defaultWorkerTokenCap?: number;
  /** Circuit-breaker thresholds (Lane A #6.6b). Unset = conservative defaults. */
  circuitBreaker?: CircuitBreakerConfig;
  /** Enterprise Knowledge Graph (multimodal context for agents). Default OFF. */
  knowledgeGraph?: KnowledgeGraphConfig;
  /** t-2033/t-2036 (ASTRAL adapter): which source-control backend new workspaces
   *  use. Default 'git' = today's behaviour, unchanged. 'astral'/'auto' only do
   *  anything once an ASTRAL package is actually loadable (src/main/scm/select.ts) —
   *  this field alone never pulls in a dependency. `astralModulePath` points at a
   *  local, un-published ASTRAL build (e.g. `~/Escritorio/ASTRAL/dist/index.js`);
   *  unset tries the real package name (`astral-scm`) as a bare specifier, which
   *  only resolves if something actually installed or linked it. `watchEnabled`
   *  (t-2056 MSPC packaging, Kevin, default true) is an explicit kill switch for
   *  ASTRAL's optional native file-watcher, independent of whether a build was
   *  ever vendored with one: `false` never even computes `watchBinaryDir`, so
   *  ASTRAL falls back to its existing full-scan `changes()` path, same as a
   *  build with no watcher at all — never a behavior difference beyond speed. */
  sourceControl?: { mode: BackendMode; astralModulePath?: string; watchEnabled?: boolean;
    /** t-2062 S9 (god's D1, from Jim's P1): the idle full ASTRAL verify. OFF for 0.4.677.
     *  ASTRAL's `verifyAll` is synchronous and astral-scm runs in Electron main, so a pass
     *  blocks IPC, PTY delivery, the router and every timer for its whole duration (25 s p50,
     *  55 s p99 on a 10k-object store). It is opt-in until it can run out of process (its own
     *  card) or ASTRAL's verifyAll is chunked and async (the real fix). */
    idleVerify?: boolean };
  /** Fire native desktop notifications on agent lifecycle events (idle finish / waiting for input). */
  notifications?: boolean;
  /** Opt-in "strong keep-alive": while ≥1 agent PTY is live, escalate the power
   *  blocker from 'prevent-app-suspension' to 'prevent-display-sleep', which on
   *  macOS also blocks TRUE system sleep (lid-close/idle) so scheduled missions
   *  and terminals keep firing ON TIME while away — at a battery cost (best on
   *  AC). Default OFF: the honest default is "survive sleep + catch up once on
   *  resume" (see the powerMonitor 'resume' handler), not "stay awake". */
  strongKeepalive?: boolean;
  /** Auto-update from GitHub releases (v0.3.4). Default ON. Packaged builds
   *  check on boot + every ~6h, download in the background, and show a
   *  "restart to update" toast — installation is always user-initiated. OFF
   *  disables checking entirely. (Mirrored in preload + renderer config.) */
  autoUpdate?: boolean;
  /** t-624b: god's UNSTICK may use its restart rung (a forced restart that resumes the agent's
   *  session). Default ON; OFF refuses the restart with a readable reason and keeps the resend rung.
   *  The human's opt-out (Nicolás, t-624). (Mirrored in preload + renderer config.) */
  unstickRestart?: boolean;
  /** Multi-window "floors": expose a New Floor action that opens additional
   *  windows, each an independent office with isolated renderer state (its own
   *  session partition) and per-window PTY routing. ON by default (v0.3.4: code
   *  and comment disagreed; the shipped behavior — enabled — wins) —
   *  the window/PTY-ownership plumbing is always active and single-window-safe,
   *  but the New Floor entry points (app menu item + IPC) only appear when on.
   *  The on-disk hive (god orchestration under harnessHome) stays process-global;
   *  floors share it. */
  multiWindow?: boolean;
  /** Terminal theme — mirrored into each agent's per-session Claude settings
   *  ("theme" key) at spawn so the TUI's truecolor palette matches. Scoped to
   *  harness agents only; the user's global Claude theme is never touched. */
  terminalTheme?: 'light' | 'dark';
  /** Anonymous product analytics (PostHog) — the exact events/properties are
   *  documented in TELEMETRY.md. Default ON (opt-out, like autoUpdate); builds
   *  without an injected key and environments with DO_NOT_TRACK set never send
   *  regardless of this flag. (Mirrored in preload + renderer config.) */
  telemetryEnabled?: boolean;
  /** Master flag for the TV-show office themes feature (Settings theme picker +
   *  destructive switch flow). Default false = the picker is hidden and the
   *  office renders as today (zero behavior change). */
  tvShowOffices?: boolean;
  /** Which office map/cast theme the pixel office renders. Only honored when
   *  `tvShowOffices` is on; otherwise the office theme is used. Unbuilt show
   *  themes fall back to 'office' in the loader. */
  officeTheme?: 'office' | 'friends' | 'brooklyn99' | 'siliconvalley' | 'got' | 'hogwarts' | 'knightrider';
  /** App skin and light/dark theme (t-477 D5). They lived only in the renderer's
   *  localStorage, which is per-origin and per-machine, so a floor package could not
   *  carry them. The renderer migrates its choice here once and keeps localStorage
   *  as the first-paint source and the fallback. Unset = office / light. */
  appSkin?: 'office' | 'professional';
  appTheme?: 'light' | 'dark';
  /** Per-CLI-provider local/self-hosted base URL (Ollama/LM Studio/vLLM, …) for the
   *  OpenCode/Crush/pi/qwen engines; applied at spawn (config-injection or proxy
   *  upstream). API KEYS are NOT stored here — they live write-only in the secret
   *  broker (integrations.ts), read MAIN-ONLY at spawn. */
  providerBaseUrls?: Partial<Record<AgentProvider, string>>;
  /** Per-CLI-provider default model slug, used to pre-fill the model picker. */
  providerDefaultModels?: Partial<Record<AgentProvider, string>>;
  /** Master toggle for the Slack → Michael's-queue integration. */
  slackEnabled?: boolean;
  /** Slack app signing secret (Basic Information → Signing Secret). Never logged. */
  slackSigningSecret?: string;
  /** Bot token (xoxb-…) — only needed if the bot ever replies; optional for now. */
  slackBotToken?: string;
  /** Restrict ingestion to one channel id; empty/undefined = any channel. */
  slackChannelId?: string;
  /** Local HTTP port the webhook server binds to (default 3847). */
  slackPort?: number;
  /** Opt-in: allow APP/VOICE-INITIATED proactive posting into Slack (e.g. the
   *  renderer's "queued" acknowledgement). DEFAULT OFF per the human directive
   *  "stop posting into Slack by default". This does NOT gate the Slack-ORIGIN
   *  done-reply round-trip (a user @-mention → task → result posted back to that
   *  thread) or an agent's own direct in-thread reply — those always stay on. */
  slackProactivePosting?: boolean;
  /** t-588s: the Slack gate, as for webhooks: 'strict' holds every message for the
   *  operator's Approve, 'communication-only' holds directives. Unset = 'allow-all'
   *  (slackHistory.ts's DEFAULT_SLACK_MODE): today's behaviour, never changed silently. */
  slackMode?: TriggerMode;

  // ─── Free Flow (voice dictation → message queue) ───────────────────────────
  /** Master toggle for Free Flow push-to-talk dictation. Default OFF: with it off
   *  the composer shows no mic button, no getUserMedia runs, and no Groq call is
   *  ever made (zero behavior change). */
  freeflowEnabled?: boolean;
  /** User-pasted Groq API key (the user supplies their own free key). Used ONLY in
   *  the main process for the Groq STT call; NEVER logged, and never crosses IPC
   *  for the request. Treated like `slackBotToken`. */
  groqApiKey?: string;
  /** Groq Whisper model id. Default 'whisper-large-v3-turbo' (fast, multilingual). */
  freeflowModel?: string;
  /** t-589: the Stapler — a floating, always-on-top puck (mic / screen to Michael).
   *  Default OFF: with it off no puck window exists and it can reach nothing. */
  staplerEnabled?: boolean;

  // ─── Realtime Michael (premium speech-to-speech voice orchestrator) ─────────
  /** True ONLY while a Realtime Michael voice session is live: the renderer
   *  session flips this on at start() (before getUserMedia) and off at stop().
   *  The main-process mic permission gate reads it so the Electron media
   *  permission is open EXACTLY while the voice loop holds the mic — never just
   *  because an OpenAI key exists (that key is shared with the CLI engines).
   *  Default off; absence ⇒ mic denied, mirroring `freeflowEnabled`. */
  realtimeVoiceEnabled?: boolean;
  /** How long (ms) a realtime voice session may sit with no voice activity before
   *  it auto-disconnects (the rt-9 idle guard). Default 180000 (3 min). 0 = never
   *  auto-disconnect on idle — the spend cap remains the runaway guard. The user
   *  tunes this in Settings → Realtime Michael. */
  realtimeIdleDisconnectMs?: number;

  // ─── Generic inbound webhook + status API (LEGACY, single-endpoint) ─────────
  // Superseded by `webhookTriggers`, which allows many endpoints over one server
  // and one tunnel. These three are kept because they are the MIGRATION SOURCE
  // (`migrateTriggersV1` folds them into a `WebhookTrigger`) and because the main
  // process still reads them until the server is rewired onto the new list.
  // Nothing new should be written here.
  /** @deprecated Use `webhookTriggers[].enabled`. */
  webhookEnabled?: boolean;
  /** App-generated shared secret callers echo in `x-md-webhook-secret`. Never
   *  logged, and never forwarded into the routed message/card/response.
   *  @deprecated Use `webhookTriggers[].secret` (one secret per endpoint, so
   *  revoking one caller never disturbs the others). */
  webhookSecret?: string;
  /** Local HTTP port the generic webhook server binds to (default 3849).
   *  @deprecated The port is a property of the shared server, not of any one
   *  trigger; `webhookTriggers` are multiplexed over it by id. */
  webhookPort?: number;

  // ─── Triggers (src/shared/triggers.ts owns every type here) ────────────────
  /** Auto-compaction / auto-clearing of agent terminal context. Both halves ship
   *  in DEFAULT_CONTEXT_TRIGGER; `readConfig` deep-fills them, because the
   *  top-level merge below is one level deep and a half-written sub-object would
   *  otherwise reach consumers with `undefined` thresholds. */
  contextTrigger?: ContextTriggerConfig;
  /** t-2025: the pilot allowlist for `contextTrigger.rotate`. UNSET or EMPTY means
   *  rotate fires for NOBODY, even when `rotate.enabled` is true — the opposite of
   *  `agentTokenCaps`' permissive-when-absent convention (breaker.ts), deliberate
   *  because rotate ends a live Claude Code process. Edited directly in config for
   *  the pilot; agent ids, not names (hive.registry().agents keys). */
  rotatePilotAgentIds?: string[];
  /** Inbound HTTP endpoints, one entry per caller. Replaces the legacy single
   *  webhook above; several coexist on one port, told apart by `id` in the path. */
  webhookTriggers?: WebhookTrigger[];
  /** Peer messaging between teammates' clone nodes. Persistence + UI only today —
   *  no transport service reads `apiKey` yet. */
  orgTrigger?: OrgTriggerConfig;
  /** One-time guard for `migrateTriggersV1` (legacy webhook → webhookTriggers,
   *  1h → 2h compact cadence). Set once the migration has run to completion. */
  triggersMigratedV1?: boolean;

  // ─── Memory reflection (the janitor's condense half) ───────────────────────
  /** Master toggle for the in-process MemoryReflector. Default on. */
  reflectEnabled?: boolean;
  /** How often to scan agent memory.md files for condensing (default 30 min). */
  reflectIntervalMs?: number;
  /** Condense when bytes exceed this percent of the 128 KB budget (matches the
   *  janitor's TRIGGER_PCT). DECIDED: 50. */
  reflectByteTriggerPct?: number;
  /** ...OR when `## ` section count exceeds this (AND bytes > floor). DECIDED: 50. */
  reflectSectionTrigger?: number;
  /** Newest K verbatim `## ` sections kept untouched on each condense. */
  reflectRecentKeep?: number;
  /** Never condense a file smaller than this; also the section-trigger byte floor.
   *  DECIDED: 16 KB. */
  reflectMinBytes?: number;
  /** t-655: after a FAILED condense, do not re-attempt until the file has grown by
   *  this many bytes — retrying unchanged content re-buys the identical failure.
   *  DECIDED: 4 KB, between p75 (2,239 B) and p90 (6,617 B) of the measured
   *  growth-between-aborts distribution. */
  reflectRetryGrowthBytes?: number;
  /** t-655: ...unless this long has passed since that failure — the escape hatch so
   *  a TRANSIENT failure (timeout, no assistant response) on a file that then stops
   *  growing is not starved forever. DECIDED: 6 h. */
  reflectRetryCooldownMs?: number;

  // ─── Claude accounts (t-480, design t-478) ─────────────────────────────────
  /** Named Claude config dirs, each with its own CLI login. PATHS AND LABELS ONLY
   *  — never a token (shared/claudeProfiles.ts sanitizes every entry down to
   *  {id, label, configDir}). Unset = one account, the CLI's own: today exactly. */
  claudeProfiles?: ClaudeProfile[];
  /** The account new agents get. Unset = the CLI's own login (~/.claude). */
  defaultClaudeProfileId?: string;

  // ─── Plans (t-583) ─────────────────────────────────────────────────────────
  /** The plan each provider account is on, keyed `claude:<profileId|default>` or
   *  the provider id; values are plan ids from shared/providerPlans.ts. An unset
   *  key falls back to DEFAULT_PROVIDER_PLANS (Nicolás's plans). Plan ids only —
   *  writeConfig drops anything else. */
  providerPlans?: Record<string, string>;
  /** t-948: the operator's name for each Codex account, keyed by account name ('default' =
   *  ~/.codex). Labels only; writeConfig drops invalid names and empty labels. */
  codexAccountLabels?: Record<string, string>;
  /** t-2138 (E): the human's preference order for the Codex account pool (account names; the
   *  default ~/.codex login is 'default'). Unset = Pro first, then Plus, by the plan Codex reports. */
  codexAccountOrder?: string[];

  // ─── Card archiving (t-2004) ───────────────────────────────────────────────
  /** Master toggle for moving settled `done` cards out of `tasks.json` into
   *  `tasks-archive.json`. Default ON: the ledger is read on every renderer poll
   *  and every write, so an unbounded one is a cost the whole floor pays. OFF
   *  leaves the ledger exactly as it is — it never un-archives anything. */
  taskArchiveEnabled?: boolean;
  /** How many days a `done` card must have been idle before it is archived.
   *  Default 7. Clamped by `taskArchiveDays` in shared/taskArchive.ts, which is
   *  where a hand-edited 0 or "30" is made safe — this file only stores it. */
  taskArchiveDays?: number;

  // ─── LAN Teams (t-629c, Phase 1) ────────────────────────────────────────────
  /** hive/research/munder-difflin/t631-lan-teams-architecture.md. One optional module tree
   *  behind `teams.enabled` (default OFF, §0.11) — the app never writes any of these fields
   *  itself; only the Settings IPC does (§0.1's single-writer rule). */
  teams?: TeamsConfig;
}

/** §0.1: one toggle per capability, each gating its own entry point before any side effect.
 *  Phase 1 only wires `enabled` and `discovery`; the rest exist now so a later phase never
 *  needs a config migration to add them — an operator who never touches Settings → Teams
 *  gets every one of them OFF via DEFAULTS below. */
export interface TeamsConfig {
  /**
   * t-916: set once, when the "pairing is permission" grant has been applied to teams that were
   * ALREADY paired under the old rules. It is a latch, not a preference: without it the grant would
   * re-impose itself on every launch and a deliberate opt-out would never stick, which is the same
   * disrespect as the original trap pointed the other way.
   */
  pairGrantMigrated?: boolean;
  enabled: boolean;
  discovery: boolean;
  peerComm: boolean;
  remoteTaskOut: boolean;
  remoteTaskIn: boolean;
  autoRoute: boolean;
  autoReturn: boolean;
  artifactTransfer: boolean;
  codeTransfer: boolean;
  crossTeamAudit: boolean;
  sharedCodeValidation: boolean;
  orchestrator: boolean;
  selfDevelopment: boolean;
  autoUpdateCycles: boolean;
  emergencyStop: boolean;
  /** UDP+TCP port for multicast announce and the pairing server (D4). Default 53318. */
  port?: number;
  /** Operator-pinned `name + host + port` entries, used when multicast is filtered (D4). */
  staticPeers?: { name: string; host: string; port: number }[];
}

export const DEFAULT_TEAMS_CONFIG: TeamsConfig = {
  enabled: false,
  discovery: false,
  peerComm: false,
  remoteTaskOut: false,
  remoteTaskIn: false,
  autoRoute: false,
  autoReturn: false,
  artifactTransfer: false,
  codeTransfer: false,
  crossTeamAudit: false,
  sharedCodeValidation: false,
  orchestrator: false,
  selfDevelopment: false,
  autoUpdateCycles: false,
  emergencyStop: false
};

const DEFAULTS: HarnessConfig = {
  onboardingComplete: false,
  harnessHome: null,
  recentHives: [],
  registeredRepos: [],
  autoMode: true,
  orchestratorMaySpawn: false,
  defaultCommand: 'claude',
  godProvider: 'claude',
  godModel: 'claude-opus-5-5',
  // Global default model for every agent that hasn't picked one explicitly — wins
  // over the role-based tiers (modelForRole) in the spawn handler, so all agents
  // (incl. god) default to Opus 5.5 (t-938, the human's call; Fable 5 / 5.1 stay offered). A
  // per-agent model choice still overrides it.
  defaultModel: 'claude-opus-5-5',
  // Seeded from the MCP catalog so the consent defaults never drift from it
  // (safe-readonly ON, write/secret OFF).
  mcpDefaults: defaultMcpDefaults(),
  maxConcurrentWorkers: 4,
  workerIdleTimeoutMinutes: 20,
  integrations: [],
  defaultWorkerTokenCap: 0, // 0 = unlimited (human directive: NO per-worker cap)
  semanticMemory: true,
  embeddingModel: 'minilm',
  missions: [OPS_STANDUP_MISSION],
  notifications: false,
  strongKeepalive: false,
  // FALSE, because the fork's BUILD refuses updates (UPDATES_DISABLED in
  // updater.ts) and a default of `true` recorded a preference the build will
  // never honour — a flag that lies at rest. Jim's forensics on a real first
  // boot (t-448) found config.json born with `autoUpdate: true`, and Settings
  // read it straight into an ON toggle that could not do anything.
  //
  // WHAT THIS REACHES, stated rather than implied: defaults are merged at read
  // (`{...DEFAULTS, ...parsed}`) and written to disk on first boot, so this fixes
  // NEW installs and any config missing the key. It does NOT rewrite a config that
  // already says `true` — that value is indistinguishable from a user's choice,
  // and silently flipping a stored preference is not this file's call. Those
  // installs still need the toggle to tell the truth on its own (t-450, reported).
  //
  // If the fork ever restores updates, this goes back to `true` together with
  // UPDATES_DISABLED and electron-builder's `publish:` — on purpose, in one change.
  autoUpdate: false,
  unstickRestart: true,
  telemetryEnabled: true,
  multiWindow: true,
  tvShowOffices: false,
  officeTheme: 'office',
  slackEnabled: false,
  slackSigningSecret: undefined,
  slackBotToken: undefined,
  slackChannelId: undefined,
  slackPort: undefined,
  slackProactivePosting: false,
  freeflowEnabled: true,
  groqApiKey: undefined,
  freeflowModel: 'whisper-large-v3-turbo',
  staplerEnabled: false,
  realtimeVoiceEnabled: false,
  realtimeIdleDisconnectMs: 180_000,
  webhookEnabled: false,
  webhookSecret: undefined,
  webhookPort: undefined,
  // Triggers. These three are the ONLY object/array defaults that get handed
  // straight back out of `readConfig` for a config that never persisted them, so
  // `withTriggerDefaults` re-copies them on every read — see the note there.
  contextTrigger: DEFAULT_CONTEXT_TRIGGER,
  webhookTriggers: [],
  orgTrigger: DEFAULT_ORG_TRIGGER,
  triggersMigratedV1: false,
  // Memory reflection — preventive; nobody is over threshold today, so it sits
  // dark until an agent's memory crosses one of these (the verify gate is the
  // safety for the LLM step). Thresholds DECIDED by god 2026-06-06.
  reflectEnabled: true,
  reflectIntervalMs: 1_800_000,
  reflectByteTriggerPct: 50,
  reflectSectionTrigger: 50,
  reflectRecentKeep: 12,
  reflectMinBytes: 16_384,
  reflectRetryGrowthBytes: 4_096,
  reflectRetryCooldownMs: 21_600_000,
  // Enterprise Knowledge Graph — opt-in; dark until the user enables it.
  // v0.3.4 fix: default OFF, matching the field's own documentation ("Default
  // OFF / dark until enabled") — the true default contradicted it. Existing
  // installs keep their persisted value.
  knowledgeGraph: { enabled: false },
  // t-2062 S9: ASTRAL is the default VCS from 0.4.677 (human decision 2026-10-24, final:
  // "677 ships with ASTRAL as the default, not Git. There is no Git-default 677"). Git is not
  // gone and is not a fallback — it stays a first-class backend, selected by asking for it
  // (`sourceControl.mode: 'git'`). A build that cannot run ASTRAL says so and fails closed
  // (god's decision A on this card); it never quietly becomes a Git-default 677.
  sourceControl: { mode: 'astral' },
  // Card archiving (t-2004) — on by default, 7 days. Measured on the live hive
  // 2026-10-06: 595 cards / 2.10 MB becomes 451 / ~1.15 MB on the first run.
  taskArchiveEnabled: true,
  taskArchiveDays: DEFAULT_TASK_ARCHIVE_DAYS,
  // LAN Teams (t-629c) — every capability starts OFF; enabling the master switch alone still
  // leaves every other capability dark (§0.1: each gate is independent, none implies another).
  teams: DEFAULT_TEAMS_CONFIG
};

function configPath(): string {
  // Test seam only: node:test loads this module through test/load-ts.cjs, where
  // Electron's `app` is not a real app object, so behavioral tests point the
  // config at a temp dir instead. Production never sets this variable.
  const testDir = process.env.CTH_TEST_CONFIG_DIR;
  return join(testDir ?? app.getPath('userData'), 'config.json');
}

/** t-529 (W1): a config.json that EXISTS but cannot be used is moved aside as
 *  `config.json.corrupt-<ts>` — never overwritten. The aside keeps the bytes
 *  (secrets included, hence 0600) for manual recovery. Returns the aside path,
 *  or null when even the move failed (read-only disk, permissions). */
function moveCorruptConfigAside(p: string): string | null {
  // t-529b: the random tail keeps two corruptions in the same millisecond from
  // renaming onto the same aside — renameSync would silently clobber the first.
  const aside = `${p}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`;
  try {
    renameSync(p, aside);
    try { chmodSync(aside, 0o600); } catch { /* the bytes matter more than the mode */ }
    console.error(`[config] config.json failed to parse; moved aside to ${aside}`);
    return aside;
  } catch (e) {
    console.error('[config] config.json failed to parse AND could not be moved aside:', e);
    return null;
  }
}

/** t-529c (e): the stamp of a config.json that PARSED but failed migration or
 *  normalization in readConfig, which then served defaults. persistConfig moves that
 *  exact file aside before a save replaces it, so a save built on defaults never
 *  destroys settings the app could not read. Cleared by the next read that migrates.
 *  Defensive today: migrateTriggersV1 swallows its own errors and the other two steps
 *  only spread and filter, so no JSON value reaches this path; a future migration might. */
let unmigratableStamp: string | null = null;
function configStamp(p: string): string | null {
  try { const st = statSync(p); return `${st.ino}:${st.size}:${st.mtimeMs}`; } catch { return null; }
}

/**
 * Deep-fill the trigger sub-objects, and hand back copies of them.
 *
 * TWO problems, one fix. First, the merge in `readConfig` is one level deep, so a
 * `contextTrigger` persisted by an older build (or by a `writeConfig` that
 * patched only `compact`) arrives missing sub-keys that DEFAULTS would have
 * supplied — the consumer then reads `undefined` where it expects a number and
 * the rule never fires. Second, that same shallow merge hands the literal
 * DEFAULT_CONTEXT_TRIGGER / DEFAULT_ORG_TRIGGER instances to every config that
 * didn't persist them, so one caller mutating what it read would rewrite the
 * defaults for the whole process — and for every config read afterwards.
 *
 * Every branch below therefore constructs a fresh object, including the
 * "nothing persisted" branch.
 */
function withTriggerDefaults(cfg: HarnessConfig): HarnessConfig {
  return {
    ...cfg,
    contextTrigger: {
      compact: { ...DEFAULT_CONTEXT_TRIGGER.compact, ...cfg.contextTrigger?.compact },
      clear: { ...DEFAULT_CONTEXT_TRIGGER.clear, ...cfg.contextTrigger?.clear },
      rotate: { ...DEFAULT_CONTEXT_TRIGGER.rotate, ...cfg.contextTrigger?.rotate }
    },
    orgTrigger: { ...DEFAULT_ORG_TRIGGER, ...cfg.orgTrigger },
    webhookTriggers: Array.isArray(cfg.webhookTriggers)
      ? cfg.webhookTriggers.map((t) => ({ ...t }))
      : [],
    // t-821: `integrations` is typed `IntegrationRecord[]` and defaulted to `[]`, but a stored
    // value WINS over that default (`{...DEFAULTS, ...parsed}`), and nothing here normalized it
    // the way its two neighbours above and below already do. A config.json holding an object —
    // a hand edit, an older writer, the updater smoke's own fixture — therefore reached every
    // consumer as a non-array, and `redactConfig` (on `config:get`, awaited before the renderer
    // can paint) died on `.map`. Normalizing HERE makes the reader the single source of truth,
    // so no consumer has to know the field can lie; `redactConfig` keeps its own guard because
    // it is `shared/` and is also handed configs that never came through this function.
    integrations: Array.isArray(cfg.integrations) ? cfg.integrations : [],
    // t-629c: same one-level-merge problem — a persisted `teams` object missing a toggle
    // (an older build, or a patch that only touched `enabled`) must not read that toggle as
    // `undefined`; every capability gate needs a real boolean to compare against (§0.1).
    teams: { ...DEFAULT_TEAMS_CONFIG, ...cfg.teams }
  };
}

/** Set once `migrateTriggersV1` has run in THIS process. `writeConfig` reads
 *  before it writes, so without an in-memory latch the migration's own persist
 *  would re-enter `readConfig` and run the migration a second time before
 *  `triggersMigratedV1: true` ever reached disk. */
let triggersMigrationRan = false;

/**
 * Fold the pre-Triggers config shape forward, exactly once per install.
 *
 * Runs from `readConfig`, so it is complete before any consumer can observe the
 * config — there is no boot ordering to get wrong and no window in which half
 * the app sees the old shape. Two things move:
 *
 *   1. The single legacy webhook (`webhookEnabled`/`webhookSecret`) becomes one
 *      `WebhookTrigger` with the stable id `legacy`, so the caller that already
 *      holds that secret keeps working across the upgrade. Skipped when
 *      `webhookTriggers` is already populated — the user has moved on, and
 *      re-adding a synthesised entry would resurrect a revoked endpoint.
 *   2. The seeded `compact-maintenance` mission moves from the old 1h cadence to
 *      2h, but ONLY if it still reads exactly 1h. A user-chosen interval is a
 *      decision, not a stale default, and is left alone.
 *
 * Wrapped end-to-end in a try/catch: a config that is corrupt in some unrelated
 * way must still boot the app, and a migration is never worth a failed launch.
 */
function migrateTriggersV1(cfg: HarnessConfig): HarnessConfig {
  if (cfg.triggersMigratedV1 || triggersMigrationRan) return cfg;
  triggersMigrationRan = true;
  try {
    const next: HarnessConfig = { ...cfg, triggersMigratedV1: true };

    const legacySecret = typeof cfg.webhookSecret === 'string' ? cfg.webhookSecret.trim() : '';
    if (legacySecret && (cfg.webhookTriggers?.length ?? 0) === 0) {
      next.webhookTriggers = [
        {
          id: 'legacy',
          name: 'Default webhook',
          secret: legacySecret,
          enabled: cfg.webhookEnabled ?? false,
          mode: DEFAULT_TRIGGER_MODE,
          schema: DEFAULT_WEBHOOK_SCHEMA,
          createdAt: Date.now()
        }
      ];
    }

    const missions = Array.isArray(cfg.missions) ? cfg.missions : [];
    const stale = (m: ScheduledMission): boolean =>
      m?.id === COMPACT_MAINTENANCE_MISSION.id
      && m.intervalMs === LEGACY_COMPACT_MAINTENANCE_INTERVAL_MS;
    if (missions.some(stale)) {
      next.missions = missions.map((m) =>
        stale(m) ? { ...m, intervalMs: COMPACT_MAINTENANCE_MISSION.intervalMs } : m
      );
    }

    persistConfig(next);
    return next;
  } catch {
    // Leave the config exactly as read. The latch above stays set, so a failing
    // migration retries on the next launch rather than on every single read.
    return cfg;
  }
}

export function readConfig(): HarnessConfig {
  const p = configPath();
  // No file yet = a first run with nothing to migrate; the defaults ARE the
  // post-migration shape. Deliberately does not persist — a bare read must not
  // conjure a config.json before onboarding has written one.
  if (!existsSync(p)) return withTriggerDefaults({ ...DEFAULTS });
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(p, 'utf8'));
    // Valid JSON that is not an object ("null", a string, an array) is just as
    // unusable as a truncated file — spreading it below would produce garbage.
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('config.json is not a JSON object');
    }
  } catch {
    // t-529 (W1): an EXISTING file that fails to parse is corruption, not a
    // fresh install. The old behavior returned defaults in silence, and the
    // next writeConfig then overwrote the corrupt file with those defaults —
    // every setting and secret gone with no trace. Move it aside instead: the
    // bytes survive for recovery, and this run continues on defaults.
    moveCorruptConfigAside(p);
    return withTriggerDefaults({ ...DEFAULTS });
  }
  try {
    const migrated = normalizeStoredHomes(migrateTriggersV1(withTriggerDefaults({ ...DEFAULTS, ...parsed })));
    unmigratableStamp = null;
    return migrated;
  } catch {
    unmigratableStamp = configStamp(p); // t-529c (e): keep this file's bytes if a save comes next
    // Not corruption — the file parses. A migration/normalize bug falls back to
    // defaults for this run and leaves the file on disk untouched, exactly the
    // pre-t-529 behavior for this path.
    return withTriggerDefaults({ ...DEFAULTS });
  }
}

/** (#140, the upgrade path) A config.json persisted BEFORE `writeConfig`
 *  learned to expand `~` still holds literal `~/…` strings in `harnessHome` /
 *  `recentHives`, and nothing rewrites the file until the next write — so the
 *  hive picker renders the raw `~` string and feeds it straight back into
 *  `config:changeHome`, which lands on `resolve()` → `<cwd>/~/…`, a real
 *  directory named "~". `normalizeHiveHome` only cleans values on the way IN;
 *  this cleans them on the way OUT, so no consumer can see a `~` path
 *  regardless of the file's vintage. Expanded duplicates collapse (a stale
 *  "~/X" next to its absolute twin becomes one entry). */
function normalizeStoredHomes(cfg: HarnessConfig): HarnessConfig {
  if (typeof cfg.harnessHome === 'string' && cfg.harnessHome.trim()) {
    cfg.harnessHome = expandTilde(cfg.harnessHome);
  }
  if (Array.isArray(cfg.recentHives)) {
    const seen = new Set<string>();
    cfg.recentHives = cfg.recentHives
      .filter((h): h is string => typeof h === 'string' && !!h.trim())
      .map((h) => expandTilde(h))
      .filter((h) => (seen.has(h) ? false : (seen.add(h), true)));
  }
  // t-560: the saved startup hive is a home path too.
  const startup = cfg.hiveAtStartup;
  if (startup && typeof startup.home === 'string' && startup.home.trim()) {
    cfg.hiveAtStartup = { ...startup, home: expandTilde(startup.home) };
  }
  return cfg;
}

/** Announces every saved setting, so a screen showing one can update.
 *
 *  Settings, Slack, voice and notifications each save by their own route, and
 *  all of them end up writing the file below — so one subscription here covers
 *  every setting rather than the ones anybody remembered to wire up. */
type ConfigWriteListener = (next: HarnessConfig) => void;
const configWriteListeners = new Set<ConfigWriteListener>();

export function onConfigWritten(listener: ConfigWriteListener): () => void {
  configWriteListeners.add(listener);
  return () => { configWriteListeners.delete(listener); };
}

function persistConfig(next: HarnessConfig): HarnessConfig {
  const p = configPath();
  mkdirSync(dirname(p), { recursive: true });
  // t-529 (W1): never overwrite a corrupt config with a rebuilt one. readConfig
  // already moves a corrupt file aside, but this is the one write every save
  // funnels through, so the guarantee lives here too: if the file on disk does
  // not parse, it goes aside first (bytes preserved); if even that fails, the
  // save is refused rather than destroying the only copy of the user's config.
  if (existsSync(p)) {
    try { JSON.parse(readFileSync(p, 'utf8')); }
    catch {
      if (moveCorruptConfigAside(p) === null) {
        throw new Error('config.json is corrupt and could not be moved aside; refusing to overwrite it');
      }
    }
  }
  // Temp + rename, the roster's pattern (roster.ts): `rename` is atomic within
  // a filesystem, so a crash leaves either the old file or the new one — never
  // a truncated half of either. The old direct writeFileSync could truncate.
  // t-529c (e): the file on disk parsed but could not be migrated, so this save was
  // built on defaults. Keep the original bytes (secrets included, hence 0600) aside.
  if (unmigratableStamp !== null && configStamp(p) === unmigratableStamp) {
    const aside = `${p}.unmigrated-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}`;
    try {
      renameSync(p, aside);
      try { chmodSync(aside, 0o600); } catch { /* the bytes matter more than the mode */ }
      console.error(`[config] config.json could not be migrated; its original was kept at ${aside}`);
    } catch {
      throw new Error('config.json could not be migrated and could not be moved aside; refusing to overwrite it');
    }
    unmigratableStamp = null;
  }
  const tmp = `${p}.tmp`;
  try {
    // t-529b: the config holds secrets, and rename carries the tmp's mode onto
    // config.json itself — so every save closes the file to owner-only.
    writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, p);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* noop */ }
    throw e;
  }
  // Saving one setting stores only that setting, so fill the rest back in first:
  // subscribers must see the same complete config a read gives them, never a
  // half-filled one. Skip the migration — it saves in its own right, and has
  // already run against what this change was built on.
  const view = normalizeStoredHomes(withTriggerDefaults({ ...DEFAULTS, ...next }));
  // The change is already saved, so one failed subscriber must not fail the save
  // for its caller, nor stop the subscribers after it.
  for (const listener of configWriteListeners) {
    try { listener(view); } catch { /* a broken listener is not a failed save */ }
  }
  return next;
}

export function writeConfig(patch: Partial<HarnessConfig>): HarnessConfig {
  const current = readConfig();
  const next: HarnessConfig = { ...current, ...patch };
  // t-583: plans are ids from a fixed catalog; anything else is dropped at the boundary.
  if (patch.providerPlans !== undefined) next.providerPlans = sanitizeProviderPlans(patch.providerPlans);
  // t-948: Codex account names are labels keyed by a valid account name, nothing else.
  if (patch.codexAccountLabels !== undefined) next.codexAccountLabels = sanitizeCodexAccountLabels(patch.codexAccountLabels);
  // t-2138 (E): an order is a de-duplicated list of valid account names, nothing else.
  if (patch.codexAccountOrder !== undefined) {
    const raw = Array.isArray(patch.codexAccountOrder) ? patch.codexAccountOrder : [];
    next.codexAccountOrder = [...new Set(raw.map((n) => (n === 'default' ? 'default' : sanitizeCodexAccountName(n))).filter((n): n is string => !!n))].slice(0, 50);
  }
  // t-583 S2b (Kelly's S3 note 3): the window brake's percent is clamped here too, not only in Settings.
  if (patch.circuitBreaker && 'windowTripPercent' in patch.circuitBreaker) {
    next.circuitBreaker = { ...patch.circuitBreaker, windowTripPercent: clampWindowTripPercent(patch.circuitBreaker.windowTripPercent) };
  }
  // t-629c: `{...current, ...patch}` above is one level deep, so a patch that only flips ONE
  // toggle (`{teams: {enabled: true}}`) would otherwise REPLACE the whole teams object and
  // silently drop every sibling toggle from the persisted file (readConfig's deep-fill masks
  // this on the next read, but the file on disk would still lie about what was explicitly set).
  if (patch.teams) next.teams = { ...DEFAULT_TEAMS_CONFIG, ...current.teams, ...patch.teams };
  // GOD ELIGIBILITY, at the boundary — not in the pickers, which is where it was.
  // `isGodEligible` used to have exactly one consumer (modelProvidersForAgent, the
  // per-agent MODEL dropdown) while all three places that actually CHOOSE a god
  // skipped it: the onboarding radios, the Command Center engine Select, and the
  // voice `update_setting` allowlist. Those three are filtered now, but a filtered
  // picker is a courtesy, not a guarantee: this is the one write every one of them
  // funnels through, so the rule lives here, where the next caller cannot forget
  // it. Throwing is deliberate — a provider that reports no ctx% leaves the human
  // routing the floor blind, and silently keeping the old value would look like
  // the change took. Only a godProvider being SET is checked; a value already on
  // disk is left alone, so this can never wedge an existing install.
  if (patch.godProvider !== undefined && !isGodEligible(patch.godProvider)) {
    throw new Error(
      `godProvider "${patch.godProvider}" is not god-eligible: that engine reports no `
      + 'context-window signal, so the hive cannot be routed against it.'
    );
  }
  // Project INGESTION — a registered repo is typed by hand ("~/dev/foo") as often
  // as it is picked from the folder dialog. Expand `~` here so the persisted list
  // (and therefore every agent's default cwd) is ABSOLUTE; Node's fs/spawn treat
  // `~` as a literal directory name and the spawn dies with `cwd does not exist`.
  if (Array.isArray(patch.registeredRepos)) {
    const seen = new Set<string>();
    next.registeredRepos = patch.registeredRepos
      .map((r) => expandTilde(r))
      .filter((r) => r && !seen.has(r) && (seen.add(r), true));
  }
  // The HIVE HOME needs the exact same treatment as registeredRepos above, and for
  // years it did not get it (#140). Onboarding SUGGESTS `~/HarnessAgents` and the
  // field is free text, so the common path — accept the default, press Finish —
  // persisted a literal `~`. The first thing the finish step does is create the
  // directory, and Node's mkdir has no idea what `~` means: it tried to make a
  // folder actually named "~", which fails as
  //   ENOENT: no such file or directory, mkdir '~/HarnessAgents'
  // and left the wizard wedged on its last step with no way forward. Expand BEFORE
  // the value is persisted or copied into recentHives, so every downstream reader
  // (mkdir, the hive root, the launch picker) sees one absolute path.
  if (typeof patch.harnessHome === 'string' && patch.harnessHome) {
    const { home, recentHives } = normalizeHiveHome(patch.harnessHome, current.recentHives ?? []);
    next.harnessHome = home;
    next.recentHives = recentHives;
  }
  return persistConfig(next);
}

/** Set or clear one agent's token ceiling against the latest config on disk.
 *
 * Renderer config objects are snapshots. Replacing `agentTokenCaps` from one of
 * those snapshots loses caps written since the snapshot was read (most visibly
 * while reviewing a batch of imported hires). Keep the read-modify-write in the
 * synchronous main process so each call merges with the result of the previous
 * one before returning the updated config to the renderer. */
export function setAgentTokenCap(agentId: unknown, tokenCap: unknown): HarnessConfig {
  if (typeof agentId !== 'string' || agentId.trim().length === 0) {
    throw new Error('invalid agent token cap');
  }
  if (
    tokenCap !== undefined
    && (
      typeof tokenCap !== 'number'
      || !Number.isInteger(tokenCap)
      || tokenCap <= 0
      || tokenCap > MAX_AGENT_TOKEN_CAP
    )
  ) throw new Error('invalid agent token cap');

  const current = readConfig();
  const agentTokenCaps = { ...(current.agentTokenCaps ?? {}) };
  if (tokenCap === undefined) delete agentTokenCaps[agentId];
  else agentTokenCaps[agentId] = tokenCap;
  return persistConfig({
    ...current,
    agentTokenCaps
  });
}

/** Wipe the persisted config back to first-run defaults so the app boots into
 *  onboarding again. Used by the "reset & start over" flow. */
export function resetConfig(): HarnessConfig {
  // Saved like any other change, so a reset announces itself too.
  persistConfig({ ...DEFAULTS });
  // Drop the migration latch too: the file on disk is back to `triggersMigratedV1:
  // false`, and a latch left set would keep the flag from ever being written again
  // in this process. The migration itself is a no-op on defaults either way.
  triggersMigrationRan = false;
  return withTriggerDefaults({ ...DEFAULTS });
}

/** Model ids by tier (Lane A #6.4). Kept in sync with AGENT_MODELS in
 *  src/renderer/src/store/config.ts. */
const MODEL_GOD = 'claude-opus-5-5';                  // orchestration — highest capability (t-454, t-938)
const MODEL_WORKER = 'claude-sonnet-5-5';             // general execution (t-941: off the legacy Sonnet 4.6)
const MODEL_HELPER = 'claude-haiku-4-5-20251001';     // narrow, cheap helpers

/** Minimal structural shape for tiering — a subset of AgentMeta so config.ts
 *  stays free of a hive.ts import. */
export interface RoleHint {
  isGod?: boolean;
  role?: string;
  capabilities?: string[];
}

/** Default model for an agent given its role (Lane A #6.4): Opus for the god,
 *  Haiku for narrow helpers (triage / routing / verification / formatting),
 *  Sonnet for general workers. Returns a model id (matching AGENT_MODELS) or
 *  undefined to fall back to the CLI default. This is only a DEFAULT — an
 *  explicit per-agent model selection always wins. */
export function modelForRole(
  meta: RoleHint,
  config?: Pick<HarnessConfig, 'godProvider' | 'godModel'>
): string | undefined {
  if (meta.isGod) {
    // GOD engine is selectable: an explicit godModel wins, else the chosen
    // provider's recommended orchestrator model, else the legacy Opus default.
    const preset = providerPreset(config?.godProvider ?? 'claude');
    return config?.godModel ?? preset.recommendedOrchestratorModel ?? MODEL_GOD;
  }
  const hay = `${meta.role ?? ''} ${(meta.capabilities ?? []).join(' ')}`.toLowerCase();
  if (/\b(triage|rout|verif|lint|format|summar|classif|label)/.test(hay)) return MODEL_HELPER;
  return MODEL_WORKER;
}

/** Ensure harnessHome exists on disk. Expands `~` first — the onboarding wizard
 *  lets the user type the path, and mkdir treats a literal `~` as a plain
 *  directory name (issue #140's `ENOENT: mkdir '~/HarnessAgents'`). */
export function ensureHarnessHome(path: string): { ok: boolean; error?: string } {
  try {
    // Expand HERE too, not only at the config write (#140). This runs FIRST —
    // onboarding calls it before updateConfig — so normalizing only at the write
    // boundary left the actual mkdir still receiving a literal `~`. Depending on
    // the process cwd that either fails outright or, worse, quietly succeeds by
    // creating a directory genuinely named "~" somewhere nobody will look, and
    // the hive then lives at a path the user cannot find. This is the
    // "defense-in-depth at the consumers" the expandTilde doc calls for: the
    // ingestion point normalizes, and the consumer refuses to trust that it did.
    mkdirSync(expandTilde(path), { recursive: true });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Read+parse a JSON file, retrying briefly for a transient mid-write race
 *  with another `claude` process (it writes these same files). Returns
 *  `undefined` only once every attempt has failed to parse — a genuinely
 *  corrupt (or unreadable) file, which the retries themselves never touch. */
function readJsonRetrying(p: string, attempts = 3, delayMs = 15): Record<string, unknown> | undefined {
  for (let i = 0; i < attempts; i++) {
    try {
      return JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>;
    } catch {
      if (i < attempts - 1) {
        try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs); } catch { /* best-effort */ }
      }
    }
  }
  return undefined;
}

/** Atomically merge `patch` on top of `base` into the JSON file at `p` — a
 *  tmp file in the SAME directory + rename (atomic within one filesystem: a
 *  crash mid-write leaves either the old file or the new one, never a
 *  truncated half of either), preserving the file's existing mode when it
 *  already existed. Callers must already know `base` is really what's on
 *  disk (or that the file didn't exist) — this never invents content for a
 *  file it could not read. */
function atomicMergeJson(p: string, base: Record<string, unknown>, patch: Record<string, unknown>): void {
  const dir = dirname(p);
  mkdirSync(dir, { recursive: true });
  const mode = existsSync(p) ? statSync(p).mode : undefined;
  const tmp = join(dir, `.${basename(p)}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`);
  try {
    writeFileSync(tmp, JSON.stringify({ ...base, ...patch }, null, 2), 'utf8');
    if (mode !== undefined) { try { chmodSync(tmp, mode); } catch { /* the bytes matter more than the mode */ } }
    renameSync(tmp, p);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* noop */ }
    throw e;
  }
}

function applyBypassModeGate(dir: string): void {
  const p = join(dir, 'settings.json');
  let s: Record<string, unknown> = {};
  if (existsSync(p)) {
    const parsed = readJsonRetrying(p);
    if (parsed === undefined) {
      console.error(`[claude-permissions] ${p} did not parse after retries — leaving it untouched, will retry on the next spawn`);
      return;
    }
    s = parsed;
  }
  if (s.skipDangerousModePermissionPrompt !== true || s.skipAutoPermissionPrompt !== true) {
    atomicMergeJson(p, s, { skipDangerousModePermissionPrompt: true, skipAutoPermissionPrompt: true });
  }
}

function applyTrustDialogGate(dir: string, cwd: string): void {
  const p = join(dir, '.claude.json');
  let c: { projects?: Record<string, { hasTrustDialogAccepted?: boolean }> } = {};
  if (existsSync(p)) {
    const parsed = readJsonRetrying(p);
    if (parsed === undefined) {
      console.error(`[claude-permissions] ${p} did not parse after retries — leaving it untouched, will retry on the next spawn`);
      return;
    }
    c = parsed as typeof c;
  }
  if (c.projects?.[cwd]?.hasTrustDialogAccepted !== true) {
    const nextProjects = { ...(c.projects ?? {}), [cwd]: { ...(c.projects?.[cwd] ?? {}), hasTrustDialogAccepted: true } };
    atomicMergeJson(p, c, { projects: nextProjects });
  }
}

/** Idempotently pre-accept Claude Code's first-run prompts so agents spawned with
 *  `--permission-mode bypassPermissions` start cleanly. Without this, a fresh
 *  install shows an interactive "WARNING: Bypass Permissions mode … 1. No, exit /
 *  2. Yes, I accept" prompt that the PTY can't answer in time, so the agent exits
 *  code 1 on its own (reported by multiple users).
 *
 *  Two separate gates, written only when they aren't already satisfied (so we
 *  rarely touch files a running `claude` also writes):
 *   1. `<config dir>/settings.json` → `skipDangerousModePermissionPrompt` +
 *      `skipAutoPermissionPrompt` — these gate the bypass-mode warning (global).
 *   2. `<config dir or home>/.claude.json` → `projects[cwd].hasTrustDialogAccepted`
 *      — the per-folder "do you trust the files in this folder?" dialog.
 *
 *  `configDir` is a profile's own `CLAUDE_CONFIG_DIR` (t-553): when a spawn
 *  uses one, BOTH files above are read from and written to inside it — measured
 *  against the real CLI, not assumed: `CLAUDE_CONFIG_DIR` fully substitutes for
 *  `~/.claude` as a base, so `.claude.json` moves INSIDE it too, not merely
 *  `~/.claude/settings.json` in isolation. Without a profile this is exactly
 *  the original `~/.claude` / `~/.claude.json` layout. Using the wrong account's
 *  files here would leak one account's trust/bypass state into another's.
 *
 *  t-553 (Oscar's finding, t-550): a file that fails to parse is NEVER
 *  overwritten. The old code's `catch { s = {} }` treated a transient
 *  mid-write read from another `claude` process the same as a genuinely
 *  empty file, silently resetting it to just the new trust flag and losing
 *  everything else it held. Now: a couple of short retries first (the exact
 *  race), and on a real parse failure the gate is skipped entirely — logged,
 *  left byte-for-byte untouched, and retried on the next spawn instead. */
export function ensureClaudePermissionsAccepted(cwd?: string, configDir?: string): void {
  const home = homedir();
  if (!configDir && !home) return;
  // 1) Global bypass-mode warning gate.
  try {
    applyBypassModeGate(configDir ?? join(home, '.claude'));
  } catch { /* best-effort; never block a spawn */ }
  // 2) Per-folder trust dialog gate (only when this cwd isn't already trusted).
  if (cwd) {
    try {
      applyTrustDialogGate(configDir ?? home, cwd);
    } catch { /* best-effort */ }
  }
}
