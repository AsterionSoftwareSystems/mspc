/**
 * Agent providers — the CLI a worker runs on. The app is no longer Claude-only:
 * a worker can run Claude Code, the OpenAI Codex CLI (`codex`), Kimi Code
 * (`kimi`), xAI Grok (`grok`), the Antigravity CLI (`agy`, Gemini models), or
 * any custom command.
 * Each provider declares how to build its spawn command (model/auto-mode flags) and
 * whether it accepts the hive's Claude-specific identity injection
 * (`--append-system-prompt` + `--settings`).
 *
 * Shared between main and renderer; keep it dependency-free (no electron, no UI).
 * Mirrors the shape of the upstream provider-preset work (PR #47 / issue #21) so
 * the two reconcile cleanly — this build adds the `antigravity` preset alongside
 * the existing `codex` preset.
 */
import type { CmdGroup } from './claudeCommands';
import { COMMAND_GROUPS as CLAUDE_COMMAND_GROUPS } from './claudeCommands';
import { CODEX_COMMAND_GROUPS } from './codexCommands';
import { GROK_COMMAND_GROUPS } from './grokCommands';
import { KIMI_COMMAND_GROUPS } from './kimiCommands';

// NOTE: 'claw' (claw-code) was removed as a selectable provider — its upstream is
// an unmaintained "museum exhibit" repo, not a production CLI. Re-add a supported
// fork here (plus its preset/models/logo) after review. The proxy-bridge tier it
// shared with qwen stays in place for qwen.
export type AgentProvider =
  | 'claude'
  | 'codex'
  | 'grok'
  | 'kimi'
  | 'gemini'
  | 'antigravity'
  | 'qwen'
  | 'opencode'
  | 'crush'
  | 'pi'
  | 'copilot'
  | 'cursor'
  | 'custom';

/** Structured descriptor for how a NON-hiveAware provider gets hive lifecycle
 *  events (live status + cost — t-792: "+ Stop→inbox-drain" removed, that drain no
 *  longer exists in HookServer's Stop branch), introduced alongside the legacy
 *  `hookBridge` so call sites can switch on `bridge.kind` without a big-bang
 *  rewrite. Two kinds:
 *   - 'hooks'  → a config-file hook shim is installed (agy/codex). Derived from the
 *               legacy `hookBridge` by `bridgeOf`, so agy/codex keep working with no
 *               preset change.
 *   - 'proxy'  → the CLI has NO hook surface (qwen), so a loopback reverse-proxy
 *               sidecar observes its LLM traffic and SYNTHESIZES the same HIVE_SOCK
 *               payloads the shims emit. `api` selects the usage/tool-call shape
 *               (OpenAI vs Anthropic), `baseUrlEnv` is the env var the CLI reads for
 *               its upstream base URL (the sidecar's loopback URL is injected there),
 *               and `inboxDelivery` is how mail reaches it ('terminal' work-order
 *               handoff today; 'serve' reserved for a future HTTP push path). */
export type BridgeDescriptor =
  | { kind: 'hooks'; shim: 'agy' | 'codex' | 'pi' | 'opencode' | 'grok' | 'gemini' | 'kimi' }
  | {
      kind: 'proxy';
      api: 'openai' | 'anthropic';
      baseUrlEnv: string;
      inboxDelivery: 'terminal' | 'serve';
    };

