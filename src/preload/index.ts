import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type { FloorContentMode, FloorContentPlan, FloorContentResult } from '../shared/floorPackage';
import type { FloorExportRead } from '../main/floorContent';
import type { ClaudeProfile } from '../shared/claudeProfiles';
import type { ClaudeProfilesListing, ProfileEdit } from '../main/claudeProfiles';
export type { ClaudeProfile } from '../shared/claudeProfiles';
export type { ClaudeProfilesListing, ProfileEdit, LoginState } from '../main/claudeProfiles';
import type { ProviderAccountStatus } from '../main/providerAccounts';
export type { ProviderAccountStatus } from '../main/providerAccounts';
import type { CodexAccountEntry } from '../shared/codexAccounts';
export type { CodexAccountEntry, CodexLoginState } from '../shared/codexAccounts';
import type { AgentProvider } from '../shared/agentProvider';
import type { HireManifest } from '../shared/hire';
export type { HireManifest } from '../shared/hire';
import type { IntegrationRecord, IntegrationTemplate } from '../shared/integrations';
export type { IntegrationRecord, IntegrationTemplate } from '../shared/integrations';
import type { UpdateStatus } from '../shared/updateState';
import type { HiveProbe } from '../shared/hiveAtStartup';
export type { UpdateStatus } from '../shared/updateState';
import type { ToolStatus } from '../shared/toolCatalog';
export type { ToolStatus } from '../shared/toolCatalog';
import type { HeroPayload } from '../shared/heroPayload';
export type { HeroPayload } from '../shared/heroPayload';
import type { HookEvent } from '../shared/hookEvents';
export type { HookEvent } from '../shared/hookEvents';
import type { LocalSkill, CatalogSkill, OnDemandAppView, CuratedSkillView } from '../main/skills';
import type { HiveOpenGate } from '../shared/hiveLock';
import type { TeamsSnapshot, TeamsActionResult, TeamArtifactSendResult } from '../shared/teamsIpc';
export type { LocalSkill, CatalogSkill, OnDemandAppView, CuratedSkillView } from '../main/skills';
import type {
  ContextRule, ContextTriggerConfig, OrgTriggerConfig, TriggerHistoryEntry, WebhookTrigger,
  WebhookTriggerDraft, WebhookTriggerView
} from '../shared/triggers';
import type { OrgTriggerView } from '../shared/redactConfig';
export type {
  ContextRule, ContextTriggerConfig, OrgTriggerConfig, TriggerHistoryEntry, WebhookTrigger,
  WebhookTriggerDraft, WebhookTriggerView
} from '../shared/triggers';

/** Renderer-visible integration record: the secretRef handle is redacted to a
 *  presence boolean. The write-only secret contract (spec §2): a secret value is NEVER
 *  returned over IPC. t-787: re-exported from `shared/integrations` rather than declared
 *  again here — `integrations:upsert` used to answer with the RAW record two lines below
 *  this sentence, which is what a second copy of a shape buys you. */
import type { IntegrationRecordView } from '../shared/integrations';
export type { IntegrationRecordView };

// Injected at build time from package.json (see electron.vite.config.ts).
declare const __APP_VERSION__: string;

/** The renderer's roster as mirrored to `<harnessHome>/roster.json`. The agent
 *  entries stay `unknown` here for the same reason main leaves them opaque: the
 *  store owns that shape, and repeating it in the bridge would mean editing two
 *  files every time an agent gains a field. */
export interface RosterSnapshot {
  version: 1;
  savedAt: string;
  agents: unknown[];
  archived: unknown[];
  restorable: unknown[];
  queues: Record<string, unknown[]>;
  selectedId: string | null;
}

export interface HiveAgentMeta {
  id: string;
  name: string;
  /** Which CLI this agent runs on (claude/codex/grok/antigravity/custom); defaults claude. */
  provider?: AgentProvider;
  role?: string;
  capabilities?: string[];
  cwd: string;
  isGod?: boolean;
  /** Michael's prep assistant — send-only; enriches prompts and forwards them. */
  isAssistant?: boolean;
  /** Claude account (profile id, t-480). Persisted in registry.json. */
  account?: string;
}

export interface HiveMessage {
  id: string;
  conversation: string;
  in_reply_to: string | null;
  from: string;
  to: string;
  act: 'request' | 'inform' | 'propose' | 'query' | 'agree' | 'refuse' | 'done';
  subject: string;
  body: string;
  hops: number;
  requires_reply: boolean;
  needs_human: boolean;
  created_at: string;
}

/** A hive message reshaped for the voice read-layer (`hive:messages`). `subject`
 *  and `body` are REDACTED in the main process before crossing this boundary —
 *  the renderer never receives a raw body or a secret. Mirror of `VoiceMessage`
 *  in src/main/hive.ts. */
export interface VoiceMessage {
  id: string;
  conversation: string;
  from: string;
  to: string;
  act: HiveMessage['act'];
  subject: string;
  body: string;
  requires_reply: boolean;
  direction: 'inbox' | 'outbox';
  owner: string;
  archived: boolean;
  created_at: string;
}

export interface HiveRegistry {
  godId: string | null;
  /** `archived` agents have had their terminal closed — retained + flagged, not
   *  deleted; only live-PTY agents are 'active'. */
  agents: Record<string, HiveAgentMeta & {
    status: string;
    lastSeen: number;
    archived?: boolean;
    sessionId?: string;
  }>;
}

/** One row of the consolidated voice read-layer directory (`hive:agentDirectory`):
 *  everything the office-floor sidebar + telemetry know for an agent, joined into
 *  one PII-free record. Includes archived agents. */
export interface AgentDirectoryEntry {
  id: string;
  name: string;
  role: string;
  provider: string;
  /** Live model id (normalized), if any usage has been recorded — else null. */
  model: string | null;
  status: string;
  cwd: string | null;
  /** Whether `cwd` is an absolute, existing directory (spawn-usable). */
  cwdValid: boolean | null;
  archived: boolean;
  /** t-545: no live terminal since the last restart (never archived); the team restore reconnects it. */
  disconnected?: boolean;
  isGod: boolean;
  isAssistant: boolean;
  sessionId: string | null;
  /** Whether the agent has recorded non-trivial memory beyond the seed header. */
  hasMemory: boolean;
  inboxBacklog: number;
  breaker: string;
  tokens: number;
  /** Aggregate spend; carried for completeness — the voice layer speaks tokens. */
  usd: number;
  lastTool: string | null;
  lastActiveSecAgo: number | null;
  contextTokens: number | null;
  contextLimit: number | null;
  contextPct: number | null;
}

export interface AgentDirectory {
  godId: string | null;
  agents: AgentDirectoryEntry[];
}

/** One question→answer exchange with the human, recorded ON the task card. */
export interface HumanQA {
  q: string;
  a?: string;
  askedAt?: string;
  answeredAt?: string;
  dismissedAt?: string;
}

/** A card on the task kanban, persisted to hive/tasks.json. */
export interface HiveTask {
  id: string;
  title: string;
  description?: string;
  assignee?: string;
  status: 'todo' | 'doing' | 'blocked' | 'done';
  dependsOn: string[];
  priority: number;
  createdAt: string;
  /** First-class human feedback: god appends {q}, the harness UI fills {a};
   *  the full history stays on the card. */
  humanQA?: HumanQA[];
  /** Outcome summary used for the Slack done-notification. */
  result?: string;
  /** Origin thread for a Slack-sourced task (drives the done-summary reply). */
  slack?: { channel: string; thread_ts: string };
  /** SHA-256 of the capability token for a generic-webhook-sourced task (drives
   *  the GET status lookup; the raw token is never persisted). */
  webhook?: { tokenHash: string };
}

/** A message the router just delivered, with its resolved recipient ids. Drives
 *  the envelope-handoff animation on the office floor. `needsHuman` is set when
 *  the sender aimed at "human" (now routed to the god proxy) — cosmetic tint
 *  only; there is no approval queue. */
export interface HiveRouteEvent {
  id: string;
  from: string;
  to: string;
  act: 'request' | 'inform' | 'propose' | 'query' | 'agree' | 'refuse' | 'done';
  subject: string;
  targets: string[];
  needsHuman: boolean;
}

/** A direct hive message addressed to a provider that cannot drain hive inbox.
 *  The renderer turns this into a queued terminal work order for that agent. */
export interface HiveTerminalHandoffEvent {
  id: string;
  from: string;
  to: string;
  act: 'request' | 'inform' | 'propose' | 'query' | 'agree' | 'refuse' | 'done';
  subject: string;
  body: string;
  requiresReply: boolean;
  createdAt: string;
}

export interface SpawnPtyOptions {
  id: string;
  cwd: string;
  command: string;
  /** Which CLI to spawn; usually inferred from `command` in the main process. */
  provider?: AgentProvider;
  args?: string[];
  cols?: number;
  rows?: number;
  /** When present, the agent is provisioned in the hive at spawn. */
  hive?: HiveAgentMeta;
  /** When true (and cwd is a git repo), spawn the agent in its own git worktree. */
  isolate?: boolean;
  /** When true, continue the agent's prior CLI session if one was recorded
   *  (provider-aware: Claude/Grok `--resume`, Antigravity `--conversation`). For
   *  Claude the main process looks up the session id from the hive registry and
   *  seeds its transcript into the cwd's project dir (#1 — restore on restart). */
  resume?: boolean;
  /** Fail before spawning when a requested resume cannot be attached. */
  requireResume?: boolean;
  /** Explicit Claude session id to resume (#2 — Add Agent "resume session"). The
   *  main process seeds that session's `.jsonl` into the target cwd's project dir
   *  (copying it from wherever it lives) and launches `claude --resume <id>`. */
  resumeSessionId?: string;
  /** Claude account for this spawn (profile id, t-480). null = explicitly the
   *  default account; omitted = whatever the hive registry recorded, else the default. */
  account?: string | null;
}

export interface PtyExit {
  exitCode: number;
  signal?: number | undefined;
  /** t-531 (Linux): the kernel's OOM killer stopped this agent's own scope. */
  oom?: boolean;
}

/** A recurring auto-dispatched mission fired on an interval by the scheduler. */
export interface ScheduledMission {
  id: string;
  label: string;
  intervalMs: number;
  to: string;
  body: string;
  enabled: boolean;
  autoCompact?: boolean;
  lastFiredAt?: number;
  /** Mission flavor; 'heartbeat' (Lane A #1) is a context-aware adaptive beat. */
  kind?: 'dispatch' | 'heartbeat' | 'compact';
  /** Heartbeat only: floor-quiet threshold in ms. */
  quietThresholdMs?: number;
}

/** Circuit-breaker thresholds (Lane A #6.6b). Mirrors src/main/config.ts. */
export interface KnowledgeGraphConfig {
  enabled?: boolean;
  rootPath?: string;
}

export interface CircuitBreakerConfig {
  enabled?: boolean;
  hardStop?: boolean;
  repeatedToolLimit?: number;
  errorStormLimit?: number;
  tokenVelocityPerMin?: number;
  /** t-583 S3: % of a Claude account's 5-hour window that trips (default 85, 0 = off). Mirrors main. */
  windowTripPercent?: number;
}

/** LAN Teams (t-651). Mirrors src/main/config.ts's TeamsConfig exactly. */
export interface TeamsConfig {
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
  port?: number;
  staticPeers?: { name: string; host: string; port: number }[];
}

