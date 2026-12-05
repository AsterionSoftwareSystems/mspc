// Mirrors src/main/config.ts. Kept as a renderer-side type-only module
// so we don't have to reach into the preload package to type-check.
import {
  AGENT_PROVIDER_PRESETS,
  autoModeExcludedByArgs,
  providerPreset,
  inferAgentProvider,
  isClaudeProvider,
  providerCanResume,
  type AgentProvider,
  type AgentProviderPreset,
  isGodEligible
} from '@shared/agentProvider';
import { tokenizeCommand as tokenize } from '@shared/commandLine';
import type {
  ContextTriggerConfig,
  OrgTriggerConfig,
  WebhookTriggerView
} from '@shared/triggers';
import { isNewer } from '@shared/updateState';
import modelCatalog from '@shared/modelCatalog.json';
import { mergeCodexModels } from '@shared/codexModels';
import { codexLiveCatalog } from './codexLive';
import type { ClaudeProfile } from '@shared/claudeProfiles';

export {
  AGENT_PROVIDER_PRESETS,
  providerPreset,
  inferAgentProvider,
  isClaudeProvider,
  providerCanResume,
  type AgentProvider
};

/** A recurring auto-dispatched mission (mirrors src/main/config.ts). */
export interface ScheduledMission {
  id: string;
  label: string;
  intervalMs: number;
  to: string;
  body: string;
  enabled: boolean;
  autoCompact?: boolean;
  lastFiredAt?: number;
  kind?: 'dispatch' | 'heartbeat' | 'compact';
  quietThresholdMs?: number;
}

/** Circuit-breaker thresholds (mirrors src/main/config.ts CircuitBreakerConfig). */
export interface CircuitBreakerConfig {
  enabled?: boolean;
  hardStop?: boolean;
  repeatedToolLimit?: number;
  errorStormLimit?: number;
  tokenVelocityPerMin?: number;
  /** t-583 S3: % of a Claude account's 5-hour window that trips (default 85, 0 = off). */
  windowTripPercent?: number;
}

/** Enterprise Knowledge Graph config (mirrors src/main/config.ts KnowledgeGraphConfig). */
export interface KnowledgeGraphConfig {
  enabled?: boolean;
  rootPath?: string;
}