export interface AgentProviderPreset {
  id: AgentProvider;
  label: string;
  /** i18n key of the name on screen when the label is not just a product name (t-590 S12: the generic "Custom",
   *  Qwen's "local available" note). Shared code never translates; the renderer shows `t(labelKey)`. */
  labelKey?: string;
  /** The binary spawned when the user hasn't typed a custom command. */
  defaultCommand: string;
  /** Slash / CLI command reference for this provider. */
  commandGroups: CmdGroup[];
  /** Environment variable to set for non-interactive / first-run suppression. */
  nonInteractiveEnv?: Record<string, string>;
  /** Flag(s) appended to the command string when auto mode is active.
   *  Kept alongside `autoFlag` (same value) for the HEAD consumers that read
   *  `autoModeFlag` via `autoModeFlagForProvider`. */
  autoModeFlag: string;
  /** Show a model picker and splice the model into the command. */
  supportsModel: boolean;
  /** Flag that selects the session model, e.g. `--model`. */
  modelFlag?: string;
  /** Flag appended when the floor is in auto (skip-permissions) mode.
   *  PR #54 consumers read this; mirrors `autoModeFlag`. */
  autoFlag?: string;
  /** Argv tokens this CLI REFUSES to combine with its own auto-mode flag. When
   *  any of them is already on the command line, the auto flag must be left off
   *  — the CLI would exit at spawn instead of starting. Kimi is the measured
   *  case (`kimi -p … --auto` dies with "Cannot combine --prompt with --auto",
   *  2026-09-06); the field is provider-general because the shape is not
   *  Kimi-specific, and empty/undefined means "no exclusion", which is the
   *  honest default for a CLI nobody has measured. */
  autoModeExcludedBy?: string[];
  /** Claude Code accepts the hive identity injection (`--append-system-prompt`
   *  + hook `--settings`). Other CLIs don't — they spawn with the shared AGENT_*
   *  env only. Gates the Claude-specific spawn injection in hive.ensureAgent.
   *  NOTE: this gates the *Claude-only* flag path specifically — it is NOT the
   *  same as "participates in the hive". A non-hiveAware provider can still be a
   *  full hive citizen (live status + guarded idle delivery) via a `hookBridge`. */
  hiveAware: boolean;
  /** Which config-file lifecycle-hook bridge a NON-hiveAware provider uses to get
   *  the same live status that Claude gets from `--settings`:
   *    - 'agy'   → installAgyHooks() writes ~/.gemini/.../hooks.json (translating
   *                shim, because agy's stdin/stdout shape differs from Claude's).
   *    - 'codex' → installCodexHooks() writes a per-agent CODEX_HOME config and
   *                reuses the Claude `cth-hook` shim verbatim (Codex's hook payload
   *                + response contract are already Claude-shaped).
   *    - 'grok'  → installGrokHooks() installs an AGENT_ID-scoped adapter for
   *                Grok's camelCase lifecycle payloads.
   *  Claude leaves this undefined (it uses its native `--settings` path, gated by
   *  hiveAware); `custom` leaves it undefined (no bridge → no hooks). This is the
   *  single switch hive.ensureAgent dispatches on to wire the bridge. */
  hookBridge?: 'agy' | 'codex' | 'grok';
  /** Structured bridge descriptor (the forward-looking replacement for the legacy
   *  `hookBridge`).
   *
   *  COUNTED, because the previous wording — "set explicitly only for PROXY-tier
   *  providers (qwen)" — is no longer what the table below does. Of the 13
   *  presets:
   *    - SIX set this field: kimi, gemini, opencode and pi with `kind:'hooks'`;
   *      qwen and crush with `kind:'proxy'`. So it is neither "only qwen" nor
   *      "only proxy" — most of its users are hooks-tier.
   *    - THREE carry the legacy `hookBridge` instead (codex, grok, antigravity)
   *      and `bridgeOf` derives `{kind:'hooks'}` from it.
   *    - FOUR have neither: claude (native `--settings`), cursor (terminal
   *      nudge only), copilot and custom (nothing at all).
   *  Prefer `bridgeOf(provider)` over reading this directly — it is the one
   *  place that knows about both spellings. */
  bridge?: BridgeDescriptor;
  /** The model the GOD orchestrator ("Michael") defaults to when this provider
   *  powers it — surfaced as the picker default and the advisory "give Michael a
   *  longer-context, higher-capability model". `modelForRole` resolves the GOD
   *  model as `config.godModel ?? preset.recommendedOrchestratorModel ?? MODEL_GOD`.
   *  Advisory + user-overridable. */
  recommendedOrchestratorModel?: string;
  /** Whether the router may DELIVER inbox mail to this provider (vs bouncing it
   *  to the god). COUNTED over the 13 presets: 11 true, 2 false (copilot,
   *  custom).
   *
   *  There is no single mechanism behind a `true`, and the old wording — "a
   *  hookless provider cannot expose safe-idle state, so mail bounces" — is
   *  falsified by the table it describes:
   *    - claude      native lifecycle through `--settings`;
   *    - NINE        a bridge: 3 via the legacy `hookBridge`, 6 via `bridge`
   *                  (4 of those hooks-tier, 2 proxy-tier);
   *    - cursor      NO lifecycle surface at all. Delivery rides the renderer's
   *                  terminal nudge + pty-quiescence fallback, which its own
   *                  preset comment states out loud.
   *  So this flag is a DECLARATION about what the router may do — not evidence
   *  that the provider has a hook surface. A `true` is only as safe as whatever
   *  that provider has for idle detection, and for one of them that is the
   *  nudge path alone.
   *  Distinct from hiveAware: 12 of the 13 are NOT hiveAware, and 10 of those
   *  receive mail anyway. */
  canReceiveInbox: boolean;
  /** Whether this provider may drive the GOD/orchestrator role. Defaults to
   *  `canReceiveInbox` when unset — a god that cannot receive mail cannot
   *  orchestrate — but a provider may be inbox-capable and still be a BAD god.
   *
   *  Kimi is the case that forced the split: its hook surface has no `Status`
   *  event (`HOOK_EVENT_TYPES` has none, and `SessionHeartbeat` carries only
   *  `{sessionTitle, uptimeMs}`), and `Status` is the ONLY source of
   *  contextTokens/contextLimit — i.e. of the `ctx NN%` a human uses to route
   *  work. Letting it become god silently was a CONSEQUENCE of flipping
   *  canReceiveInbox, not a decision; this field makes it a decision. */
  godEligible?: boolean;
  /** WHICH MECHANISM, if any, delivers this provider's `ctx NN%` — the live
   *  context-window occupancy a human routes work by.
   *
   *  REQUIRED, and deliberately not `?:`. The fact used to live nowhere: it was
   *  implicit in three files, and the only place anyone could write it down was
   *  a comment — which is how two god-picker comments came to claim the picker
   *  already excluded ctx%-less providers when it never did (t-387). An optional
   *  field with a default would re-create the very hole this card is about:
   *  `godEligible` defaults to `canReceiveInbox`, and that silent inheritance is
   *  why cursor became god-eligible without anyone deciding it.
   *
   *  The three real mechanisms, all of which end at the same `Status` handler:
   *    - 'status'       the statusLine shim runs `<cmd> --status`, whose payload
   *                     carries context_window.{total_input_tokens,
   *                     context_window_size} — exact tokens AND the real window.
   *    - 'synthesized'  PROXY_BRIDGE_SHIM builds context_window out of the
   *                     proxy's `usage` numbers.
   *    - 'transcript'   the provider's shim sends transcript_path and the
   *                     transcript poll counts tokens, inferring the window.
   *  And the two honest non-answers:
   *    - 'unknown'      not measurable without running the CLI (codex: its
   *                     8 events carry no Status and it has no --status, but the
   *                     generic shim forwards payloads verbatim, so it depends
   *                     on whether the CLI itself sends transcript_path).
   *    - false          no mechanism reaches it today.
   *
   *  A `false` DOES NOT mean "bad engine", and the distinction is load-bearing:
   *  for kimi, cursor and custom it is a LIMIT OF THE ENGINE (no hook surface to
   *  extend), while for grok, gemini, opencode and pi it is OUR OWN GAP — bridges
   *  we wrote that do not emit yet. Never read a `false` as grounds to flip
   *  `godEligible`: doing that to the second group would sell a hole of ours as
   *  another product's limitation, in our own source.
   *
   *  Today: 4 report (claude, antigravity, qwen, crush), 1 unknown (codex),
   *  8 do not. Of the 10 god-eligible providers, 5 cannot report. That is not a
   *  bug to fix here — Nicolas chose to keep them eligible and to make the
   *  choice honest instead, which is what `contextMeterNote` is for. */
  reportsContext: 'status' | 'synthesized' | 'transcript' | 'unknown' | false;
  /** For non-hive-aware CLIs that still take an INITIAL prompt to orient the
   *  session (Antigravity's `agy -i "<prompt>"`), the flag to pass it under. The
   *  hive identity+protocol rides in as the first turn — the closest thing to
   *  Claude's `--append-system-prompt` these CLIs offer. undefined = the CLI
   *  takes its initial prompt POSITIONALLY (Codex: `codex "<prompt>"`) and the
   *  injection branch appends it as a quoted trailing arg instead of a flag. */
  initialPromptFlag?: string;
  /** How the hive protocol seed is delivered for a CLI that takes NEITHER a flag
   *  nor a positional seed. `'type-into-tui'` = the CLI is a bare interactive TUI
   *  that rejects a positional initial prompt (Crush: its first positional is read
   *  as a Cobra SUBCOMMAND → `Unknown command "You are…"`), so the harness must NOT
   *  append the protocol to argv — it spawns the bare TUI and hands the protocol
   *  back as `seedPrompt`, which the renderer types into the TUI's editor after boot
   *  (through the SAME per-pty write-chain as the inbox-wake nudge, so they can't
   *  collide).
   *  `'agent-file'` = the CLI takes NEITHER a flag nor a positional, but DOES load a
   *  frontmatter+Markdown agent definition from a path (Kimi: `--agent-file <md>`).
   *  The harness writes the protocol to a file and passes the PATH; this is the
   *  closest thing such a CLI has to Claude's `--append-system-prompt`, and unlike
   *  type-into-tui it does not race the TUI's boot. Absent/undefined = today's
   *  flag-or-positional behavior. (ondev-b) */
  seedDelivery?: 'type-into-tui' | 'agent-file';
  /** This CLI accepts the initial hive prompt as a trailing positional argument.
   *  Codex does; Kimi/custom do not, so they must spawn bare when no prompt flag
   *  exists instead of receiving an invalid positional argument. */
  positionalInitialPrompt?: boolean;
  /** Flag to resume a prior session on respawn, given the recorded session id
   *  (Claude `--resume <sid>`, Antigravity `--conversation <id>`). undefined = no
   *  resume support, spawn fresh. */
  resumeFlag?: string;
  /** Shell command that installs this provider's engine CLI when it's missing,
   *  e.g. `npm install -g @anthropic-ai/claude-code`. When set, the missing-CLI
   *  path may RUN it visibly in the agent terminal (after pre-spawn detection);
   *  when undefined, the user is shown a manual instruction only and nothing is
   *  auto-run. MUST be a trusted, hardcoded constant — never user/manifest input. */
  installCommand?: string;
  /** A SELF-CONTAINED installer that needs no Node/npm at all, per platform.
   *
   *  `installCommand` is `npm install -g …` for every provider, which silently
   *  assumes npm — i.e. node — is already on the machine. When it isn't, the
   *  missing-CLI banner prints a command that CANNOT succeed, so the user watches
   *  an installer fail instead of an app work. Where the vendor ships a native
   *  installer we run that instead (see buildMissingCliScript's ladder).
   *
   *  Trusted, hardcoded constants — never user/manifest input. MUST contain no
   *  double-quotes: the Windows form is wrapped verbatim in `cmd /d /s /c "…"`. */
  nativeInstallCommand?: { posix: string; win32: string };
  /** Optional docs URL surfaced as a manual-setup hint in the missing-CLI banner. */
  docsUrl?: string;
  /** Extra argv tokens that count as an explicit permission stance (so the auto
   *  flag is not appended). Defaults to the auto flag's own leading token. */
  autoStanceTokens?: string[];
  resumeSubcommand?: string; // CLIs that resume via a subcommand instead of a flag (Codex: `codex resume [OPTIONS] [SESSION_ID]`)
}

