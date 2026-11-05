import type { AgentProvider } from './agentProvider';
import { DEFAULT_COMPACTION_FOCUS } from './triggers';

/**
 * Back-compat alias. The compaction focus used to be a private constant here;
 * it now lives in shared/triggers.ts as the DEFAULT VALUE of the user-editable
 * `ContextRule.message`, so the Triggers UI and this module cannot drift apart.
 * Kept exported under the old name for any consumer still reaching for it.
 */
export const COMPACTION_FOCUS = DEFAULT_COMPACTION_FOCUS;

/** What one provider's interactive TUI accepts for each context action. */
export interface ProviderContextCommands {
  /** Summarise-in-place. `null` = no command we can type with confidence. */
  compact: string | null;
  /** Discard-and-restart. `null` = same. */
  clear: string | null;
  /**
   * Whether the TUI parses text AFTER the compact command as a focus
   * instruction. When false the focus is DROPPED rather than typed: a CLI whose
   * slash parser ignores the remainder is harmless, but one that re-reads it as
   * a fresh prompt would silently turn a compaction into a whole extra turn.
   */
  compactTakesFocus: boolean;
}

const NO_CONTEXT_COMMANDS: ProviderContextCommands = {
  compact: null,
  clear: null,
  compactTakesFocus: false
};

/**
 * THE per-provider context-command table.
 *
 * Deliberately a total `Record<AgentProvider, …>` and NOT a switch with a
 * `default:` arm — the previous switch silently answered `null` for most of the
 * providers, so auto-compaction quietly did nothing for most of the fleet and
 * nobody found out. (This said "seven of the eleven", and the eleven was already
 * stale when this fork inherited it: the table has THIRTEEN entries in v0.4.6
 * and thirteen in 0.5.2 — counted, `AGENT_PROVIDER_PRESETS.length`. The ratio is
 * the lesson; the count was history nobody re-measured.) A total record makes the compiler stop the next person
 * who adds a provider until they have actually looked its commands up.
 *
 * `null` means "we could not establish a command we trust", NOT "we didn't
 * check". A wrong slash command typed into a live terminal is worse than no
 * command: at best it is dead text the model answers, at worst it fires some
 * other verb. Every entry below cites where it was verified — mostly by reading
 * the SHIPPED BINARY of each CLI (its own embedded command table / docs), which
 * outranks web docs because it cannot lag the installed version.
 */