/** LAN Teams (t-651, mirrors src/main/config.ts's TeamsConfig exactly — see that file for the
 *  §0.1 per-feature-toggle rationale). Only `enabled`/`discovery` do anything in Phase 1. */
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
  /** Self-identified audience from the first onboarding screen ('technical' vs
   *  'non-technical') — drives the copy register across onboarding. Mirrors
   *  src/main/config.ts. */
  audience?: 'technical' | 'non-technical';
  harnessHome: string | null;
  /** Recently-opened hive home folders (most-recent first) for the launch picker.
   *  Mirrors src/main/config.ts. */
  recentHives?: string[];
  /** t-560: which hive opens at startup. Mirrors src/main/config.ts. */
  hiveAtStartup?: { mode: 'last' | 'ask' | 'hive'; home?: string };
  registeredRepos: string[];
  autoMode: boolean;
  /** May the orchestrator ("Michael") spin up agents on its own? Default FALSE,
   *  so an absent value reads as off. Mirrors src/main/config.ts. */
  orchestratorMaySpawn?: boolean;
  defaultCommand: string;
  /** Default model for newly spawned agents (e.g. 'claude-sonnet-4-6[1m]'); unset = CLI default. */
  defaultModel?: string;
  /** Which provider+model powers the GOD orchestrator ("Michael"). Default
   *  'claude' / 'claude-opus-4-8'. Mirrors src/main/config.ts. */
  godProvider?: AgentProvider;
  godModel?: string;
  /** Per-server consent for the default MCP bundle, keyed by catalog id (mirrors
   *  src/main/config.ts; seeded from MCP_CATALOG). */
  mcpDefaults?: { [id: string]: { enabled: boolean } };
  semanticMemory: boolean;
  embeddingModel: 'minilm' | 'embeddinggemma';
  missions?: ScheduledMission[];
  opsStandupSeeded?: boolean;
  heartbeatSeeded?: boolean;
  notifications?: boolean;
  /** Opt-in "strong keep-alive": escalates the in-app power blocker to
   *  prevent-display-sleep so scheduled missions/terminals keep firing on time
   *  while away (battery cost; best on AC). Default off = survive + catch up on
   *  resume. Mirrors the main-process field (src/main/config.ts). */
  strongKeepalive?: boolean;
  /** Auto-update from GitHub releases (default ON; Settings → General). */
  autoUpdate?: boolean;
  /** t-624b: god's UNSTICK may restart a stuck agent's session (default ON; Settings → General). */
  unstickRestart?: boolean;
  /** Anonymous product analytics (default ON, opt-out; see TELEMETRY.md).
   *  Mirrors the main-process field (src/main/config.ts). */
  telemetryEnabled?: boolean;
  slackEnabled?: boolean;
  /** t-787: presence, never the value — main strips these in `redactConfig` before the
   *  config reaches any window, through both `config:get` and `config:changed`. */
  hasSlackSigningSecret?: boolean;
  hasSlackBotToken?: boolean;
  slackChannelId?: string;
  slackPort?: number;
  /** Opt-in app/voice-initiated proactive Slack posting (default OFF). Mirrors
   *  src/main/config.ts; the Slack-origin done-reply round-trip is never gated. */
  slackProactivePosting?: boolean;
  /** t-588s: the Slack gate's mode (mirrors src/main/config.ts; unset = 'allow-all'). */
  slackMode?: 'strict' | 'allow-all' | 'communication-only';
  /** Free Flow voice dictation (mirrors src/main/config.ts). */
  freeflowEnabled?: boolean;
  /** t-787 R2: presence only — the key stays in main (mirrors src/main/config.ts). */
  hasGroqApiKey?: boolean;
  freeflowModel?: string;
  /** t-589: the Stapler puck (default off). */
  staplerEnabled?: boolean;
  /** Realtime voice idle auto-disconnect (ms); default 180000 (3 min), 0 = never.
   *  Tuned in Settings → Realtime Michael; the cost cap stays the runaway guard. */
  realtimeIdleDisconnectMs?: number;
  costCapUsd?: number;
  /** Hard total-token ceiling across active agents (the user-facing budget). */
  costCapTokens?: number;
  /** Per-agent total-token ceiling, keyed by agent id. Overrides the floor budget
   *  for that agent's meter and trips the breaker for it alone. */
  agentTokenCaps?: Record<string, number>;
  autoDeliveryPausedAgents?: string[];
  maxTurns?: number;
  circuitBreaker?: CircuitBreakerConfig;
  /** Enterprise Knowledge Graph (multimodal context for agents). Default OFF. */
  knowledgeGraph?: KnowledgeGraphConfig;
  /** TV-show office themes feature flag (Settings picker + switch flow). Default OFF. */
  tvShowOffices?: boolean;
  /** Active office map/cast theme (honored only when tvShowOffices is on). */
  officeTheme?: 'office' | 'friends' | 'brooklyn99' | 'siliconvalley' | 'got' | 'hogwarts' | 'knightrider';
  /** App skin and light/dark theme (t-477 D5). Mirrors src/main/config.ts. */
  appSkin?: 'office' | 'professional';
  appTheme?: 'light' | 'dark';
  /** Per-CLI-provider local/self-hosted base URL (Ollama/LM Studio/vLLM, …) for the
   *  OpenCode/Crush/pi/qwen engines; applied at spawn. API KEYS are NOT stored here —
   *  they live write-only in the secret broker. */
  providerBaseUrls?: Partial<Record<AgentProvider, string>>;
  /** Per-CLI-provider default model slug, used to pre-fill the model picker. */
  providerDefaultModels?: Partial<Record<AgentProvider, string>>;
  /** Claude accounts (t-480, design t-478). Paths and labels only — never a
   *  token (shared/claudeProfiles.ts sanitizes every entry down to
   *  {id, label, configDir}). Unset = one account, the CLI's own: today exactly.
   *  Mirrors src/main/config.ts. */
  claudeProfiles?: ClaudeProfile[];
  /** The account new agents get. Unset = the CLI's own login (~/.claude).
   *  Mirrors src/main/config.ts. */
  defaultClaudeProfileId?: string;
  /** Plan per provider account (t-583), keyed `claude:<profileId|default>` or the provider id. Mirrors main. */
  providerPlans?: Record<string, string>;
  /** t-948: the operator's name per Codex account ('default' = ~/.codex). Mirrors main. */
  codexAccountLabels?: Record<string, string>;
  /** LAN Teams (t-651). Mirrors src/main/config.ts's TeamsConfig exactly. */
  teams?: TeamsConfig;
  /** Legacy single-webhook fields (mirrors src/main/config.ts, where they are
   *  deprecated in favour of `webhookTriggers` but still read until the server is
   *  rewired). Declared here so the surfaces that show them can stop widening this
   *  type locally.
   *  @deprecated Use `webhookTriggers`. */
  webhookEnabled?: boolean;
  /** @deprecated Use `webhookTriggers[].secret`. */
  /** t-787: presence only; the value stays in main. */
  hasWebhookSecret?: boolean;
  /** @deprecated The port belongs to the shared server, not to any one trigger. */
  webhookPort?: number;
  /** Auto-compaction / auto-clearing of agent terminal context. Main deep-fills
   *  both halves on read, so the renderer can treat the sub-keys as present
   *  (mirrors src/main/config.ts). */
  contextTrigger?: ContextTriggerConfig;
  /** Inbound HTTP endpoints, one per caller — replaces the legacy trio above. */
  /** t-787: the REDACTED view - main answers every webhook door with `hasSecret`. */
  webhookTriggers?: WebhookTriggerView[];
  /** Peer messaging between teammates' clone nodes (persistence + UI only). */
  orgTrigger?: OrgTriggerConfig;
  /** One-time guard for the main-process triggers migration; read-only here. */
  triggersMigratedV1?: boolean;
}