export const AGENT_PROVIDER_PRESETS: AgentProviderPreset[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    defaultCommand: 'claude',
    commandGroups: CLAUDE_COMMAND_GROUPS,
    autoModeFlag: '--permission-mode bypassPermissions',
    supportsModel: true,
    modelFlag: '--model',
    autoFlag: '--permission-mode bypassPermissions',
    hiveAware: true,
    canReceiveInbox: true,
    // --status statusLine → exact tokens AND real window size
    reportsContext: 'status',
    // t-454 (Nicolás): the flagship Opus, 1M context — matches the "give Michael a bigger model"
    // advisory and the Recommended tag on the orchestrator picker. t-938: Opus 5 went legacy in
    // t-937, so this follows the new default to Opus 5.5 (the catalog's 'Opus 5.5 · 1M').
    recommendedOrchestratorModel: 'claude-opus-5-5',
    resumeFlag: '--resume',
    // Official Claude Code install (npm global). Used by the missing-CLI auto-install.
    installCommand: 'npm install -g @anthropic-ai/claude-code',
    // Anthropic's official native installer — a standalone binary, no node/npm.
    // The only rung of the ladder that works on a machine with no Node at all.
    nativeInstallCommand: {
      posix: 'curl -fsSL https://claude.ai/install.sh | bash',
      win32: "powershell -NoProfile -c $ProgressPreference='SilentlyContinue'; irm https://claude.ai/install.ps1 ^| iex"
    },
    docsUrl: 'https://docs.claude.com/en/docs/claude-code'
  },
  {
    id: 'codex',
    label: 'Codex · GPT',
    defaultCommand: 'codex',
    commandGroups: CODEX_COMMAND_GROUPS,
    // Auto mode: never prompt (-a never) but KEEP codex's OS sandbox, scoped to the
    // workspace (-s workspace-write). The app used to spawn with
    // `--dangerously-bypass-approvals-and-sandbox` for one reason only: a hive
    // worker must write to its agent folder at <harnessHome>/hive/agents/<id>/,
    // a different path tree from cwd, which workspace-write blocked. That is a
    // path-layout problem, not a reason to drop the sandbox: codex's documented
    // `--add-dir <DIR>` makes extra directories writable alongside the workspace,
    // and the hive spawn path (hive.ts, which knows the agent dir) appends it.
    // So: approvals off, sandbox on, hive housekeeping still works.
    autoModeFlag: '-a never -s workspace-write',
    autoFlag: '-a never -s workspace-write',
    // Any of these on a command line means the user already chose a posture
    // (including the old full bypass) — do not stack ours on top.
    autoStanceTokens: ['-a', '--ask-for-approval', '-s', '--sandbox', '--full-auto', '--dangerously-bypass-approvals-and-sandbox'],
    // Suppresses first-run interactive prompts (directory-trust gate, installer).
    nonInteractiveEnv: { CODEX_NON_INTERACTIVE: '1' },
    supportsModel: true,
    modelFlag: '--model',
    // Codex is NOT hiveAware in the Claude-flag sense: it has no
    // `--append-system-prompt`/`--settings`. The hive protocol is injected as
    // Codex's INITIAL prompt, which it takes POSITIONALLY (`codex "<prompt>"`) —
    // hence initialPromptFlag is undefined and hive.ts appends it as a trailing arg.
    hiveAware: false,
    // …but Codex DOES expose a Claude-style hooks system (hooks.json / config.toml
    // [hooks]; PreToolUse/PostToolUse/Stop/…), and it gets that bridge: a per-agent
    // CODEX_HOME wired to the cth-hook shim, written by `HiveManager.installCodexHooks`.
    // That half is real.
    //
    // WHAT IS NOT REAL IN THIS TREE IS Stop→drain. This used to promise that a
    // Stop hook returns {decision:'block',reason} to continue with the unread
    // mail, "exactly like Claude". Measured: hooks.ts (`event === 'Stop'`) handles Stop and
    // SubagentStop and returns `{}` UNCONDITIONALLY, on both of its paths, and the
    // comment beside it says that continuation was removed deliberately — it
    // bypassed terminal-draft/HITL safety and could spend credits while a user was
    // mid-answer. hive.ts says the same from the other end (`have no producer`): the
    // `decision:'block'` branches in the translation layer have no server-side producer.
    // So this is not missing for Codex, it is gone for everyone, on purpose.
    // Inbox files stay durable and the renderer's guarded idle-only path is what
    // wakes the agent.
    hookBridge: 'codex',
    // The SAME false claim, two lines down from the one above, so it goes with it:
    // this said the inbox drains via the bridge's Stop→drain and that the idle
    // nudge is "a harmless fallback". With Stop returning `{}` unconditionally
    // the order is reversed — the renderer's guarded idle-only delivery is the
    // ONLY path, not the fallback. The value stays `true` because it is correct:
    // mail does reach a Codex worker. It is the mechanism that was misnamed.
    canReceiveInbox: true,
    // NOT MEASURED: 8 events, no Status, no --status, but the generic
    // shim forwards the payload verbatim, so it turns on whether the CLI
    // sends transcript_path — undecidable without running it (→ t-347).
    reportsContext: 'unknown',
    initialPromptFlag: undefined,
    positionalInitialPrompt: true,
    // VERIFIED at last, and it changed the answer. This carried `gpt-5-codex` with
    // a standing // TODO-verify admitting nobody had confirmed it. The vendor's own
    // Codex model page (learn.chatgpt.com/codex/models, read 2026-09-11) lists
    // gpt-6-astra, gpt-5.6-sol/terra/luna, gpt-5.5 and gpt-5.3-codex-spark —
    // `gpt-5-codex` is on NONE of them. A recommendation absent from the engine's
    // own list is a model the user is spawned on and cannot find in the picker.
    //
    // Astra is the flagship ("built for the hardest end-to-end work"), which is the
    // orchestrator's job description. That much is a JUDGEMENT rather than a
    // measurement, and it is cheap to overrule: any other id from the list above
    // works here, and the cost/capability trade is not mine to settle.
    // CONFIRMED AS THE FLAG VALUE, not just the display: `gpt-6-astra` is the
    // `slug` in the installed CLI's own catalog (`codex debug models`) and is
    // compiled into the engine binary; "GPT-6-Astra" is only its display name.
    // One consequence worth knowing before relying on this: that catalog gives
    // Astra `default_reasoning_level: "low"`. Effort is set with the
    // `model_reasoning_effort` config key (`-c model_reasoning_effort="medium"`),
    // and this preset has no field to carry it — so a god spawned from this
    // recommendation runs Astra at LOW, not at the "medium" a hand-picked session
    // shows. Adding an effort field is new surface, reported rather than invented.
    recommendedOrchestratorModel: 'gpt-6-astra',
    // Codex resumes via a SUBCOMMAND, not a flag: `codex resume [OPTIONS]
    // [SESSION_ID]`. A `--resume <id>` flag does not exist, which is why restarts
    // used to silently start a brand-new session instead of continuing.
    resumeFlag: undefined,
    resumeSubcommand: 'resume',
    // Official OpenAI Codex CLI install (npm global). Used by the missing-CLI auto-install.
    installCommand: 'npm install -g @openai/codex',
    docsUrl: 'https://github.com/openai/codex'
  },
  {
    id: 'grok',
    label: 'Grok · xAI',
    defaultCommand: 'grok',
    commandGroups: GROK_COMMAND_GROUPS,
    // Grok documents bypassPermissions as the CLI/config spelling of its
    // always-approve mode. Deny rules and lifecycle gates still take precedence.
    autoModeFlag: '--permission-mode bypassPermissions',
    autoFlag: '--permission-mode bypassPermissions',
    supportsModel: true,
    modelFlag: '--model',
    hiveAware: false,
    // Grok supports Claude-compatible lifecycle events but sends camelCase
    // payloads. The bridge normalizes them before forwarding to HookServer.
    hookBridge: 'grok',
    canReceiveInbox: true,
    // OUR gap, not the engine's: bridge we wrote, emits nothing yet
    reportsContext: false,
    // `grok [PROMPT]` accepts the initial hive protocol as a positional prompt.
    positionalInitialPrompt: true,
    // Grok resumes interactively with `grok --resume <session-id-or-title>`.
    resumeFlag: '--resume'
  },
  {
    id: 'kimi',
    label: 'Kimi Code',
    defaultCommand: 'kimi',
    // Transcribed from the vendor's own slash-command reference (the page this
    // preset already links as docsUrl), not inferred and not obtained by running
    // the binary. See kimiCommands.ts for what was deliberately left out.
    commandGroups: KIMI_COMMAND_GROUPS,
    // Kimi --auto handles every approval and does not stop to ask questions,
    // matching Munder Difflin's autonomous Claude/Codex default.
    autoModeFlag: '--auto',
    autoFlag: '--auto',
    // MEASURED (2026-09-06): `--prompt`/`-p` and `--auto` are mutually exclusive
    // in the Kimi CLI — together it exits with "Cannot combine --prompt with
    // --auto" before the TUI ever comes up. `-p` is print mode (one turn, then
    // exit), so the combination is meaningless anyway; what matters is that the
    // failure is at SPAWN, and a user-edited command is all it takes to reach it.
    autoModeExcludedBy: ['-p', '--prompt'],
    supportsModel: true,
    modelFlag: '--model',
    hiveAware: false,
    // HOOKS bridge via the new `kimi` shim (installKimiHooks). NOT the codex class,
    // and the difference is the whole fix: Kimi's hook payload is camelCase (grok
    // class) and — the part that decides it — its hook OUTPUT schema has no
    // `decision`/`reason` at all. It is a zod `looseObject`, so the Claude-shaped
    // `{decision:'block', reason}` parses FINE, loses both keys, and returns allow.
    // A bridge copied from codex would give an agent that boots, reports live
    // status, shows green, and drains NOTHING, with no error anywhere. Blocking in
    // Kimi is exit(2) with the reason on STDERR. Do not reuse cth-hook here.
    bridge: { kind: 'hooks', shim: 'kimi' },
    // Mail is DELIVERED as files into agents/<id>/inbox/, and the renderer nudge +
    // the pty-quiescence idle fallback are the WHOLE drain. NOT the Stop hook: this
    // tree's Stop handler returns `{}` unconditionally (hooks.ts, `event === 'Stop'` — upstream
    // removed the Stop-time drain on purpose, "never turn unread hive mail into a
    // forced continuation at Stop", and drainForStop has ZERO callers). Nothing here
    // rides on it. This flag and installKimiHooks ship in the SAME commit,
    // never separately: `true` without a working drain is strictly worse than
    // `false`, because deliver() writes the file and reports success while the
    // message rots unread (the send-only-assistant failure, hive.ts routeMessage).
    canReceiveInbox: true,
    // engine limit: HOOK_EVENT_TYPES has no Status (see godEligible)
    reportsContext: false,
    // Kimi accepts the initial prompt NEITHER as a flag NOR positionally: its
    // Commander root does `program.error("unknown command '<prompt>'")`, and `-p`
    // is print mode (one turn, then exit). The protocol rides in as an agent-file.
    initialPromptFlag: undefined,
    positionalInitialPrompt: false,
    seedDelivery: 'agent-file',
    // `--agent-file` cannot be combined with `--session`/`--continue`, so a Kimi
    // worker spawns FRESH on purpose. Do not "fix" this by adding a resumeFlag.
    resumeFlag: undefined,
    // Kimi has no `Status` event in its HOOK_EVENT_TYPES enum, and SessionHeartbeat
    // carries only {sessionTitle, uptimeMs}, so this provider reports NO ctx% — by
    // measurement, not by omission. That is also why it is not god-eligible below.
    godEligible: false,
    // Kimi ships NO npm package — installation is the vendor's own script, so the
    // native rung is the only one there is. Verified on the docs page already
    // linked below (moonshotai.github.io/kimi-code, read 2026-09-11), which gives
    // exactly these two commands and no `npm install -g`. Without either field
    // engineAvailability classified kimi `not-installable` and the wizard refused
    // to move on with it, handing the user a manual instruction instead.
    // t-2017: $ProgressPreference='SilentlyContinue' first — PowerShell 5.1's Invoke-RestMethod
    // redraws a progress bar per chunk, which made the 54 MiB download crawl ("keeps downloading").
    // No double quotes: the whole line is wrapped in `cmd /d /s /c "…"`, so the PowerShell
    // statements are passed as bare -c arguments and `;` is not special to cmd.
    // The win32 pipe is caret-escaped because this string is wrapped verbatim in
    // `cmd /d /s /c "…"` (see the field's contract) — the same form the Claude
    // entry uses. Trusted, hardcoded constants; never user or manifest input.
    nativeInstallCommand: {
      posix: 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash',
      win32: "powershell -NoProfile -c $ProgressPreference='SilentlyContinue'; irm https://code.kimi.com/kimi-code/install.ps1 ^| iex"
    },
    docsUrl: 'https://moonshotai.github.io/kimi-code/'
  },
  {
    // Google's official Gemini CLI. Unlike Antigravity (`agy`), this is the
    // open-source `@google/gemini-cli` binary and uses Gemini's native settings
    // hooks (BeforeTool/AfterTool/BeforeAgent/AfterAgent/SessionStart).
    id: 'gemini',
    label: 'Gemini CLI',
    defaultCommand: 'gemini',
    commandGroups: [],
    // `--yolo` is deprecated upstream; approval-mode is the current spelling.
    autoModeFlag: '--approval-mode=yolo',
    autoFlag: '--approval-mode=yolo',
    supportsModel: true,
    modelFlag: '--model',
    hiveAware: false,
    bridge: { kind: 'hooks', shim: 'gemini' },
    canReceiveInbox: true,
    // NOT a gap of ours and NOT a limit of the engine: the question is genuinely open.
    // GEMINI_HOOK_SHIM forwards the CLI's payload VERBATIM (`{ ...gemini, … }`), and the
    // harness reads context off any payload shape it is handed, so whether a context field
    // arrives is Gemini's decision, not ours — unknowable without running the real CLI,
    // exactly like codex. This row said `false` with a comment claiming it emitted nothing,
    // until t-426 MEASURED it: a canary field injected into the CLI payload came straight
    // back out on the socket. `false` claims a closed set of fields; this set is not closed.
    // Emitting a field of OUR OWN here is a different claim and would earn a mechanism.
    reportsContext: 'unknown',
    // Keep the TUI alive after processing the hive protocol seed.
    initialPromptFlag: '-i',
    recommendedOrchestratorModel: 'pro',
    resumeFlag: '--resume',
    installCommand: 'npm install -g @google/gemini-cli',
    docsUrl: 'https://github.com/google-gemini/gemini-cli'
  },
  {
    id: 'antigravity',
    label: 'Antigravity · Gemini',
    defaultCommand: 'agy',
    commandGroups: [],
    autoModeFlag: '--dangerously-skip-permissions',
    supportsModel: true,
    modelFlag: '--model',
    autoFlag: '--dangerously-skip-permissions',
    hiveAware: false,
    hookBridge: 'agy', // installAgyHooks() → ~/.gemini/.../hooks.json (translating shim)
    // `true` is right — mail does reach an agy worker — but NOT by the mechanism
    // this used to name. It said "via the agy-hook bridge (Stop→drain)". Measured
    // in t-429: `HiveManager.drainForStop` has ZERO callers — one mention in
    // the whole tree with comments stripped, its own definition — and hooks.ts (`event === 'Stop'`)
    // answers Stop and SubagentStop with `{}` on both paths. No hook returns a
    // continuation for any provider.
    // What the Stop event still does is real and is the actual chain, and it spans two
    // processes: main only EMITS the event (hooks.ts, `event === 'Stop' || event ===
    // 'SubagentStop'`), and the RENDERER is what turns it into idle (useHive.ts,
    // `e.event === 'Stop' || e.event === 'SubagentStop'` → `status: 'idle'`). Idle is then
    // what arms the renderer's guarded inbox-wake. So it is Stop → idle → renderer nudge,
    // not Stop → drain. The transition is NOT in main: anyone changing how idle is decided
    // has to change useHive.ts, and this comment used to send them to hooks.ts instead.
    // The second half stands as written: agy honours hook decisions, which is why
    // the translating shim is worth having at all.
    canReceiveInbox: true,
    // its shim sends transcript_path → the transcript poll infers a window
    reportsContext: 'transcript',
    initialPromptFlag: '-i', // agy --prompt-interactive: orient the session, then continue
    // t-2091 (2026-10-31): Google's Gemini 4 Argon (flagship reasoning model, GA 2026-10-13,
    // ai.google.dev/gemini-api/docs/models/gemini-4-argon) is listed as available specifically
    // "through... Google Antigravity" — and a secondary report (a Google AI forum thread,
    // 2026-10-13, read 2026-10-31) says agy v1.3.4 retired "Gemini 3.1 Pro (High)" as its top
    // model in favour of a newer pick. Both point the same way, but neither is `agy models`
    // itself, and agy is not installed on this floor to check directly. Added as a picker row
    // (not legacy), but per Jim's t-2091 first-pass review the default stays on the verified
    // "Gemini 3.1 Pro (High)": the cost is asymmetric — a wrong default string fails EVERY
    // antigravity spawn that keeps the default, while keeping the older pick at worst runs a
    // model that is merely no longer agy's top choice, not one that was removed. Revisit once
    // someone with agy installed runs `agy models` and confirms Argon's literal display string.
    recommendedOrchestratorModel: 'Gemini 3.1 Pro (High)', // agy takes the display-name label
    resumeFlag: '--conversation' // agy: resume a previous conversation by ID
  },
  {
    // qwen-code — the Qwen CLI (a gemini-cli fork) driving any OpenAI-compatible
    // endpoint (OPENAI_BASE_URL). It has no hook surface, so it rides a PROXY
    // bridge (bridge.kind==='proxy'), with the OpenAI usage/tool-call shape.
    id: 'qwen',
    label: 'Qwen (local available)',
    labelKey: 'addAgent.engineLabels.qwen',
    defaultCommand: 'qwen',
    commandGroups: [],
    // gemini-cli heritage: --yolo auto-approves all actions. // TODO-verify
    autoModeFlag: '--yolo',
    supportsModel: true,
    modelFlag: '--model',
    autoFlag: '--yolo',
    hiveAware: false,
    // SPIKE/TODO-verify: confirm qwen-code reads OPENAI_BASE_URL for its upstream
    // ('serve' inboxDelivery is reserved for a later qwen-serve HTTP push path).
    bridge: { kind: 'proxy', api: 'openai', baseUrlEnv: 'OPENAI_BASE_URL', inboxDelivery: 'terminal' },
    canReceiveInbox: true,
    // PROXY_BRIDGE_SHIM synthesises context_window from usage
    reportsContext: 'synthesized',
    // gemini-cli style interactive-orient flag. // TODO-verify
    initialPromptFlag: '-i',
    // Qwen's long-context coder model for the orchestrator. // TODO-verify
    recommendedOrchestratorModel: 'qwen3-coder-plus',
    resumeFlag: undefined
  },
  {
    // OpenCode — the TypeScript AI coding agent (opencode.ai / anomalyco/opencode,
    // ex sst/opencode). NOT the archived Go opencode-ai/opencode (→ Crush). Run as
    // its interactive TUI in a PTY (like codex), oriented by --prompt.
    id: 'opencode',
    label: 'OpenCode',
    defaultCommand: 'opencode',
    commandGroups: [],
    // OpenCode's TUI exposes no skip-permissions FLAG; headless auto-approve is a
    // config concern (permission:allow). To keep auto-mode gated behind the floor
    // `config.autoMode` toggle (Pam guardrail #2), the permission JSON is NOT a
    // static nonInteractiveEnv — spawnAgentCore builds OPENCODE_CONFIG_CONTENT
    // dynamically (permission:allow only when autoMode is on; + a local provider
    // block when a base-URL is set). So no auto flag is spliced onto the command.
    autoModeFlag: '',
    autoFlag: '',
    supportsModel: true,
    modelFlag: '--model', // value form: provider/model, e.g. anthropic/claude-sonnet-4-5
    hiveAware: false, // no --append-system-prompt/--settings; protocol rides in via --prompt
    // NATIVE PLUGIN bridge (god Decision 1): OpenCode has no Claude-shaped Stop hook,
    // but its plugin API DOES expose a real lifecycle event (session.idle). A bundled
    // per-agent plugin posts HIVE_SOCK payloads on it — provider-agnostic, no traffic
    // interception. Modeled as a `hooks` bridge with a new `opencode` shim so it
    // reuses the existing hooks dispatch arm (installOpenCodePlugin, sibling of
    // installCodexHooks). The config-injection proxy is the documented fallback only.
    //
    // This used to say the plugin "drains the inbox on idle — the same Stop→drain
    // semantics as codex's hooks". Both halves were wrong, and in the same way.
    // Measured (t-429): the plugin posts `{hook_event_name:'Stop'}` on session.idle
    // (hive.ts, OPENCODE_PLUGIN), that lands on hooks.ts's `event === 'Stop'` arm, which returns
    // `{}` — `HiveManager.drainForStop` has ZERO callers in src/. So it is not
    // the same semantics as codex's hooks, and codex's hooks do not have those
    // semantics either: the continuation was removed for everyone, on purpose.
    // What the Stop post really buys is status → idle, which arms the renderer's
    // guarded inbox-wake. installOpenCodePlugin already says exactly this two
    // hundred lines away ("the agent's only inbox drain becomes the renderer
    // nudge"); this comment is the one that had not caught up.
    bridge: { kind: 'hooks', shim: 'opencode' },
    // god-eligible. NOTE: the plugin bridge is architecturally verified (event surface
    // + payload contract) but its live runtime (auto-load + session.idle firing +
    // injection) is UNVERIFIED pending BYOK keys / a local LLM. The renderer idle
    // inbox-wake nudge (useHive.ts) is the guaranteed fallback so a god still drains.
    canReceiveInbox: true,
    // OUR gap: bridge we wrote, emits nothing yet
    reportsContext: false,
    initialPromptFlag: '--prompt', // opencode --prompt "<orchestrator/worker brief>"
    // NO recommended model — deliberately. This used to preselect
    // `anthropic/claude-sonnet-4-5` under the comment "OpenCode's own default",
    // which was wrong on both halves: it is not OpenCode's default, and it is a
    // BYOK slug that resolves only for a user who has authenticated Anthropic
    // inside OpenCode. Without that key OpenCode SILENTLY falls back to whatever
    // it can reach (observed live on Windows: "DeepSeek V4 Flash Free" via
    // OpenCode Zen) while every surface in this app went on reporting Claude
    // Sonnet 4.5 — the picker said one model, the agent ran another, and nothing
    // flagged the divergence. Undefined means buildSpawnCommand emits no
    // `--model` at all, so OpenCode uses the model the user actually configured;
    // every BYOK slug in the OpenCode model catalog stays one click away for
    // whoever has the key.
    recommendedOrchestratorModel: undefined,
    // Capturing the TUI session id for resume is unverified; spawn fresh on respawn
    // (protocol re-injected as the initial prompt), matching codex.
    resumeFlag: undefined,
    installCommand: 'npm install -g opencode-ai@latest', // trusted, hardcoded
    // Node-free installers, for the rung that runs when npm is absent AND no Node
    // installer could be resolved (offline / unsupported platform) — until now
    // OpenCode had none, so that rung printed a manual hint and installed nothing.
    // Both are trusted, hardcoded constants and contain no double-quotes (the
    // win32 form is wrapped verbatim in `cmd /d /s /c "…"`).
    //
    // Unlike Claude, OpenCode ships NO standalone Windows one-liner: opencode.ai
    // serves the POSIX install script but has no `install.ps1` (verified 404), and
    // its docs list Chocolatey/Scoop as the Windows-native routes. `-y` because the
    // banner runs the command unattended in the agent terminal. Honest limitation:
    // this rung needs Chocolatey already present; when it isn't, the user sees
    // choco's own "not recognized" error plus the banner's existing "run the
    // command above manually" fallback — no worse off than the manual-only text.
    nativeInstallCommand: {
      posix: 'curl -fsSL https://opencode.ai/install | bash',
      win32: 'choco install opencode -y'
    },
    docsUrl: 'https://opencode.ai/docs'
  },
  {
    // Crush — Charmbracelet's Go TUI coding agent (charmbracelet/crush), successor to
    // the archived Go opencode-ai/opencode. Non-hiveAware. Its hook surface is
    // Claude-shaped but exposes ONLY PreToolUse today (NO Stop/SessionEnd) — so a
    // hooks bridge has no turn-end event at all. Hence a PROXY bridge (qwen tier):
    // a loopback sidecar observes its LLM traffic and SYNTHESIZES a Stop.
    //
    // The synthesis is real; what it used to be called was not. This said the
    // sidecar "SYNTHESIZES the Stop→drain", which reads as if the synthetic event
    // then drains the inbox. Measured (t-429): the sidecar emits
    // `{hook_event_name:'Stop'}` (hive.ts, `const PROXY_BRIDGE_SHIM`) into the same
    // socket every other bridge uses, hooks.ts's `event === 'Stop'` arm answers it with `{}`, and
    // `HiveManager.drainForStop` has ZERO callers. The synthetic Stop earns
    // status → idle, and idle is what arms the renderer's guarded inbox-wake —
    // which is how mail actually arrives. Worth keeping and worth naming right:
    // a CLI with no turn-end event gets one, and that is the whole point.
    id: 'crush',
    label: 'Crush · Charm',
    defaultCommand: 'crush',
    commandGroups: [],
    // No CODEX_NON_INTERACTIVE analogue. First-run onboarding is suppressed by the
    // harness-written per-agent CRUSH_GLOBAL_CONFIG (provider+model+key pre-seeded),
    // set in env at spawn by installCrushConfig — NOT via this field.
    nonInteractiveEnv: undefined,
    autoModeFlag: '--yolo', // -y: accept all permissions (dangerous; unsandboxed). Gated by config.autoMode.
    autoFlag: '--yolo',
    supportsModel: true,
    modelFlag: '--model', // value format: provider/model-id, e.g. anthropic/claude-..., openai/gpt-4o
    hiveAware: false,
    // PROXY bridge. baseUrlEnv is an INTENTIONALLY INERT sentinel: Crush has NO
    // base-URL env override, so the generic proxy env-rewrite does nothing for it.
    // Real routing is via a per-agent CRUSH_GLOBAL_CONFIG whose provider base_url
    // points at the loopback (installCrushConfig, special-cased in the proxy arm).
    // Do NOT "fix" this to a real env var — it would have no effect.
    bridge: { kind: 'proxy', api: 'openai', baseUrlEnv: 'CRUSH_PROXY_BASE_URL', inboxDelivery: 'terminal' },
    // OpenAI-WIRE default so the out-of-box Crush god routes through the proxy
    // cleanly (the proxy serves one wire-shape; an anthropic/* default would route to
    // the wrong upstream — Dwight verify-crush MF1). Advisory/editable; non-OpenAI-wire
    // Crush-via-proxy is on-device live-verify. // exact long-context id humanQA
    // t-938: gpt-4o went legacy in t-937; the current OpenAI-wire entry replaces it (an anthropic/*
    // pick would bypass the sidecar: installCrushConfig redirects only the `api` provider — Ryan).
    recommendedOrchestratorModel: 'openai/gpt-5.6-sol',
    // god-eligible via the proxy bridge (terminal inbox delivery on synthesized idle).
    // Live runtime (proxy parse of Crush traffic + synthesized Stop) is UNVERIFIED
    // pending keys; the renderer idle nudge is the guaranteed drain fallback.
    canReceiveInbox: true,
    // PROXY_BRIDGE_SHIM synthesises context_window from usage
    reportsContext: 'synthesized',
    // Bare `crush` is an interactive Bubble Tea TUI on a Cobra root command: the
    // first positional is parsed as a SUBCOMMAND, so a positional seed dies with
    // `unknown command "You are…"` (ondev-b live repro / spec-crush MF3). Crush has
    // NO --prompt flag either. So neither flag nor positional works → deliver the
    // protocol by TYPING it into the TUI after boot (renderer nudge path).
    initialPromptFlag: undefined,
    seedDelivery: 'type-into-tui',
    resumeFlag: '--session', // Crush supports resume by id (also --continue for most-recent)
    installCommand: 'npm install -g @charmland/crush', // trusted, hardcoded (brew/go/winget also valid)
    docsUrl: 'https://github.com/charmbracelet/crush'
  },
  {
    // Pi (Pi Coding Agent, earendil-works; npm @earendil-works/pi-coding-agent).
    // Terminal-first, headless-driveable, 15-provider BYOK. Non-hiveAware, but has a
    // rich pi.on(event) lifecycle (tool_call→PreToolUse, agent_end→Stop, …). Bridged
    // via a bundled per-agent extension (installPiHooks) that posts HIVE_SOCK payloads
    // and auto-approves tools — a `hooks` bridge with a new `pi` shim.
    id: 'pi',
    label: 'Pi',
    defaultCommand: 'pi',
    commandGroups: [],
    // pi has NO yolo flag. `--approve` is per-run PROJECT trust (accept the cwd so pi
    // doesn't prompt to trust the folder); the actual tool auto-allow lives INSIDE the
    // bridge extension's tool_call handler, which respects the floor auto-state via
    // HIVE_AUTO_APPROVE env (Pam guardrail #5). Gated by config.autoMode like the rest.
    autoModeFlag: '--approve',
    autoFlag: '--approve',
    // Suppress first-run version-check / telemetry chatter in the PTY. // humanQA exact names
    nonInteractiveEnv: { PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0' },
    supportsModel: true,
    modelFlag: '--model', // value form: provider/model, e.g. anthropic/claude-sonnet-4-5 (thinking via :high)
    hiveAware: false,
    // HOOKS bridge via the new `pi` shim (installPiHooks). NOTE: only the structured
    // `bridge` is set (NOT the legacy hookBridge) — bridgeOf returns preset.bridge
    // first, so a hookBridge:'pi' would be dead weight + force a second union widening.
    bridge: { kind: 'hooks', shim: 'pi' },
    recommendedOrchestratorModel: 'anthropic/claude-sonnet-5',
    // god-eligible. Live runtime (whether the extension auto-continues from agent_end,
    // or we lean on the renderer idle nudge) is UNVERIFIED pending keys. Renderer nudge
    // is the guaranteed drain fallback either way.
    canReceiveInbox: true,
    // OUR gap: bridge we wrote, emits nothing yet
    reportsContext: false,
    initialPromptFlag: undefined, // positional, like codex: pi "<prompt>"
    resumeFlag: '--session',
    // --ignore-scripts: don't run the package's postinstall on the user's machine.
    installCommand: 'npm install -g --ignore-scripts @earendil-works/pi-coding-agent',
    docsUrl: 'https://pi.dev/docs/latest'
  },
  {
    // GitHub Copilot CLI (`copilot`, npm @github/copilot). Driven in print mode:
    // `copilot -p "<prompt>" -s --allow-all-tools --no-ask-user [--model]`, the
    // documented non-interactive shape (single prompt, clean stdout, exits when
    // done). Non-hiveAware: it has no --append-system-prompt/--settings, so the
    // hive identity+protocol rides in as the initial prompt via `-p`.
    id: 'copilot',
    label: 'Copilot',
    defaultCommand: 'copilot',
    commandGroups: [],
    // Non-interactive autonomy: -s prints only the agent's final response (clean
    // stdout), --allow-all-tools never blocks on a permission prompt (env:
    // COPILOT_ALLOW_ALL), --no-ask-user disables the ask_user tool so it never
    // stops to ask. Gated by the floor `config.autoMode` toggle like the rest.
    autoModeFlag: '-s --allow-all-tools --no-ask-user',
    autoFlag: '-s --allow-all-tools --no-ask-user',
    supportsModel: true,
    modelFlag: '--model', // e.g. claude-sonnet-4.5 (default), gpt-5.4, or 'auto'
    hiveAware: false, // no --append-system-prompt/--settings; protocol rides in via -p
    initialPromptFlag: '-p', // copilot -p "<orchestrator/worker brief>" runs it non-interactively
    recommendedOrchestratorModel: 'claude-sonnet-4.5', // Copilot's default; user may pick gpt-5.4
    // Copilot supports session resume by id (`--resume=<id>`); attached only when a
    // prior session id was recorded (no hook bridge captures it yet → best-effort).
    resumeFlag: '--resume',
    // Print mode exits per turn and there is no hook bridge to drain on idle, so a
    // copilot worker can't receive routed inbox mail (it bounces to the god).
    canReceiveInbox: false,
    // hookless; not god-eligible either (canReceiveInbox false)
    reportsContext: false,
    installCommand: 'npm install -g @github/copilot', // trusted, hardcoded
    docsUrl: 'https://docs.github.com/copilot/concepts/agents/about-copilot-cli'
  },
  {
    // Cursor Agent CLI (`cursor-agent`, https://cursor.com/docs/cli). The official
    // installer puts `cursor-agent` on PATH; `agent` is a shorter alias. Interactive
    // TUI by default (no `-p`), so the session stays alive for hive mail via the
    // renderer idle / work-order path — same class as Crush. Print mode (`-p`) is
    // available for scripts but exits per turn; this preset intentionally does
    // NOT use `-p` so Michael and workers remain god-eligible / inbox-capable.
    // Models (including cheap gpt-5.6-luna-*) bill against Cursor credits via the
    // logged-in CLI — there is no separate "plain OpenAI API" path for Luna.
    id: 'cursor',
    label: 'Cursor',
    defaultCommand: 'cursor-agent',
    commandGroups: [],
    // --force/--yolo: allow tool calls without confirmations. --trust: skip the
    // workspace trust prompt so unattended Mac Mini spawns do not stall. Gated by
    // the floor config.autoMode toggle like every other engine.
    autoModeFlag: '--force --trust',
    autoFlag: '--force --trust',
    supportsModel: true,
    modelFlag: '--model', // e.g. gpt-5.6-luna-high, auto, composer-2.5
    hiveAware: false,
    // No Cursor hook bridge yet — mail delivery uses the terminal work-order /
    // idle-nudge fallback (same honesty as Crush before its proxy is verified).
    canReceiveInbox: true,
    // engine limit: no lifecycle surface at all, so no payload can arrive
    reportsContext: false,
    // `cursor-agent` parses early argv as Cobra-style commands (login, models, mcp, …).
    // A long hive protocol string must NOT ride as a positional — type it into
    // the TUI after boot instead (Crush pattern).
    initialPromptFlag: undefined,
    seedDelivery: 'type-into-tui',
    recommendedOrchestratorModel: 'gpt-5.6-luna-high',
    resumeFlag: '--resume',
    // Official install is a curl|bash script (not npm). Prefer the native rung so
    // a node-free machine can still self-heal. Trusted hardcoded constants only.
    nativeInstallCommand: {
      posix: 'curl https://cursor.com/install -fsS | bash',
      win32: 'irm https://cursor.com/install?win32=true | iex'
    },
    docsUrl: 'https://cursor.com/docs/cli/install'
  },
  {
    id: 'custom',
    label: 'Custom',
    labelKey: 'addAgent.engineLabels.custom',
    defaultCommand: '',
    commandGroups: [],
    autoModeFlag: '',
    supportsModel: false,
    autoFlag: '',
    hiveAware: false,
    canReceiveInbox: false, // no inbox-drain path → mail bounces to the god
    // hookless custom command: nothing installs a shim
    reportsContext: false,
  }
];