const CONTEXT_COMMANDS: Record<AgentProvider, ProviderContextCommands> = {
  // claudeCommands.ts (this repo's own catalog): `/compact` takes a focus
  // ("usage: /compact keep the auth decisions"), `/clear` starts a fresh
  // conversation and reclaims the window.
  claude: { compact: '/compact', clear: '/clear', compactTakesFocus: true },

  // Codex 0.137.0 binary, TUI slash-command description table:
  //   "summarize conversation to prevent hitting the context limit"  → /compact
  //   "clear the terminal and start a new chat"                      → /clear
  // NOTE this contradicts codexCommands.ts, which lists /clear but NOT /compact.
  // The binary is right and that catalog is incomplete (see report).
  // compactTakesFocus stays FALSE: codex's own `Usage: /…` strings spell out an
  // argument for every command that takes one (/goal, /raw, /mcp, /keymap,
  // /ide, /sandbox-add-read-dir) and /compact has none.
  codex: { compact: '/compact', clear: '/clear', compactTakesFocus: false },

  // Grok binary ships its own docs inline (04-slash-commands.md):
  //   "/compact [context] — Compress conversation history… Optionally specify
  //    what to preserve", example `/compact keep the auth implementation details`
  //   "/new — Start a new session, clearing the current conversation.
  //    Aliases: /clear"
  // `/new` is the documented spelling (and what grokCommands.ts already
  // records), so prefer it over the alias.
  grok: { compact: '/compact', clear: '/new', compactTakesFocus: true },

  // ⚠️ THIS COMMENT CITED THE WRONG PRODUCT, AND HAD TWO COMMANDS BACKWARDS.
  // It said it came from a "Moonshot kimi-cli" reference, and noted that "`/new`
  // there forks a session rather than discarding". The binary this preset spawns
  // is kimi-code, whose own slash-command reference says the OPPOSITE and was
  // transcribed into kimiCommands.ts in t-419 (page read 2026-09-11):
  //     /new   "Start a fresh session, discarding the current context"
  //     /fork  "Fork a new session from the current one, preserving the full
  //             conversation history"
  // So discard is `/new` and it is `/fork` that preserves. They are opposites and
  // this file had them swapped, which is how `/clear` got chosen below.
  //
  // THE VALUES ARE UNCHANGED ON PURPOSE, and that is a decision, not an oversight
  // (t-434). Two things here are still unverified rather than known false:
  //   - `/clear` is NOT on kimi-code's reference page. That means UNDOCUMENTED,
  //     which is not the same as absent — plenty of TUIs keep an alias off the
  //     table — and the difference can only be settled by running the binary,
  //     which this floor does not do.
  //   - `compactTakesFocus: true` claims `/compact` takes appended instructions.
  //     `/compact` IS documented ("Compact the current conversation context to
  //     free up token usage") but nothing on that page says it accepts a focus.
  // Both change what gets TYPED INTO A LIVE TUI, so they wait for a probe rather
  // than for a plausible argument.
  kimi: { compact: '/compact', clear: '/clear', compactTakesFocus: true },

  // antigravity.google/docs/cli/reference (Google's own command table):
  //   "/clear  (/new)  — Clear the terminal and reset active conversation
  //    contexts."     ← a REAL context reset, and
  //   "Ctrl+L  cli.clear_screen — Refreshes and clears the visual terminal
  //    buffer."       ← the screen-only one. The two are different things, so
  // the "agy /clear only clears the screen" worry does not hold.
  // That reference lists NO compaction verb at all (zero hits for compact /
  // compress / summarize), and the shipped `agy` binary has no such literal
  // either — agy compacts AUTOMATICALLY when the window fills ("# Resuming from
  // a compaction"). Nothing to type, so: null.
  antigravity: { compact: null, clear: '/clear', compactTakesFocus: false },

  // Google Gemini CLI's command reference documents `/compress` as replacing
  // the chat context with a summary and `/clear` as starting a clean context.
  // `/compress` has no focus-argument contract, so never append user prose.
  gemini: { compact: '/compress', clear: '/clear', compactTakesFocus: false },

  // qwen-code's bundled cli.js, verbatim:
  //   compressCommand = { name:"compress", altNames:["summarize"],
  //     description "Compresses the context by replacing it with a summary." }
  //   and its action reads `context.invocation?.args` as `customInstructions`
  //   (capped at 2000 chars) → it genuinely takes a focus.
  //   clearCommand    = { name:"clear", altNames:["reset","new"],
  //     description "Clear conversation history and free up context." }
  // It is `/compress`, NOT `/compact`: qwen dropped upstream gemini-cli's
  // `compact` altName, so `/compact` would land as plain text here.
  qwen: { compact: '/compress', clear: '/clear', compactTakesFocus: true },

  // opencode binary's command registry, verbatim:
  //   { title:"Compact session", value:"session.compact",
  //     slash:{ name:"compact", aliases:["summarize"] }, run: … }
  // and its own tip text "Run /compact to summarize long sessions near context
  // limits". That `run()` calls session.summarize({sessionID,model}) and never
  // looks at the invocation args → the focus would be silently dropped, so
  // compactTakesFocus is false.
  // `/clear` does NOT exist in the binary (zero literals); the fresh-session
  // verb is `/new` — matched exactly (`t.trim().toLowerCase()==="/new"`).
  opencode: { compact: '/compact', clear: '/new', compactTakesFocus: false },

  // Crush has NO typed slash commands at all. Its own binary strings show
  // "Summarize Session" / "New Session" as ctrl+p COMMAND-PALETTE rows, and the
  // hint "/ or ctrl+p" means a leading `/` OPENS that palette rather than
  // submitting a command. Typing "/compact" would filter a modal and leave it
  // open, swallowing everything queued behind it. Nothing safe to type: null.
  // (Crush's compact/clear are reachable only over its HTTP API.)
  crush: NO_CONTEXT_COMMANDS,

  // pi's dist/core/slash-commands.js, verbatim:
  //   { name:"compact", description:"Manually compact the session context" }
  //   { name:"new",     description:"Start a new session" }
  // and docs/compaction.md: "trigger manually with `/compact [instructions]`,
  // where optional instructions focus the summary". There is no `/clear`.
  pi: { compact: '/compact', clear: '/new', compactTakesFocus: true },

  // Copilot's INTERACTIVE mode does have `/compact [FOCUS-INSTRUCTIONS]` and
  // `/clear` — but this app never runs it interactively. The preset spawns it in
  // print mode (`initialPromptFlag: '-p'`, `canReceiveInbox: false`), which runs
  // one prompt and EXITS. There is no prompt left alive to type a slash command
  // into, so both are null by construction rather than by ignorance.
  copilot: NO_CONTEXT_COMMANDS,

  // Cursor Agent CLI (`agent`) is interactive in this preset, but its slash /
  // command surface is not yet verified against a frozen binary catalog in-repo.
  // Prefer null over guessing — wrong slashes into a live TUI are worse than no
  // auto-compact. Revisit when a shipped command table is transcribed.
  cursor: NO_CONTEXT_COMMANDS,

  // An arbitrary user binary. We cannot know its command surface, and guessing
  // means typing slashes into someone's unknown REPL.
  custom: NO_CONTEXT_COMMANDS
};