/** The Sonnet model with the 1M-token context window — used for Michael's prep
 *  assistant (cheap, large-context context gathering). Mirrors ASSISTANT_MODEL
 *  in src/main/assistant.ts; keep the two in sync. */
export const ASSISTANT_MODEL = 'claude-sonnet-4-6[1m]';

export interface ModelOption {
  /** undefined = use the CLI default (no --model flag) */
  id?: string;
  label: string;
  /** t-937: an older model, folded under "Show older" in the pickers. Still offered. */
  legacy?: boolean;
  /** t-2138 (B): Codex only — the installed CLI does not list this model; updating it should. */
  needsCliUpdate?: boolean;
}

/** One row of the model catalog. `minAppVersion` / `maxAppVersion` are INCLUSIVE
 *  app-version bounds: the model is offered while the running build sits inside
 *  them, and null (or an absent key) means unbounded in that direction. That is
 *  what lets a release introduce or retire a model without a code change.
 *
 *  PRERELEASES COUNT AS THEIR RELEASE. The comparison is major.minor.patch only
 *  (`isNewer` discards a `-rc.N` suffix), so `minAppVersion: '0.4.6'` IS offered
 *  on `0.4.6-rc.1`. That is deliberate and ruled on: an rc of a release should
 *  count as that release, it matches the update badge's own comparison, and the
 *  alternative would hide a new model from exactly the testers meant to
 *  exercise it. Bound a model to the release, not to its rc. */
interface CatalogModel {
  /** absent = use the CLI default (no --model flag) */
  id?: string;
  label: string;
  minAppVersion?: string | null;
  maxAppVersion?: string | null;
  /** t-937: superseded or retired by its vendor. NEVER a removal (the human's rule: "put the old
   *  ones under a see-older button") — the picker folds it, and anyone already on it keeps it. */
  legacy?: boolean;
}