export function isAgentProvider(value: unknown): value is AgentProvider {
  return (
    value === 'claude' ||
    value === 'codex' ||
    value === 'grok' ||
    value === 'kimi' ||
    value === 'gemini' ||
    value === 'antigravity' ||
    value === 'qwen' ||
    value === 'opencode' ||
    value === 'crush' ||
    value === 'pi' ||
    value === 'copilot' ||
    value === 'cursor' ||
    value === 'custom'
  );
}

export function normalizeAgentProvider(value: unknown): AgentProvider | undefined {
  return isAgentProvider(value) ? value : undefined;
}

/** Ids already reported by providerPreset, so an unknown one in a long-lived
 *  registry warns ONCE instead of on every render. */
const warnedUnknownProviders = new Set<string>();

/** The preset an unrecognized id falls back to, resolved once.
 *
 *  Throwing here rather than defaulting is deliberate. This line is only
 *  reachable if the table itself is wrong — `custom` removed or renamed — and a
 *  default would silence exactly that. Worse, the only sane default left is
 *  `AGENT_PROVIDER_PRESETS[0]`, i.e. CLAUDE: the inheritance this fallback exists
 *  to remove would survive as the last resort, in the same shape, reachable by a
 *  one-line edit. An app that cannot boot with a clear message beats one that
 *  quietly hands Claude's installers to an id nobody recognized. It fails at
 *  module load, deterministically, instead of at some later render. */