export interface HarnessConfig {
  onboardingComplete: boolean;
  /** Onboarding audience ('technical' | 'non-technical'); drives onboarding copy.
   *  Mirrors src/main/config.ts. */
  audience?: 'technical' | 'non-technical';
  harnessHome: string | null;
  /** Recently-opened hive home folders (most-recent first). Mirrors src/main/config.ts. */
  recentHives?: string[];
  /** t-560: which hive opens at startup. Mirrors src/main/config.ts. */
  hiveAtStartup?: { mode: 'last' | 'ask' | 'hive'; home?: string };
  registeredRepos: string[];
  autoMode: boolean;
  defaultCommand: string;
  defaultModel?: string;
  /** Which provider+model powers the GOD orchestrator ("Michael"). Default
   *  'claude' / 'claude-opus-4-8'. Mirrors src/main/config.ts. */
  godProvider?: AgentProvider;
  godModel?: string;
  /** Per-server consent for the default MCP bundle, keyed by catalog id. Mirrors
   *  src/main/config.ts. */
  mcpDefaults?: { [id: string]: { enabled: boolean } };
  /** t-769: per-skill consent for the VENDORED third-party catalog items, keyed by catalog id.
   *  Absent or false means the item is copied into no agent. Mirrors src/main/config.ts. */
  skillDefaults?: { [id: string]: { enabled: boolean } };
  semanticMemory: boolean;
  embeddingModel: 'minilm' | 'embeddinggemma';
  missions?: ScheduledMission[];
  opsStandupSeeded?: boolean;
  heartbeatSeeded?: boolean;
  notifications?: boolean;
  /** Opt-in strong keep-alive (prevent-display-sleep). Mirrors main + renderer
   *  HarnessConfig so updateConfig({ strongKeepalive }) is typed across the bridge. */
  strongKeepalive?: boolean;
  /** Auto-update from GitHub releases (default ON; Settings → General). */
  autoUpdate?: boolean;
  /** t-624b: god's UNSTICK may restart a stuck agent's session (default ON; Settings → General). */
  unstickRestart?: boolean;
  /** Anonymous product analytics (default ON, opt-out; see TELEMETRY.md).
   *  Mirrors main + renderer HarnessConfig. */
  telemetryEnabled?: boolean;
  slackEnabled?: boolean;
  /** t-787: the secret VALUES never cross IPC. Presence only, the same `has*` shape
   *  `IntegrationRecordView` uses; main redacts through `redactConfig`. */
  hasSlackSigningSecret?: boolean;
  hasSlackBotToken?: boolean;
  slackChannelId?: string;
  slackPort?: number;
  slackProactivePosting?: boolean;
  webhookEnabled?: boolean;
  /** t-787: presence only; the value stays in main. */
  hasWebhookSecret?: boolean;
  webhookPort?: number;
  /** Free Flow voice dictation — master flag (default off), user Groq key, model.
   *  Entry point B (hold-Option-to-talk) is handled in the renderer, no hotkey. */
  freeflowEnabled?: boolean;
  /** t-787 R2: PRESENCE only. The key itself never crosses IPC, so a field that promised the
   *  string was a type that read as a working field and returned undefined at runtime. */
  hasGroqApiKey?: boolean;
  freeflowModel?: string;
  /** t-589: the Stapler puck (default off). */
  staplerEnabled?: boolean;
  /** Realtime Michael voice loop — true ONLY while a session holds the mic
   *  (renderer session sets it at start()/stop()); the main mic permission gate
   *  reads it. Default off. */
  realtimeVoiceEnabled?: boolean;
  /** Realtime voice idle auto-disconnect (ms); default 180000 (3 min), 0 = never.
   *  Tuned in Settings → Realtime Michael; the cost cap stays the runaway guard. */
  realtimeIdleDisconnectMs?: number;
  costCapUsd?: number;
  costCapTokens?: number;
  agentTokenCaps?: Record<string, number>;
  autoDeliveryPausedAgents?: string[];
  autoDeliveryPauseInfo?: Record<string, { reason: 'human' | 'wedge-answered' | 'wedge-dismissed'; since: number }>;
  maxTurns?: number;
  circuitBreaker?: CircuitBreakerConfig;
  /** Enterprise Knowledge Graph (multimodal context for agents). Default OFF. */
  knowledgeGraph?: KnowledgeGraphConfig;
  /** Terminal theme, mirrored into each agent's per-session Claude settings. */
  terminalTheme?: 'light' | 'dark';
  /** TV-show office themes feature flag (Settings picker + switch flow). Default OFF. */
  tvShowOffices?: boolean;
  /** Active office map/cast theme (honored only when tvShowOffices is on). */
  officeTheme?: 'office' | 'friends' | 'brooklyn99' | 'siliconvalley' | 'got' | 'hogwarts' | 'knightrider';
  /** App skin and light/dark theme (t-477 D5). Mirrors main. */
  appSkin?: 'office' | 'professional';
  appTheme?: 'light' | 'dark';
  /** Per-CLI-provider local/self-hosted base URL (Ollama/LM Studio/vLLM, …) for the
   *  OpenCode/Crush/pi/qwen engines; applied at spawn. API KEYS are NOT stored here —
   *  they live write-only in the secret broker. */
  providerBaseUrls?: Partial<Record<AgentProvider, string>>;
  /** Per-CLI-provider default model slug, used to pre-fill the model picker. */
  providerDefaultModels?: Partial<Record<AgentProvider, string>>;
  /** Claude accounts (t-480). Paths and labels only — never a token. Mirrors main. */
  claudeProfiles?: ClaudeProfile[];
  /** The account new agents get; unset = the CLI's own login. */
  defaultClaudeProfileId?: string;
  /** Plan per provider account (t-583). Mirrors main. */
  providerPlans?: Record<string, string>;
  /** t-948: the operator's name per Codex account. Mirrors main. */
  codexAccountLabels?: Record<string, string>;
  /** LAN Teams (t-651). Mirrors src/main/config.ts's TeamsConfig exactly. */
  teams?: TeamsConfig;
}

export interface MemoryStatus {
  available: boolean;
  enabled: boolean;
  active: boolean;
  initialized: boolean;
  palacePath: string | null;
  model: 'minilm' | 'embeddinggemma';
  bin: string | null;
}

/** Enterprise Knowledge Graph — corpus status, one document, and a search hit. */
export interface KnowledgeStatus {
  enabled: boolean;
  root: string;
  docCount: number;
  chunkCount: number;
  byModality: Record<string, number>;
}
export interface KnowledgeDoc {
  id: string;
  title: string;
  source: string;
  modality: string;
  mime: string | null;
  origExt: string;
  bytes: number;
  tags: string[];
  caption: string | null;
  chunkCount: number;
  addedAt: string;
  extractor: string;
  truncated: boolean;
}
export interface KnowledgeHit {
  docId: string;
  title: string;
  source: string;
  modality: string;
  chunkIdx: number;
  score: number;
  snippet: string;
}
export interface KnowledgeIngestResult {
  ok: boolean;
  results: Array<{ ok: boolean; srcPath: string; docId?: string; chunkCount?: number; error?: string }>;
  error?: string;
}

export interface DirEntry {
  name: string;
  isDir: boolean;
  size: number;
  mtime: number;
}

export interface GitCommit {
  sha: string;
  shortSha: string;
  parents: string[];
  subject: string;
  author: string;
  time: number;
  refs: string[];
}
export interface GitStatusEntry { path: string; index: string; worktree: string }
export interface GitStatus { staged: GitStatusEntry[]; unstaged: GitStatusEntry[]; untracked: string[] }
/** A single file's two sides for a working-tree-vs-HEAD diff (see main git.getDiff). */
export interface GitDiff {
  ok: true;
  path: string;
  relPath: string;
  head: string;
  working: string;
  headExists: boolean;
  workingExists: boolean;
  isBinary: boolean;
}

/** v0.3.4 git visualization — mirrors src/main/git.ts GitCommit / GitCommitFile. */
export interface GitCommitRow {
  sha: string;
  shortSha: string;
  parents: string[];
  subject: string;
  author: string;
  time: number;
  refs: string[];
}
export interface GitFileChange {
  path: string;
  status: string;
  oldPath?: string;
}

/** Live cumulative cost/token snapshot from the OTel collector (the locked
 *  cross-lane seam). PII-free by construction. Mirrors telemetry.ts. */
export interface AgentUsageSample {
  agentId: string;
  sessionId: string;
  ts: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  model: string;
  usd: number;
}

/** One tool invocation for the per-agent span waterfall (#7B.2). Ephemeral. */
export interface ToolSpan {
  agentId: string;
  sessionId: string;
  ts: number;
  tool: string;
  success: boolean;
  durationMs: number;
  decision?: 'accept' | 'reject';
  error?: string;
}

/** Power-resume signal (mirrors the emitter in src/main). Fired after the Mac
 *  wakes from sleep / unlocks: `dead` lists PTY ids that were live before sleep
 *  but emitted nothing after resume (wedged terminals); `total` is how many were
 *  checked. The renderer auto-respawns exactly the `dead` ids. */
export interface PowerResumeEvent {
  reason: string;
  awayMs: number | null;
  dead: string[];
  total: number;
}

/** t-624b: main stopped this agent for god's UNSTICK restart rung (src/main/unstick.ts); the
 *  renderer respawns `ptyId` resuming its session, like the sleep auto-revive. */
/** t-2138 (A): see codexUpdate.ts. */
export interface CodexUpdateStatus {
  installed: string | null;
  latest: string | null;
  plan: { action: 'none' | 'update' | 'wait'; reason: string; restart: string[]; skipped: string[] };
}
export interface CodexUpdateResult {
  ok: boolean;
  installed?: string | null;
  latest?: string | null;
  restarted?: string[];
  skipped?: string[];
  error?: string;
}

/** t-2138 (E) */
export interface CodexAccountMoveEvent { ptyId: string; agentId: string; account: string; note: string }
export interface CodexPoolWindow { usedPercent: number; windowMinutes: number | null; resetsAt: number | null }
export interface CodexPoolView {
  order: string[];
  accounts: Array<{ name: string; label?: string; loggedIn: boolean; planType: string | null;
    primary: CodexPoolWindow | null; secondary: CodexPoolWindow | null; exhaustedUntil: number | null; seenAt: number | null }>;
}

export interface UnstickRestartEvent {
  ptyId: string;
  agentId: string;
}

/** t-2025: main stopped this agent for the `rotate` context trigger (src/main/rotate.ts); the
 *  renderer respawns `ptyId` WITHOUT resuming its session (a fresh one), then types `seedText`
 *  (a notice plus the agent's own memory.md) as its first turn. */
export interface RotateSessionEvent {
  ptyId: string;
  agentId: string;
  seedText: string;
}

/** Closing-time progress event (mirrors src/main/closingTime.ts). */
export interface ClosingTimeEvent {
  phase: 'started' | 'progress' | 'complete' | 'timeout' | 'cancelled';
  /** Workers that have ACKed so far / total workers being waited on. */
  acked: number;
  total: number;
  /** t-2023: workers left out of that total because they cannot ACK (paused, halted, archived, no
   *  terminal), so the dialog can say so instead of just showing a smaller total. */
  excused: Array<{ name: string; reason: 'no-terminal' | 'archived' | 'paused' | 'halted' }>;
}

/** Per-agent operator-control state (#7C.1–7C.3). */
export interface AgentControlSnapshot {
  paused: boolean;
  halted: boolean;
  autoDeliveryPaused: boolean;
  /** t-951: why and since when (epoch ms) delivery to this agent was paused; null when it is not. */
  autoDeliveryPause?: { reason: 'human' | 'wedge-answered' | 'wedge-dismissed'; since: number } | null;
  gatedTools: string[];
  pendingSteers: number;
}

/** Circuit-breaker state (Lane A #6 → this lane's avatars/meter). */
export interface BreakerState {
  agentId: string;
  level: 'healthy' | 'steering' | 'constrained' | 'stopped';
  reason: string;
  ts: number;
}

/** Live telemetry push payload (channel `telemetry:event`). */
export type TelemetryEvent =
  | { kind: 'usage'; sample: AgentUsageSample }
  | { kind: 'tool_result'; span: ToolSpan }
  | { kind: 'api_error'; agentId: string; sessionId: string; ts: number; error: string };

/** Cold-start backfill from the collector. */
export interface TelemetrySnapshot {
  usage: AgentUsageSample[];
  spans: Record<string, ToolSpan[]>;
}

/** One captured user prompt from the SQLite command_history table. */
export interface CommandHistoryEntry {
  id: number;
  agentId: string;
  cwd: string | null;
  text: string;
  ts: number;
}

/** A GitHub issue, normalized for the renderer (labels/assignees flattened to names). */
export interface GHIssue {
  number: number;
  title: string;
  body: string;
  url: string;
  labels: string[];
  assignees: string[];
}

/** A CI (GitHub Actions) workflow run, normalized for the renderer. */
export interface CIRun {
  name: string;
  status: string;
  conclusion: string | null;
  url: string;
}

/** One live god-triggered ephemeral worker, as shown in the Workers tab. */
export interface WorkerSnapshot {
  workerId: string;
  reqId: string;
  name: string;
  baseBranch: string;
  spawnedAt: number;
  ageMs: number;
  idleMs: number | null;        // null = PTY already gone
  tokensUsed: number;
  tokenCap: number | null;      // effective cap; null = unlimited (the default)
  hasSlack: boolean;
  releasing: boolean;
  status: 'releasing' | 'working';
}
/** A worker worktree preserved at teardown, awaiting integration + GC. */
export interface PreservedWorktreeSnapshot {
  workerId: string;
  wtPath: string;
  baseBranch: string;
  preservedAt: number;
}

/** t-2045: a single ASTRAL workspace sitting in quarantine (or past it — 'preserved'/
 *  'deleted'/'aborted' are shown too, briefly, so a delete or GC outcome doesn't just
 *  vanish without explanation). `deletable` is GC's own dry-run check, named here so
 *  the UI can show what a confirm would actually do before it's clicked. */
export interface QuarantineEntrySnapshot {
  id: string;
  workspaceId: string;
  repoPath: string;
  originalPath: string;
  path: string;
  state: 'moving' | 'quarantined' | 'preserved' | 'deleted' | 'aborted';
  note?: string;
  createdAt: string;
  checkedAt?: string;
  uncaptured?: string[];
  deletable: 'safe' | 'needs-capture' | 'no';
  why?: string;
}
export interface ConfirmDeleteQuarantineResult {
  deleted: boolean;
  reason?: string;
  capturedAs?: string;
}