interface ModelCatalog {
  version: number;
  providers: Record<string, CatalogModel[]>;
}

/** The model presets every provider picker offers.
 *
 *  These were a dozen hardcoded `ModelOption[]` arrays in this file, so shipping
 *  a model — one string — meant editing, type-checking and rebuilding renderer
 *  source. They now live in src/shared/modelCatalog.json, imported at BUILD time
 *  (no fs, no network, offline-safe) and filtered per running version, so adding
 *  a model is a one-line JSON edit and a model can name the releases it belongs
 *  to instead of appearing in builds whose CLI never shipped it.
 *
 *  What the arrays used to say — kept, because it explains why the entries look
 *  the way they do:
 *
 *  - claude: transcribed from the verified Anthropic table supplied for t-443.
 *    The ids are COMPLETE as written — no date suffixes appended — and
 *    claude-mythos-5-1 was deliberately absent (restricted-access programme, not a
 *    general-selector entry) until t-2138: the human holds that access and asked for
 *    Mythos 5.1 and 5.2, so both are listed with an honest "(restricted access)" label. One id predates that rule and was left alone:
 *    `claude-haiku-4-5-20251001` carries a date because that is how it already
 *    shipped here, and rewriting a working selection on a table that disagrees
 *    with the file was not a change worth making unasked — see the t-443 report.
 *    `[1m]` selects the 1M-token context-window variant. The list
 *    deliberately has NO "pass no --model flag" entry: every option names a real
 *    model, because the whole reason to open this picker is to know which model
 *    an agent is on, and a no-flag option resolves to whatever Claude Code
 *    happens to choose — which the UI cannot show and the user cannot predict.
 *    The harness default is marked ` · default` instead, and it names a real model.
 *  - The leading `CLI default` entry several providers carry means no `--model`
 *    flag at all — whatever the CLI itself defaults to. That is NOT the harness's
 *    `config.defaultModel`; the pickers mark that one separately, and labelling
 *    both "default" is what made the two impossible to tell apart.
 *  - codex: the ids are the SLUGS of the installed CLI's own catalog
 *    (`codex debug models`, codex-cli 0.154.0, read 2026-09-11) — the flag-side
 *    source, because what `--model` accepts is the catalog `slug`, and a web page
 *    is only a screen. Offered: gpt-6-astra, gpt-5.6-sol/terra/luna, gpt-5.5 —
 *    every slug the CLI marks `visibility: list`. Cross-checked offline against
 *    the engine binary itself, with a positive control on the 5.6 slugs.
 *    EXCLUDED, each with its reason:
 *      gpt-5.3-codex-spark — on the vendor's web page, but absent from BOTH the
 *        CLI catalog and the engine binary; offering it would put a model this
 *        install does not know in the picker. The screen lost to the flag.
 *      gpt-reserve, codex-auto-review — in the catalog, but `visibility: hide`:
 *        the CLI hides them from its own picker, so this one does too.
 *      gpt-5.4, gpt-5.4-mini — the vendor page says they RETIRE FROM CODEX on
 *        2026-08-31, already past; neither is in the CLI catalog either.
 *      gpt-5.6-cyber — API model list only; not in the Codex catalog.
 *    Reasoning effort (low/medium/high/xhigh/max/ultra) is NOT part of the id:
 *    it is the `model_reasoning_effort` config key, and nothing in a preset can
 *    carry it today — see the recommendation note in agentProvider.ts.
 *  - antigravity: agy's `--model` takes the DISPLAY-NAME LABEL exactly as
 *    `agy models` prints it (verified: agy logs `Propagating selected model
 *    override … label="…"`), not a slug — so these ids ARE labels, spaces and
 *    parens included; buildSpawnCommand quotes them and the command tokenizer
 *    keeps them whole. `agy models` is the source of truth for the live list.
 *  - gemini: stable aliases accepted by the official Google Gemini CLI. They
 *    follow the CLI instead of pinning preview model ids that drift. t-2091
 *    (2026-10-31): this is exactly why Gemini 4 Argon's 2026-10-13 GA needed NO
 *    catalog edit here — `pro` resolves to whatever Google's current flagship is
 *    server-side. (Argon DOES get its own concrete entry in `antigravity`, which
 *    takes literal display-name ids instead of tier aliases — see that preset.)
 *  - qwen: qwen-code (`qwen`), the proxy-bridge CLI driving an OpenAI-compatible
 *    endpoint. Starting suggestions only. // TODO-verify the live list.
 *  - opencode: `--model` takes a `provider/model` slug; curated BYOK suggestions
 *    (`opencode models` / models.dev is the source of truth). `CLI default` is the
 *    PRESELECTED entry, because a BYOK slug the user holds no key for fails
 *    silently — see the recommendedOrchestratorModel note in agentProvider.ts.
 *    // TODO-verify exact live slugs (they drift).
 *  - crush: `--model` takes a `provider/model-id` slug; free-text editable (Crush
 *    accepts arbitrary slugs). The local pick is an OpenAI-wire slug so traffic
 *    routes through the proxy (the harness overrides the `openai` provider's
 *    base_url → loopback → your configured Crush base-URL); an `ollama/*` slug
 *    would bypass the proxy. // TODO-verify exact live ids.
 *  - pi: `--model` takes a `provider/model` slug (thinking via a `:high` suffix).
 *    Curated BYOK suggestions; free-text editable. // TODO-verify exact live slugs.
 *  - copilot: `--model` takes a plain model id ('auto' lets Copilot pick); curated
 *    suggestions, editable command field. // TODO-verify exact live ids (the
 *    /model picker is the source of truth; they drift).
 *  - cursor: ids match `cursor-agent models` / `--model` (Cursor account catalog).
 *    Luna is the cheap, high-context default for Michael; the rest are curated
 *    quick-picks and the command field stays editable for any live slug.
 *  - grok: the models reported by the installed Grok CLI (`grok models`).
 *  - kimi: managed Kimi Code aliases accepted by `kimi --model <alias>`.
 *  - custom: no presets at all; the command field is the whole interface.
 */