const UNKNOWN_PROVIDER_PRESET: AgentProviderPreset = (() => {
  const custom = AGENT_PROVIDER_PRESETS.find((p) => p.id === 'custom');
  if (!custom) {
    throw new Error(
      'agentProvider: the "custom" preset is missing from AGENT_PROVIDER_PRESETS. '
      + 'It is the fallback for an unrecognized engine id; without it an unknown id '
      + "would inherit the first preset's capabilities (installers included)."
    );
  }
  return custom;
})();

/** The preset for a provider id. An id this build does not know falls back to
 *  `custom`, NOT to claude.
 *
 *  No code path produces an unknown id — `inferAgentProvider` always returns a
 *  member of the union and `normalizeAgentProvider` returns undefined for junk.
 *  The mouth of this hole is the DISK: a registry.json or config written by a
 *  build that had an id this one no longer has, a migration, or a hand-edited
 *  file (the spawn-request path already calls what lands in HIVE_ROOT untrusted
 *  input). So the question is only "what should an unrecognized name inherit",
 *  and the honest answer is: the preset that claims nothing.
 *
 *  Falling back to PRESETS[0] meant inheriting CLAUDE — and not just labels.
 *  `installCommand` / `nativeInstallCommand` are the ones that matter: an
 *  unknown provider whose binary is missing could make the app RUN an installer
 *  (`npm install -g …`, or `curl -fsSL … | bash`). That is an execute
 *  capability, inherited by an id nobody recognized. `custom` has neither, so
 *  the install ladder drops to the manual rung, which prints a hint and runs
 *  nothing. It also flips `hiveAware` to false, which is a change of BRANCH, not
 *  of value: the caller stops taking the Claude-native path and enters the
 *  bridge block, where `custom` has no initialPromptFlag, no positional prompt,
 *  no seedDelivery and no bridge — so the hive protocol is not written into the
 *  argv of a CLI we cannot identify. That is the intended outcome.
 *
 *  This is what the sibling table already does: `contextCommandsForProvider`
 *  (providerAutomation.ts) sends an unknown id to NO_CONTEXT_COMMANDS, under the
 *  house doctrine "Prefer null over guessing". providerPreset was the only one of
 *  the two that did not follow it.
 *
 *  A safer default PROTECTS but does not INFORM — nothing would ever tell anyone
 *  the registry names an engine this build lost — so it also warns, once per id. */