/** The full context-command entry for a provider (unknown ids degrade to none). */
export function contextCommandsForProvider(provider: AgentProvider): ProviderContextCommands {
  return CONTEXT_COMMANDS[provider] ?? NO_CONTEXT_COMMANDS;
}

/**
 * The compaction command to type, or null when this provider has none.
 *
 * `message` is the user-editable `ContextRule.message` (default
 * `DEFAULT_COMPACTION_FOCUS`) and is appended only where the provider's parser
 * actually reads it — see `compactTakesFocus`.
 */
export function compactionCommandForProvider(
  provider: AgentProvider,
  message: string = DEFAULT_COMPACTION_FOCUS
): string | null {
  const { compact, compactTakesFocus } = contextCommandsForProvider(provider);
  if (!compact) return null;
  const focus = message.trim();
  return compactTakesFocus && focus ? `${compact} ${focus}` : compact;
}

/** Every distinct compaction verb this harness can type, across all providers.
 *  Derived from CONTEXT_COMMANDS rather than hand-listed, so a provider added to
 *  that table is covered here without a second edit anyone could forget. */
const COMPACT_VERBS: ReadonlySet<string> = new Set(
  Object.values(CONTEXT_COMMANDS)
    .map((c) => c.compact)
    .filter((c): c is string => typeof c === 'string' && c.length > 0)
);

/**
 * Is this queued text a compaction command?
 *
 * Matches the leading VERB only, so `/compact keep the auth decisions` counts
 * while a human sentence that merely mentions compaction does not — the queue
 * carries both, and mistaking prose for a command would silently drop real work.
 *
 * Provider-agnostic on purpose: the queue is keyed by agent, not provider, and a
 * duplicate `/compact` is worth dropping regardless of which CLI is going to
 * receive it.
 */
export function isCompactionCommand(text: string): boolean {
  return COMPACT_VERBS.has(text.trim().split(/\s+/)[0]);
}

/**
 * The context-clearing command to type, or null when nothing typed can reach
 * this provider.
 *
 * Per `ContextRule.message`, a non-empty message on the CLEAR rule is "the
 * literal command to send" — an override, not a suffix. That asymmetry with
 * compact is deliberate and useful: it is the operator's escape hatch for the
 * providers this table answers `null` for, and for a CLI that renames its verb
 * between releases. Empty message = the table's own bare command.
 */