const CATALOG: ModelCatalog = modelCatalog;

declare const __APP_VERSION__: string | undefined;

/** The version of the running build. electron-vite replaces `__APP_VERSION__`
 *  with package.json's version at build time — the same value the update badge
 *  shows — so the renderer knows it synchronously, with no round trip to main.
 *  Outside a build (unit tests) the define is absent and there is no version to
 *  compare against; see the fail-open note on `offeredAtVersion`. */
export function runningAppVersion(): string {
  return typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '';
}

/** Whether a catalog entry belongs in a picker on this build. Both bounds are
 *  inclusive of the release they name. Anything unparseable — an absent bound, a
 *  malformed one, an unknown app version — is ignored rather than hiding the
 *  model: a picker that silently loses every model is far worse than one that
 *  offers a model this build's CLI cannot run (the command field is editable and
 *  the CLI reports the bad slug). */
function offeredAtVersion(model: CatalogModel, appVersion: string): boolean {
  if (model.minAppVersion && isNewer(model.minAppVersion, appVersion)) return false;
  if (model.maxAppVersion && isNewer(appVersion, model.maxAppVersion)) return false;
  return true;
}

/** The model preset list for a provider's picker, as of a given app version.
 *  `providers` is injectable so the version filter can be exercised against
 *  bounded entries — the shipped catalog is deliberately all-unbounded. */
export function modelsForProviderAtVersion(
  provider: AgentProvider,
  appVersion: string,
  providers: Record<string, CatalogModel[]> = CATALOG.providers
): ModelOption[] {
  // An unknown provider falls back to the Claude list, as the hardcoded dispatch
  // did. 'custom' is a real key holding an empty list, not a missing one.
  const entries = providers[provider] ?? providers.claude ?? [];
  return entries
    .filter((model) => offeredAtVersion(model, appVersion))
    .map((model) => {
      const option: ModelOption = model.id === undefined ? { label: model.label } : { id: model.id, label: model.label };
      if (model.legacy === true) option.legacy = true;
      return option;
    });
}