const api = {
  version: __APP_VERSION__,

  // ─── Analytics ───────────────────────────────────────────────────────────
  /** Count ONE human-sent message (TELEMETRY.md → `message_sent`). Carries a
   *  surface name and nothing else — no text, no length, no agent id — and main
   *  accepts only 'terminal' and 'composer' here (steer and hive are counted in
   *  main, at their own handlers). Never awaited by callers and never allowed to
   *  throw: a telemetry hiccup must not break sending a message. */
  trackMessageSent: (surface: 'terminal' | 'composer'): Promise<void> =>
    ipcRenderer.invoke('analytics:messageSent', surface).then(() => undefined, () => undefined),

  // ─── PTY ─────────────────────────────────────────────────────────────────
  /** `cwd` in the result is the TILDE-EXPANDED absolute path main actually spawned
   *  into — the renderer stores that, not the raw `~/…` the user typed. */
  spawnPty: (opts: SpawnPtyOptions): Promise<{ ok: boolean; error?: string; cwd?: string; worktreePath?: string; resumeNotFound?: boolean; resumed?: boolean; seedPrompt?: string;
    /** t-480: the account the spawn used, a visible fallback warning, the command
     *  after claude-alt was folded into the account, or 'claude-alt in use but its
     *  dir is not registered'. */
    account?: string; accountWarning?: string; normalizedCommand?: string; legacyAccountUnregistered?: boolean }> =>
    ipcRenderer.invoke('pty:spawn', opts),
  writePty: (id: string, data: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('pty:write', id, data),
  /** t-591b: record a queue delivery event (nudge / deliver / deliver-unsubmitted)
   *  in log.jsonl. Main validates every field; the message text is never sent. */
  hiveDeliveryLog: (ev: {
    kind: 'nudge' | 'deliver' | 'deliver-unsubmitted' | 'deliver-blocked' | 'deliver-failed' | 'god-boot-draft-stuck' | 'delivery-gave-up' | 'deliver-enter-retry';
    agentId: string;
    messageId?: string;
    nudge?: boolean;
    outcome?: 'submitted' | 'unsubmitted' | 'unverified' | 'blocked';
    enters?: number;
    chars?: number;
    late?: boolean;
    reason?: string;
    attempts?: number;
    dropped?: boolean;
    /** t-851: the verb of the slash command occupying the prompt, never its arguments. */
    verb?: string;
  }): Promise<{ ok: boolean }> => ipcRenderer.invoke('hive:deliveryLog', ev),
  /** t-951: the human resumed automatic delivery to this agent (drop the renderer's back-off). */
  onDeliveryResumed: (cb: (agentId: string) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, agentId: string) => { if (typeof agentId === 'string') cb(agentId); };
    ipcRenderer.on('control:deliveryResumed', listener);
    return () => ipcRenderer.removeListener('control:deliveryResumed', listener);
  },
  /** t-591b: the main-process watchdog left a nudge on this pty's prompt unsubmitted. */
  onPtyAutomationDraft: (cb: (ptyId: string) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, ptyId: string) => cb(ptyId);
    ipcRenderer.on('pty:automation-draft', listener);
    return () => ipcRenderer.removeListener('pty:automation-draft', listener);
  },
  resizePty: (id: string, cols: number, rows: number): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('pty:resize', id, cols, rows),
  redrawPty: (id: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('pty:redraw', id),
  killPty: (id: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('pty:kill', id),
  /** t-524: force-stop an agent's WHOLE process tree, verified gone before any
   *  teardown (it works while a normal stop hangs). survivors = pids still alive. */
  agentForceStop: (id: string): Promise<{ ok: boolean; error?: string; targeted?: number; forced?: number; survivors: number[] }> =>
    ipcRenderer.invoke('agent:forceStop', id),
  /** t-524 banner: the measurable signs that this agent is stuck ([] = none). */
  agentStuckSignals: (agentId: string): Promise<string[]> =>
    ipcRenderer.invoke('agent:stuckSignals', agentId),
  listPtys: (): Promise<Array<{
    id: string;
    cwd: string;
    command: string;
    pid: number;
    lastOutputAt: number;
    hasOutput: boolean;
    /** t-593h: 0 for a first spawn; +1 each time the config-error restarter starts it again. */
    generation?: number;
    /** t-2109: this PTY runs the missing-CLI install ladder, not the engine — never type into it.
     *  Optional for the same reason as `generation`: a renderer hot-reloaded against an older
     *  main process gets `undefined`, which must not be read as "it is an installer". */
    shellScript?: boolean;
  }>> =>
    ipcRenderer.invoke('pty:list'),
  /** Resolve a Claude session id to the cwd it originally ran in (Add Agent
   *  resume auto-fill), or null if the id is invalid/unknown. */
  resolveSessionCwd: (sessionId: string): Promise<string | null> =>
    ipcRenderer.invoke('session:resolveCwd', sessionId),
  onPtyData: (id: string, cb: (data: string) => void): (() => void) => {
    const channel = `pty:data:${id}`;
    const listener = (_e: IpcRendererEvent, data: string) => cb(data);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  onPtyExit: (id: string, cb: (info: PtyExit) => void): (() => void) => {
    const channel = `pty:exit:${id}`;
    const listener = (_e: IpcRendererEvent, info: PtyExit) => cb(info);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  /** Fires when an agent is auto restart-and-continued into this SAME pty after a
   *  first-time engine-CLI install. The terminal should re-arm in place (clear the
   *  "process exited" line + re-enable input) so the relaunched CLI paints clean. */
  onPtyRelaunch: (id: string, cb: () => void): (() => void) => {
    const channel = `pty:relaunch:${id}`;
    const listener = () => cb();
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },

  // ─── Dialog ──────────────────────────────────────────────────────────────
  // t-2085 (#4): `probe` is main's read of the chosen folder (the renderer cannot stat), so the hive
  // picker can warn before it re-points the app at a folder that has never been a hive. Optional:
  // every other caller of this dialog ignores it.
  chooseFolder: (): Promise<{ ok: true; path: string; probe?: HiveProbe | null } | { ok: false; error: string }> =>
    ipcRenderer.invoke('dialog:chooseFolder'),

  // ─── Terminal.app ────────────────────────────────────────────────────────
  openTerminalAt: (cwd: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('terminal:openAtFolder', cwd),

  // ─── Clipboard ─────────────────────────────────────────────────────────────
  copyToClipboard: (text: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('app:copyToClipboard', text),
  /** Read the system clipboard as plain text ('' when empty/unreadable). */
  readClipboard: (): Promise<string> =>
    ipcRenderer.invoke('app:readClipboard'),
  /** Clipboard text, read SYNCHRONOUSLY. Only for the terminal's paste shortcut,
   *  where an async read loses a race against dictation tools that restore the
   *  previous clipboard right after sending the paste key.
   *
   *  TRADEOFF, stated plainly because sendSync blocks the renderer until main
   *  answers: this app has a history of main-thread stalls (iCloud-evicted files
   *  wedging a spawnSync git call), and during such a stall this call freezes the
   *  paste keystroke rather than merely delaying it. Accepted because a clipboard
   *  read is a memory lookup with no I/O, and because the async alternative is
   *  measurably WRONG — it pastes the user's previous clipboard. Do not reach for
   *  sendSync elsewhere on this reasoning; it is justified by the race, not by
   *  convenience. */
  readClipboardSync: (): string => {
    try { return ipcRenderer.sendSync('app:readClipboardSync') ?? ''; } catch { return ''; }
  },

  // ─── Config ──────────────────────────────────────────────────────────────
  getConfig: (): Promise<HarnessConfig> =>
    ipcRenderer.invoke('config:get'),
  updateConfig: (patch: Partial<HarnessConfig>): Promise<HarnessConfig> =>
    ipcRenderer.invoke('config:update', patch),
  /** Set or clear one per-agent token ceiling against main's latest config. */
  setAgentTokenCap: (agentId: string, tokenCap?: number): Promise<HarnessConfig> =>
    ipcRenderer.invoke('config:setAgentTokenCap', agentId, tokenCap),
  ensureHarnessHome: (path: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('config:ensureHome', path),
  /** Change the harness home folder. 'move' copies the existing hive + palace
   *  into the new folder (old kept as a safety net); 'fresh' just re-points and
   *  bootstraps an empty home. On success the app relaunches (never resolves);
   *  on failure (e.g. copy error) returns { ok: false, error }. */
  changeHome: (newHome: string, mode: 'move' | 'fresh'): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('config:changeHome', { newHome, mode }),
  /** t-564: is the current home's hive lock ours? Re-checks (and re-attempts if not)
   *  every call — see the handler's own doc. */
  hiveLockStatus: (): Promise<HiveOpenGate> => ipcRenderer.invoke('hive:lockStatus'),
  /** Tell main which UI language to answer in. The choice lives in the renderer's
   *  localStorage, not config, so main only learns it when the renderer reports it —
   *  the i18n bootstrap calls this on init and on every language change. Fire-and-
   *  forget: a missed message just leaves main on its last (or 'en') language. */
  setUiLanguage: (lng: string): void => ipcRenderer.send('app:setLanguage', lng),

  // ─── Filesystem (sandboxed to cwd) ───────────────────────────────────────
  listDir: (root: string, rel: string): Promise<
    { ok: true; entries: DirEntry[]; path: string } | { ok: false; error: string }
  > => ipcRenderer.invoke('fs:listDir', root, rel),
  readFile: (root: string, rel: string): Promise<
    { ok: true; content: string; path: string; size: number } | { ok: false; error: string }
  > => ipcRenderer.invoke('fs:readFile', root, rel),
  /** Raw bytes for files `readFile` refuses (images). The renderer has no way to
   *  load them off disk — the CSP allows no `file:` source and no file protocol
   *  is registered — so images travel as bytes and become a `blob:` URL in the
   *  renderer, which `img-src` already permits. Root-confined and size-capped in
   *  the main process; `mime` is derived from the extension. */
  readBinary: (root: string, rel: string): Promise<
    // `Uint8Array<ArrayBuffer>`, not the bare alias: structured clone always
    // hands the renderer a view over a plain ArrayBuffer, and saying so is what
    // lets the value go straight into `new Blob([...])` — the default
    // `ArrayBufferLike` admits SharedArrayBuffer, which BlobPart rejects.
    { ok: true; bytes: Uint8Array<ArrayBuffer>; mime: string; path: string; size: number }
    | { ok: false; error: string }
  > => ipcRenderer.invoke('fs:readBinary', root, rel),
  writeFile: (root: string, rel: string, content: string): Promise<
    { ok: true; path: string } | { ok: false; error: string }
  > => ipcRenderer.invoke('fs:writeFile', root, rel, content),
  /** v0.3.4: existence check for an absolute path (expands ~) — backs the
   *  terminal ⌘-click markdown flow. Metadata only, never contents. */
  statAbs: (p: string): Promise<{ exists: boolean; isFile: boolean; path: string }> =>
    ipcRenderer.invoke('fs:statAbs', p),
  /** Show a path in the OS file browser (Finder / Explorer / the Linux default).
   *  Backs ⌘-click on a terminal path we have no viewer for. Reveals only — main
   *  never launches a file's default application, because the path came from
   *  agent output. */
  revealPath: (p: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('fs:revealPath', p),

  // ─── Git ─────────────────────────────────────────────────────────────────
  gitIsRepo: (cwd: string): Promise<boolean> => ipcRenderer.invoke('git:isRepo', cwd),
  /** Absolute path of the MAIN working tree `cwd` belongs to — a linked worktree
   *  resolves to the original repo, not to itself. null when not a git repo. */
  gitMainRepo: (cwd: string): Promise<string | null> => ipcRenderer.invoke('git:mainRepo', cwd),
  gitBranch: (cwd: string) =>
    ipcRenderer.invoke('git:branch', cwd) as Promise<{ current: string | null; detached: boolean } | { error: string }>,
  gitStatus: (cwd: string) =>
    ipcRenderer.invoke('git:status', cwd) as Promise<GitStatus | { error: string }>,
  gitLog: (cwd: string, n?: number) =>
    ipcRenderer.invoke('git:log', cwd, n ?? 50) as Promise<GitCommit[] | { error: string }>,
  gitBranches: (cwd: string) =>
    ipcRenderer.invoke('git:branches', cwd) as Promise<{ local: string[]; remote: string[]; current: string | null } | { error: string }>,
  gitAheadBehind: (cwd: string) =>
    ipcRenderer.invoke('git:aheadBehind', cwd) as Promise<{ ahead: number; behind: number; upstream: string | null } | { error: string }>,
  /** Diff one repo-root-relative file: its HEAD content vs its working-tree content.
   *  Path-validated main-side against `cwd`; the renderer only ever gets the two
   *  text sides. Backs the IDE's git-diff (Monaco DiffEditor) view. */
  gitDiff: (cwd: string, relPath: string) =>
    ipcRenderer.invoke('git:diff', cwd, relPath) as Promise<GitDiff | { ok: false; error: string }>,
  // ── v0.3.4: history / compare / checkout (git visualization) ──
  gitLogGraph: (cwd: string, n: number, skip?: number) =>
    ipcRenderer.invoke('git:logGraph', cwd, n, skip ?? 0) as Promise<GitCommitRow[] | { error: string }>,
  gitCommitFiles: (cwd: string, sha: string) =>
    ipcRenderer.invoke('git:commitFiles', cwd, sha) as Promise<GitFileChange[] | { error: string }>,
  gitShowFile: (cwd: string, rev: string, relPath: string) =>
    ipcRenderer.invoke('git:showFile', cwd, rev, relPath) as Promise<
      { ok: true; exists: boolean; isBinary: boolean; content: string } | { ok: false; error: string }
    >,
  gitCompareRefs: (cwd: string, base: string, head: string, mode?: 'two' | 'three') =>
    ipcRenderer.invoke('git:compareRefs', cwd, base, head, mode ?? 'three') as Promise<
      { ahead: number; behind: number; mergeBase: string | null; files: GitFileChange[] } | { error: string }
    >,
  gitWorktrees: (cwd: string) =>
    ipcRenderer.invoke('git:worktrees', cwd) as Promise<
      Array<{ path: string; head: string; branch: string | null }> | { error: string }
    >,
  gitCheckout: (cwd: string, ref: string, detach?: boolean) =>
    ipcRenderer.invoke('git:checkout', cwd, ref, detach === true) as Promise<
      { ok: true; detached: boolean } | { ok: false; error: string }
    >,

  // ─── Hive (multi-agent coordination) ─────────────────────────────────────
  hiveRegistry: (): Promise<HiveRegistry> => ipcRenderer.invoke('hive:registry'),
  /** t-634: the disk-derived profile caption per roleless live agent (fleet.json's
   *  `profile` field, t-620b) — [] before the first snapshot write. Poll slowly;
   *  main rewrites the file every 8s. */
  hiveFleet: (): Promise<Array<{ id: string; profile?: string }>> =>
    ipcRenderer.invoke('hive:fleet'),
  /** Persist a hire/job role to hive registry.json + identity.md (no respawn). */
  hivePatchAgentRole: (id: string, role: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('hive:patchAgentRole', id, role),
  /** Rename an agent's display name. Its id, hive directory, and PTY are unchanged. */
  hiveRenameAgent: (id: string, name: string): Promise<{ ok: boolean; name?: string; error?: string }> =>
    ipcRenderer.invoke('hive:renameAgent', id, name),
  /** Put an agent on hold (the human has them 1:1) or take it off. Held agents
   *  keep running; Michael is told to stop routing work to them. */
  hiveSetAgentHold: (id: string, hold: boolean): Promise<{ ok: boolean; onHold?: boolean; error?: string }> =>
    ipcRenderer.invoke('hive:setAgentHold', id, hold),
  hiveBoard: (): Promise<string> => ipcRenderer.invoke('hive:board'),
  hiveTasks: (): Promise<unknown> => ipcRenderer.invoke('hive:tasks'),
  /** t-2004: the cards archiving moved out of tasks.json. Read-only — the
   *  renderer can show them, never move them (archiving is the app's own
   *  maintenance beat). Each entry is the raw card it was, plus archivedAt and
   *  archiveReason. */
  hiveArchivedTasks: (): Promise<Array<Record<string, unknown>>> =>
    ipcRenderer.invoke('hive:archivedTasks'),
  hiveArchivedTask: (id: string): Promise<Record<string, unknown> | null> =>
    ipcRenderer.invoke('hive:archivedTask', id),
  hiveLog: (n?: number): Promise<unknown[]> => ipcRenderer.invoke('hive:log', n ?? 200),
  hiveMemory: (id: string): Promise<string> => ipcRenderer.invoke('hive:memory', id),
  hiveInbox: (id: string): Promise<HiveMessage[]> => ipcRenderer.invoke('hive:inbox', id),
  /** Voice read-layer: recent message CONTENT (inbox/outbox bodies), REDACTED in
   *  main. Pass { id } for one message, { agentId } to scope to one mailbox, or
   *  {} for the whole floor. Backs Realtime Michael's get_messages. The renderer
   *  never sees a raw body or a secret — stripping happens main-side. */
  hiveMessages: (opts?: { agentId?: string; id?: string; limit?: number; includeArchived?: boolean }): Promise<VoiceMessage[]> =>
    ipcRenderer.invoke('hive:messages', opts ?? {}),
  /** t-588: the Inbox EVERYONE feed's own reader — every routed message, newest
   *  first, content-cached by id in main so a recurring poll costs nothing once
   *  the floor's current history has been read once (see hive.ts's
   *  routedMessagesFeed doc comment). Safe to call every few seconds; hiveMessages
   *  above stays the voice-briefing feature's one-off, full-rescan reader. */
  hiveRoutedMessagesFeed: (limit?: number): Promise<VoiceMessage[]> =>
    ipcRenderer.invoke('hive:routedMessagesFeed', limit ?? 40),
  /** Consolidated per-agent directory (registry + telemetry + context), incl.
   *  archived agents. Backs Realtime Michael's get_agent_detail / list_agents. */
  hiveAgentDirectory: (): Promise<AgentDirectory> => ipcRenderer.invoke('hive:agentDirectory'),

  // ─── Ephemeral workers (P4 — Slack-triggered isolated workers) ───────────
  /** Live ephemeral workers + worktrees preserved awaiting integration/GC. */
  listWorkers: (): Promise<{ live: WorkerSnapshot[]; preserved: PreservedWorktreeSnapshot[]; maxWorkers: number }> =>
    ipcRenderer.invoke('workers:list'),
  /** Manually stop a live ephemeral worker (safety-gated teardown; work preserved). */
  stopWorker: (workerId: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('workers:stop', workerId),

  // ─── ASTRAL workspace quarantine (t-2045) ────────────────────────────────
  /** Everything currently in ASTRAL's quarantine, across every repo. Empty when
   *  ASTRAL isn't configured/installed, or doesn't support this yet — never an
   *  error the UI has to handle specially. */
  listQuarantine: (): Promise<QuarantineEntrySnapshot[]> => ipcRenderer.invoke('scm:quarantineList'),
  /** A human-confirmed, one-off delete of a single quarantine entry. ASTRAL's own
   *  safety checks run again right before deleting; `deleted:false` with `reason`
   *  is a normal, expected outcome, not a failure to catch. */
  confirmDeleteQuarantine: (repoPath: string, id: string): Promise<ConfirmDeleteQuarantineResult> =>
    ipcRenderer.invoke('scm:quarantineConfirmDelete', repoPath, id),

  // ─── Semantic memory (MemPalace CLI) ─────────────────────────────────────
  memoryStatus: (): Promise<MemoryStatus> => ipcRenderer.invoke('hive:memoryStatus'),
  /** Which external tools (uv, mempalace, git, each agent engine) are actually
   *  present on this machine, with a platform-resolved install command each. */
  toolsStatus: (): Promise<ToolStatus[]> => ipcRenderer.invoke('tools:status'),
  /** Settings hero payload — plan + sponsor, fetched from the repo and cached. */
  // ─── Floor backup/restore, stage 1 (t-477) ────────────────────────────────
  /** Save a package the renderer built (main re-checks: size, JSON, no secret shapes). */
  floorSaveFile: (text: string, defaultName: string): Promise<{ ok: boolean; path?: string; cancelled?: boolean; error?: string }> =>
    ipcRenderer.invoke('floor:saveFile', text, defaultName),
  /** Pick a package; its size is checked BEFORE it is read. The text is untrusted:
   *  run it through parseFloorPackage (@shared/floorPackage). */
  floorOpenFile: (): Promise<{ ok: boolean; text?: string; path?: string; cancelled?: boolean; error?: string }> =>
    ipcRenderer.invoke('floor:openFile'),
  /** Which of these folders exist here, by hive's own cwd rule. */
  floorCwdCheck: (paths: string[]): Promise<Record<string, boolean>> => ipcRenderer.invoke('floor:cwdCheck', paths),
  /** t-477 stage 2: before a Replace, write the CURRENT floor (a package) into the
   *  home's append-only backups; Replace goes on only on ok. */
  floorPreRestoreBackup: (text: string): Promise<{ ok: boolean; path?: string; rosterCopy?: string | null; error?: string }> =>
    ipcRenderer.invoke('floor:preRestoreBackup', text),
  /** t-477 stage 3: write an import's opt-in content — memories for the agents it
   *  added, the board, cards under new ids. Main re-checks the plan as untrusted;
   *  merge keeps a memory/board that has content, replace backs it up first. */
  floorApplyContent: (plan: FloorContentPlan, mode: FloorContentMode): Promise<FloorContentResult> =>
    ipcRenderer.invoke('floor:applyContent', plan, mode),
  /** t-477 E3 fix: memory.md / board.md for a floor EXPORT. Main refuses the whole
   *  export on a symlink, a non-plain file or a path outside the hive. */
  floorReadContent: (ids: string[], parts: { memories?: boolean; board?: boolean }): Promise<FloorExportRead> =>
    ipcRenderer.invoke('floor:readContent', ids, parts),

  // ─── Claude accounts (t-480) ─────────────────────────────────────────────
  /** Profiles + login state (by file EXISTENCE only), the default, the CLI's own
   *  login, and ~/.claude-alt when it exists (offer it as an account). */
  claudeProfilesList: (): Promise<ClaudeProfilesListing> => ipcRenderer.invoke('claudeProfiles:list'),
  /** New account. No configDir = the app creates an empty one under userData;
   *  with one = register an existing folder as-is. Label defaults to mainUi.accountN ('Cuenta N' in es-AR). */
  claudeProfilesAdd: (input?: { label?: string; configDir?: string }): Promise<ProfileEdit> => ipcRenderer.invoke('claudeProfiles:add', input),
  /** Adopt ~/.claude-alt (keeps its login; nothing inside is touched). */
  claudeProfilesRegisterLegacy: (): Promise<ProfileEdit> => ipcRenderer.invoke('claudeProfiles:registerLegacy'),
  claudeProfilesRename: (id: string, label: string): Promise<{ ok: boolean; error?: string; claudeProfiles?: ClaudeProfile[] }> => ipcRenderer.invoke('claudeProfiles:rename', id, label),
  /** Drops the config entry only — the folder and its login stay on disk. */
  claudeProfilesRemove: (id: string): Promise<{ ok: boolean; claudeProfiles: ClaudeProfile[]; defaultClaudeProfileId?: string }> => ipcRenderer.invoke('claudeProfiles:remove', id),
  claudeProfilesSetDefault: (id: string | null): Promise<{ ok: boolean; error?: string; defaultClaudeProfileId?: string }> => ipcRenderer.invoke('claudeProfiles:setDefault', id),
  /** Opens an ephemeral PTY running `claude /login` in that account's dir; attach
   *  to `ptyId` with the usual PTY data/exit events. */
  claudeProfilesLogin: (id: string): Promise<{ ok: boolean; ptyId?: string; error?: string }> => ipcRenderer.invoke('claudeProfiles:login', id),

  // ─── Other providers' accounts (t-484) ──────────────────────────────────
  /** Login state for every provider except claude (its own richer flow above)
   *  and custom — by file EXISTENCE only, never a token read. */
  accountsProviderStatus: (): Promise<ProviderAccountStatus[]> => ipcRenderer.invoke('accounts:providerStatus'),
  /** Ephemeral PTY running that provider's OWN login subcommand — only for a
   *  provider with a known one (canLogin on its status row); errors otherwise. */
  accountsLogin: (provider: AgentProvider): Promise<{ ok: boolean; ptyId?: string; error?: string }> => ipcRenderer.invoke('accounts:login', provider),

  // ─── Codex accounts (t-676) ───────────────────────────────────────────────
  /** Every account dir under ~/.codex-accounts plus a synthetic 'default' entry
   *  for ~/.codex — login state by file EXISTENCE only, never a token read. */
  codexAccountsList: (): Promise<CodexAccountEntry[]> => ipcRenderer.invoke('accounts:codexList'),
  /** t-2138 (A): installed vs latest Codex CLI, and whether an update can run now (no Codex agent
   *  mid-turn). The app updates the CLI itself: a worker's own updater cannot work in its sandbox. */
  codexUpdateStatus: (): Promise<CodexUpdateStatus> => ipcRenderer.invoke('codex:updateStatus'),
  /** t-2138 (A): stop the Codex agents, npm-install the latest CLI, respawn them resuming their sessions. */
  codexUpdate: (): Promise<CodexUpdateResult> => ipcRenderer.invoke('codex:update'),
  /** t-2138 (B): the installed Codex CLI's live model list (its models_cache.json), or null. */
  codexLiveModels: (): Promise<import('../shared/codexModels').LiveCodexCatalog | null> => ipcRenderer.invoke('codex:liveModels'),
  /** t-696: create the account's EMPTY dir under ~/.codex-accounts (the app-side
   *  "add" — the registry IS the filesystem). Resolves with the SANITIZED name
   *  on success so the caller can chain the login with the name the list shows. */
  codexAccountsAdd: (name: string): Promise<{ ok: boolean; name?: string; error?: string }> =>
    ipcRenderer.invoke('accounts:codexAdd', name),
  /** t-696: MOVE the account's dir into ~/.codex-accounts/.trash/<name>-<ts>
   *  (never a delete — undo is moving it back). 'default' is refused; the global
   *  ~/.codex is never touched; a symlinked or non-direct-child dir is refused. */
  codexAccountsRemove: (name: string): Promise<{ ok: boolean; name?: string; trashedTo?: string; error?: string }> =>
    ipcRenderer.invoke('accounts:codexRemove', name),
  /** Ephemeral PTY running `codex login` with CODEX_HOME=<account dir>. A
   *  missing account dir is created EMPTY (0700) first — the CLI writes
   *  auth.json itself; the app never touches the credential. */
  codexAccountsLogin: (account: string): Promise<{ ok: boolean; ptyId?: string; error?: string }> => ipcRenderer.invoke('accounts:codexLogin', account),
  /** t-948: name a Codex account (an empty label clears the name). Config only; the dir and its
   *  login are untouched. */
  codexAccountsRename: (account: string, label: string): Promise<{ ok: boolean; error?: string; codexAccountLabels?: Record<string, string> }> =>
    ipcRenderer.invoke('accounts:codexRename', account, label),

  heroPayload: (force?: boolean): Promise<{ hero: HeroPayload; fetchedAt: number; stale: boolean }> =>
    ipcRenderer.invoke('hero:payload', force),
  /** Skills already installed for the coding agents on this machine. */
  skillsLocal: (cwd?: string): Promise<LocalSkill[]> => ipcRenderer.invoke('skills:local', cwd),
  /** The browsable skills catalog (cached; `force` re-fetches). */
  skillsCatalog: (force?: boolean): Promise<{
    skills: CatalogSkill[]; fetchedAt: number; stale: boolean; error?: string;
  }> => ipcRenderer.invoke('skills:catalog', force),
  /** Install a catalog skill into ~/.claude/skills. `unsupported` distinguishes
   *  "there is no downloadable source" from "the download failed". */
  skillsInstall: (url: string, name: string): Promise<
    { ok: true; path: string } | { ok: false; error: string; unsupported?: boolean }
  > => ipcRenderer.invoke('skills:install', url, name),
  /** t-762 B2: install one CURATED catalog entry by id. Main reads the pin (commit +
   *  sha256) from the shipped catalog and refuses a download that does not match it,
   *  so the renderer names WHICH skill and never how to fetch it. */
  /** t-762 B6: the apps this product pins but never installs, with their declared cost, where that figure came
   *  from, and whether this machine has the room. Read-only: there is nothing here to press. */
  skillsOnDemandApps: (): Promise<
    { ok: true; apps: OnDemandAppView[] } | { ok: false; error: string }
  > => ipcRenderer.invoke('skills:onDemandApps'),
  /** t-769: the curated third-party skills that ship inside this app, each with its terms and the switch
   *  position the spawn path will honour. */
  skillsCuratedSkills: (): Promise<
    { ok: true; skills: CuratedSkillView[] } | { ok: false; error: string }
  > => ipcRenderer.invoke('skills:curatedSkills'),
  /** t-769: turn one curated skill on or off by catalog id. Writes consent; fetches nothing. Returns the
   *  full list again so the caller renders what was persisted, never what it hoped was persisted. */
  skillsSetCuratedEnabled: (id: string, enabled: boolean): Promise<
    { ok: true; skills: CuratedSkillView[] } | { ok: false; error: string }
  > => ipcRenderer.invoke('skills:setCuratedEnabled', id, enabled),
  skillsInstallCurated: (id: string): Promise<
    { ok: true; path: string } | { ok: false; error: string; unsupported?: boolean }
  > => ipcRenderer.invoke('skills:installCurated', id),
  /** Delete an installed skill. Main refuses any path outside a skills root. */
  skillsUninstall: (path: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('skills:uninstall', path),
  /** Show a skill's folder in the OS file manager. */
  skillsReveal: (path: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('skills:reveal', path),
  /** t-535: each agent cwd's own skills, for the Pro grid's "who has what". Main
   *  scans only cwds it counts as agent roots (t-525); names/paths, no contents. */
  skillsPerCwd: (cwds: string[]): Promise<Array<{ cwd: string; skills: LocalSkill[] }>> =>
    ipcRenderer.invoke('skills:perCwd', cwds),
  searchMemory: (query: string, wing?: string): Promise<{ ok: boolean; output: string; error?: string }> =>
    ipcRenderer.invoke('hive:searchMemory', query, wing),
  memoryWakeUp: (wing?: string): Promise<{ ok: boolean; output: string; error?: string }> =>
    ipcRenderer.invoke('hive:memoryWakeUp', wing),
  mineNow: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('hive:mineNow'),
  /** Condense agent memory.md files (the janitor's missing half). With an id,
   *  condense that agent on demand; without, run a full threshold scan. Returns
   *  the per-agent outcomes ({ id, condensed, reason, oldBytes?, newBytes? }). */
  reflectNow: (id?: string): Promise<Array<{ id: string; condensed: boolean; reason: string; oldBytes?: number; newBytes?: number }>> =>
    ipcRenderer.invoke('memory:reflectNow', id),

  // ─── Enterprise Knowledge Graph (multimodal context for agents) ───────────
  kgStatus: (): Promise<KnowledgeStatus> => ipcRenderer.invoke('kg:status'),
  kgList: (): Promise<KnowledgeDoc[]> => ipcRenderer.invoke('kg:list'),
  kgSearch: (query: string, limit?: number): Promise<KnowledgeHit[]> =>
    ipcRenderer.invoke('kg:search', query, limit),
  kgGet: (id: string): Promise<{ meta: KnowledgeDoc; text: string } | null> =>
    ipcRenderer.invoke('kg:get', id),
  kgRemove: (id: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('kg:remove', id),
  /** Open an OS file picker and ingest the chosen artifacts in one round-trip. */
  kgAddFiles: (): Promise<KnowledgeIngestResult> => ipcRenderer.invoke('kg:addFiles'),
  /** Ingest explicit file paths (e.g. drag-and-drop). */
  kgIngestFiles: (paths: string[], tags?: string[]): Promise<KnowledgeIngestResult> =>
    ipcRenderer.invoke('kg:ingestFiles', { paths, tags }),

  // ─── Composer attachments (images + files, sent to agents by PATH) ─────────
  /** Open an OS picker for images/files; returns chosen absolute paths + names. */
  attachFiles: (): Promise<
    { ok: true; files: { path: string; name: string }[] } | { ok: false; error: string }
  > => ipcRenderer.invoke('dialog:attachFiles'),
  /** Resolve a dropped File's absolute path (Electron 32 removed File.path). */
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  /** Write the current clipboard image to a temp PNG and return its path (paste-to-attach). */
  saveClipboardImage: (): Promise<
    { ok: true; file: { path: string; name: string } } | { ok: false; error: string }
  > => ipcRenderer.invoke('clipboard:saveImage'),

  // ─── Command history (SQLite — every prompt submitted to an agent) ─────────
  /** Record one submitted prompt. Fire-and-forget from the prompt-detection hook. */
  historyAdd: (entry: { agentId: string; cwd?: string; text: string }): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('history:add', entry),
  /** Most-recent-first history, optionally scoped to one agent. */
  historyList: (agentId?: string, limit?: number): Promise<CommandHistoryEntry[]> =>
    ipcRenderer.invoke('history:list', agentId, limit),
  /** Substring search over prompt text, most-recent-first. */
  historySearch: (query: string, limit?: number): Promise<CommandHistoryEntry[]> =>
    ipcRenderer.invoke('history:search', query, limit),
  hiveSend: (msg: Partial<HiveMessage>, from?: string): Promise<{ ok: boolean; error?: string; message?: HiveMessage }> =>
    ipcRenderer.invoke('hive:send', msg, from),
  /** t-916: send a plain message to a paired team; resolves with the REAL reason when refused. */
  teamsSendMessage: (to: string, subject: string, body: string, conversation?: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('teams:sendMessage', to, subject, body, conversation),

  onHiveHookEvent: (
    cb: (e: HookEvent) => void
  ): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: HookEvent) => cb(payload);
    ipcRenderer.on('hive:hookEvent', listener);
    return () => ipcRenderer.removeListener('hive:hookEvent', listener);
  },
  /** Push-based context accounting from the status line: live tokens + the
   *  session's EXACT context-window size. Same pattern as onHiveHookEvent. */
  onHiveContextUpdate: (
    cb: (e: { agentId: string; tokens: number; limit: number }) => void
  ): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string; tokens: number; limit: number }) => cb(payload);
    ipcRenderer.on('hive:contextUpdate', listener);
    return () => ipcRenderer.removeListener('hive:contextUpdate', listener);
  },
  /** t-392c: an agent running degraded (hook bridge not installed, proxy not bound, or every
   *  hook event 'Unknown'). Nothing listened before; the floor now badges the agent's card. */
  onHiveDegraded: (
    cb: (e: { agentId: string; name?: string; reason: string; message: string }) => void
  ): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string; name?: string; reason: string; message: string }) => cb(payload);
    ipcRenderer.on('hive:degraded', listener);
    return () => ipcRenderer.removeListener('hive:degraded', listener);
  },
  /** t-392d: the agents running degraded right now, kept in main, so a reloaded renderer (or a second
   *  window) shows the badges the live hive:degraded events set before it existed. */
  hiveDegradedAgents: (): Promise<Array<{ agentId: string; name?: string; reason: string; message: string }>> =>
    ipcRenderer.invoke('hive:degradedAgents'),
  onHiveMessage: (cb: (e: HiveRouteEvent) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: HiveRouteEvent) => cb(payload);
    ipcRenderer.on('hive:message', listener);
    return () => ipcRenderer.removeListener('hive:message', listener);
  },
  /** DEAD RECEIVER — nothing emits 'hive:enqueueToAgent'. Kept because it is
   *  inherited surface upstream still carries and it costs nothing (t-395); the
   *  claim that "main emits this instead of bouncing" was the part that was
   *  false, and false since before v0.4.6.
   *
   *  The live equivalent is `onHiveTerminalHandoff` below, on
   *  'hive:terminalHandoff', which main really does emit. Anyone
   *  following this listener looking for its sender will not find one — that is
   *  the measurement, not a suspicion. */
  onHiveEnqueue: (cb: (e: { targetId: string; text: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { targetId: string; text: string }) => cb(payload);
    ipcRenderer.on('hive:enqueueToAgent', listener);
    return () => ipcRenderer.removeListener('hive:enqueueToAgent', listener);
  },
  /** A MAIN-initiated agent spawn (e.g. a voice hire via rt-5) — the renderer adds
   *  the floor card from this descriptor since it didn't initiate the hire itself. */
  onHiveAgentSpawned: (
    cb: (rec: {
      id: string; name: string; provider?: string; cwd: string;
      command?: string; role?: string; worktreePath?: string;
      character?: string; accent?: string;
    }) => void
  ): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload);
    ipcRenderer.on('hive:agentSpawned', listener);
    return () => ipcRenderer.removeListener('hive:agentSpawned', listener);
  },
  /** A MAIN-initiated agent kill/archive (e.g. a voice kill via rt-5) — the renderer
   *  archives the floor card since it didn't initiate the kill itself. */
  /** t-549: voice "unarchive X": the renderer restores X through the ARCHIVED list's own
   *  path (spawnPty → ensureAgent with its folder, model and command). */
  onHiveRestoreArchived: (
    cb: (rec: { id: string; name?: string; provider?: string; cwd?: string; role?: string }) => void
  ): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload);
    ipcRenderer.on('hive:restoreArchived', listener);
    return () => ipcRenderer.removeListener('hive:restoreArchived', listener);
  },
  onHiveAgentArchived: (cb: (e: { id: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { id: string }) => cb(payload);
    ipcRenderer.on('hive:agentArchived', listener);
    return () => ipcRenderer.removeListener('hive:agentArchived', listener);
  },
  /** Register a listener for terminal work-order handoffs (#53) — hive mail to a
   *  hookless provider that can't drain an inbox; the renderer types it into the
   *  agent's REPL as a work order. */
  onHiveTerminalHandoff: (cb: (e: HiveTerminalHandoffEvent) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: HiveTerminalHandoffEvent) => cb(payload);
    ipcRenderer.on('hive:terminalHandoff', listener);
    return () => ipcRenderer.removeListener('hive:terminalHandoff', listener);
  },

  // ─── Shareable hires (deep link / file import) ────────────────────────────
  /** Fired when a validated hire manifest arrives via the munderdifflin://
   *  deep link. The renderer opens the Add-Agent modal pre-filled — import
   *  never spawns anything by itself. */
  onHireImport: (cb: (manifest: HireManifest) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, manifest: HireManifest) => cb(manifest);
    ipcRenderer.on('hire:import', listener);
    return () => ipcRenderer.removeListener('hire:import', listener);
  },
  /** Fired when a deep-linked manifest failed validation/fetch. */
  onHireError: (cb: (info: { error: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, info: { error: string }) => cb(info);
    ipcRenderer.on('hire:error', listener);
    return () => ipcRenderer.removeListener('hire:error', listener);
  },
  /** Signal readiness and pull any queued deep-linked manifests (cold-start
   *  links, links that arrived during load). Resolves the queued list. */
  drainPendingHires: (): Promise<HireManifest[]> =>
    ipcRenderer.invoke('hire:drainPending'),
  /** Open a multi-file picker and validate every selected hire manifest. */
  importHireFiles: (): Promise<{
    ok: boolean;
    manifests: HireManifest[];
    errors: string[];
    error?: string;
  }> =>
    ipcRenderer.invoke('hire:openFile'),

  // ─── Config changes ──────────────────────────────────────────────────────
  /** Fired whenever a setting is saved, with the full updated config. */
  onConfigChanged: (cb: (config: HarnessConfig) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, config: HarnessConfig) => cb(config);
    ipcRenderer.on('config:changed', listener);
    return () => ipcRenderer.removeListener('config:changed', listener);
  },

  // ─── LAN Teams (t-651) ───────────────────────────────────────────────────
  // hive/research/munder-difflin/t631-lan-teams-architecture.md, D12. Toggles/port/staticPeers
  // are plain `teams.*` HarnessConfig fields — write them through updateConfig above, same as
  // any other setting; these channels are only the read-only snapshot and the pairing actions.
  teamsSnapshot: (): Promise<TeamsSnapshot> => ipcRenderer.invoke('teams:snapshot'),
  /** t-915: one elevated netsh repair of the Teams firewall rule (Windows only). */
  teamsFixFirewall: (): Promise<{ outcome: 'ok' | 'declined' | 'failed' | 'unverified' }> => ipcRenderer.invoke('teams:fixFirewall'),
  /** t-915: one elevated Set-NetConnectionProfile -NetworkCategory Private for a Public network Teams uses. */
  teamsSetNetworkPrivate: (alias: string): Promise<{ outcome: 'ok' | 'declined' | 'failed' | 'unverified' }> =>
    ipcRenderer.invoke('teams:setNetworkPrivate', alias),
  teamsOffloadDecision: (action: 'approve' | 'reject' | 'cancel', decision: import('../shared/teamsIpc').TeamOffloadDecision): Promise<TeamsActionResult> =>
    ipcRenderer.invoke('teams:offloadDecision', { action, ...decision }),
  /** t-798: the outbound entry point — a card + a peer + the operator's description become a proposal. */
  teamsProposeOffload: (request: import('../shared/teamsIpc').TeamOffloadRequest): Promise<import('../shared/teamsIpc').TeamOffloadProposeResult> =>
    ipcRenderer.invoke('teams:proposeOffload', request),
  teamsConvergenceDecision: (correlation_id: string, choice: 'ignore' | 'review'): Promise<TeamsActionResult> =>
    ipcRenderer.invoke('teams:convergenceDecision', { correlation_id, choice }),
  /** Single symmetric Pair action. Each operator presses it once; retrying is idempotent. */
  teamsPair: (target: import('../shared/teamsIpc').TeamPairTarget): Promise<TeamsActionResult> =>
    ipcRenderer.invoke('teams:pair', target),
  /** Rolling-upgrade aliases retained for older renderer bundles. */
  teamsBeginPairing: (target: { team_id: string } | { host: string; port: number }): Promise<TeamsActionResult> =>
    ipcRenderer.invoke('teams:beginPairing', target),
  /** The operator's Confirm click in the pairing dialog (D5's both-screens ritual). */
  teamsConfirmPairing: (teamId: string): Promise<TeamsActionResult> =>
    ipcRenderer.invoke('teams:confirmPairing', teamId),
  teamsCancelPairing: (teamId: string): Promise<TeamsActionResult> =>
    ipcRenderer.invoke('teams:cancelPairing', teamId),
  /** t-940: "Search for teams" — one /24 sweep and one multicast hello, now, with an answer. */
  teamsScanNow: (): Promise<import('../shared/teamsIpc').TeamsScanResult> =>
    ipcRenderer.invoke('teams:scanNow'),
  teamsIgnoreCandidate: (teamId: string): Promise<TeamsActionResult> =>
    ipcRenderer.invoke('teams:ignoreCandidate', teamId),
  teamsUnpair: (teamId: string): Promise<TeamsActionResult> =>
    ipcRenderer.invoke('teams:unpair', teamId),
  teamsSetPeerControls: (controls: import('../shared/teamsIpc').TeamPeerControls): Promise<TeamsActionResult> =>
    ipcRenderer.invoke('teams:setPeerControls', controls),
  /** t-800a, the C7 review ritual in three deliberate steps. They are separate channels because
   *  they are separate operator decisions: looking is not approving, and approving is not running. */
  teamsReviewOpen: (correlation_id: string, transfer_id: string): Promise<import('../shared/teamsIpc').TeamReviewOpenResult> =>
    ipcRenderer.invoke('teams:reviewOpen', { correlation_id, transfer_id }),
  teamsReviewApprove: (approval: import('../shared/teamsIpc').TeamReviewApproval): Promise<TeamsActionResult> =>
    ipcRenderer.invoke('teams:reviewApprove', approval),
  teamsReviewRun: (correlation_id: string): Promise<import('../shared/teamsIpc').TeamReviewRunResult> =>
    ipcRenderer.invoke('teams:reviewRun', correlation_id),
  /** t-800b: verify locally once more and land the branch. Separate from the run above because it
   *  is a separate decision: running a stranger's code in a sandbox is not agreeing to keep it. */
  teamsConvergenceIncorporate: (correlation_id: string): Promise<import('../shared/teamsIpc').TeamIncorporateResult> =>
    ipcRenderer.invoke('teams:convergenceIncorporate', correlation_id),
  teamsSendArtifact: (teamId: string): Promise<TeamArtifactSendResult> =>
    ipcRenderer.invoke('teams:sendArtifact', { team_id: teamId }),
  teamsSetRole: (role: 'normal' | 'orchestrator', peerTeamId?: string): Promise<TeamsActionResult> =>
    ipcRenderer.invoke('teams:setRole', { role, peer_team_id: peerTeamId }),
  teamsRenameCodename: (next: string): Promise<{ ok: boolean; codename?: string; error?: string }> =>
    ipcRenderer.invoke('teams:renameCodename', next),
  teamsResetCodename: (): Promise<{ ok: boolean; codename?: string; error?: string }> =>
    ipcRenderer.invoke('teams:resetCodename'),
  teamsRenameTeam: (next: string): Promise<{ ok: boolean; team_name?: string; error?: string }> =>
    ipcRenderer.invoke('teams:renameTeam', next),
  /** Fired after any snapshot-affecting change (discovery tick, pairing step, rename, unpair). */
  onTeamsChanged: (cb: (snapshot: TeamsSnapshot) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, snapshot: TeamsSnapshot) => cb(snapshot);
    ipcRenderer.on('teams:changed', listener);
    return () => ipcRenderer.removeListener('teams:changed', listener);
  },

  // ─── Quit confirmation ───────────────────────────────────────────────────
  /** t-589: main asks this window to queue a Stapler capture for Michael (useStaplerInbox.ts). */
  onStaplerDeliver: (cb: (req: { nonce: number; body: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, req: { nonce: number; body: string }) => cb(req);
    ipcRenderer.on('stapler:deliver', listener);
    return () => ipcRenderer.removeListener('stapler:deliver', listener);
  },
  staplerDelivered: (reply: { nonce: number; ok: boolean; noMichael?: boolean; error?: string }): void =>
    ipcRenderer.send('stapler:delivered', reply),
  /** t-589 B: the puck's words, resolved by this window's i18n, for main to hand the puck. */
  staplerSetCopy: (copy: Record<string, string>): void => ipcRenderer.send('stapler:copy', copy),
  onCloseRequested: (cb: (info: { ptyCount: number }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, info: { ptyCount: number }) => cb(info);
    ipcRenderer.on('app:closeRequested', listener);
    return () => ipcRenderer.removeListener('app:closeRequested', listener);
  },
  confirmClose: (): Promise<void> => ipcRenderer.invoke('app:confirmClose'),
  cancelClose: (): Promise<void> => ipcRenderer.invoke('app:cancelClose'),

  // ─── Power / wake (auto-revive wedged PTYs after sleep/lock) ────────────────
  /** Subscribe to the main-process power-resume signal; returns an unsubscribe
   *  fn. The main process catches up after a sleep/unlock and reports the PTY
   *  ids that wedged across it in `dead` — the renderer respawns ONLY those
   *  (empty `dead[]` = no-op). Same main→renderer push pattern as onClosingTime. */
  onPowerResume: (cb: (e: PowerResumeEvent) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: PowerResumeEvent) => cb(payload);
    ipcRenderer.on('power:resume', listener);
    return () => ipcRenderer.removeListener('power:resume', listener);
  },
  /** t-624b: god's UNSTICK restart rung stopped this agent; respawn it resuming its session. */
  /** t-2138 (E): main stopped this Codex agent because its account hit its usage limit; the
   *  renderer switches the agent to `account` and respawns it resuming its session. */
  onCodexAccountMove: (cb: (e: CodexAccountMoveEvent) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: CodexAccountMoveEvent) => cb(payload);
    ipcRenderer.on('agent:codexAccountMove', listener);
    return () => ipcRenderer.removeListener('agent:codexAccountMove', listener);
  },
  /** t-2138 (E): the Codex account pool — order, and each account's usage windows. */
  codexPool: (): Promise<CodexPoolView> => ipcRenderer.invoke('codex:pool'),
  codexSetAccountOrder: (order: string[]): Promise<{ ok: boolean }> => ipcRenderer.invoke('codex:setAccountOrder', order),
  onUnstickRestart: (cb: (e: UnstickRestartEvent) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: UnstickRestartEvent) => cb(payload);
    ipcRenderer.on('agent:unstickRestart', listener);
    return () => ipcRenderer.removeListener('agent:unstickRestart', listener);
  },
  /** t-2025: the `rotate` context trigger stopped this agent; respawn it WITHOUT resuming
   *  (a fresh session) and type `seedText` as its first turn. */
  onRotateSession: (cb: (e: RotateSessionEvent) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: RotateSessionEvent) => cb(payload);
    ipcRenderer.on('agent:rotateSession', listener);
    return () => ipcRenderer.removeListener('agent:rotateSession', listener);
  },
  /** t-2025: ask main to attempt a rotation for this agent (pilot allowlist + t-2021 retry +
   *  memory-condense gates all live in main; see src/main/index.ts's attemptRotate). `info`
   *  (angela R2) carries the ctx reading main has no telemetry of its own for — the
   *  pilot's measurement payload on the resulting `rotate`/`rotate-failed` log line. */
  rotateAgent: (
    id: string,
    info?: { contextPct: number | null; contextTokens: number | null }
  ): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('agent:rotate', id, info),

  // ─── Multi-window floors ───────────────────────────────────────────────────
  /** Open a new floor (independent office window). No-op when the multiWindow
   *  flag is off. Resolves { ok } indicating whether a window opened. */
  newFloor: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('window:newFloor'),

  // ─── Closing time (graceful shutdown via the hive) ─────────────────────────
  /** Start the closing-time protocol: the god broadcasts shutdown, every worker
   *  saves its memory and ACKs, the god concludes — then the app quits itself.
   *  Resolves with ok:false (+ error) when no god agent is running. */
  startClosingTime: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('app:startClosingTime'),
  /** Abort an in-progress closing time and tell the floor to resume work. */
  cancelClosingTime: (): Promise<void> => ipcRenderer.invoke('app:cancelClosingTime'),
  /** Progress events for the quit dialog: started → progress (ACK counts) →
   *  complete (the app tears down moments later) | timeout | cancelled. */
  onClosingTime: (cb: (ev: ClosingTimeEvent) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, ev: ClosingTimeEvent) => cb(ev);
    ipcRenderer.on('app:closingTime', listener);
    return () => ipcRenderer.removeListener('app:closingTime', listener);
  },

  // ─── Reset ─────────────────────────────────────────────────────────────────
  /** Wipe all hive data + the memory palace, reset config, and relaunch the app
   *  into onboarding. The process exits, so this promise never resolves. */
  resetAll: (): Promise<void> => ipcRenderer.invoke('app:resetAll'),

  // ─── Token telemetry (real usage + est. cost from CC transcripts) ──────────
  /** Current context size (tokens) of an agent's live session, read from the
   *  last assistant message of its transcript. Null until the agent's hooks
   *  have fired at least once (the transcript path is learned from them). */
  agentContext: (agentId: string): Promise<number | null> =>
    ipcRenderer.invoke('hive:agentContext', agentId),

  // ─── Live telemetry (OTel collector — the usage-provider seam + spans) ──────
  /** Live cumulative usage for an agent (OTel-preferred, transcript fallback). */
  telemetryUsage: (agentId: string): Promise<AgentUsageSample | null> =>
    ipcRenderer.invoke('telemetry:usage', agentId),
  /** Recent tool spans for an agent's waterfall (#7B.2). */
  telemetrySpans: (agentId: string): Promise<ToolSpan[]> =>
    ipcRenderer.invoke('telemetry:spans', agentId),
  /** Cold-start backfill of all agents' usage + recent spans. */
  telemetrySnapshot: (): Promise<TelemetrySnapshot> =>
    ipcRenderer.invoke('telemetry:snapshot'),
  /** Subscribe to live telemetry pushes; returns an unsubscribe fn. */
  onTelemetryEvent: (cb: (e: TelemetryEvent) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: TelemetryEvent) => cb(payload);
    ipcRenderer.on('telemetry:event', listener);
    return () => ipcRenderer.removeListener('telemetry:event', listener);
  },

  // ─── Circuit breaker (Lane A #6 state → avatars/meter) ──────────────────────
  /** Subscribe to breaker-state changes; returns an unsubscribe fn. */
  onBreakerState: (cb: (s: BreakerState) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: BreakerState) => cb(payload);
    ipcRenderer.on('control:breakerState', listener);
    return () => ipcRenderer.removeListener('control:breakerState', listener);
  },
  /** Push a breaker state to the renderer (Lane A's policy / interim glue calls this). */
  setBreakerState: (state: BreakerState): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('control:setBreakerState', state),

  // ─── Operator control over agents (#7C.1–7C.3) ──────────────────────────────
  /** Pause/unpause an agent — paused → its tool calls are denied at PreToolUse. */
  controlPause: (agentId: string, on: boolean): Promise<AgentControlSnapshot | null> =>
    ipcRenderer.invoke('control:pause', agentId, on),
  /** Pause/resume automatic inbox and queued-message delivery for one agent. */
  controlAutoDelivery: (agentId: string, paused: boolean): Promise<AgentControlSnapshot | null> =>
    ipcRenderer.invoke('control:autoDelivery', agentId, paused),
  /** Clear pause + halt so the agent can run again. */
  controlResume: (agentId: string): Promise<AgentControlSnapshot | null> =>
    ipcRenderer.invoke('control:resume', agentId),
  /** Gate/ungate a specific tool for an agent (denied at PreToolUse). */
  controlGateTool: (agentId: string, tool: string, on: boolean): Promise<AgentControlSnapshot | null> =>
    ipcRenderer.invoke('control:gateTool', agentId, tool, on),
  /** Queue a steer note — injected as context on the agent's next hook (#7C.2). */
  controlSteer: (agentId: string, text: string): Promise<AgentControlSnapshot | null> =>
    ipcRenderer.invoke('control:steer', agentId, text),
  /** Request a graceful stop at the next hook boundary (#7C.3). */
  controlHalt: (agentId: string): Promise<AgentControlSnapshot | null> =>
    ipcRenderer.invoke('control:halt', agentId),
  /** Read an agent's current control snapshot. */
  controlSnapshot: (agentId: string): Promise<AgentControlSnapshot | null> =>
    ipcRenderer.invoke('control:snapshot', agentId),
  /** Subscribe to gate/deny events (a tool was blocked); returns unsubscribe fn. */
  onApprovalRequest: (cb: (e: { agentId: string; tool?: string; reason?: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string; tool?: string; reason?: string }) => cb(payload);
    ipcRenderer.on('control:approvalRequest', listener);
    return () => ipcRenderer.removeListener('control:approvalRequest', listener);
  },

  // ─── Task kanban (hive/tasks.json) ───────────────────────────────────────
  /** Atomically append one card against the latest main-process ledger. */
  hiveAddTask: (task: HiveTask): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('hive:addTask', task),
  /** t-777 — AskMe answers this machine recorded but never managed to tell the god about.
   *  Rebuilt from a local sidecar, so the warning survives a restart and not just navigation. */
  askMePendingNotices: (): Promise<Array<{ id: string; title: string; question: string; answer: string; askedAt: string; index: number }>> =>
    ipcRenderer.invoke('askme:pendingNotices'),
  /** Record that the god now knows about this answer. Idempotent. */
  askMeMarkNotified: (id: string, askedAt: string, index: number): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('askme:markNotified', id, askedAt, index),
  /** Record that THIS machine tried to tell the god, before the attempt can fail. */
  askMeMarkAttempted: (id: string, askedAt: string, index: number): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('askme:markAttempted', id, askedAt, index),
  /** Atomically patch one named card without replacing unrelated cards/fields. */
  hivePatchTask: (
    id: string,
    patch: Partial<Omit<HiveTask, 'id'>>
  ): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('hive:patchTask', id, patch),
  /** Atomically remove one named card from the latest main-process ledger. */
  hiveDeleteTask: (id: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('hive:deleteTask', id),

  // ─── Scheduled missions (recurring auto-dispatch) ──────────────────────────
  listMissions: (): Promise<ScheduledMission[]> => ipcRenderer.invoke('missions:list'),
  /** t-774: resolves the STORED list either way. On `ok: false` the write did not land
   *  (or the timers were not re-armed), so `missions` is what is actually running — the
   *  caller puts the switches back on that, rather than leaving one reading OFF over a
   *  mission that still fires. */
  saveMissions: (missions: ScheduledMission[]): Promise<{ ok: boolean; error?: string; missions: ScheduledMission[] }> =>
    ipcRenderer.invoke('missions:save', missions),
  /** Fires when the scheduler stamps a mission's lastFiredAt (a beat/dispatch),
   *  so the SCHEDULES panel can refresh "last fired" without a reload. */
  onMissionsUpdated: (cb: () => void): (() => void) => {
    const listener = (): void => cb();
    ipcRenderer.on('missions:updated', listener);
    return () => ipcRenderer.removeListener('missions:updated', listener);
  },
  /** Fires when an autoCompact mission ticks — the renderer queues a /compact
   *  per agent (deduped) and delivers it when each agent is idle. */
  onAutoCompact: (cb: () => void): (() => void) => {
    const listener = (): void => cb();
    ipcRenderer.on('mission:autoCompact', listener);
    return () => ipcRenderer.removeListener('mission:autoCompact', listener);
  },

  // ─── Full-text search across hive files (board, tasks, memory) ─────────────
  textSearch: (q: string): Promise<{ ok: boolean; results: Array<{ source: string; excerpt: string }> }> =>
    ipcRenderer.invoke('hive:textSearch', q),

  // ─── GitHub issue ingestion (gh CLI) ───────────────────────────────────────
  /** List up to 30 open issues in the repo at `cwd` via the `gh` CLI. Returns
   *  `{ ok: false, error }` if `gh` is missing/unauthenticated or `cwd` isn't a repo. */
  githubIssues: (cwd: string): Promise<{ ok: boolean; issues?: GHIssue[]; error?: string }> =>
    ipcRenderer.invoke('github:issues', cwd),

  // ─── GitHub CI status watcher (gh CLI) ─────────────────────────────────────
  /** List up to 5 recent CI (GitHub Actions) runs in the repo at `cwd` via the
   *  `gh` CLI. Returns `{ ok: false, error }` if `gh` is missing/unauthenticated,
   *  `cwd` isn't a repo, or the repo has no Actions. */
  githubCIRuns: (cwd: string): Promise<{ ok: boolean; runs?: CIRun[]; error?: string }> =>
    ipcRenderer.invoke('github:ciRuns', cwd),

  // ─── Desktop notifications ───────────────────────────────────────────────────
  /** Toggle native desktop notifications for agent lifecycle events. */
  setNotifications: (v: boolean): Promise<HarnessConfig> =>
    ipcRenderer.invoke('app:setNotifications', v),

  // ─── Reliability / OS integration (onboarding permissions step) ──────────────
  /** Open a System Settings deep-link (or https URL) in the OS handler. Main
   *  restricts the scheme; the renderer just points at the pane. */
  openExternal: (url: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('app:openExternal', url),
  /** Toggle macOS "Open at Login". Resolves to the resulting state (no prompt). */
  setLoginItem: (enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke('app:setLoginItem', enabled),

  // ─── Agent lifecycle (archival) ─────────────────────────────────────────────
  /** Archive/unarchive a hive agent in the registry. Closing a terminal tab
   *  archives it automatically via pty:kill; this is the explicit primitive. */
  /** t-556a: one of the two boot events (main keeps the allowlist). */
  hiveBootEvent: (kind: 'renderer-ready' | 'hive-picker-open'): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('hive:bootEvent', kind),
  /** t-560: main's view of the home at boot (before the bootstrap) and of the saved hive. */
  hiveStartupProbe: (): Promise<{ current: { home: string; ok: boolean; reason?: string } | null; pinned: { home: string; ok: boolean; reason?: string } | null }> =>
    ipcRenderer.invoke('hive:startupProbe'),
  hiveSetArchived: (id: string, archived: boolean): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('hive:setArchived', id, archived),
  /** t-496: what a direct delete would take: the agent's hive folder (null when
   *  none) and the engine config homes inside it that are kept. Removes nothing. */
  hiveDeletePreview: (id: string): Promise<{ ok: boolean; folder?: string | null; kept?: string[]; error?: string }> =>
    ipcRenderer.invoke('hive:deletePreview', id),
  /** t-496: delete an agent. Roster backup first, then its registry entry, and its
   *  hive folder only when `deleteFolder` is true. */
  hiveDeleteAgent: (id: string, deleteFolder: boolean): Promise<{ ok: boolean; backup?: string; folderRemoved?: boolean; kept?: string[]; error?: string }> =>
    ipcRenderer.invoke('hive:deleteAgent', id, deleteFolder),

  // ─── Slack integration (Slack message → Michael's queue) ─────────────────────
  /** Register a listener for inbound Slack messages; returns an unsubscribe fn.
   *  The message carries the thread coordinates needed to reply in-thread. */
  onSlackMessage: (cb: (msg: { text: string; channel: string; ts: string; thread_ts: string; autonomyPreamble?: string; files?: { path: string; name: string; mimetype: string }[] }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, msg: { text: string; channel: string; ts: string; thread_ts: string; autonomyPreamble?: string; files?: { path: string; name: string; mimetype: string }[] }) => cb(msg);
    ipcRenderer.on('slack:incomingMessage', listener);
    return () => ipcRenderer.removeListener('slack:incomingMessage', listener);
  },
  /** Start the Slack webhook server; returns the public tunnel URL to paste into
   *  the Slack app's Event Subscriptions → Request URL. */
  slackStart: (): Promise<{ ok: boolean; url?: string; error?: string }> =>
    ipcRenderer.invoke('slack:start'),
  /** Stop the Slack webhook server + tunnel. */
  slackStop: (): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('slack:stop'),
  /** Current connection state + last Request URL (so Settings can hydrate the
   *  "Connected" badge and re-show the persisted tunnel URL on reopen). */
  slackStatus: (): Promise<{ running: boolean; url?: string; heldLost?: { channel: string; ts: string; at: number }[] }> =>
    ipcRenderer.invoke('slack:status'),
  /** t-588y: acknowledge the held Slack messages main could not record (empties the list). */
  slackAckHeldLost: (): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('slack:ackHeldLost'),
  /** Post a reply into a Slack thread (the bot token stays in main). Used for the
   *  renderer's immediate "queued" ack. */
  slackReply: (m: { channel: string; thread_ts: string; text: string }): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('slack:reply', m),
  /** Absolute path to the bundled reply helper, for the office worker's
   *  end-of-run "post your summary back to Slack" instruction. */
  slackReplyScriptPath: (): Promise<string> =>
    ipcRenderer.invoke('slack:replyScriptPath'),
  /** Persist Slack settings (and stop the server if disabled / secret cleared). */
  slackSetConfig: (patch: {
    signingSecret?: string; botToken?: string; channelId?: string; port?: number; enabled?: boolean;
    proactivePosting?: boolean; mode?: 'strict' | 'allow-all' | 'communication-only';
  }): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('slack:setConfig', patch),

  // ─── Generic webhook + status API (POST → work, GET → status) ────────────────
  /** Start the generic webhook server; returns the public endpoint URL callers
   *  POST to (secret-gated) and GET a token's status from. */
  webhookStart: (): Promise<{ ok: boolean; url?: string; error?: string }> =>
    ipcRenderer.invoke('webhook:start'),
  /** Stop the generic webhook server + tunnel. */
  webhookStop: (): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('webhook:stop'),
  /** Current state + last endpoint URL (so Settings can hydrate the badge/URL). */
  webhookStatus: (): Promise<{ running: boolean; url?: string }> =>
    ipcRenderer.invoke('webhook:status'),
  /** Mint + persist a fresh secret and return it for the user to copy. */
  webhookGenerateSecret: (): Promise<{ ok: boolean; secret?: string }> =>
    ipcRenderer.invoke('webhook:generateSecret'),
  /** Persist webhook settings (and stop the server if disabled / secret cleared). */
  webhookSetConfig: (patch: {
    secret?: string; port?: number; enabled?: boolean;
  }): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('webhook:setConfig', patch),

  // ─── Triggers: context (auto-compact / auto-clear) ──────────────────────────
  /** The two context rules (cadence + pressure gate + message), deep-filled. */
  getContextTrigger: (): Promise<ContextTriggerConfig> =>
    ipcRenderer.invoke('triggers:getContext'),
  /** Persist both rules and RE-ARM main's timers; resolves to what was stored
   *  (main clamps the cadence/percentages, so the echo is authoritative).
   *  t-774: `config` is the cadence the timers are ACTUALLY running, so on `ok: false`
   *  it is the old one — the controls go back to it instead of displaying numbers
   *  nobody holds. */
  setContextTrigger: (cfg: ContextTriggerConfig): Promise<{ ok: boolean; error?: string; config: ContextTriggerConfig }> =>
    ipcRenderer.invoke('triggers:setContext', cfg),
  /** Fires when a context rule comes due. `rule` rides along because main owns
   *  only the CADENCE — the renderer applies the per-agent pressure gate and
   *  queues the command for each agent that qualifies. */
  onContextTrigger: (cb: (evt: { action: 'compact' | 'clear' | 'rotate'; rule: ContextRule }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { action: 'compact' | 'clear' | 'rotate'; rule: ContextRule }) => cb(payload);
    ipcRenderer.on('trigger:context', listener);
    return () => ipcRenderer.removeListener('trigger:context', listener);
  },

  // ─── Triggers: webhook endpoints (many endpoints, one server + tunnel) ──────
  /** Every configured endpoint, enabled or not. */
  /** t-787: every webhook door answers with `hasSecret`, never the secret itself. */
  listWebhooks: (): Promise<WebhookTriggerView[]> => ipcRenderer.invoke('webhooks:list'),
  /** Replace the whole list; main normalises each row (a blank secret keeps the
   *  stored one, an unknown mode keeps the stored one) and hot-swaps the running
   *  server's endpoints WITHOUT a restart, so no other caller's URL changes. */
  saveWebhooks: (list: WebhookTriggerDraft[]): Promise<WebhookTriggerView[]> =>
    ipcRenderer.invoke('webhooks:save', list),
  /** Revoke one endpoint; resolves to the remaining list. */
  // t-771: `{ ok }` says whether the endpoint really stopped answering; `list` is
  // what is REALLY persisted, so a failed revoke can put the row back on screen.
  deleteWebhook: (id: string): Promise<{ ok: boolean; list: WebhookTriggerView[]; error?: string }> =>
    ipcRenderer.invoke('webhooks:delete', id),
  /** Mint a 256-bit secret for the operator to paste into their caller. Not
   *  persisted until the endpoint carrying it is saved. */
  generateWebhookSecret: (): Promise<string> => ipcRenderer.invoke('webhooks:generateSecret'),
  /** Server state, the tunnel root, and each endpoint's full public URL (`url` is
   *  '' until a tunnel has come up). */
  webhooksStatus: (): Promise<{ running: boolean; url?: string; endpoints: { id: string; url: string }[] }> =>
    ipcRenderer.invoke('webhooks:status'),

  // ─── Triggers: organisation (clone-node peer messaging) ─────────────────────
  /** PERSISTENCE ONLY — the peer transport does not exist yet, so setting this
   *  stores the key and mode and starts nothing. */
  // t-827: the ARGUMENT still carries the key (that is how it is set); the ANSWER does not.
  // Stating `OrgTriggerConfig` on the way back was the same mistake t-787 named one file over —
  // a preload that declares the rule beside a type that breaks it.
  getOrgTrigger: (): Promise<OrgTriggerView> => ipcRenderer.invoke('org:getTrigger'),
  // t-829: the ARGUMENT is a PATCH, which is what the handler has always implemented — it keeps
  // the stored value of every field the caller omits (`typeof p.apiKey === 'string' ? … :
  // current.apiKey`). Declaring a whole `OrgTriggerConfig` forced a renderer that no longer holds
  // the key to invent one in order to flip a toggle, and inventing it is how a key gets erased.
  setOrgTrigger: (patch: Partial<OrgTriggerConfig>): Promise<OrgTriggerView> =>
    ipcRenderer.invoke('org:setTrigger', patch),

  // ─── Triggers: history ledger + approval gate ───────────────────────────────
  /** The whole ledger, newest first (both directions, both sources). */
  listTriggerHistory: (): Promise<TriggerHistoryEntry[]> =>
    ipcRenderer.invoke('triggerHistory:list'),
  /** Answer a held message. 'approved' RELEASES it to the hive (card + god
   *  request, the same path an auto-allowed message takes); 'rejected' only flips
   *  the verdict. Deciding an already-decided entry is a no-op, never a second
   *  dispatch. Resolves to the updated row, or { ok: false, error } when the id is gone
   *  or nothing was dispatched (t-588v: the tab then rolls its optimistic verdict back). */
  decideTriggerHistory: (arg: { id: string; decision: 'approved' | 'rejected' }): Promise<TriggerHistoryEntry | { ok: false; error: string }> =>
    ipcRenderer.invoke('triggerHistory:decide', arg),
  /** Wipe the ledger, or just one source's half of it. */
  clearTriggerHistory: (source?: 'webhook' | 'org' | 'slack'): Promise<void> =>
    ipcRenderer.invoke('triggerHistory:clear', source),
  /** Fires whenever the ledger changes (an inbound arrived, a verdict landed, a
   *  reply was paired), so the history tab live-refreshes. */
  onTriggerHistoryUpdated: (cb: () => void): (() => void) => {
    const listener = (): void => cb();
    ipcRenderer.on('triggerHistory:updated', listener);
    return () => ipcRenderer.removeListener('triggerHistory:updated', listener);
  },

  // ─── Free Flow (voice dictation → message queue) ─────────────────────────────
  /** Persist Free Flow settings (flag / Groq key / model). The Groq key is stored
   *  in main config; entry point B (hold-Option) is renderer-side, no hotkey here. */
  freeflowSetConfig: (patch: {
    /** t-787 R2: a blank `apiKey` KEEPS the stored one; `clearApiKey` removes it. */
    enabled?: boolean; apiKey?: string; model?: string; clearApiKey?: boolean;
  }): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('freeflow:setConfig', patch),
  /** Transcribe one captured audio clip via Groq (the key stays in main; only the
   *  audio bytes go in and the transcript comes back). Gated on the flag + a key. */
  freeflowTranscribe: (arg: {
    audio: ArrayBuffer | Uint8Array; mimeType?: string; filename?: string; language?: string;
  }): Promise<{ ok: boolean; text?: string; error?: string }> =>
    ipcRenderer.invoke('freeflow:transcribe', arg),

  // ─── Integrations registry (Phase 2 — labeled REST endpoints via the secret broker) ──
  // Bridges the §6 IPC surface for the Settings UI. WRITE-ONLY secret contract end to
  // end: `integrationsList` returns records with secretRef redacted to `hasSecret`;
  // `integrationsSetSecret` takes a secret ONE WAY (never echoed); NO method ever
  // returns a secret value to the renderer. Method names match registryClient's
  // feature-detection (camelCase ↔ colon-channel), so its real path activates as-is.
  integrationsList: (): Promise<IntegrationRecordView[]> =>
    ipcRenderer.invoke('integrations:list'),
  integrationsTemplates: (): Promise<IntegrationTemplate[]> =>
    ipcRenderer.invoke('integrations:templates'),
  integrationsUpsert: (record: IntegrationRecord): Promise<{ ok: true; record: IntegrationRecordView } | { ok: false; error: string }> =>
    ipcRenderer.invoke('integrations:upsert', record),
  integrationsSetSecret: (req: { id: string; secret: string }): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('integrations:setSecret', req),
  integrationsRemove: (req: { id: string }): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('integrations:remove', req),
  integrationsTest: (req: { id: string; path?: string }): Promise<{ ok: boolean; status?: number; error?: string }> =>
    ipcRenderer.invoke('integrations:test', req),
  // Per-CLI-provider BYOK keys — WRITE-ONLY. `providerKeySet` stores a backend key one
  // way (never echoed); `providerKeyHas` returns only a boolean; no method ever returns
  // the plaintext. Keys are materialized MAIN-ONLY at spawn.
  providerKeySet: (req: { backend: string; key: string }): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('providerKey:set', req),
  providerKeyHas: (backend: string): Promise<boolean> =>
    ipcRenderer.invoke('providerKey:has', backend),
  providerKeyClear: (backend: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('providerKey:clear', backend),
  // Realtime Michael (voice orchestrator) — MAIN mints a short-lived EPHEMERAL token
  // from the BYOK OpenAI key; the real key NEVER crosses IPC. `realtimeHasOpenAiKey`
  // is a presence boolean only (gates the voice toggle, like providerKeyHas).
  realtimeHasOpenAiKey: (): Promise<boolean> =>
    ipcRenderer.invoke('realtime:hasKey'),
  realtimeMintToken: (
    req?: { model?: string }
  ): Promise<
    | { ok: true; token: string; expiresAt: number | null; sessionConfig: { model: string } }
    | { ok: false; error: string; code?: string }
  > => ipcRenderer.invoke('realtime:mintToken', req ?? {}),
  // rt-5 voice ACTIONS — the renderer holds NO policy; main (realtimeActions.ts) owns
  // the tiering, two-step verbal confirm, hard allowlist, and michael-voice
  // attribution. These just forward {verb,...args} and speak back `spoken`.
  realtimeAction: (
    payload: { verb: string } & Record<string, unknown>
  ): Promise<{ ok: boolean; spoken: string; needsConfirm?: boolean }> =>
    ipcRenderer.invoke('realtime:action', payload),
  realtimeActionConfirm: (
    req: { phrase: string }
  ): Promise<{ ok: boolean; spoken: string; needsConfirm?: boolean }> =>
    ipcRenderer.invoke('realtime:action:confirm', req),
  realtimeActionCancel: (): Promise<{ ok: boolean; spoken: string; needsConfirm?: boolean }> =>
    ipcRenderer.invoke('realtime:action:cancel'),
  // rt-12 completion seam — a voice-dispatched task finished. `summary` is the
  // human-speakable line Michael relays; the rest is context for a toast/log.
  onRealtimeCompletion: (
    cb: (evt: { correlationId: string; kind: string; targetAgentId: string; taskId?: string; summary: string; completedAt: number; objective?: string }) => void
  ): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: Parameters<typeof cb>[0]) => cb(payload);
    ipcRenderer.on('realtime:completion', listener);
    return () => ipcRenderer.removeListener('realtime:completion', listener);
  },
  /** Tell main whether a live voice session is open (drives queue-vs-push for completions). */
  realtimeSetSessionLive: (live: boolean): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('realtime:setSessionLive', live),
  /** Drain completions that arrived while no session was open (warm-start catch-up). */
  realtimeDrainCompletions: (): Promise<
    { correlationId: string; kind: string; targetAgentId: string; taskId?: string; summary: string; completedAt: number; objective?: string }[]
  > => ipcRenderer.invoke('realtime:drainCompletions'),
  /** Block until a tracked task completes (or times out) — backs the wait_for tool. */
  realtimeWaitFor: (
    taskId: string,
    timeoutMs?: number
  ): Promise<{ summary: string; targetAgentId: string; taskId?: string } | { timedOut: true; taskId: string }> =>
    ipcRenderer.invoke('realtime:waitFor', taskId, timeoutMs),
  /** v0.3.4: coalesced floor deltas pushed while a voice session is live — the
   *  renderer injects them into the conversation as silent items. */
  onRealtimeFloorDelta: (cb: (evt: { text: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { text: string }) => cb(payload);
    ipcRenderer.on('realtime:floorDelta', listener);
    return () => ipcRenderer.removeListener('realtime:floorDelta', listener);
  },
  /** v0.3.4: main-staged queue insertions (voice clear_context) — the renderer
   *  enqueues so delivery rides every existing safety gate. */
  onRealtimeEnqueue: (cb: (evt: { agentId: string; text: string }) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: { agentId: string; text: string }) => cb(payload);
    ipcRenderer.on('realtime:enqueue', listener);
    return () => ipcRenderer.removeListener('realtime:enqueue', listener);
  },
  /** v0.3.4: app self-knowledge — version + newest changelog sections. */
  appInfo: (): Promise<{ version: string; changelog: string }> =>
    ipcRenderer.invoke('app:info'),
  // ─── Roster mirror (agents + notes + queues, shared dev ↔ packaged) ─────────
  /** Read the roster file beside the hive. SYNCHRONOUS on purpose: the zustand
   *  store is created at module load, so an async read would arrive after the
   *  first render and the floor would flash empty. One blocking round trip at
   *  boot. `null` = no file (or unreadable) — the caller then uses localStorage. */
  rosterReadSync: (): RosterSnapshot | null => {
    try { return ipcRenderer.sendSync('roster:readSync') ?? null; } catch { return null; }
  },
  /** Which hive is open, synchronously — same boot-time constraint as
   *  `rosterReadSync`, and read in the same breath: the store has to know which
   *  hive its localStorage keys belong to before it decides to trust them. */
  harnessHomeSync: (): string | null => {
    try { return ipcRenderer.sendSync('config:homeSync') ?? null; } catch { return null; }
  },
  /** Mirror the roster to disk. Debounced by the caller; main keeps the previous
   *  contents as a backup and refuses a first write that would empty a full file. */
  rosterWrite: (snap: RosterSnapshot): Promise<{ ok: boolean; skipped?: string; error?: string }> =>
    ipcRenderer.invoke('roster:write', snap),

  // ─── Auto-update (v0.3.4; full state model v0.3.7) ──────────────────────────
  /** Push channel from main's updater — every stage of the pipeline, so the
   *  toolbar badge can show "checking", download progress, and the staged
   *  "restart to update" rather than only the terminal states. */
  onUpdateStatus: (cb: (status: UpdateStatus) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: UpdateStatus) => cb(payload);
    ipcRenderer.on('update:status', listener);
    return () => ipcRenderer.removeListener('update:status', listener);
  },
  /** The last known status — a reloaded window subscribes AFTER main may have
   *  already emitted, so it pulls the current state instead of waiting 6h. */
  updateCurrent: (): Promise<UpdateStatus> => ipcRenderer.invoke('update:current'),
  /** Quit and install the downloaded update — only ever called from an explicit
   *  "restart to update" click. */
  updateRestartAndInstall: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('update:restartAndInstall'),
  /** Manual re-check. */
  updateCheckNow: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('update:checkNow'),
  /** Start the download for an already-detected update (autoDownload normally
   *  beats the user to it; this is the explicit one-click path). */
  updateDownload: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('update:download'),
  /** Open the project's releases page for a notify-only update. */
  updateOpenRelease: (url?: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('update:openRelease', url),
  /** Which OS this window runs on, for platform-specific copy. */
  platform: process.platform as string,
  arch: process.arch as string,
  /** DEV ONLY — fabricate an update status so the toast can be inspected without
   *  cutting a release. Refused (`{ok:false}`) in a packaged build; see the
   *  handler in updater.ts. Call it from the devtools console:
   *    await window.cth.updateSimulate()                       // notify-only digest toast
   *    await window.cth.updateSimulate({ state: 'downloaded' }) // restart-to-update toast
   *    await window.cth.updateSimulate({ drop: true })          // the centered release page
   *    await window.cth.updateSimulate({ notes: '<!-- drop -->…' }) // your own drop */
  updateSimulate: (opts?: {
    state?: 'downloaded' | 'available-manual';
    version?: string;
    notes?: string;
    /** Preview the centered release page using the default drop template. */
    drop?: boolean;
  }): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('update:simulate', opts)
};

contextBridge.exposeInMainWorld('cth', api);

export type CthApi = typeof api;