export function providerPreset(provider: AgentProvider): AgentProviderPreset {
  const found = AGENT_PROVIDER_PRESETS.find((p) => p.id === provider);
  if (found) return found;
  const key = String(provider);
  if (!warnedUnknownProviders.has(key)) {
    warnedUnknownProviders.add(key);
    console.warn(
      `[provider] unknown engine id ${JSON.stringify(key)} — using the "custom" preset `
      + '(no installer, not hive-aware, no inbox). Something on disk (registry.json or the '
      + 'app config) names an engine this build does not have.'
    );
  }
  return UNKNOWN_PROVIDER_PRESET;
}

export function isClaudeProvider(provider: AgentProvider | undefined): boolean {
  return provider === 'claude';
}

/** Whether this provider takes the hive's Claude-only identity injection. */
export function isHiveAwareProvider(provider: AgentProvider | undefined): boolean {
  return providerPreset(provider ?? 'claude').hiveAware;
}

/** Whether the router may deliver inbox mail to this provider (else bounce to
 *  the god). True when lifecycle status supports guarded idle delivery; false
 *  for hookless custom commands. */
export function canReceiveInbox(provider: AgentProvider | undefined): boolean {
  return providerPreset(provider ?? 'claude').canReceiveInbox;
}

/** Whether a session id means anything to this provider.
 *
 *  Claude is resumed by a path of its own (transcript seeding plus `--resume`,
 *  handled before the generic flag path), so it answers true without a preset
 *  flag. Everything else needs one of the two mechanisms the spawn actually
 *  uses: a `resumeFlag` appended as `<flag> <id>`, or a `resumeSubcommand` put
 *  at argv[0].
 *
 *  THIS EXISTS SO THE UI CANNOT LIE. Add Agent offers a "resume session id"
 *  field to every engine, and for one with neither mechanism the id was accepted
 *  and then dropped without a word: the spawn's generic arm needs `rf` or `rsub`
 *  to do anything, and `resumeNotFound` — the one signal that reaches the dialog
 *  — is raised only on the Codex path. Typed, accepted, gone. A feature that
 *  does not exist is fine; a field that pretends to accept one is not.
 *
 *  Four providers answer false today (kimi, qwen, opencode, custom) and the
 *  reasons differ, which is why this reads the MECHANISM rather than naming
 *  engines: kimi cannot combine `--agent-file` with `--session`/`--continue` and
 *  its preset says so in as many words, so a resumeFlag here would break the
 *  bridge rather than fix the field. */