/**
 * t-937: what a model picker shows. Current models always; older (legacy) ones only when the
 * operator asked to see them — EXCEPT the one already selected, which is shown even while folded,
 * so an agent on an older model never reads as having no model. `hidden` is how many the fold keeps
 * back, so the toggle can say so. Label LOOKUPS must not go through this: they search the full list.
 */
export function visibleModels<T extends { id?: string; legacy?: boolean }>(
  all: readonly T[],
  selected: string | undefined,
  showOlder: boolean
): { shown: T[]; hidden: number } {
  if (showOlder) return { shown: [...all], hidden: 0 };
  const shown = all.filter((m) => m.legacy !== true || (selected !== undefined && m.id === selected));
  return { shown, hidden: all.length - shown.length };
}

/**
 * t-937 (Ryan): ONE "Show older" toggle can fold several rows at once (Add agent folds the catalog
 * chips AND the OSS BYOK picks with the same state). Its count and its "anything older?" must be the
 * union of every list it folds, each with the same selected model.
 */
export function foldSummary(
  lists: ReadonlyArray<ReadonlyArray<{ id?: string; legacy?: boolean }>>,
  selected: string | undefined,
  showOlder: boolean
): { hidden: number; hasOlder: boolean } {
  let hidden = 0;
  let hasOlder = false;
  for (const list of lists) {
    hidden += visibleModels(list, selected, showOlder).hidden;
    hasOlder = hasOlder || list.some((m) => m.legacy === true);
  }
  return { hidden, hasOlder };
}

// tokenizeCommand moved to src/shared/commandLine.ts so main's spawn-request
// path splits command lines with the SAME rules as the renderer's spawn flows
// (they used to carry byte-identical copies). Re-exported here so existing
// importers keep their path.
export { tokenizeCommand } from '@shared/commandLine';

/** The model preset list for a given provider's picker, on this build. */
export function modelsForProvider(provider: AgentProvider): ModelOption[] {
  const list = modelsForProviderAtVersion(provider, runningAppVersion());
  // t-2138 (B): Codex only — merge the installed CLI's live list (see refreshCodexLiveModels).
  // Every other provider, Claude included, returns the catalog exactly as before.
  const codexLive = provider === 'codex' ? codexLiveCatalog() : null;
  if (provider !== 'codex' || !codexLive) return list;
  return mergeCodexModels(list, codexLive, CODEX_NEEDS_UPDATE_SUFFIX) as ModelOption[];
}

const CODEX_NEEDS_UPDATE_SUFFIX = ' · needs Codex update';

/** The Claude presets, for the surfaces that only ever offer Claude models. */
export const AGENT_MODELS: ModelOption[] = modelsForProvider('claude');

/** Providers shown in the Command Center's cross-provider model picker.
 *  God must remain on a provider with a working inbox drain; otherwise switching
 *  to a terminal-only provider would silently disable orchestration.
 *
 *  The god filter reads `isGodEligible`, not `canReceiveInbox` directly: a
 *  provider can receive mail and still be a bad orchestrator. Kimi is exactly
 *  that — it drains fine but reports no ctx%, so a Kimi god would take away the
 *  headroom signal the human routes work with (agentProvider.godEligible). */
export function modelProvidersForAgent(isGod = false) {
  return AGENT_PROVIDER_PRESETS.filter((preset) =>
    preset.supportsModel && (!isGod || isGodEligible(preset.id))
  );
}

