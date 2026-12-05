import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore, type Agent, type QueuedMessage, type StationKind, type ToolKind } from '@/store/store';
import {
  buildSpawnCommand,
  ASSISTANT_MODEL,
  inferAgentProvider,
  isClaudeProvider,
  tokenizeCommand,
  type HarnessConfig
} from '@/store/config';
import {
  clearCommandForProvider,
  compactionCommandForProvider,
  remoteControlCommandForProvider,
  terminalReadyToReceive,
  restartedPromptGate,
  pastePayloadFor
} from '../../../shared/providerAutomation';
import { DEFAULT_CONTEXT_TRIGGER, contextFillPct, passesContextPressure, type ContextRule } from '../../../shared/triggers';
import type { AgentProvider } from '../../../shared/agentProvider';
import { bridgeOf, providerPreset } from '../../../shared/agentProvider';
import { isDurableRole, preferredAgentRole, roleForHiveSpawn } from '../../../shared/agentRole';
import { inboxNudgeText, isInboxNudge, nudgeMarker } from '../../../shared/hiveNudge';
import { typeAndSubmit, shouldVerifySubmit, slashVerb, SLASH_ON_PROMPT_REASON, SUBMIT_EVIDENCE_EVENTS, type SubmitResult, withEcho, echoLogFields, awaitDraftConsumed, isOwnLeftoverOnPrompt, retryUnsubmittedEnter } from '../../../shared/submitVerify';
import { BlockedBackoff } from '../../../shared/deliveryBackoff';
import { resolveGodName } from '../../../shared/godIdentity';
import {
  acquireTerminal,
  resetTerminal,
  isTerminalAutomationSafe,
  markAutomationDraft,
  settleAutomationDraft,
  markRetryingUnsubmitted,
  clearRetryingUnsubmitted,
  isRetryingUnsubmitted,
  takeLateSubmitted,
  lateSubmittedVia,
  peekTerminalTail,
  terminalPromptBlock,
  terminalAutomationBlockFor,
  markAutomationPending,
  clearTerminalDraft,
  recordAutomationTyped,
  lastAutomationTyped
} from '@/components/terminalPool';
import { canDeliverToAgent, deliverVerified, checkPrecondition, isLateSubmitted, submitBootPrompts, bootSubmitAttempts, type BootPrompt } from './queueDelivery';
import { tick } from './ptyScreenStatus';
import { OFFICE_CAST, DEFAULT_CHARACTER } from '@/scene/office/cast';
import { restoreArchivedLive } from '@/components/restoreArchivedAgent';
import { clearsDegraded, degradedFromPayload } from './degraded';

const GOD_ID = 'god';
/** Accent palette for MAIN-spawned (voice-hired) agents — picked deterministically
 *  from the agent id so the same agent always gets the same colour. Mirrors the
 *  AddAgentModal palette. */
const SPAWN_ACCENTS = ['coral', 'mint', 'sky', 'lemon', 'lilac', 'peach'] as const;
const GOD_PTY = `pty-${GOD_ID}`;

const REMOTE_CONTROL_SETTLE_MS = 1500;
// Provider-agnostic PTY-quiescence idle fallback (#2e). A non-Claude bridge that
// fires a 'working' event but never its turn-end signal (Stop / session.idle /
// agent_end) would pin the agent 'working' forever → the idle-only inbox-wake nudge
// never fires → a god stops draining mail and the floor stalls. So a 'working'
// agent whose PTY has emitted NOTHING for this window is treated as turn-done and
// flipped idle. A streaming turn (incl. a long tool) keeps emitting bytes → stays
// working; only true silence drifts it idle. Hook events still win — a fresh
// PreToolUse/Stop refreshes status on the next event. Checked on QUIESCE_POLL_MS.
const QUIESCE_IDLE_MS = 12000;
const QUIESCE_POLL_MS = 4000;
// After a god/agent spawn, hold off the inbox-wake + queue-drain typers for this
// long while the readiness handshake + provider-specific boot sequence runs.
const BOOT_GRACE_MS = 35_000;
// t-593b: god's one-shot boot prompts refused by a config-error/menu dialog are re-sent
// until the pty.ts restarter clears it. t-593d: the tries are sized from that restarter
// (its watch + its whole 3/10/30 s ladder, ~10 min, + a margin: ~12 min), so a restart it
// can still make is never missed; bounded so a claude it gives up on (its pty dies,
// submitToPty then throws) can't loop.
const GOD_BOOT_RETRY_MS = 3_000;
const GOD_BOOT_SUBMIT_ATTEMPTS = bootSubmitAttempts(GOD_BOOT_RETRY_MS);
// t-593f: if a boot prompt is STILL held as an unsettled draft this long after the boot
// chain finished (its Enter was absorbed and its text still sits in a readable box, so the
// screen never settles it), log 'god-boot-draft-stuck' so a stalled god can't pass for idle.
const GOD_BOOT_STUCK_MS = 60_000;
// Delay before typing a one-time TUI protocol seed into a fresh worker (3b) —
// long enough for the TUI to finish painting and surface any permission prompt.
// submitToPty additionally waits for the terminal's readiness handshake.
const SEED_BOOT_MS = 12_000;

/** Hive-aware / hooks-bridge engines get standing goals via HookServer
 *  (SessionStart + UserPromptSubmit). Cursor and other no-hook engines need the
 *  goal prepended onto queued PTY deliveries so an Edit Agent save still lands
 *  on the next drain cycle without a restart. */
function usesHookStandingGoal(agent: Agent): boolean {
  const provider = inferAgentProvider(agent.command, agent.provider);
  const preset = providerPreset(provider);
  if (preset.hiveAware) return true;
  return bridgeOf(provider)?.kind === 'hooks';
}

/** Prepend `<goal>…</goal>` for engines that cannot inject via hooks. Reads the
 *  live store field, so a just-saved goal is picked up on the next queue flush. */
function withStandingGoal(agent: Agent, text: string): string {
  const goal = agent.goal?.trim();
  if (!goal || usesHookStandingGoal(agent)) return text;
  if (text.includes('<goal>')) return text;
  return `<goal>\n${goal}\n</goal>\n\n${text}`;
}

// The first thing Michael (god) is told on a fresh spawn — orient him and put
// him to work running the floor. Kept terse and action-oriented.
const INITIAL_GOD_PROMPT = [
  "You're online as Michael, the orchestrator of the hive. Get oriented, then start running the floor:",
  '1. Read your memory.md and drain every message in your inbox.',
  '2. Review board.md + tasks.json and the current roster of agents (active vs archived).',
  '3. Check fleet health: read fleet.json in the hive root for every agent\'s live tokens, cost, status, breaker level, and inbox backlog (`claude agents` will NOT show your hive\'s agents). Flag anyone stalled, over-budget, or breaker-armed.',
  '4. Skim COMMANDS.md (hive root) for the Claude Code commands you can use — and run `mempalace wake-up` for a memory digest if the CLI is available.',
  'Then begin orchestrating: triage requests, delegate work to the team, and keep everyone unblocked. You are fully autonomous — there is no approval queue, so handle tool-permission prompts in this session yourself (the human can approve them remotely from their phone).'
].join('\n');

// Per-pty submission chain. Every submitToPty for a given pty is appended here so
// two callers (e.g. the boot sequence's /remote-control and the inbox-wake nudge)
// can NEVER interleave their text + Enter — which jammed them onto one line and
// produced "Unknown command: /remote-control<next prompt>".
const writeChains = new Map<string, Promise<void>>();
const readyPids = new Map<string, number>();