export function clearCommandForProvider(
  provider: AgentProvider,
  message: string = ''
): string | null {
  const override = message.trim();
  if (override) return override;
  return contextCommandsForProvider(provider).clear;
}

/** Claude exposes remote control as a slash command; Codex uses its daemon and
 * Kimi has no equivalent slash command. */
export function remoteControlCommandForProvider(
  provider: AgentProvider,
  sessionName?: string
): string | null {
  if (provider !== 'claude') return null;
  const name = sessionName?.trim();
  return name ? `/remote-control ${name}` : '/remote-control';
}

/** Initial TUI output needs a short provider-specific settle before typing. */
export function terminalReadySettleMs(provider: AgentProvider): number {
  switch (provider) {
    case 'kimi': return 650;
    case 'grok': return 500;
    case 'gemini': return 500;
    case 'codex': return 500;
    default: return 400;
  }
}

/**
 * A live TUI is ready after it has produced an initial frame and had a short
 * settle period. Do not require output to become quiet: Codex can continuously
 * repaint its status line, which previously kept queued messages blocked until
 * every readiness attempt timed out.
 *
 * `undefined` is accepted for compatibility with a renderer hot-reloaded
 * against an older main process that does not yet expose `hasOutput`.
 *
 * t-2109: `runningShellScript` is checked FIRST, before every provider rule including
 * antigravity's time-only one. A PTY running the missing-CLI install ladder has produced plenty
 * of output and no engine: on a clean install (0.4.676, no node, no claude) it was downloading
 * Node and asking for the sudo password, and god's onboarding prompt was pasted into that
 * question — three attempts, install dead. "It printed something" cannot distinguish a TUI from
 * an installer, so the answer has to come from WHAT WE STARTED, not from the screen. `undefined`
 * means an older main that does not report it and keeps the previous behaviour; only an explicit
 * `true` refuses, so a missing field never freezes a floor that works today.
 */
export function terminalReadyToReceive(
  hasOutput: boolean | undefined,
  elapsedMs: number,
  provider: AgentProvider,
  runningShellScript?: boolean
): boolean {
  if (runningShellScript === true) return false;
  if (provider === 'antigravity') {
    return elapsedMs >= terminalReadySettleMs(provider);
  }
  return hasOutput !== false && elapsedMs >= terminalReadySettleMs(provider);
}

/** t-593h: how long a RESTARTED claude may wait for its input box after its first frame. */
export const RESTARTED_PROMPT_WAIT_MS = 20_000;

/**
 * t-593h: once the first-frame rule says a terminal is ready, may automation type into it?
 *
 * A claude the config-error restarter started AGAIN (generation > 0) prints its first frame
 * long before it takes keystrokes — a resumed god loading its session — and an Enter sent then
 * is absorbed (fork #58, t-593f: /remote-control sat typed but unsubmitted). So a restarted
 * claude is typed into only once its input box is READABLE on screen. Bounded twice so it can
 * never strand a boot: past RESTARTED_PROMPT_WAIT_MS it goes ahead exactly as before, and it
 * never runs into the caller's own deadline (a ready-timeout throw would drop god's one-shot
 * boot prompts). A first spawn and every other provider: 'go', unchanged.
 */
export function restartedPromptGate(o: {
  provider: AgentProvider;
  generation: number | undefined;
  boxReadable: boolean;
  frameReadyAt: number;
  now: number;
  deadline: number;
}): 'wait' | 'go' {
  if (o.provider !== 'claude' || !(typeof o.generation === 'number' && o.generation > 0)) return 'go';
  if (o.boxReadable) return 'go';
  if (o.now - o.frameReadyAt >= RESTARTED_PROMPT_WAIT_MS) return 'go';
  if (o.now >= o.deadline - 250) return 'go';
  return 'wait';
}