/** The onboarding engine step's two groups (upstream issue #355). Hiding
 *  inbox-less engines there read as "Copilot isn't supported at all", when the
 *  truth is narrower: a print-mode / bridge-less CLI can be HIRED as a worker
 *  but cannot run Michael. So the step shows those engines too, as disabled
 *  workers-only rows — the selectable group is exactly `modelProvidersForAgent(true)`,
 *  and every other preset except `custom` (bring-your-own command, not an engine)
 *  goes in the disabled group.
 *
 *  In THIS fork the selectable group is narrower than upstream's, and that is the
 *  point: our modelProvidersForAgent(true) filters by `isGodEligible`, not by
 *  `canReceiveInbox`, so Kimi lands in workersOnly. Adopting this closes the
 *  onboarding half of t-359's H1 — the wizard used to offer Kimi as an
 *  orchestrator — through the same path upstream took. The reason shown per row
 *  is derived, not assumed: see the wizard. */
export function onboardingEngineChoices(): {
  eligible: AgentProviderPreset[];
  workersOnly: AgentProviderPreset[];
} {
  const eligible = modelProvidersForAgent(true);
  const workersOnly = AGENT_PROVIDER_PRESETS.filter(
    (preset) => preset.id !== 'custom' && !eligible.includes(preset)
  );
  return { eligible, workersOnly };
}

/** Native <select> values must carry both provider and model because each
 *  provider has its own "default" option and model namespace. */
export function encodeProviderModel(provider: AgentProvider, model?: string): string {
  return `${provider}:${encodeURIComponent(model ?? '')}`;
}

export function decodeProviderModel(value: string): {
  provider: AgentProvider;
  model?: string;
} | null {
  const split = value.indexOf(':');
  if (split < 1) return null;
  const provider = value.slice(0, split);
  if (!AGENT_PROVIDER_PRESETS.some((preset) => preset.id === provider)) return null;
  try {
    const model = decodeURIComponent(value.slice(split + 1));
    return { provider: provider as AgentProvider, model: model || undefined };
  } catch {
    return null;
  }
}

/** Build the command line to feed into spawnPty, honoring the provider's flags,
 *  autoMode, and an optional per-agent model override. Claude keeps the user's
 *  configured `defaultCommand`; other providers use their preset binary so the
 *  app works without Claude installed. */
export function buildSpawnCommand(
  config: Pick<HarnessConfig, 'defaultCommand' | 'autoMode'>,
  model?: string,
  provider: AgentProvider = inferAgentProvider(config.defaultCommand)
): string {
  const preset = providerPreset(provider);
  // Claude keeps the user's configured defaultCommand; custom falls back to it
  // too; every other provider (codex, grok, kimi, agy) uses its preset binary so the app
  // works even without Claude installed.
  const base =
    provider === 'claude'
      ? config.defaultCommand || preset.defaultCommand
      : provider === 'custom'
        ? config.defaultCommand || ''
        : preset.defaultCommand;
  let cmd = base;
  if (preset.supportsModel && model && preset.modelFlag) {
    // Quote model values that contain whitespace (agy labels like
    // "Gemini 3.1 Pro (High)") so the command tokenizer keeps them one arg.
    const m = /\s/.test(model) ? `"${model}"` : model;
    cmd = `${cmd} ${preset.modelFlag} ${m}`;
  }
  // Auto (skip-permissions) mode appends each provider's own flag — Claude's
  // bypassPermissions, Codex's dangerous bypass, Grok's always-approve, Kimi's
  // auto, or agy's skip flag.
  // ...unless the command already carries a flag this CLI refuses to combine
  // with it. `kimi -p … --auto` exits at spawn with "Cannot combine --prompt
  // with --auto" (measured 2026-09-06), so appending the flag would not make
  // the agent more autonomous — it would stop it existing. The explicit flag
  // the user typed wins over the global toggle; declared per preset, checked
  // here and in argsWithAutoModeFlag, which is the other place the flag is
  // attached. This is the fifth piece of the hand-patched bundle the fork owes
  // upstream in source (t-340): the other four shipped in the bridge commit.
  if (config.autoMode && preset.autoFlag && !autoModeExcludedByArgs(provider, tokenize(cmd))) {
    cmd = `${cmd} ${preset.autoFlag}`;
  }
  return cmd;
}