async function waitForTerminalReady(
  ptyId: string,
  provider: AgentProvider,
  timeoutMs = 30_000
): Promise<void> {
  const started = Date.now();
  let frameReadyAt = 0; // t-593h: when the first-frame rule first said ready in this wait
  while (Date.now() - started < timeoutMs) {
    const live = await window.cth.listPtys();
    const pty = live.find((entry) => entry.id === ptyId);
    if (!pty) throw new Error(`PTY exited before becoming ready: ${ptyId}`);
    if (readyPids.get(ptyId) === pty.pid) return;
    // t-2109: pty.shellScript = the install ladder is running in this PTY and the engine has not
    // started. Never ready, so nothing is typed and the caller's deadline decides what to do —
    // for god's boot prompt that is the t-593b retry ladder, which keeps re-sending while the
    // installer runs and delivers once the relaunch has the real CLI up.
    if (terminalReadyToReceive(pty.hasOutput, Date.now() - started, provider, pty.shellScript)) {
      // t-593h: a claude the config-error restarter started AGAIN prints its first frame long
      // before it takes keystrokes, and an Enter sent then is absorbed (fork #58, t-593f). It
      // also waits for its input box to be READABLE — bounded, never past this wait's deadline.
      const now = Date.now();
      if (!frameReadyAt) frameReadyAt = now;
      const gate = restartedPromptGate({
        provider, generation: pty.generation, boxReadable: terminalPromptBlock(ptyId) !== null,
        frameReadyAt, now, deadline: started + timeoutMs
      });
      if (gate === 'go') {
        readyPids.set(ptyId, pty.pid);
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`PTY did not become ready within ${timeoutMs}ms: ${ptyId}`);
}

/**
 * Type a line into an agent's Claude Code TUI and actually submit it.
 *
 * Writing the text and the carriage return in a single chunk makes the TUI
 * treat the whole thing as a paste, so the "\r" lands as a newline inside the
 * input box instead of submitting — the command just sits there as text. We
 * send the text first, then the Enter as a separate keystroke a tick later so
 * the prompt is registered and executed. Idle autonomous agents thus act on a
 * dispatched instruction on their own.
 *
 * Submissions to the same pty are serialized (and each settles for `settleMs`
 * after Enter) so concurrent callers can't jam their input together.
 *
 * The text is wrapped in bracketed-paste markers (ESC[200~ … ESC[201~) so the
 * TUI treats it as ONE paste: embedded newlines land as literal newlines in the
 * input box. Without them, every "\n" in a multi-line message acted as Enter —
 * the message submitted line-by-line in fragments (the agent saw only the last
 * chunk). The closing Enter, sent a tick later, submits the whole block. (#24) */
/** t-591b: agentId → last UserPromptSubmit hook, the evidence that an automated
 *  Enter really submitted (shared/submitVerify.ts explains why not the screen). */
const lastPromptSubmitAt = new Map<string, number>();

/** t-591b: a queue delivery event for log.jsonl. Best-effort: logging never blocks
 *  or breaks a delivery. */
function logDelivery(ev: {
  kind: 'nudge' | 'deliver' | 'deliver-unsubmitted' | 'deliver-blocked' | 'deliver-failed' | 'god-boot-draft-stuck' | 'delivery-gave-up' | 'deliver-enter-retry';
  agentId: string;
  messageId?: string;
  nudge?: boolean;
  outcome?: SubmitResult['outcome'];
  enters?: number;
  chars?: number;
  late?: boolean;
  reason?: string;
  attempts?: number;
  dropped?: boolean;
  /** t-851: the verb of the slash command occupying the prompt, never its arguments. */
  verb?: string;
  /** t-896: awaitDraftConsumed's measurement — how long, and whether the generic evidence
   *  arrived within DRAFT_HOLD_TIMEOUT_MS. */
  draftConsumed?: boolean;
  draftConsumedMs?: number;
  /** t-896: what a bounded hold decided — never present on an ordinary delivery. */
  holdResolution?: 'consumed' | 'released';
  /** t-2081 'deliver-enter-retry': the bounded input-box sample and whether it was empty.
   *  DECLARED here rather than smuggled in through a spread: the fields reached main fine but
   *  sanitizeDeliveryLog is an allow-list, so an undeclared pair is dropped without a word. */
  box?: string;
  boxEmpty?: boolean;
}): void {
  try { void window.cth.hiveDeliveryLog(ev).catch(() => { /* best-effort */ }); } catch { /* best-effort */ }
}

function submitToPty(
  ptyId: string,
  text: string,
  provider: AgentProvider,
  settleMs = 250,
  /** t-591b: the agent whose UserPromptSubmit proves the Enter submitted. Given
   *  (and the text is verifiable, see shouldVerifySubmit): a missing submit is
   *  retried with the Enter alone and reported as 'unsubmitted'. */
  verifyAgentId?: string,
  /** t-593f: verify even a SLASH command — used ONLY for god's own boot /remote-control,
   *  never for slash commands globally (god's decision A). It rides typeAndSubmit's
   *  menu-guarded Enter retry: the retry fires only while the box still shows OUR slash,
   *  and the t-591c blocker refuses the Enter under any menu.
   *  t-851: this used to add that a real success arrives as 'unsubmitted', because a slash fires
   *  no UserPromptSubmit and the two were indistinguishable. They are not any more — an EMPTY
   *  input box after our own slash is reported 'submitted' — so 'unsubmitted' here now means the
   *  command is genuinely still on the prompt. The flag itself is kept for the boot chain, but it
   *  no longer decides whether a slash is verified: typeAndSubmit verifies one whenever it can
   *  read the box. */
  verifySlash = false
): Promise<SubmitResult> {
  const prev = writeChains.get(ptyId) ?? Promise.resolve();
  const next = prev.catch(() => { /* a failed prior write must not stall the chain */ }).then(async (): Promise<SubmitResult> => {
    await waitForTerminalReady(ptyId, provider);
    // Bracketed paste (ESC[200~ … ESC[201~) is mandatory for MULTI-LINE text so a
    // stray "\n" doesn't submit early (#24). For SINGLE-LINE text it is decided
    // per provider: raw is the default (some TUIs — Antigravity's agy — treat the
    // markers as literal input and never submit), but Kimi needs the markers or its
    // anti-paste window turns our Enter into a newline and the nudge never sends
    // (t-354). The table and the reasoning live in providerAutomation.ts, shared
    // with the main-process watchdog so the two wake paths cannot drift.
    const payload = pastePayloadFor(provider, text);
    // writePty NEVER rejects for a dead pty — it resolves { ok:false, error:
    // 'no pty: …' } — so an unchecked await here made every failed delivery look
    // successful (the queue-drain then destroyed the message it had already
    // popped, #36). Surface the failure as a rejection; the chain itself is
    // immune (the prev.catch above absorbs it for the next writer).
    // typeAndSubmit rejects on a failed write (writePty resolves {ok:false} for a
    // dead pty), so a failed delivery still never looks successful (#36). After
    // the Enter it waits for this agent's UserPromptSubmit and, without one,
    // re-sends the Enter alone (never the text) before reporting 'unsubmitted'.
    const since = Date.now();
    const verify = verifyAgentId !== undefined
      && (shouldVerifySubmit(provider, text) || (verifySlash && provider === 'claude' && text.trim() !== ''));
    // t-858: observe how long the TUI took to echo our text. Purely a measurement — see submitVerify's
    // onEcho. The question (is a fixed 1 s right, or should the wait be dynamic?) has no data behind
    // it yet: the echo wait ships in 0.4.657 and no build that has run contains it.
    let echo: { ms: number; echoed: boolean } | undefined;
    const result = await typeAndSubmit({
      write: (data) => window.cth.writePty(ptyId, data),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      // The pooled terminal's rendered rows: what SUBMIT_BLOCKERS check before the
      // text and before every Enter (a dialog is never typed into or answered).
      screen: () => peekTerminalTail(ptyId, 40).join('\n'),
      // The input box's text: never type onto a slash command already there, never
      // send an Enter that would run one that is not ours.
      promptBlock: () => terminalPromptBlock(ptyId),
      ...(verify ? { submitted: () => (lastPromptSubmitAt.get(verifyAgentId!) ?? 0) >= since } : {})
    }, payload, { onEcho: (info) => { echo = info; } });
    // Anything typed into a Claude prompt that is not VERIFIED submitted (a slash
    // command, a seed, an unverified nudge) stays pending until the box no longer shows
    // it: the next automated write waits instead of gluing onto it.
    if (provider === 'claude' && result.outcome !== 'submitted' && !(result.outcome === 'blocked' && !result.typed)) {
      markAutomationPending(ptyId, text);
    }
    await new Promise((r) => setTimeout(r, settleMs));
    // t-858: carry the observation out with the result. Attached here, not inside typeAndSubmit, so
    // none of its ten return paths had to change for a measurement.
    return withEcho(result, echo);
  });
  writeChains.set(ptyId, next.then(() => undefined));
  return next;
}

/** Wrap a user message as an enrich task for the assistant. The assistant's
 *  system prompt has the full instructions; this just frames the one task. */
function enrichTaskPrompt(text: string): string {
  return [
    `ENRICH TASK: ${text}`,
    '',
    '(Identify the relevant project, cd in, gather READ-ONLY context, then send the improved,',
    'self-contained prompt to Michael via an outbox message with "to":"god". Do not do the task yourself.)'
  ].join('\n');
}

function terminalWorkOrderPrompt(msg: {
  id: string;
  from: string;
  act: string;
  subject: string;
  body: string;
  requiresReply: boolean;
  createdAt: string;
}): string {
  return [
    'WORK ORDER FROM HIVE',
    `Message: ${msg.id}`,
    `From: ${msg.from}`,
    `Subject: ${msg.subject}`,
    `Act: ${msg.act}${msg.requiresReply ? ' (reply expected)' : ''}`,
    `Issued: ${msg.createdAt}`,
    '',
    msg.body,
    '',
    'Notes:',
    '- This arrived through your terminal because this provider does not support hive inbox.',
    '- Work in your current cwd.',
    '- When done, report changes, validation, blockers, and next step in this terminal.'
  ].join('\n');
}

/** Tool name → where the avatar walks + what it carries. */
const TOOL_STATION: Record<string, { station: StationKind; carry?: ToolKind }> = {
  Read: { station: 'shelf', carry: 'Read' },
  Edit: { station: 'desk', carry: 'Edit' },
  Write: { station: 'desk', carry: 'Write' },
  Bash: { station: 'terminal', carry: 'Bash' },
  Grep: { station: 'shelf', carry: 'Grep' },
  Glob: { station: 'shelf', carry: 'Glob' },
  WebFetch: { station: 'web', carry: 'WebFetch' },
  WebSearch: { station: 'web', carry: 'WebSearch' },
  TodoWrite: { station: 'board', carry: 'TodoWrite' },
  // #5A — delegating to a sub-agent reads as "handing off at the outbox".
  Task: { station: 'mailbox', carry: 'TodoWrite' }
};

/** Resolve a tool name to its station/glyph. Falls back: any `mcp__*` tool →
 *  the MCP station (previously these silently sat at the desk, #5A gap); anything
 *  else → the desk. */
function stationForTool(tool: string): { station: StationKind; carry?: ToolKind } {
  if (TOOL_STATION[tool]) return TOOL_STATION[tool];
  if (tool.startsWith('mcp__')) return { station: 'mcp', carry: 'MCP' };
  // Heuristic fallback for non-Claude tool names (Antigravity sends run_command,
  // ListDir, write_file, … — its hook names differ from Claude's exact tags).
  // Match write/edit BEFORE read so "write_file" → desk, not shelf.
  const t = tool.toLowerCase();
  if (/command|bash|shell|exec|terminal|run_/.test(t)) return { station: 'terminal', carry: 'Bash' };
  if (/web|fetch|browser|http|url/.test(t)) return { station: 'web', carry: 'WebFetch' };
  if (/write|edit|create|patch|replace|apply/.test(t)) return { station: 'desk', carry: 'Write' };
  if (/read|list|view|dir|glob|grep|search|find|file|cat|\bls\b/.test(t)) return { station: 'shelf', carry: 'Read' };
  return { station: 'desk' };
}

// t-2025 (angela R1): contextFillPct/passesContextPressure moved to shared/triggers.ts —
// they were already pure, but lived here where their import graph cannot load under
// node:test, leaving only a source-text pin. Imported below, with the other
// triggers.ts types this file already imports.

/**
 * The renderer-side glue for the hive:
 *   1. spawns the god agent into Michael's room when none is running,
 *   2. drives avatar state from real Claude Code hook events, and
 *   3. wakes idle agents that have unread inbox messages so collaboration
 *      doesn't stall while an agent sits at its prompt.
 */
export function useHive(config: HarnessConfig | null): void {
  // t-2113: the background status-resync effect's 'blocked' banner text (same i18n keys
  // usePtyParser.ts uses for the identical banner, built from the mounted path). A ref, not
  // a dep: usePtyParser.ts uses the SAME tRef pattern for the SAME reason (its own comment,
  // :52-53) — `t`'s identity is not guaranteed stable across renders, and this effect sets
  // up a setInterval, so putting `t` itself in the deps array below would tear the interval
  // down and recreate it on every render that changes it, which could starve the poll of
  // ever actually reaching QUIESCE_POLL_MS in a renderer that re-renders often.
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  // Per-agent dedup for the inbox-wake nudge: every inbox message id we have
  // already nudged this agent about. A SET, not a high-water mark.
  //
  // This used to hold one string — the lexicographically largest id in the inbox,
  // read as "the newest". Message ids are usually `<timestamp>-<rand>`, so that
  // held, but an agent may set its own `id` in the outbox JSON and the hive keeps
  // it verbatim (hive.ts normalize: `partial.id ?? ...`). One such id in god's
  // inbox — `dev15-progress-canvas-v4` — sorts above EVERY `2026-*` timestamp and
  // never drains, so the "newest" id was frozen on it: Michael was nudged once per
  // app launch and then never again, however much real mail piled up behind it.
  // Tracking the ids we have seen has no such ordering assumption, and it keeps
  // the property the high-water mark was there for: draining removes ids from the
  // INBOX without adding anything new, so a drain still produces no nudge.
  //
  // Note what this set does NOT do: it never shrinks. Ids accumulate for the life
  // of the window (a restart clears it), because forgetting an id we have already
  // nudged for would re-nudge the moment that message reappeared in a listing. The
  // cost is a few tens of bytes per message, which for a 24/7 floor is real but
  // negligible next to a stalled agent. Evicting ids that have left the inbox would
  // bound it exactly; deliberately not done here to keep this fix minimal.
  const nudged = useRef<Record<string, Set<string>>>({});
  // Per-agent context size at the last auto-/compact queued. See the latch note
  // in the context-trigger effect: an idle agent's token count is frozen, so
  // without this the pressure gate re-fires on the identical number every cycle.
  const lastCompactUsed = useRef<Record<string, number>>({});
  // Per-agent timestamp of the last queued-message we submitted. Guards against
  // re-sending the next message before the agent's hooks have flipped it to
  // 'working' (there's a short window where it still reads 'idle' right after we
  // type into it). One message per cooldown keeps delivery strictly one-by-one.
  const lastFlush = useRef<Record<string, number>>({});
  // Queue-drain delivery tracking (#36): a message now stays IN the queue until
  // its PTY write chain resolves, so `inFlightSends` (message ids mid-write)
  // stops a store-update burst from double-sending the head, and the message's own `failedWrites`
  // bounds retries — after MAX_SEND_ATTEMPTS failed writes the message is
  // dropped WITH a console.warn instead of being silently destroyed.
  const inFlightSends = useRef<Set<string>>(new Set());
  // In-flight spawn guard so a re-render / StrictMode double-mount can't spawn
  // Michael twice (the window between the listPtys check and spawnPty is racy).
  const godSpawning = useRef(false);
  // Per-agent timestamp until which auto-typers (inbox-wake #3, queue-drain #4)
  // must leave the agent alone — set while its boot sequence is typing so nothing
  // collides with /remote-control + the orientation prompt.
  const bootGraceUntil = useRef<Record<string, number>>({});
  /** t-653 (angela R1): the delivery back-off lives at hook level, not inside the drain effect,
   *  because the thing that CLEARS it — a respawn — happens in another effect. Keyed
   *  `<agentId>|<source>:<messageId>` so one agent's keys can be dropped together. */
  const blockedBackoff = useRef(new BlockedBackoff());
  // t-951 (Ryan R1): resuming an agent's delivery is the human's explicit "try again". Main drops
  // its watchdog back-off then and tells us, so ours goes too — otherwise a queue head given up
  // before the pause stays parked forever. An event, not a poll: a pause and resume between two
  // drain passes (or while another gate holds the drain) must still reach here.
  useEffect(() => window.cth.onDeliveryResumed?.((agentId) => blockedBackoff.current.clearPrefix(`${agentId}|`)), []);
  // Agents whose one-time TUI protocol seed (Crush, seedDelivery:'type-into-tui')
  // has already been typed — guards effect #3b against re-seeding. (ondev-b)
  const seeded = useRef<Set<string>>(new Set());
  const seenTerminalHandoffs = useRef<Set<string>>(new Set());
  // Per-pty timestamp guarding auto-revive (effect #7) against a double-respawn
  // when power-resume + screen-unlock arrive back-to-back: an id revived (or
  // mid-revive) within REVIVE_DEBOUNCE_MS is skipped. Set BEFORE the async spawn
  // so a re-entrant event can't race a second respawn for the same id.
  const reviving = useRef<Record<string, number>>({});
  // Reactive so the assistant bootstrap (effect #1b) re-runs once Michael is ready.
  const godStatus = useStore((s) => s.godStatus);
  // Per-pty `lastOutputAt`, refreshed by the quiescence sweep (#2e) and read by
  // the queue drain (#4) so it can tell a terminal parked at its prompt from one
  // mid-turn. Kept here rather than fetched again in #4 — #2e already polls
  // listPtys on exactly the cadence the drain needs, and one reading keeps the
  // two loops from disagreeing about whether an agent is quiet.
  const ptyLastOutput = useRef<Record<string, number>>({});
    /** How long this terminal has been silent, or null when we have no reading
   *  (never polled, PTY gone, or it has emitted nothing at all). canDeliverToAgent
   *  fails closed on null — unmeasured silence is not evidence of silence.
   *  Hook-level (not effect-local) because both the drain effect and the
   *  context-trigger effect gate delivery through the same check. */
  const ptyQuietMs = (ptyId: string, now: number): number | null => {
    const last = ptyLastOutput.current[ptyId];
    return typeof last === 'number' && last > 0 ? now - last : null;
  };
  // #5C/#7C.4 — latest circuit-breaker level per agent. When 'constrained'/
  // 'stopped' the avatar is pinned to 'looping' and hook events must NOT flip it
  // back to 'working' (the flicker the spec calls out); only a genuine Stop clears it.
  const breakerLevel = useRef<Record<string, string>>({});

  // 0) Heal roster `description` from hive `role` when the floor caption was
  //    overwritten by a status string ("on standby") after hire.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    void window.cth.hiveRegistry().then((reg) => {
      const roles: Record<string, string> = {};
      for (const [id, entry] of Object.entries(reg.agents ?? {})) {
        if (typeof entry.role === 'string' && entry.role.trim()) roles[id] = entry.role.trim();
      }
      useStore.getState().syncDescriptionsFromRoles(roles);
      const { agents, archivedAgents } = useStore.getState();
      for (const a of [...agents, ...archivedAgents]) {
        const next = preferredAgentRole(a.description, roles[a.id], !!a.isGod);
        if (isDurableRole(next) && next !== roles[a.id]) {
          void window.cth.hivePatchAgentRole(a.id, next);
        }
      }
    }).catch(() => { /* hive not ready yet */ });
  }, [config?.onboardingComplete]);

  // 0b) t-634: fold the fleet snapshot's disk-derived profile captions (roleless
  //     agents only) onto the roster. The profile changes slowly — memory lines,
  //     handled messages — so a 60s poll is plenty; syncProfilesFromFleet no-ops
  //     when nothing changed, so the tick costs no re-renders.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    let alive = true;
    const sync = () => {
      void window.cth.hiveFleet?.().then((rows) => {
        if (!alive || !Array.isArray(rows)) return;
        useStore.getState().syncProfilesFromFleet(rows);
      }).catch(() => { /* snapshot not written yet — the next tick catches it */ });
    };
    sync();
    const iv = setInterval(sync, 60_000);
    return () => { alive = false; clearInterval(iv); };
  }, [config?.onboardingComplete]);

  // 1) Bootstrap the god agent (source of truth = live PTYs, to dodge restarts).
  useEffect(() => {
    if (!config?.onboardingComplete || !config.harnessHome) return;
    let cancelled = false;
    let stuckTimer: ReturnType<typeof setTimeout> | undefined; // t-593f: the god-boot-draft-stuck check
    useStore.getState().setGodStatus('booting');
    const t = setTimeout(async () => {
      if (cancelled) return;
      const live = await window.cth.listPtys().catch(() => []);
      if (live.some((p) => p.id === GOD_PTY)) { // already running — keep restored entry
        if (!cancelled) useStore.getState().setGodStatus('ready');
        return;
      }
      // Synchronous guard (no await between check and set) → exactly one spawn.
      if (cancelled || godSpawning.current) return;
      godSpawning.current = true;
      useStore.getState().removeAgent(GOD_ID); // clear any stale restored entry

      // A prior rename (Edit Agent panel → renameAgent() → hive.ts's renameAgent())
      // persists straight into registry.json, so read it back here rather than
      // hardcoding DEFAULT_GOD_NAME below — otherwise a custom name reverts on
      // every respawn even though the registry still has it right.
      const reg = await window.cth.hiveRegistry().catch(() => null);
      const godName = resolveGodName(reg?.agents?.[GOD_ID]?.name);

      const godProvider = config.godProvider ?? 'claude';
      const godModel = config.godModel;
      const command = buildSpawnCommand(config, godModel, godProvider);
      const [exe, ...args] = tokenizeCommand(command.trim());
      // t-2116 (b): the registry already holds the account god is actually running on
      // (spawnAgentCore writes it to `opts.hive.account` on every spawn) — read it back the
      // same way godName is, so a respawn/restart agrees with it instead of silently
      // resetting to the default. `null`, not omitted: spawnAgentCore's `requestedAccount`
      // treats `opts.account === null` as explicitly the default, matching "the registry
      // names none".
      const godAccount = reg?.agents?.[GOD_ID]?.account;
      const res = await window.cth.spawnPty({
        id: GOD_PTY,
        cwd: config.harnessHome!,
        command: exe,
        provider: godProvider,
        args,
        cols: 100,
        rows: 30,
        // Restore Michael's prior conversation across an app restart. His session
        // id lives in the hive registry (recorded from his hooks), so the main
        // process attaches `--resume <id>`; a missing transcript falls back to a
        // fresh session. Without this the most important context on the floor —
        // the orchestrator's — was lost on every restart.
        resume: true,
        account: godAccount ?? null,
        hive: { id: GOD_ID, name: godName, provider: godProvider, cwd: config.harnessHome!, isGod: true, role: 'orchestrator (god)' }
      });
      if (cancelled) { godSpawning.current = false; return; }
      if (!res.ok) { godSpawning.current = false; useStore.getState().setGodStatus('failed'); return; }
      const god: Agent = {
        id: GOD_ID,
        name: godName,
        character: 'michael',
        accent: 'lemon',
        description: 'god — runs the floor, triages requests, escalates only critical calls to you',
        project: 'hive',
        tmuxTarget: '',
        cwd: config.harnessHome!,
        status: 'idle',
        action: 'running the floor',
        progress: 0,
        currentStation: 'desk',
        ptyId: GOD_PTY,
        command: command.trim(),
        provider: godProvider,
        model: godModel,
        // t-2116 (b): without this, every later restart (CommandCenterPanel.tsx,
        // useHive.ts's own queue-drain restart, RecoverAgentModal.tsx, …) reads
        // `a.account` off THIS rebuilt entry and finds nothing, sending `null`
        // (explicitly the default) regardless of what the registry has on file.
        account: godAccount,
        isGod: true,
        recentTextTs: Date.now()
      };
      useStore.getState().addAgent(god);
      useStore.getState().setGodStatus('ready');

      // Kick Michael off once his TUI is up. Always re-enable remote control so
      // the human can approve permission prompts from their phone (best-effort — a
      // failed/unknown slash command just prints to his terminal and is harmless).
      // Then, ONLY on a genuinely fresh spawn, hand him the orientation prompt —
      // a RESUMED Michael already has his full context and must not be re-oriented
      // mid-thread (that would reset the floor's situational awareness). Both go
      // through the per-pty submit chain, so they're strictly sequential and can't
      // jam together; the boot-grace window keeps the inbox-wake/drain loops off
      // Michael until he's settled. The live-PTY branch above skips this entirely.
      const resumedGod = res.resumed === true;
      bootGraceUntil.current[GOD_ID] = Date.now() + BOOT_GRACE_MS;
      void (async () => {
        try {
          // The one-shot boot prompts, in order: /remote-control always (so the human
          // can approve permission prompts from their phone), then — ONLY on a genuinely
          // fresh spawn — the seed (a type-into-tui god like Crush gets its hive protocol
          // handed back as seedPrompt, typed FIRST for identity) and the orientation kick.
          // A resumed Michael already has his full context and must not be re-oriented.
          // settleMs pauses ~1.5s after /remote-control before the next prompt.
          const remoteCommand = remoteControlCommandForProvider(godProvider, godName);
          const bootPrompts: BootPrompt[] = [];
          // t-593f (god's decision A): /remote-control is verified even though it is a slash
          // command — ONLY here, in the boot chain — so an absorbed Enter is retried (the
          // retry rides typeAndSubmit's menu-guarded loop: it fires only while the box shows
          // our own slash, and the t-591c blocker refuses under any menu).
          if (remoteCommand) bootPrompts.push({ text: remoteCommand, settleMs: REMOTE_CONTROL_SETTLE_MS, verifySlash: true });
          if (!resumedGod) {
            if (res.seedPrompt) bootPrompts.push({ text: res.seedPrompt });
            bootPrompts.push({ text: INITIAL_GOD_PROMPT });
          }
          // t-593b: submitToPty REFUSES the text (outcome 'blocked', nothing typed) while
          // a config-error dialog is up, and these prompts are one-shot; submitBootPrompts
          // re-sends each — in order, once it actually lands — until pty.ts's restarter has
          // cleared the dialog, so a boot that raced it does not leave god without Remote
          // Control (or, when fresh, its orientation). Serialized via writeChains as before.
          let heldBootText = ''; // t-593f: the last boot prompt left held as a draft, if any
          await submitBootPrompts(
            bootPrompts,
            async (p) => {
              // t-593f: verify the boot prompts (GOD_ID; /remote-control via verifySlash), so a
              // prompt whose Enter is absorbed by a just-restarted claude is retried and
              // reported instead of a blind 'unverified'.
              const r = await submitToPty(GOD_PTY, p.text, godProvider, p.settleMs, GOD_ID, p.verifySlash);
              // t-593f: a boot prompt not verified-submitted (and NOT a dialog that refused it
              // with NOTHING typed — Kelly's nit, mirroring submitToPty's own exclusion) is held
              // as an automation DRAFT — never a time-expiring pending — so the queue drain can
              // never glue a nudge onto the line it still occupies. A UserPromptSubmit hook, or
              // the readable-empty screen-settle (t-591b), clears it once the prompt is taken.
              if (r.outcome !== 'submitted' && !(r.outcome === 'blocked' && !r.typed)) {
                markAutomationDraft(GOD_PTY);
                heldBootText = p.text;
              } else if (r.outcome === 'submitted') {
                heldBootText = '';
              }
              // t-851: this used to log 'unverifiable-slash', because a slash fires no
              // UserPromptSubmit and a real success therefore arrived as 'unsubmitted' — the two
              // were indistinguishable, so the honest label was "we cannot tell". Now the BOX
              // proves it (typeAndSubmit: our own slash that left the input box IS submitted), so
              // an 'unsubmitted' boot prompt means genuinely STILL ON THE PROMPT. Saying
              // 'unverifiable-slash' now would report a real wedge as a known limitation.
              if (p.verifySlash && r.outcome === 'unsubmitted') {
                logDelivery({
                  kind: 'delivery-gave-up', agentId: GOD_ID, chars: p.text.length, outcome: 'unsubmitted',
                  reason: 'boot slash still on the prompt after its Enter retries',
                  // t-851 (Jim's nit, correct): `boxVerb` is only set on a BLOCKED outcome — it names
                  // a command that was in the way — so spreading it here, where the outcome is always
                  // 'unsubmitted', could never add anything. The stuck command is OURS, so its verb
                  // comes from our own text instead of from the result.
                  ...(slashVerb(p.text) ? { verb: slashVerb(p.text) } : {})
                });
              }
              return r;
            },
            {
              attempts: GOD_BOOT_SUBMIT_ATTEMPTS,
              retryMs: GOD_BOOT_RETRY_MS,
              sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
              cancelled: () => cancelled
            }
          );
          // t-593f visibility (god + Kelly): if a boot prompt is STILL held as a draft,
          // schedule a check — GOD_BOOT_STUCK_MS later, if it is still an unsettled draft (its
          // text never left a readable box, so the screen never settled it), log
          // 'god-boot-draft-stuck' so a stalled god can never pass for idle. The composer's
          // draft affordance is already raised by the held draft.
          if (!cancelled && heldBootText !== '' && terminalAutomationBlockFor(GOD_PTY) === 'draft') {
            const stuckText = heldBootText;
            stuckTimer = setTimeout(() => {
              if (cancelled || terminalAutomationBlockFor(GOD_PTY) !== 'draft') return;
              logDelivery({
                kind: 'god-boot-draft-stuck', agentId: GOD_ID, chars: stuckText.length,
                reason: `${stuckText.slice(0, 60)} (stuck ${Math.round(GOD_BOOT_STUCK_MS / 1000)}s)`
              });
            }, GOD_BOOT_STUCK_MS);
          }
        } catch { /* PTY may have died during startup */ }
        finally { bootGraceUntil.current[GOD_ID] = 0; }
      })();
    }, 1200);
    return () => { cancelled = true; clearTimeout(t); if (stuckTimer) clearTimeout(stuckTimer); };
  }, [config?.onboardingComplete, config?.harnessHome]);

  // t-591b: the main-process watchdog left a nudge on this prompt unsubmitted. Mark
  // it so this renderer's queue does not type on top of it either.
  useEffect(() => window.cth.onPtyAutomationDraft((ptyId) => markAutomationDraft(ptyId)), []);

  // 2) Drive avatars from real hook events emitted by each agent's shim.
  useEffect(() => {
    return window.cth.onHiveHookEvent((e) => {
      if (!e.agentId) return;
      const { updateAgent, agents } = useStore.getState();
      const self = agents.find((a) => a.id === e.agentId);
      if (!self) return;
      // t-392c: a readable hook event means the agent's bridge works again: drop its degraded badge.
      if (self.degraded && clearsDegraded(e.event)) updateAgent(e.agentId, { degraded: undefined });
      // t-591b: the evidence an automated Enter submitted, and the release of an
      // automation draft that got submitted later (by the user's Enter, say).
      if (e.event === 'UserPromptSubmit') lastPromptSubmitAt.set(e.agentId, Date.now());
      // t-2021: while an Enter-only retry owns this pty, ONLY its own completion may
      // settle the draft — an UNRELATED hook (the agent doing something else entirely) would
      // otherwise settle it here on a false premise (and late-ack a message that may still be
      // sitting unsent). The retry's own `submitted` check reads this same timestamp (just set
      // above) on its own schedule, so nothing is lost by skipping the generic settle here.
      if (e.event && SUBMIT_EVIDENCE_EVENTS.has(e.event) && self.ptyId && !isRetryingUnsubmitted(self.ptyId)) {
        settleAutomationDraft(self.ptyId);
      }
      // Breaker precedence (#5C): a constrained/stopped agent stays 'looping'
      // regardless of in-flight tool/prompt/compact events.
      const blevel = breakerLevel.current[e.agentId];
      const breakerArmed = blevel === 'constrained' || blevel === 'stopped';
      // Hook events are the authoritative status source for real agents (the
      // pty-stream parser only refines the on-floor action/station).
      if (e.event === 'PreCompact') {
        // #5C — agent entered /compact; show it's boxing up context, not frozen.
        if (!breakerArmed) updateAgent(e.agentId, { status: 'compacting', action: 'compacting context', carrying: undefined });
      } else if (e.event === 'PostCompact') {
        if (!breakerArmed) updateAgent(e.agentId, { status: 'working', action: 'resumed', carrying: undefined });
      } else if (e.event === 'PreToolUse' && e.tool) {
        const m = stationForTool(e.tool);
        if (!breakerArmed) updateAgent(e.agentId, { status: 'working', currentStation: m.station, carrying: m.carry, action: `using ${e.tool}` });
        useStore.getState().bumpToolCount(e.agentId); // usage proxy for the command center
      } else if (e.event === 'PostToolUse' || e.event === 'UserPromptSubmit') {
        // A turn is in progress (prompt submitted / tool just finished) — keep
        // it working so it doesn't flicker idle between tool calls.
        if (!breakerArmed) updateAgent(e.agentId, { status: 'working' });
      } else if (e.event === 'PreInvocation') {
        // Antigravity (agy): the model is being called — it's thinking/working.
        if (!breakerArmed) updateAgent(e.agentId, { status: 'working', action: 'thinking' });
      } else if (e.event === 'PostInvocation') {
        // agy's per-turn boundary. Unlike Claude, agy's Stop fires only on process
        // EXIT, so without this an agy worker would never register as idle and the
        // inbox-wake nudge (idle-only) could never reach it — its mail would sit
        // undrained. Treat it as idle; a follow-up tool/turn re-sets working.
        if (!breakerArmed) updateAgent(e.agentId, { status: 'idle', action: 'idle', carrying: undefined });
      } else if (e.event === 'Stop' || e.event === 'SubagentStop') {
        // A blocked Stop means the agent is being re-engaged to process its
        // inbox — it's NOT idle, so keep it working until it genuinely stops.
        if (e.blocked) {
          if (!breakerArmed) updateAgent(e.agentId, { status: 'working', action: 'reading inbox', carrying: undefined });
        } else {
          // A genuine stop clears any breaker override — the run is over.
          breakerLevel.current[e.agentId] = 'healthy';
          updateAgent(e.agentId, { status: 'idle', action: 'idle', carrying: undefined });
        }
      } else if (e.event === 'Notification' && !breakerArmed) {
        // Claude Code fires Notification for two very different situations:
        //   1. it genuinely needs the human (a permission / approval prompt), or
        //   2. the prompt has merely gone idle ("Claude is waiting for your
        //      input") — i.e. the agent answered and has nothing queued.
        // Only (1) is a real "needs you". Treating (2) as blocked made Michael
        // march to the door with a red "!" right after finishing, so detect the
        // idle case and let him linger on the floor instead.
        const msg = (e.message ?? '').toLowerCase();
        const idleWaiting = !msg
          || msg.includes('waiting for your input')
          || msg.includes('is idle')
          || msg.includes('waiting for input');
        const needsHuman = msg.includes('permission')
          || msg.includes('approve')
          || msg.includes('confirm')
          || msg.includes('needs your');
        if (needsHuman && !idleWaiting) {
          // Only the god agent escalates to the human; sub-agents are autonomous
          // and read as "waiting" (parked on god, not on you).
          updateAgent(e.agentId, { status: self.isGod ? 'blocked' : 'waiting' });
        } else {
          // Idle notification — responded, nothing to do. Linger, don't flag.
          updateAgent(e.agentId, { status: 'idle', action: 'idle', carrying: undefined });
        }
      }
    });
  }, []);

  // 2b) Consume circuit-breaker state (#7C.4/#5C). Lane A's breaker policy (#6)
  //     pushes BreakerState on `control:breakerState`; this gives it PRECEDENCE
  //     over hook-derived status: a constrained/stopped agent is pinned to
  //     'looping' (see the breakerArmed guard above) until it genuinely Stops.
  useEffect(() => {
    return window.cth.onBreakerState((s) => {
      breakerLevel.current[s.agentId] = s.level;
      const { updateAgent, agents } = useStore.getState();
      if (!agents.some((a) => a.id === s.agentId)) return;
      if (s.level === 'constrained' || s.level === 'stopped') {
        updateAgent(s.agentId, { status: 'looping', action: s.reason || 'breaker armed', carrying: undefined });
      }
      // 'healthy'/'steering' clear the pin; the next hook event refreshes status.
    });
  }, []);

  // 2c) Context gauge backfill: poll each live agent's current context size
  //     (tokens) from its session transcript — only until the status line
  //     (effect 2d) has delivered exact numbers for that agent.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    const poll = async () => {
      const { agents, updateAgent } = useStore.getState();
      for (const a of agents) {
        if (!a.ptyId) continue;
        // The status line pushes exact numbers after every response (effect
        // 2d) — this transcript poll only backfills agents whose status line
        // hasn't fired yet (e.g. freshly restored, no response so far).
        if (a.contextLimit !== undefined) continue;
        try {
          const ctx = await window.cth.agentContext(a.id);
          if (ctx === null) continue;
          const hinted = /1m/i.test(a.model ?? '') ? 1_000_000 : 200_000;
          const limit = Math.max(hinted, ctx > 200_000 ? 1_000_000 : 0);
          const progress = Math.max(0, Math.min(8, Math.round((ctx / limit) * 8)));
          updateAgent(a.id, { contextTokens: ctx, progress });
        } catch { /* ignore — try again next tick */ }
      }
    };
    const t = setTimeout(poll, 3000); // first fill shortly after boot
    const iv = setInterval(poll, 15000);
    return () => { clearTimeout(t); clearInterval(iv); };
  }, [config?.onboardingComplete]);

  // 2d) Push-based context gauge: the status-line shim forwards the session's
  //     EXACT context accounting (tokens + real window size) after every
  //     response — no probing, no transcript guesswork.
  useEffect(() => {
    return window.cth.onHiveContextUpdate(({ agentId, tokens, limit }) => {
      // Defense-in-depth: the main process already filters limit > 0, but the
      // renderer must not trust IPC blindly — limit 0 would put NaN progress
      // into the store (NaN survives the Math.min/max clamp).
      if (!Number.isFinite(limit) || limit <= 0 || !Number.isFinite(tokens)) return;
      const progress = Math.max(0, Math.min(8, Math.round((tokens / limit) * 8)));
      useStore.getState().updateAgent(agentId, { contextTokens: tokens, contextLimit: limit, progress });
    });
  }, []);

  // t-392c: hive:degraded had no listener, so a degraded agent was invisible with notifications off.
  // Keep the state on the agent (a badge on its floor card) until a readable hook event clears it.
  useEffect(() => {
    return window.cth.onHiveDegraded?.((p) => {
      const d = degradedFromPayload(p);
      if (d) useStore.getState().updateAgent(d.agentId, { degraded: d.degraded });
    });
  }, []);

  // t-392d: those live events only reach a window that was open when they fired. A reloaded renderer (or a
  // second window) asks main for the agents still degraded, so their badges survive the reload.
  useEffect(() => {
    let alive = true;
    void window.cth.hiveDegradedAgents?.().then((list) => {
      if (!alive || !Array.isArray(list)) return;
      for (const p of list) {
        const d = degradedFromPayload(p);
        if (d) useStore.getState().updateAgent(d.agentId, { degraded: d.degraded });
      }
    }).catch(() => { /* a main without the query, or a torn-down window: the live events still work */ });
    return () => { alive = false; };
  }, []);

  // 2e) Non-Claude providers cannot drain hive inbox. Direct hive mail to them
  //     arrives here as a terminal work order and is queued through the same
  //     idle-only PTY drain as human-composed messages.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    return window.cth.onHiveTerminalHandoff((msg) => {
      if (seenTerminalHandoffs.current.has(msg.id)) return;
      const { agents, enqueueMessage, messageQueues } = useStore.getState();
      const target = agents.find((a) => a.id === msg.to);
      if (target?.ptyId) {
        const marker = `Message: ${msg.id}`;
        if ((messageQueues[target.id] ?? []).some((queued) => queued.text.includes(marker))) return;
        seenTerminalHandoffs.current.add(msg.id);
        enqueueMessage(target.id, terminalWorkOrderPrompt(msg));
        return;
      }
      seenTerminalHandoffs.current.add(msg.id);
      enqueueMessage(
        GOD_ID,
        [
          `Terminal handoff failed for ${msg.to}: ${msg.subject}`,
          '',
          `Message ${msg.id} from ${msg.from} could not be queued because ${msg.to} has no live PTY. Route it manually or respawn the agent.`
        ].join('\n')
      );
    });
  }, [config?.onboardingComplete]);

  // 2e) PROVIDER-AGNOSTIC PTY-QUIESCENCE IDLE FALLBACK (the linchpin that makes
  //     canReceiveInbox:true safe for the live-unverified OpenCode/Crush/pi bridges).
  //     Hook events are the authoritative status source, but a bridge whose turn-end
  //     signal (Stop/session.idle/agent_end) doesn't fire leaves the agent pinned
  //     'working' — and BOTH delivery paths (#3 nudge, #4 queue-drain) are idle-gated,
  //     so the agent silently stops draining mail. usePtyParser has a 4s idle drift,
  //     but it's Claude-TUI-tuned AND only runs for the mounted terminal — a
  //     backgrounded god gets none. This is the floor-wide, provider-agnostic backstop:
  //     it reads each live PTY's lastOutputAt (already tracked in the main process) and
  //     flips any 'working' agent quiet for QUIESCE_IDLE_MS to idle so the nudge can
  //     drain it. Safe because a genuinely-working agent (incl. a long streaming tool)
  //     keeps emitting bytes; a false idle self-corrects on the next hook event.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    const iv = setInterval(async () => {
      const ptys = await window.cth.listPtys().catch(() => []);
      const lastOut: Record<string, number> = {};
      for (const p of ptys) lastOut[p.id] = p.lastOutputAt;
      // Publish BEFORE the early return and before the 'working' filter below,
      // so the drain (#4) also gets a reading for breaker-pinned agents — and so
      // a vanished PTY clears its entry instead of leaving a stale one.
      ptyLastOutput.current = lastOut;
      if (!ptys.length) return;
      const now = Date.now();
      const { agents, updateAgent } = useStore.getState();
      for (const a of agents) {
        if (!a.ptyId || a.status !== 'working') continue;
        // Never fight the breaker pin (a constrained/stopped agent stays 'looping')
        // or a still-booting agent (its boot sequence is mid-type).
        const bl = breakerLevel.current[a.id];
        if (bl === 'constrained' || bl === 'stopped') continue;
        if ((bootGraceUntil.current[a.id] ?? 0) > now) continue;
        const last = lastOut[a.ptyId];
        if (typeof last === 'number' && last > 0 && now - last > QUIESCE_IDLE_MS) {
          updateAgent(a.id, { status: 'idle', action: 'idle', carrying: undefined });
        }
      }
    }, QUIESCE_POLL_MS);
    return () => clearInterval(iv);
  }, [config?.onboardingComplete]);

  // 2f) t-2113: BACKGROUND 'waiting'/'blocked' re-check, mount-independent.
  //
  //     usePtyParser only classifies a screen into 'waiting'/'blocked' from bytes that
  //     stream through a MOUNTED PtyTerminalView — PtyTerminalView.tsx wires
  //     `entry.onData` on attach and clears it to `undefined` on detach. The pty keeps
  //     running and its xterm buffer keeps filling while backgrounded (terminalPool.ts's
  //     onPtyData subscription is taken once, for the pty's whole lifetime), but nothing
  //     re-reads that buffer for status while no view is mounted for it. The QUIESCE
  //     effect just above patches the 'working' -> 'idle' half of that gap from pty
  //     SILENCE alone; it does nothing for 'waiting'/'blocked', which need POSITIVE
  //     evidence from the screen.
  //
  //     Left alone, a backgrounded agent's status can be wrong in EITHER direction:
  //     a stale 'waiting'/'blocked' whose real prompt is long gone wedges
  //     canDeliverToAgent shut forever (looks exactly like "stopped typing, inbox
  //     backlog climbing" — the owner's report); a MISSED 'waiting'/'blocked' (a real
  //     approval prompt appears while backgrounded) lets canDeliverToAgent wave the
  //     drain through, typing the next queued message's Enter into that prompt instead
  //     of submitting it — no UserPromptSubmit hook fires, so the outcome is
  //     'unverified' and the unsubmitted-retry backoff (t-2021) resends a bare Enter
  //     into the same prompt every 10s/30s/60s/120s, forever, exactly the repeating
  //     nudge -> deliver-unsubmitted(unverified) -> deliver(unverified,
  //     draftConsumed:false, holdResolution:'released') shape measured in log.jsonl
  //     (research/munder-difflin/t-2113-delivery-lag-kevin.md).
  //
  //     Re-runs the SAME classification usePtyParser uses (classifyPtyScreen,
  //     ptyScreenStatus.ts) against a plain buffer-tail read (peekTerminalTail — not
  //     gated on mount, see terminalPool.ts) on every agent with a live pty, on a
  //     timer, so neither direction depends on the user happening to revisit the tab.
  //     resyncBlockStatus only ever moves status into or out of 'waiting'/'blocked' —
  //     it never touches 'working'/'idle' (the QUIESCE effect owns that) and never
  //     fires while the screen reads 'working' (a turn in progress is not evidence an
  //     earlier prompt was answered).
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    const iv = setInterval(() => {
      const { agents, updateAgent } = useStore.getState();
      // t-2113 (Kelly's review, KB5): the agent-selection loop is `tick()` (ptyScreenStatus.ts)
      // now, not inlined here — pulled out pure so a mutant on WHICH agents get re-checked
      // each pass (not just resyncBlockStatus's own math) is directly testable.
      for (const { id, decision } of tick(agents, (ptyId) => peekTerminalTail(ptyId, 40).join('\n'))) {
        if (decision.status === 'blocked') {
          updateAgent(id, {
            status: 'blocked',
            action: 'waiting on you',
            currentStation: 'mailbox',
            blockReason: {
              summary: tRef.current('blockedBanner.waitingSummary'),
              detail: tRef.current('blockedBanner.waitingDetail'),
              actions: [
                { label: tRef.current('blockedBanner.approve'), kind: 'approve', send: 'y\r' },
                { label: tRef.current('blockedBanner.deny'), kind: 'deny', send: 'n\r' }
              ]
            }
          });
        } else if (decision.status === 'waiting') {
          updateAgent(id, { status: 'waiting', action: 'waiting on god', currentStation: 'desk', blockReason: undefined });
        } else {
          // decision.status === 'idle' only ever arrives with clearBlockReason: true
          // (resyncBlockStatus never returns 'idle' otherwise) — lift the banner along
          // with status, same as usePtyParser's own scheduleIdle transition.
          updateAgent(id, { status: 'idle', action: 'idle', carrying: undefined, blockReason: undefined });
        }
      }
    }, QUIESCE_POLL_MS);
    return () => clearInterval(iv);
  }, [config?.onboardingComplete]);

  // 3) Wake agents holding unread inbox messages. The assistant is send-only
  //    (it never receives inbox mail), so it's excluded.
  //
  //    QUEUES the nudge rather than typing it. This loop used to write straight
  //    into the terminal, which made it the one automatic writer that could land
  //    on top of whatever the user was typing — its text fused onto the user's
  //    half-written line and the pair got submitted as one garbled prompt. Going
  //    through the queue means effect #4 owns every decision about when a
  //    terminal may be typed into: idle, off cooldown, past boot grace, delivery
  //    not paused, and no user draft in the way. One gate, one place, and this
  //    loop stops needing prompt logic of its own. /compact (effect #6) has
  //    always worked this way.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    const iv = setInterval(async () => {
      const agents = useStore.getState().agents.filter((a) => a.ptyId);
      for (const a of agents) {
        try {
          const inbox = await window.cth.hiveInbox(a.id);
          // Nudge on any id we have not nudged for yet (#130's per-id Set).
          // Draining shrinks the set and introduces nothing new, so this POLL
          // stays quiet; a genuinely new message fires regardless of how its id
          // happens to sort.
          //
          // That reasoning covers the poll only — it does NOT survive the gap
          // between enqueue and delivery, which is why the nudge carries an
          // 'inbox-nonempty' precondition that the drain re-checks before typing.
          // Without it: mail lands and queues a nudge, the already-awake agent
          // drains the whole inbox in that same turn, and the nudge is typed into
          // an empty inbox afterwards — a wasted turn, and the most expensive one
          // on the floor when the agent is god.
          const seen = nudged.current[a.id] ?? (nudged.current[a.id] = new Set());
          const fresh = inbox.filter((m) => m.id && !seen.has(m.id));
          if (fresh.length) {
            // Name the ids: the nudge is queued now and typed whenever the agent
            // next goes idle, so it can arrive long after the agent drained and
            // filed this very mail. Carrying the ids is what lets it tell
            // "already handled" from "woken for nothing". The queue keeps only
            // one nudge pending per agent (see enqueueMessage), so a suppressed
            // copy's ids stay unnamed — hence the text points at the pending
            // inbox as the authority rather than at the list.
            useStore.getState().enqueueMessage(
              a.id,
              inboxNudgeText(fresh.map((m) => m.id)),
              { precondition: 'inbox-nonempty' }
            );
            for (const m of fresh) seen.add(m.id);
          }
        } catch { /* ignore */ }
      }
    }, 4000);
    return () => clearInterval(iv);
  }, [config?.onboardingComplete]);

  // 3b) Seed a fresh "type-into-tui" worker (Crush) with the hive protocol. Its
  //     bare TUI rejects a positional seed (Cobra reads it as a subcommand →
  //     `Unknown command`), so the main process spawns it bare and hands the
  //     protocol back as `seedPrompt`; we TYPE it as the worker's first turn after a
  //     boot-grace (TUI finished painting), ONCE per agent. Routed through the SAME
  //     per-pty submit chain + boot-grace as the inbox-wake nudge so the seed and a
  //     nudge can never jam onto one line. (god-as-Crush is seeded in its own boot
  //     sequence above; this covers workers.) (ondev-b)
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    const iv = setInterval(() => {
      const { agents, updateAgent } = useStore.getState();
      for (const a of agents) {
        if (!a.ptyId || a.isGod || !a.seedPrompt || seeded.current.has(a.id)) continue;
        seeded.current.add(a.id);
        const ptyId = a.ptyId;
        const seed = a.seedPrompt;
        // Hold the nudge/quiesce typers off this agent until the seed lands + settles.
        bootGraceUntil.current[a.id] = Date.now() + BOOT_GRACE_MS;
        // Clear the record now so it isn't re-seen (the ref also guards) or persisted.
        updateAgent(a.id, { seedPrompt: undefined });
        setTimeout(() => {
          // Permission-prompt safety (#5): if the worker surfaced an approval /
          // needs-human prompt while its TUI booted ('waiting'/'blocked'), the
          // seed's trailing Enter would confirm it. Put the seed back and let a
          // later tick retry once the prompt clears; if the agent vanished
          // (killed mid-boot), don't type into its orphaned pty at all.
          const live = useStore.getState().agents.find((x) => x.id === a.id);
          if (!live) return;
          if (live.status === 'waiting' || live.status === 'blocked') {
            seeded.current.delete(a.id);
            useStore.getState().updateAgent(a.id, { seedPrompt: seed });
            return;
          }
          submitToPty(
            ptyId,
            withStandingGoal(live, seed),
            inferAgentProvider(live.command, live.provider)
          )
            .catch(() => { /* pty may have died */ });
        }, SEED_BOOT_MS);
      }
    }, 1500);
    return () => clearInterval(iv);
  }, [config?.onboardingComplete]);

  // 4) Drain each agent's queued messages to its terminal, one at a time, the
  //    moment the agent goes idle. This is what lets the user keep sending
  //    messages while the agent's "cloud terminal" is mid-run: the messages
  //    park in the store and get typed in (and submitted) as soon as it's free.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    const FLUSH_COOLDOWN_MS = 4500;
    // A message that fails this many PTY writes (dead/crashed pty that the store
    // still thinks is idle) is dropped WITH a console.warn — bounded so the drain
    // never spins forever on a corpse, loud so the loss is diagnosable. (#113)
    const MAX_SEND_ATTEMPTS = 3;
    const inFlight = new Set<string>();
    // t-591b: the last 'blocked' reason logged per agent, so a dialog that stays up
    // across flushes is logged once, not every cooldown.
    const lastBlocked: Record<string, string> = {};


    // Send the front of `srcId`'s queue into `target`'s pty (verbatim or wrapped),
    // gated on the target being idle, free of interactive menus, and off
    // cooldown. The queue item is acknowledged only after BOTH PTY writes
    // succeed; failures stay visible and retry automatically (bounded by
    // MAX_SEND_ATTEMPTS so the drain never spins forever on a corpse).
    const dispatch = async (
      srcId: string,
      target: Agent | undefined,
      wrap?: (m: QueuedMessage) => string
    ): Promise<{ sent: boolean; message?: QueuedMessage; submitted?: boolean }> => {
      const { messageQueues, removeQueuedMessage } = useStore.getState();
      const next = messageQueues[srcId]?.[0];
      if (!next || !target?.ptyId) return { sent: false };
      const now = Date.now();
      // Idle, or breaker-pinned with a terminal that has genuinely gone quiet.
      // This gate is a don't-type-mid-stream safety check, so `manual` does NOT
      // bypass it — "send now" releases the auto-delivery PAUSE below, not this.
      if (!canDeliverToAgent(target.status, ptyQuietMs(target.ptyId, now), QUIESCE_IDLE_MS)) {
        return { sent: false };
      }
      const control = await window.cth.controlSnapshot(target.id);
      // The pause gate holds everything EXCEPT messages the user explicitly
      // released with "send now" (m.manual) — otherwise a paused floor leaves
      // the queue with no escape hatch at all. Idle/draft/picker safety below
      // still applies to manual messages; only the pause is bypassed.
      if (control?.autoDeliveryPaused && !next.manual) return { sent: false };
      // Hold queued messages until the target finishes its boot sequence.
      if ((bootGraceUntil.current[target.id] ?? 0) >= now) return { sent: false };
      // The user owns the prompt: a draft they are writing, or a menu they
      // opened, holds delivery. Both blocks expire after half an hour, and when
      // one does we simply type after whatever is there — automation never
      // erases the user's text and never closes the user's menu.
      if (!isTerminalAutomationSafe(target.ptyId, now)) return { sent: false };
      if (now - (lastFlush.current[target.id] ?? 0) < FLUSH_COOLDOWN_MS) return { sent: false };
      // Last gate before we type: re-check the message's delivery-time
      // precondition. A queue item is decided at enqueue time and delivered an
      // arbitrary interval later, and the inbox nudge is only worth sending if
      // there is still something in the inbox — the agent routinely drains it in
      // the very turn the nudge was queued from. Stale ones are DROPPED, not
      // deferred, so they cannot park at the queue head and starve the rest.
      if (await checkPrecondition(next, () => window.cth.hiveInbox(srcId)) === 'drop') {
        removeQueuedMessage(srcId, next.id);
        return { sent: false };
      }
      const flightKey = `${srcId}:${next.id}`;
      if (inFlight.has(flightKey)) return { sent: false };
      // t-653: its last attempts were refused by the screen — wait out the back-off instead of
      // re-typing it on every flush, and once given up leave it alone entirely. The key carries the
      // TARGET so a respawn of that agent can drop all of its keys at once (angela R1).
      const blockedKey = `${target.id}|${flightKey}`;
      if (!blockedBackoff.current.ready(blockedKey, now)) return { sent: false };
      inFlight.add(flightKey);
      lastFlush.current[target.id] = now;
      try {
        // t-591b: this item's text was left on the prompt unsubmitted and the agent
        // took it in later (a submit hook settled the automation draft): it IS
        // delivered. Acknowledge it; typing it again would duplicate it.
        // t-951: the provenance rides the log line — main counts only a HOOK-settled late item as a
        // confirmed delivery (a screen check or a released t-896 hold proves only that the box changed).
        const lateVia = lateSubmittedVia(target.ptyId);
        if (isLateSubmitted(takeLateSubmitted(target.ptyId), next.id)) {
          removeQueuedMessage(srcId, next.id);
          logDelivery({ kind: 'deliver', agentId: target.id, messageId: next.id, nudge: isInboxNudge(next.text), late: true, ...(lateVia ? { lateVia } : {}) });
          // A submit hook settled this text: it genuinely went in, so it may latch (t-851 C2).
          return { sent: true, message: next, submitted: true };
        }
        // `instruction` (when present) is the authoritative text to type into
        // the PTY; UI/card surfaces continue to show the readable `text`.
        const typed = withStandingGoal(target, wrap ? wrap(next) : (next.instruction ?? next.text));
        const nudge = isInboxNudge(next.text);
        if (nudge) logDelivery({ kind: 'nudge', agentId: target.id, messageId: next.id, nudge, chars: typed.length });
        let result: SubmitResult | undefined;
        const verdict = await deliverVerified(
          async () => (result = await submitToPty(
            target.ptyId!,
            typed,
            inferAgentProvider(target.command, target.provider),
            undefined,
            target.id
          )),
          () => {
            removeQueuedMessage(srcId, next.id);
            // Zero the gauge on a DELIVERED /clear — the new session's context
            // isn't known until statusLine fires after the first post-clear
            // response, so leaving it at the old value shows a stale-full bar.
            if (next.text.trim().toLowerCase() === '/clear') {
              useStore.getState().updateAgent(target.id, {
                contextTokens: 0,
                contextLimit: undefined,
                progress: 0
              });
            }
          }
        );
        // t-2078 (Jim's re-check): a write genuinely happened this round -- `typed` is
        // omitted on the 'blocked' outcomes that never wrote anything at all
        // (SLASH_ON_PROMPT_REASON, a dialog) but set true on one that typed before a LATER
        // blocker intervened (t-851's post-type menu check). Record it unconditionally on
        // any real write, overwritten by the next one, so a later refusal for a DIFFERENT
        // (now-current) queue head can still recognize an EARLIER write's leftover sitting
        // in the box, not just this round's own text.
        if (target.ptyId && result && result.typed !== false) recordAutomationTyped(target.ptyId, typed);
        if (verdict === 'delivered') {
          delete lastBlocked[target.id];
          // Its screen just took input, so nothing queued for it is still refused: clear the whole
          // agent, not only this message (angela R1: a given-up head can never clear itself).
          blockedBackoff.current.clearPrefix(`${target.id}|`);
          logDelivery({
            kind: 'deliver', agentId: target.id, messageId: next.id, nudge,
            outcome: result?.outcome, enters: result?.enters, chars: typed.length,
            // t-858: only when the echo wait actually ran. Absent means it did not (no prompt block,
            // or not the slash path), which is itself the distinction the measurement needs.
            ...echoLogFields(result)
          });
          // t-851 C2 (Jim + Angela, same finding from two sides): 'delivered' is not 'submitted'.
          // `unverified` lands here too — after the C1 fix that is an UNREADABLE box or SOMEONE
          // ELSE's text — and a person who replaced our /compact inside the verify window would
          // otherwise latch a compaction that never ran, which is E5's cascade reached by a second
          // road. Acknowledging stays (the providers we never verify depend on it); the LATCH now
          // needs the submit itself.
          return { sent: true, message: next, submitted: result?.outcome === 'submitted' };
        }
        if (verdict === 'unsubmitted') {
          // The text is on the prompt, unsent (its Enter was absorbed, and typeAndSubmit's own
          // FAST Enter-only retries did not submit it either). Not acknowledged, so it stays
          // queued; not a write failure, so it is neither dropped nor typed again. The prompt is
          // marked automation-owned so nothing is typed on top of it; a submit hook settles it
          // and the item is acknowledged above.
          markAutomationDraft(target.ptyId, next.id);
          // t-2021 (the human's own call, overriding an earlier bounded-then-alert design): the
          // OLD behaviour stopped right here, held forever by nothing but a hook — if the CLI
          // that absorbed our Enter never fires one again, this is the Oscar/Stanley/Jim
          // incident (stuck ~19h). No stuck-agent card, no human intervention: keep pressing
          // ONLY the Enter, unbounded backoff, forever, until a submit or an empty prompt.
          // markRetryingUnsubmitted closes the race a bare hook-triggered settleAutomationDraft
          // would reopen — an UNRELATED hook firing mid-retry must not let a second, different
          // message get typed onto text that never actually left the prompt.
          const retryGeneration = markRetryingUnsubmitted(target.ptyId);
          logDelivery({
            kind: 'deliver-unsubmitted', agentId: target.id, messageId: next.id, nudge,
            outcome: 'unsubmitted', enters: result?.enters, chars: typed.length
          });
          console.warn(`[queue-drain] ${target.id}: Enter did not submit after ${result?.enters} tries; retrying forever`);
          const ptyId = target.ptyId!;
          const since = Date.now();
          void retryUnsubmittedEnter({
            write: (data) => window.cth.writePty(ptyId, data),
            sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
            screen: () => peekTerminalTail(ptyId, 40).join('\n'),
            // t-2081: the renderer CAN read the input box (typeAndSubmit already does, above),
            // so the retry stops guessing from a 40-line tail that cannot tell our live draft
            // from the echo of an earlier nudge that already submitted.
            promptBlock: () => terminalPromptBlock(ptyId),
            submitted: () => (lastPromptSubmitAt.get(target.id) ?? 0) >= since,
            onRound: (info) => logDelivery({
              kind: 'deliver-enter-retry', agentId: target.id, messageId: next.id, nudge,
              outcome: 'unsubmitted', enters: info.enters, ...(info.skippedReason ? { reason: info.skippedReason } : {}),
              ...(info.box !== undefined ? { box: info.box, boxEmpty: info.boxEmpty } : {})
            })
          }, typed, { marker: nudgeMarker(typed) }).then((rr) => {
            // angela N1: only lift THIS retry's own hold — a respawn may already have started a
            // NEWER one for the same pty, and a stale completion must never clobber it.
            clearRetryingUnsubmitted(ptyId, retryGeneration);
            // angela R1: must() rejects on a dead pty — caught INSIDE retryUnsubmittedEnter now,
            // never reaching here as a rejection, but still never a confirmed delivery.
            if (rr.outcome === 'write-failed') {
              logDelivery({
                kind: 'deliver-failed', agentId: target.id, messageId: next.id, nudge,
                attempts: rr.attempts, reason: rr.error
              });
              return;
            }
            // 'submitted' (the hook fired) is a confirmed delivery; 'empty' (the text left the
            // screen with no hook) is t-896's own floor evidence, not confirmation.
            settleAutomationDraft(ptyId, rr.outcome === 'submitted' ? 'hook' : 'consumed');
            logDelivery({
              kind: 'deliver', agentId: target.id, messageId: next.id, nudge,
              outcome: 'unsubmitted', holdResolution: 'consumed', enters: rr.attempts
            });
          });
          return { sent: false };
        }
        if (verdict === 'unverified') {
          // t-896: no verification exists at all for this provider/text (Codex, Kimi, or a
          // Claude slash outside its own echo path) — before this card an 'unverified' outcome
          // fell straight through to 'delivered' above and was acknowledged immediately, which
          // is the accumulation bug: if the Enter was actually absorbed, the next queued message
          // got typed on top of the stuck one, forever. Hold it exactly like 'unsubmitted' —
          // not acknowledged, not retyped — and poll for the generic "draft consumed" evidence
          // (submitVerify's floor for a provider with no hook) up to a bounded timeout.
          markAutomationDraft(target.ptyId, next.id);
          logDelivery({
            kind: 'deliver-unsubmitted', agentId: target.id, messageId: next.id, nudge,
            outcome: 'unverified', enters: result?.enters, chars: typed.length
          });
          console.warn(`[queue-drain] ${target.id}: unverified, holding for confirmation`);
          const ptyId = target.ptyId!;
          // t-2138 (Jim's F2): match this nudge's id marker, not the 16-char tail every nudge
          // shares. Non-Claude only: Claude's path through here (a slash command) is unchanged.
          const draftMarker = inferAgentProvider(target.command, target.provider) !== 'claude' ? nudgeMarker(typed) : undefined;
          void awaitDraftConsumed(() => peekTerminalTail(ptyId, 40).join('\n'), typed, {
            sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
            ...(draftMarker ? { marker: draftMarker } : {})
          }).then(({ consumed, ms }) => {
            // Either way the local hold lifts: settleAutomationDraft arms lateSubmittedId (it was
            // set by markAutomationDraft above), so the NEXT drain pass's isLateSubmitted check
            // acknowledges THIS item exactly once, never retyping it — the same existing late-ack
            // path 'unsubmitted' already relies on, reused rather than duplicated.
            settleAutomationDraft(ptyId, consumed ? 'consumed' : 'released');
            // t-896: RELEASE (timeout, no evidence) still acknowledges — an unconditional hold
            // would make a no-verification provider's delivery never complete, worse than the bug
            // this fixes — but holdResolution:'released' keeps it honest: never confused with a
            // real confirmed submit, which is exactly what phase A2's telemetry needs.
            logDelivery({
              kind: 'deliver', agentId: target.id, messageId: next.id, nudge,
              outcome: 'unverified', draftConsumed: consumed, draftConsumedMs: ms,
              holdResolution: consumed ? 'consumed' : 'released'
            });
          });
          return { sent: false };
        }
        if (verdict === 'blocked') {
          // t-2078: the "a slash command is already on the prompt" refusal (t-851) does
          // not distinguish WHOSE command it is. When it is a human's or another tool's,
          // that is exactly right — we must stay hands-off (t-851). But a box that still
          // holds exactly the LAST text automation genuinely wrote to this pty is
          // unambiguously our own leftover from an earlier attempt, not a stranger's
          // command — giving up behind it (BLOCKED_GIVE_UP_AFTER, below) opened a
          // permanent ASK ME card for a standup /compact the app itself typed.
          //
          // Jim's review (first cut, P1): checking terminalPool's `automationDraft` flag
          // here cannot work, by construction — the outer gate at the top of this drain
          // function (`!isTerminalAutomationSafe`, which reads that SAME flag with no
          // staleness expiry by design) already returns before this line whenever that
          // flag is true, so by the time this branch runs it is always false.
          //
          // Jim's re-check: comparing against THIS attempt's own `typed` is also wrong --
          // a stuck delivery does NOT normally retry the same queue head verbatim (a
          // typed-but-unsubmitted item gets marked a draft and held, or a confirmed one
          // gets acknowledged and removed), so by the time the refusal fires again the
          // CURRENT head is usually a DIFFERENT message than whatever is actually stuck in
          // the box. Compare against `lastAutomationTyped` instead (terminalPool.ts): the
          // last text automation genuinely wrote to THIS pty, tracked independently of
          // which queue item is at the head right now, read fresh and compared via the same
          // isOwnLeftoverOnPrompt (submitVerify.ts) -- not a renderer-tracked flag that can
          // desync from the real screen (t-2021's own hypothesis (ii) for a related desync).
          const box = target.ptyId ? terminalPromptBlock(target.ptyId) : null;
          const ownLeftover = result?.reason === SLASH_ON_PROMPT_REASON && target.ptyId
            && isOwnLeftoverOnPrompt(box, lastAutomationTyped(target.ptyId) ?? '');
          if (ownLeftover) {
            const discarded = clearTerminalDraft(target.ptyId!);
            logDelivery({
              kind: 'deliver-blocked', agentId: target.id, messageId: next.id, nudge,
              outcome: 'blocked', enters: result?.enters, chars: typed.length,
              reason: 'a slash command is already on the prompt — it was OUR OWN stale draft, cleared',
              ...(discarded ? { verb: slashVerb(discarded) } : {})
            });
            return { sent: false };
          }
          // The screen is not an input prompt (a SUBMIT_BLOCKERS match, e.g. a
          // dialog): no Enter was sent, so nothing was answered. Not acknowledged and
          // not a write failure; the item waits for a later flush. If its text had
          // already gone in, that prompt is automation-owned from now on (no stacking).
          if (result?.typed) markAutomationDraft(target.ptyId, next.id);
          // t-653: count the refusal, so the next attempt waits and the run eventually stops.
          const st = blockedBackoff.current.blocked(blockedKey, now);
          const key = `${result?.reason}|${result?.typed}`;
          if (lastBlocked[target.id] !== key || st.gaveUp) {
            lastBlocked[target.id] = key;
            logDelivery({
              kind: 'deliver-blocked', agentId: target.id, messageId: next.id, nudge,
              outcome: 'blocked', enters: result?.enters, chars: typed.length,
              reason: st.gaveUp ? `${result?.reason} — given up after ${st.attempts} blocked attempts` : result?.reason,
              // t-851: WHICH slash command is in the way. Measured on 0.4.656: 19+ episodes of a
              // refused delivery whose reason named no command, so none of them could be
              // attributed to the compaction or to god's boot /remote-control.
              ...(result?.boxVerb ? { verb: result.boxVerb } : {}),
              // t-853: and WHICH menu, plus whether an input box followed its footer. On this
              // path the screen is a rendered grid, where a footer only exists while its menu is
              // open; on the watchdog's append-only tail it can outlive the menu. Logging both
              // facts is what lets the two paths be compared at all.
              ...(result?.menuFooter ? { menuFooter: result.menuFooter, inputBoxAfter: result.inputBoxAfter } : {})
            });
          }
          // t-851: the give-up gets its OWN kind. It used to be a SUFFIX inside another event's
          // reason string, and `deliver-blocked` is written only when the reason CHANGES — so a
          // run that gave up with the same reason as the previous one left no findable record at
          // all (two of the five ask-terminal-wedge cards have no matching log event). This event
          // is never deduped: giving up is the end of a run, and there is exactly one per run.
          if (st.gaveUp) {
            logDelivery({
              kind: 'delivery-gave-up', agentId: target.id, messageId: next.id, nudge,
              outcome: 'blocked', chars: typed.length, attempts: st.attempts,
              reason: result?.reason, ...(result?.boxVerb ? { verb: result.boxVerb } : {})
            });
          }
          return { sent: false };
        }
        // Failed write (dead/crashed pty the store still thinks is idle): retry
        // on the next cooldown-spaced flush, but only MAX_SEND_ATTEMPTS times —
        // then drop LOUDLY so the loss is diagnosable. (#113/#36)
        // t-751: the count lives ON the queued message (persisted), not in this session's memory: a
        // write that kills its agent restarts the app's count no more, so the same message stops
        // coming back to kill it on every launch (t-749 §3).
        const { attempts, dropped } = useStore.getState().recordQueuedWriteFailure(srcId, next.id, MAX_SEND_ATTEMPTS);
        logDelivery({ kind: 'deliver-failed', agentId: target.id, messageId: next.id, nudge, attempts, dropped, chars: typed.length });
        if (dropped) {
          console.warn(
            `[queue-drain] dropping message ${next.id} for ${target.id} after ${attempts} failed pty writes ` +
            `("${next.text.slice(0, 80)}${next.text.length > 80 ? '…' : ''}")`
          );
        }
        return { sent: false };
      } finally {
        inFlight.delete(flightKey);
      }
    };

    // Promote a genuine Slack-origin work item to a stamped kanban card the first
    // time it's dispatched to the office. The card carries slack:{channel,thread_ts}
    // (origin thread) so the main-process done-observer can post its one summary
    // reply in-thread once the card later reaches 'done'. ADDITIVE + idempotent +
    // best-effort: a failure here never affects the dispatch that already happened,
    // and only dispatched work items land here (slash commands/acks never do).
    type SlackTaskCard = Parameters<typeof window.cth.hiveAddTask>[0];
    const ensureSlackCard = async (m: QueuedMessage): Promise<void> => {
      const slack = m.slack;
      if (!slack) return;
      try {
        const raw = await window.cth.hiveTasks();
        const existing: SlackTaskCard[] =
          raw && typeof raw === 'object' && Array.isArray((raw as { tasks?: unknown }).tasks)
            ? (raw as { tasks: SlackTaskCard[] }).tasks
            : [];
        const id = `slack-${slack.thread_ts}-${m.id}`;
        if (existing.some((t) => t.id === id)) return; // already promoted — no dup
        const title = m.text.length > 80 ? `${m.text.slice(0, 79)}…` : m.text;
        const card: SlackTaskCard = {
          id,
          title,
          description: m.text,
          status: 'todo',
          dependsOn: [],
          priority: 1,
          createdAt: new Date().toISOString(),
          slack
        };
        await window.cth.hiveAddTask(card);
      } catch { /* best-effort: card promotion must never sink dispatch */ }
    };

    const flush = () => {
      const { agents, messageQueues } = useStore.getState();
      const byId = (id: string) => agents.find((a) => a.id === id);
      const now = Date.now();

      for (const a of agents) {
        // Same gate as dispatch() — this pre-filter runs first, so relaxing only
        // the one inside dispatch would have changed nothing.
        if (!a.ptyId || !canDeliverToAgent(a.status, ptyQuietMs(a.ptyId, now), QUIESCE_IDLE_MS)) continue;
        if (!messageQueues[a.id]?.length) continue;
                void dispatch(a.id, a).then(({ sent, message, submitted }) => {
          if (sent && message?.slack) void ensureSlackCard(message);
          // Write the compact latch only once the compaction was SUBMITTED — see the comment in
          // fire() above, and t-851 C2. It used to be enough that delivery "happened", but a
          // /compact that was typed and not submitted freezes the very token count this latch
          // compares against, so latching it out is permanent.
          if (submitted && message?.compactUsed !== undefined) {
            lastCompactUsed.current[a.id] = message.compactUsed;
          }
        });
      }
    };

    // Run on every store change (status flips, new queue items) — debounced so a
    // burst of pty-stream updates coalesces — plus a periodic backstop.
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (debounce) return;
      debounce = setTimeout(() => { debounce = null; flush(); }, 200);
    };
    const unsub = useStore.subscribe(schedule);
    const iv = setInterval(flush, 3000);
    schedule();
    return () => { unsub(); if (debounce) clearTimeout(debounce); clearInterval(iv); };
  }, [config?.onboardingComplete]);

  // 5) Pipe inbound Slack messages into Michael's queue. The main-process Slack
  //    webhook server pushes each verified message here via IPC; enqueueing to
  //    GOD_ID lands it in Michael's queue exactly as if the user had typed it
  //    into the composer — effect #4 above then drains it to his PTY.
  //    We immediately ack in the triggering thread and stash the thread coords
  //    so the office can post its summary back later.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    return window.cth.onSlackMessage((msg) => {
      const hasFiles = Array.isArray(msg.files) && msg.files.length > 0;
      if (!msg?.text?.trim() && !hasFiles) return;
      let text = msg.text.trim();
      // Append local file paths so the agent (Claude Code) can Read them directly.
      if (hasFiles) {
        const fileLines = msg.files!.map((f) => `- ${f.path} (${f.name})`).join('\n');
        text = text ? `${text}\n\nAttached files:\n${fileLines}` : `Attached files:\n${fileLines}`;
      }
      const slack = { channel: msg.channel, thread_ts: msg.thread_ts };
      // `text` (raw user request + any attachment lines) drives the human-facing
      // kanban card title/description. The autonomy preamble — supplied verbatim
      // by main, the authoritative source — is prepended ONLY to god's working
      // instruction (what gets typed into his PTY), so the board stays readable
      // while every Slack-origin god-session runs under the autonomy policy. When
      // main sends no preamble (older build), god just gets the raw text.
      const instruction = msg.autonomyPreamble ? `${msg.autonomyPreamble}${text}` : undefined;
      useStore.getState().enqueueMessage(GOD_ID, text, { slack, instruction });
      // Immediate "queued" acknowledgement in the originating Slack thread.
      void window.cth.slackReply({
        channel: msg.channel,
        thread_ts: msg.thread_ts,
        text: ':hourglass_flowing_sand: *Received.* Your request has been queued — the team is on it and will reply here when done.'
      });
    });
  }, [config?.onboardingComplete]);

  // 5b) A RECEIVER WITH NO SENDER. This enqueues hive task text into an agent's
  //     terminal queue when main emits 'hive:enqueueToAgent' — and NOTHING emits
  //     that channel. Counted with comments stripped: three mentions in the whole
  //     tree, this one, plus the `on`/`removeListener` pair in preload. No
  //     `send('hive:enqueueToAgent')` anywhere, in any build since v0.4.6.
  //
  //     The live path is `hive:terminalHandoff`, emitted by
  //     `emitTerminalHandoff` (main/hive.ts) and listened for by
  //     `onHiveTerminalHandoff` (preload). Upstream replaced the sender and left
  //     the receiver; the comment that used to sit here described the sender as
  //     if it were still there, which is how t-404 lost an afternoon chasing a
  //     channel that is never emitted.
  //
  //     KEPT ON PURPOSE, not overlooked: the dead pair is inherited surface that
  //     upstream still carries and it costs nothing to hold (t-395). What is
  //     fixed here is the comment, which claimed the opposite.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    return window.cth.onHiveEnqueue?.((msg) => {
      if (!msg?.targetId || !msg?.text?.trim()) return;
      useStore.getState().enqueueMessage(msg.targetId, msg.text.trim());
    });
  }, [config?.onboardingComplete]);

  // 5b) MAIN-initiated roster changes (rt-5 voice spawn/kill). The renderer store is
  //     only mutated by renderer-initiated hires (AddAgentModal); a voice hire/kill
  //     runs in MAIN (spawnAgentCore / teardownPty, owner=null) and would otherwise
  //     be invisible on the floor. Main broadcasts; we build/archive the card here.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    const offSpawn = window.cth.onHiveAgentSpawned?.((rec) => {
      if (!rec?.id) return;
      // addAgent is idempotent, but bail early if the renderer already carded it.
      if (useStore.getState().agents.some((a) => a.id === rec.id)) return;
      // An explicit character wins; otherwise infer it from the name, which is
      // what makes "spawn one called Meredith" land on the Meredith avatar with
      // nothing else asked for. The explicit field covers what inference cannot
      // express: an agent named something else that should still look like a
      // particular character. Unknown values fall through to the inference rather
      // than breaking the card.
      const castMember = (q?: string) =>
        q ? OFFICE_CAST.find((m) => m.name === q || m.displayName.toLowerCase() === q)?.name : undefined;
      const character =
        castMember(rec.character?.trim().toLowerCase()) ??
        castMember((rec.name || rec.id).toLowerCase()) ??
        DEFAULT_CHARACTER;
      // Accent is otherwise hashed from the worker id, which is stable but not
      // choosable. An unrecognised accent keeps the hash.
      const askedAccent = SPAWN_ACCENTS.find((a) => a === rec.accent?.trim().toLowerCase());
      let h = 0;
      for (const ch of rec.id) h = (h + ch.charCodeAt(0)) % SPAWN_ACCENTS.length;
      const project = (rec.cwd || '').split(/[\\/]/).filter(Boolean).pop() || 'hive';
      const agent: Agent = {
        id: rec.id,
        name: rec.name || rec.id,
        character,
        accent: askedAccent ?? SPAWN_ACCENTS[h],
        description: rec.role || 'a fresh harness',
        project,
        tmuxTarget: '',
        cwd: rec.cwd,
        status: 'idle',
        action: 'starting up',
        progress: 0,
        currentStation: 'desk',
        ptyId: rec.id,
        command: rec.command,
        provider: rec.provider as Agent['provider'],
        isGod: false,
        recentTextTs: Date.now()
      };
      useStore.getState().addAgent(agent);
    });
    const offArchive = window.cth.onHiveAgentArchived?.((e) => {
      if (e?.id) useStore.getState().archiveAgent(e.id);
    });
    // t-549: voice "unarchive X" restores through the ARCHIVED list's own path
    // (restoreArchivedLive: spawnPty → ensureAgent with its folder, model and command).
    const offRestore = window.cth.onHiveRestoreArchived?.((rec) => {
      if (!rec?.id) return;
      const s = useStore.getState();
      if (s.agents.some((a) => a.id === rec.id)) return; // already on the floor
      const known = s.archivedAgents.find((a) => a.id === rec.id) ?? s.restorableAgents.find((a) => a.id === rec.id);
      const a: Agent = known ?? {
        id: rec.id, name: rec.name || rec.id, character: DEFAULT_CHARACTER, accent: SPAWN_ACCENTS[0],
        description: rec.role || 'a fresh harness',
        project: (rec.cwd || '').split(/[\\/]/).filter(Boolean).pop() || 'hive',
        tmuxTarget: '', cwd: rec.cwd ?? '', status: 'idle', action: 'restoring', progress: 0,
        currentStation: 'desk', provider: rec.provider as Agent['provider'], isGod: false, recentTextTs: Date.now()
      };
      void restoreArchivedLive(a, { addAgent: s.addAgent, requestRecover: s.requestRecover });
    });
    return () => { offSpawn?.(); offArchive?.(); offRestore?.(); };
  }, [config?.onboardingComplete]);

  // 5c) v0.3.4 voice bridge: main stages queue insertions (clear_context) and
  //     pushes them here, so delivery rides EVERY existing gate — idle-only,
  //     boot grace, draft/picker safety, auto-delivery pause. Main owns the
  //     confirm policy; this is just the enqueue.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    return window.cth.onRealtimeEnqueue?.((evt) => {
      if (!evt?.agentId || typeof evt.text !== 'string' || !evt.text.trim()) return;
      const { agents, enqueueMessage } = useStore.getState();
      if (!agents.some((a) => a.id === evt.agentId)) return;
      enqueueMessage(evt.agentId, evt.text.trim());
    });
  }, [config?.onboardingComplete]);

  // 6) CONTEXT TRIGGERS (compact / clear). Main decides WHEN — cadence, and which
  //    half of the rule fired — and pushes `{action, rule}`; this decides WHO, then
  //    queues the provider's own command so the drain (#4) delivers it only at an
  //    idle prompt, never jamming a working terminal.
  //
  //    THE PRESSURE GATE. main/config.ts has long DOCUMENTED that auto-compact
  //    "only compacts agents whose context has filled past a threshold (30% for
  //    ~250k windows, 20% for ~1M windows)". No such check was ever implemented:
  //    every live agent with a resolvable command got compacted on every tick,
  //    hourly, however empty its window was. This makes the documented behaviour
  //    real — `rule.minContextPct`, or `minContextPctLargeWindow` once the window
  //    is >= LARGE_CONTEXT_WINDOW, must be met before an agent is interrupted.
  //    (The shipped bars are now 60/40, twice the stale doc's numbers; see
  //    DEFAULT_CONTEXT_TRIGGER. The doc comment in config.ts is still stale.)
  //
  //    Dedupe generalises to both actions: keyed on the command's own verb, so a
  //    queued `/compact` blocks a second compact without blocking a `/clear`.
  useEffect(() => {
    if (!config?.onboardingComplete) return;

       const fire = (action: 'compact' | 'clear' | 'rotate', rule: ContextRule): void => {
      const { agents, messageQueues, enqueueMessage } = useStore.getState();
      const now = Date.now();
      for (const a of agents) {
        if (!a.ptyId) continue;
        // Gate #109-2: don't enqueue a context command for an agent that cannot
        // currently receive one (e.g. god 'blocked' on a human prompt). Enqueuing
        // anyway left a stuck /compact at the head of the queue that dedupe then
        // collapsed every subsequent hourly attempt against, forever — the exact
        // same check the drain itself uses immediately before typing, so a
        // command is never queued in a state the drain would refuse to deliver.
        if (!canDeliverToAgent(a.status, ptyQuietMs(a.ptyId, now), QUIESCE_IDLE_MS)) continue;
        // t-2025 (Kelly F1): rotate must fail CLOSED with no context reading — it ends a
        // live process, unlike compact/clear's deliberate fail-open for unmetered providers.
        if (!passesContextPressure(a, rule, action === 'rotate' ? { failClosedOnNoReading: true } : undefined)) continue;
        // t-2025: rotate is not a typed command — it ends the process and asks main for a
        // fresh respawn (src/main/rotate.ts). Main owns the real gates (pilot allowlist,
        // t-2021 in-flight retry, memory-condense freshness); fire-and-forget here, same as
        // every other context-trigger action — a refusal just means try again next cadence.
        if (action === 'rotate') {
          // t-2025 (angela R2): main has no context telemetry of its own — carry the
          // ctx% and token count the pilot's measurement (§6 of the design doc) is FOR,
          // so the 'rotate' log line records preRotateCtxPct/preRotateTokensEstimate.
          void window.cth.rotateAgent?.(a.id, {
            contextPct: contextFillPct(a),
            contextTokens: a.contextTokens ?? null
          });
          continue;
        }
        const provider = inferAgentProvider(a.command, a.provider);
        const command = action === 'clear'
          ? clearCommandForProvider(provider, rule.message)
          : compactionCommandForProvider(provider, rule.message);
        // No trustworthy command for this CLI (Crush's palette-only TUI, Copilot's
        // print mode, an unknown custom binary) — leave its terminal alone.
        if (!command) continue;
        const verb = command.trimStart().split(/\s+/)[0];
        const queued = messageQueues[a.id] ?? [];
        if (queued.some((m) => m.text.trimStart().startsWith(verb))) continue;
        // The latch, compact only. `used` reaches this gate from Claude's status
        // line, which only reports after an API call. A /compact on an agent that
        // has done nothing since the last one makes no call at all — Claude refuses
        // it locally with "Not enough messages to compact" — so the count stays
        // byte-identical and the pressure gate passes on the same number the next
        // cycle, and the next. Seen in the wild: /compact every hour for 15 straight
        // hours at exactly 400958 tokens, then 11 more at exactly 221772, each a
        // no-op the agent still had to read and answer. Higher thresholds make it
        // rarer, not absent: any agent parked above its bar repeats forever.
        //
        // So remember the count at the last compact queued and skip while it is
        // byte-identical. Deliberately equality and not "hasn't grown": the rule's
        // thresholds own that decision, and an agent still above them deserves its
        // /compact whether the count moved up or down. A frozen count is the one
        // state those thresholds cannot reason about, because nothing they could do
        // would ever change it. /clear needs no equivalent — the queue drain zeroes
        // the store reading when it lands.
               const used = a.contextTokens ?? 0;
        if (action === 'compact' && lastCompactUsed.current[a.id] === used) continue;
        // The latch is written at successful DELIVERY (see the flush() dispatch
        // callback below), not here. Writing it at enqueue time recorded
        // "already compacted at N tokens" for a compaction that might never
        // actually happen — e.g. blocked by the gate just above, or a failed
        // send — silently latching out every future attempt at that count.
        // compactUsed rides on the queued message so the delivery site knows
        // which count to latch.
        enqueueMessage(a.id, command, action === 'compact' ? { compactUsed: used } : undefined);
      }
    };

    // The typed `onContextTrigger` arrives with the main-process/preload change
    // that emits it; access it defensively so this lands independently of that.
    const off = (window.cth as unknown as {
      onContextTrigger?: (
        cb: (p: { action: 'compact' | 'clear' | 'rotate'; rule: ContextRule }) => void
      ) => () => void;
    }).onContextTrigger?.((p) => {
      if (!p?.rule) return;
      // t-2025: pass the real action through (it used to collapse anything that
      // wasn't 'clear' to 'compact', which was correct while those were the only
      // two — 'rotate' needs its own branch in `fire`, not the compact one).
      fire(p.action === 'clear' || p.action === 'rotate' ? p.action : 'compact', p.rule);
    });

    // LEGACY fallback: main still emits the old parameterless auto-compact until
    // it switches over. Treat it as the default compact rule so behaviour is
    // continuous across that landing. Harmless if both fire — the dedupe above
    // drops the duplicate.
    const offLegacy = window.cth.onAutoCompact(
      () => fire('compact', DEFAULT_CONTEXT_TRIGGER.compact)
    );

    return () => { off?.(); offLegacy?.(); };
  }, [config?.onboardingComplete]);

  // 7) Auto-revive wedged PTYs after the Mac sleeps/locks. Kevin's main-process
  //    keepalive catches up its schedules on wake and DETECTS terminals that were
  //    live before sleep but went silent after resume — it reports those ids on
  //    `power:resume`. We respawn EXACTLY those, resuming each agent's prior CLI
  //    session (--resume) so the terminal self-heals instead of the user clicking
  //    "Restart & Continue". This reuses the same resume-spawn flow as that button
  //    (CommandCenterPanel.restartWithModel) and restoreTeam's worktree handling.
  //    Pure addition: an empty `dead[]` is a no-op; healthy PTYs are never touched.
  useEffect(() => {
    if (!config?.onboardingComplete) return;
    // Skip an id we revived (or are mid-reviving) within this window — coalesces
    // a resume + unlock that arrive back-to-back (main also coalesces on its side).
    const REVIVE_DEBOUNCE_MS = 8000;

    // t-624b: god's UNSTICK restart rung reuses this respawn (main already stopped the tree).
    // t-2025: `rotate` reuses it too, with `resume: false` (a FRESH session, not the dying
    // one's) and a `seedText` typed as the agent's first turn once the respawn lands —
    // see `opts` below.
    const revive = async (deadId: string, action = 'revived after sleep', opts?: { resume?: boolean; seedText?: string }): Promise<void> => {
      const now = Date.now();
      if (now - (reviving.current[deadId] ?? 0) < REVIVE_DEBOUNCE_MS) {
        // t-2025 (Kelly N1): for rotate specifically (opts.seedText set), main already
        // force-stopped the process before sending this — a silent debounce here leaves
        // the agent genuinely stopped, unlike the sleep-revive/UNSTICK callers where a
        // human or the next wake notices. At least make it visible.
        if (opts?.seedText) console.error('[rotate] revive debounced for', deadId, '— agent may be left stopped until a later cycle');
        return;
      }
      reviving.current[deadId] = now; // claim BEFORE any await so re-entry can't double-spawn
      // Only respawn a PTY we actually own; never touch an unknown/healthy id.
      const a = useStore.getState().agents.find((x) => x.ptyId === deadId);
      if (!a) return;
      try {
        const cfg = await window.cth.getConfig();
        // Isolated agents run inside their worktree (a.cwd is the base repo); re-enter
        // it if it still exists, else fall back to the base cwd — same as restoreTeam.
        let cwd = a.cwd;
        if (a.worktreePath && (await window.cth.gitIsRepo(a.worktreePath))) cwd = a.worktreePath;
        await window.cth.killPty(deadId);
        // Soft-reset the pooled xterm in place (no-op if none): re-arm input and
        // clear the stale frame so the revived TUI paints clean — like the button.
        resetTerminal(deadId);
        const provider = inferAgentProvider(a.command, a.provider);
        // Prefer the agent's exact recorded command (same model/flags); fall back to
        // a rebuilt one only if it predates the persisted `command` field.
        const command = (a.command ?? '').trim() || buildSpawnCommand(cfg, a.model, provider);
        const [exe, ...args] = tokenizeCommand(command);
        const hive = a.isGod
          ? { id: a.id, name: a.name, cwd, provider, isGod: true, role: roleForHiveSpawn(a) }
          : a.isAssistant
          ? { id: a.id, name: a.name, cwd, provider, isAssistant: true, role: roleForHiveSpawn(a) }
          : { id: a.id, name: a.name, cwd, provider, role: roleForHiveSpawn(a) };
        // Spawn at the terminal's real grid so the TUI's absolute cursor moves land
        // in the right cells (a size mismatch scatters the redraw).
        const entry = acquireTerminal(deadId);
        let cols = 100, rows = 30;
        try { entry.fit.fit(); cols = entry.term.cols; rows = entry.term.rows; } catch { /* host not sized yet */ }
        const res = await window.cth.spawnPty({
          id: deadId,
          cwd,
          command: exe,
          provider,
          args,
          cols,
          rows,
          // The worktree (if any) already exists on disk — re-enter it, do NOT
          // re-isolate (that conflicts on the existing path/branch).
          isolate: false,
          // Reattach the agent's prior session so no context is lost on revive — UNLESS
          // this is a t-2025 rotation, which exists specifically to NOT carry the old
          // (huge) context forward. `opts.resume` defaults to true so the two pre-existing
          // callers (sleep auto-revive, UNSTICK restart) are unaffected.
          resume: opts?.resume ?? true,
          hive,
          // The agent's own account (t-480); null = explicitly the default.
          account: a.account ?? null
        });
        if (res.ok) {
          // t-653 (angela R1): a new session is a new screen. Without this the queue head that the
          // back-off gave up on is never retried again, and everything behind it starves — exactly
          // the case an operator UNSTICK is supposed to end.
          blockedBackoff.current.clearPrefix(`${a.id}|`);
          reviving.current[deadId] = Date.now(); // re-stamp so the debounce covers the spawn
          useStore.getState().updateAgent(a.id, { status: 'idle', action });
          // t-2025: the fresh session's first turn — a notice plus the agent's own
          // memory.md (built in main, carried on the rotate event). Goes through the
          // ordinary queue/drain, same as any nudge — t-2021's retry-until-submitted
          // guarantee covers it for free.
          if (opts?.seedText) useStore.getState().enqueueMessage(a.id, opts.seedText);
        } else {
          delete reviving.current[deadId]; // let a later power:resume retry it
          console.error('[autorevive] respawn failed for', a.id, res.error);
        }
      } catch (err) {
        delete reviving.current[deadId];
        console.error('[autorevive] respawn threw for', deadId, err);
      }
    };

    const offPower = window.cth.onPowerResume?.((e) => {
      const dead = Array.isArray(e?.dead) ? e.dead : [];
      if (!dead.length) return; // healthy wake — nothing wedged, no-op
      for (const id of dead) void revive(id);
    });
    const offUnstick = window.cth.onUnstickRestart?.((e) => {
      if (typeof e?.ptyId === 'string') void revive(e.ptyId, 'restarted by the orchestrator (unstick)');
    });
    // t-2138 (E): main stopped a Codex agent whose account hit its usage limit — switch it to the
    // pool's next account (null = the default ~/.codex login), then respawn RESUMING its session
    // (its sessions live in its own CODEX_HOME; only auth.json follows the account).
    const offCodexMove = window.cth.onCodexAccountMove?.((e) => {
      if (typeof e?.ptyId !== 'string' || typeof e.agentId !== 'string' || typeof e.account !== 'string') return;
      useStore.getState().updateAgent(e.agentId, { account: e.account === 'default' ? undefined : e.account });
      void revive(e.ptyId, e.note || `moved to Codex account ${e.account}`);
    });
    // t-2025: main stopped this agent for the `rotate` context trigger — respawn fresh
    // (no --resume) and type the seed text (notice + memory.md) as its first turn.
    const offRotate = window.cth.onRotateSession?.((e) => {
      if (typeof e?.ptyId === 'string') {
        void revive(e.ptyId, 'rotated to a fresh session to free up context', {
          resume: false,
          seedText: e.seedText
        });
      }
    });
    return () => { offPower?.(); offUnstick?.(); offRotate?.(); offCodexMove?.(); };
  }, [config?.onboardingComplete]);
}