export function providerCanResume(provider: AgentProvider | undefined): boolean {
  if (isClaudeProvider(provider)) return true;
  const preset = providerPreset(provider ?? 'claude');
  return !!preset.resumeFlag || !!preset.resumeSubcommand;
}

/** Whether this provider may drive the GOD/orchestrator role. Defaults to
 *  `canReceiveInbox`, so every provider keeps today's answer unless its preset
 *  says otherwise explicitly. */
export function isGodEligible(provider: AgentProvider | undefined): boolean {
  const preset = providerPreset(provider ?? 'claude');
  return preset.godEligible ?? preset.canReceiveInbox;
}

/** Which mechanism delivers this provider's `ctx NN%`, or false for none.
 *  Reads the preset's declaration — see `reportsContext` for the mechanisms and
 *  for why a `false` is not a verdict on the engine. */
export function providerReportsContext(
  provider: AgentProvider | undefined
): AgentProviderPreset['reportsContext'] {
  return providerPreset(provider ?? 'claude').reportsContext;
}

/** What a god picker must SAY about the provider being chosen, or null when it
 *  has a working context meter and there is nothing to disclose.
 *
 *  Three states, not two, because collapsing them would launder the one case
 *  nobody has measured into a claim: 'none' is "we know no mechanism reaches
 *  it", 'unmeasured' is "nobody has run it to find out" (codex → t-347). A
 *  boolean here would have to pick one of those to lie about.
 *
 *  This is the whole of the t-387 fix that is ours to make. The finding was that
 *  a provider can be chosen to ORCHESTRATE the floor with no way to report its
 *  own context occupancy AND NO WORD SAID — the same condition kimi was excluded
 *  for, except for cursor nobody ever decided it: its `godEligible` is inherited
 *  from `canReceiveInbox`. Nicolas ruled that the capability stays (flipping it
 *  would revoke a documented intention, and for grok/gemini/opencode/pi it would
 *  dress our own gap as an engine limit) and that the CHOICE becomes honest
 *  instead. So: do not filter on this. Disclose it. */