/**
 * Whether a SINGLE-LINE automated write to this provider's TUI must be wrapped in
 * bracketed-paste markers (ESC[200~ … ESC[201~).
 *
 * MULTI-line text is already wrapped by every writer, for a different reason: an
 * embedded "\n" would otherwise submit the message in fragments (#24). This table
 * is about the OTHER reason, which only some TUIs have.
 *
 * Kimi (kimi-code 0.41.0) splits one raw write into ONE EVENT PER CHARACTER
 * (`StdinBuffer.process` → `emitDataSequence`, whose own comment says it exists to
 * "split batched input into individual sequences"), and its textarea feeds every
 * printable character to an anti-paste detector: from the 8th consecutive
 * character, each further character RE-ARMS a 120 ms window that hangs off the last
 * character PROCESSED (`paste-burst.ts`: PASTE_ENTER_SUPPRESS_WINDOW_MS = 120,
 * `extendWindow` called from `onPlainChar`). Our Enter goes out 140 ms after the
 * text write is EMITTED, so the two clocks differ by however long Kimi takes to
 * consume ~400 events — a design margin of 20 ms. An Enter inside that window is
 * NOT dropped: it becomes `addNewLine()` and extends the window again, which is
 * exactly the symptom — the nudge sits in the box, unsent (t-354).
 *
 * Bracketed paste removes the race rather than widening it. Kimi asks for the mode
 * itself (`\x1B[?2004h` in `TUI.start()`), and on seeing the markers its textarea
 * calls `pasteBurst.reset()` at BOTH paste-start and paste-end while every
 * character of the body returns before ever reaching `onPlainChar`. `reset()`
 * zeroes all four fields (lastPlainCharAt / consecutivePlainChars / activeUntil /
 * enterSuppressUntil), so `shouldInsertNewlineInsteadOfSubmit` answers false no
 * matter how slow the consume was, and the following "\r" reaches `submitValue()`.
 * Kimi's own tui.toml comment calls the detector the "non-bracketed paste-burst
 * FALLBACK": bracketing is the intended path, not a workaround.
 *
 * A total Record, and NOT `provider === 'kimi'`, for the same reason
 * CONTEXT_COMMANDS is one. Turning this on for a TUI that renders the markers as
 * literal text costs that provider EVERY submission, and we already know one:
 * Antigravity's `agy` "treats the paste markers as literal input and never
 * submits" (submitToPty's own note). The compiler now stops whoever adds the next
 * provider until they have looked its behaviour up.
 *
 * `false` means "not established", never "checked and harmless".
 */
const BRACKET_PASTE_SINGLE_LINE: Record<AgentProvider, boolean> = {
  // kimi-code 0.41.0 binary: requests bracketed paste in TUI.start(), parses both
  // markers in the textarea's handleInput, and resets the burst detector on each.
  kimi: true,

  // agy prints the markers as literal text and never submits. This entry is the
  // reason the table is a whitelist. Do not flip without a live check.
  antigravity: false,

  // NOT ESTABLISHED for the rest — which is not the same as "broken". They submit
  // today on the raw single-line path, so the safe answer is to leave that path
  // exactly as it is until someone measures one of them.
  claude: false,
  codex: false,
  grok: false,
  gemini: false,
  qwen: false,
  opencode: false,
  crush: false,
  pi: false,
  copilot: false,
  cursor: false,
  custom: false
};

/**
 * The exact bytes to write for one automated submission, before the trailing "\r".
 *
 * One helper, two callers (the renderer's `submitToPty` and the main process's
 * `nudgeWorker` watchdog), so the two wake paths cannot drift: fixing only the
 * renderer would leave the watchdog broken for Kimi precisely when the window is
 * backgrounded, which is when the watchdog is the only path left.
 *
 * An unknown or missing provider falls through to RAW — today's behaviour. That
 * conservative default is deliberate: a wrong `true` costs a provider every single
 * submission, while a wrong `false` costs nothing that is not already the case.
 */
export function pastePayloadFor(provider: AgentProvider | undefined, text: string): string {
  const bracket =
    text.includes('\n') || (provider !== undefined && BRACKET_PASTE_SINGLE_LINE[provider] === true);
  return bracket ? `\x1b[200~${text}\x1b[201~` : text;
}