export function contextMeterNote(
  provider: AgentProvider | undefined
): 'none' | 'unmeasured' | null {
  const r = providerReportsContext(provider);
  if (r === false) return 'none';
  if (r === 'unknown') return 'unmeasured';
  return null;
}

/** The bare executable from a command string ('agy --model x' → 'agy'). */
function commandBinary(command: string | undefined): string {
  const first = (command ?? '').trim().split(/\s+/)[0] ?? '';
  // strip a path + extension so 'C:\...\agy.exe' and '/usr/bin/claude' both map
  const leaf = first.split(/[\\/]/).pop() ?? first;
  return leaf.replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();
}

/** Infer the provider from a command (or honor an explicit override). */
export function inferAgentProvider(command: string | undefined, explicit?: unknown): AgentProvider {
  const normalized = normalizeAgentProvider(explicit);
  if (normalized) return normalized;
  const bin = commandBinary(command);
  if (bin === 'codex') return 'codex';
  if (bin === 'grok') return 'grok';
  if (bin === 'kimi') return 'kimi';
  if (bin === 'gemini') return 'gemini';
  if (bin === 'agy' || bin === 'antigravity') return 'antigravity';
  if (bin === 'qwen') return 'qwen';
  if (bin === 'opencode') return 'opencode';
  if (bin === 'crush') return 'crush';
  if (bin === 'pi') return 'pi';
  if (bin === 'copilot') return 'copilot';
  // Cursor ships as `cursor-agent`; `agent` is a shorter alias (generic name — check last).
  if (bin === 'cursor-agent') return 'cursor';
  if (bin === 'agent') return 'cursor';
  if (bin === 'claude') return 'claude';
  // `no command` used to mean claude. That is defensible when there is NO data,
  // and wrong when there IS: an `explicit` that was supplied and is not a member
  // of the union is a positive statement that this agent is something else. This
  // return value gets written back onto the spawn options and PERSISTED into the
  // registry (spawnAgentCore), so answering 'claude' here does not merely guess —
  // it launders an unrecognized id into Claude permanently, one spawn later, and
  // the next launch builds a real claude command line from it. Without this the
  // custom-preset fallback above does not cut the inheritance; it MOVES it.
  if (!bin) return explicit !== undefined && explicit !== null && explicit !== '' ? 'custom' : 'claude';
  return 'custom';
}

/** The structured bridge descriptor for how a non-hiveAware provider receives hive
 *  lifecycle events. Returns the preset's explicit `bridge` when set (proxy tier:
 *  qwen); else derives `{kind:'hooks', shim}` from the legacy `hookBridge`
 *  (agy/codex), so those keep working untouched; else undefined (claude uses its
 *  native `--settings` path, custom has no bridge). The single accessor call sites
 *  switch on (`bridge.kind`). */
export function bridgeOf(provider: AgentProvider | undefined): BridgeDescriptor | undefined {
  const preset = providerPreset(provider ?? 'claude');
  if (preset.bridge) return preset.bridge;
  if (preset.hookBridge) return { kind: 'hooks', shim: preset.hookBridge };
  return undefined;
}

export function defaultCommandForProvider(provider: AgentProvider, fallback = ''): string {
  if (provider === 'custom') return fallback;
  return providerPreset(provider).defaultCommand || fallback;
}

/** Returns the preset's auto-mode CLI flag for the given provider. Empty string = no flag. */
export function autoModeFlagForProvider(provider: AgentProvider): string {
  return providerPreset(provider).autoModeFlag ?? '';
}

/** Idempotently append a provider's auto-mode flag to an args array, honoring the
 *  user's global autoMode toggle. The renderer's Add Agent flow bakes this same
 *  flag into the command STRING before a GUI hire ever reaches the shared spawn
 *  core (buildSpawnCommand → tokenizeCommand), so `args` for a GUI spawn already
 *  contains it by the time it gets here — this is a no-op for that path. A
 *  main-only spawn (an ephemeral worker, a voice hire) never passes through that
 *  renderer step, so without this it got neither the flag nor any equivalent,
 *  leaving it in an ask-first posture no one could ever answer. */
export function argsWithAutoModeFlag(args: string[], autoMode: boolean, provider: AgentProvider): string[] {
  if (!autoMode) return args;
  const flag = autoModeFlagForProvider(provider);
  if (!flag) return args;
  if (hasAutoModeStance(args, provider)) return args;
  if (autoModeExcludedByArgs(provider, args)) return args;
  return [...args, ...flag.trim().split(/\s+/)];
}

/** True when argv already carries a token this provider cannot combine with its
 *  auto-mode flag (`autoModeExcludedBy`). Attaching the flag anyway does not
 *  degrade the posture — the CLI exits at spawn and the agent never starts, so
 *  the toggle must lose to the explicit flag the user typed. Matches the bare
 *  token AND the `--flag=value` form, since `-p x` and `--prompt=x` are the same
 *  argument to a CLI parser and only one of them is a bare token. */
export function autoModeExcludedByArgs(provider: AgentProvider, args: string[]): boolean {
  const excluded = providerPreset(provider).autoModeExcludedBy ?? [];
  if (excluded.length === 0) return false;
  return args.some((a) => excluded.some((x) => a === x || a.startsWith(`${x}=`)));
}

/** t-565 (ported from the Kimi test build, KIMI_PROMPT_AUTO_EXCLUSION): argsWithAutoModeFlag only
 *  stops the APP from adding the auto flag next to a token the provider cannot combine it with. A
 *  hand-written command can still carry both, and then the CLI exits at spawn (Kimi: "Cannot combine
 *  --prompt with --auto"). This drops the auto flag in that case and says what it dropped. Only
 *  providers whose preset has autoModeExcludedBy (today only Kimi) and a single-token flag are
 *  touched; everything else comes back unchanged. */
export function stripExcludedAutoMode(provider: AgentProvider, args: string[]): { args: string[]; dropped: string[] } {
  const flag = autoModeFlagForProvider(provider).trim();
  if (!flag || /\s/.test(flag) || !autoModeExcludedByArgs(provider, args)) return { args, dropped: [] };
  const dropped = args.filter((a) => a === flag);
  return dropped.length ? { args: args.filter((a) => a !== flag), dropped } : { args, dropped: [] };
}

/** True when argv already states a permission posture for this provider: the
 *  auto flag's leading token, or any of the preset's `autoStanceTokens`. Token
 *  match, not substring — copilot's flag starts with `-s`. */
export function hasAutoModeStance(args: string[], provider: AgentProvider): boolean {
  const preset = providerPreset(provider);
  const flag = preset.autoModeFlag ?? '';
  const lead = flag.trim().split(/\s+/)[0];
  const stance = new Set([...(lead ? [lead] : []), ...(preset.autoStanceTokens ?? [])]);
  return args.some((a) => stance.has(a));
}

/** Returns any env vars the provider needs for non-interactive / first-run suppression. */
export function nonInteractiveEnvForProvider(provider: AgentProvider): Record<string, string> {
  return providerPreset(provider).nonInteractiveEnv ?? {};
}

/** Returns the command reference groups for the given provider. */
export function commandGroupsForProvider(provider: AgentProvider): CmdGroup[] {
  return providerPreset(provider).commandGroups ?? [];
}

/** Install metadata for a provider's engine CLI, consumed by the missing-CLI
 *  auto-install path. `command` is the (trusted, hardcoded) installer to run when
 *  present; when undefined the caller shows a manual hint and runs NOTHING. `label`
 *  is the friendly CLI name; `docsUrl` is an optional manual-setup link. */
export interface ProviderInstallInfo {
  command?: string;
  /** A node-free installer for this platform, when the vendor ships one. */
  nativeCommand?: string;
  label: string;
  docsUrl?: string;
}

export function installInfoForProvider(
  provider: AgentProvider,
  platform: string = process.platform
): ProviderInstallInfo {
  const p = providerPreset(provider);
  const native = p.nativeInstallCommand;
  return {
    command: p.installCommand,
    nativeCommand: native ? (platform === 'win32' ? native.win32 : native.posix) : undefined,
    label: p.label,
    docsUrl: p.docsUrl
  };
}
