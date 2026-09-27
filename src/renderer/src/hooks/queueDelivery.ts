import { CONFIG_RESTART_WATCH_MS, configRestartBudgetMs } from '../../../shared/claudeConfigGuard';

/** Run one queued delivery and acknowledge it only after the sender resolves.
 * Rejections deliberately leave the queue item untouched for the next retry. */
export async function deliverWithAcknowledgement(
  send: () => Promise<void>,
  acknowledge: () => void
): Promise<boolean> {
  try {
    await send();
    acknowledge();
    return true;
  } catch {
    return false;
  }
}

/** t-591b: the verified twin of deliverWithAcknowledgement, for a send that reports
 *  whether its Enter actually SUBMITTED (shared/submitVerify.ts).
 *  - 'delivered': genuinely submitted (hook-verified), so it is acknowledged.
 *  - 'unverified' (t-896): no verification exists for this provider/text at all (Codex,
 *    Kimi, or Claude's own slash outside its dedicated echo path) — NOT acknowledged
 *    yet, same as 'unsubmitted' below; the caller holds it and polls for the generic
 *    "draft consumed" evidence (submitVerify's awaitDraftConsumed) before acking it
 *    late, or releasing it (still acked, but logged honestly, never as a real submit)
 *    once a bounded timeout passes with no evidence either way. Before t-896 this was
 *    folded into 'delivered' and acknowledged immediately — the accumulation bug: a
 *    provider we can never verify always looked "delivered" even when the Enter never
 *    actually went in.
 *  - 'unsubmitted': the text is on the prompt, unsent. NOT acknowledged, and NOT a
 *    write failure either: the caller must neither drop it nor type it again.
 *  - 'blocked': the screen was not an input prompt (a dialog); no Enter was sent.
 *    Not acknowledged, not a write failure.
 *  - 'failed': the write itself failed (a dead pty); not acknowledged. */
type VerifiedOutcome = 'submitted' | 'unsubmitted' | 'unverified' | 'blocked';
export async function deliverVerified(
  send: () => Promise<{ outcome: VerifiedOutcome }>,
  acknowledge: () => void
): Promise<'delivered' | 'unsubmitted' | 'unverified' | 'blocked' | 'failed'> {
  let result: { outcome: VerifiedOutcome };
  try {
    result = await send();
  } catch {
    return 'failed';
  }
  if (result.outcome === 'unsubmitted') return 'unsubmitted';
  if (result.outcome === 'unverified') return 'unverified';
  if (result.outcome === 'blocked') return 'blocked';
  acknowledge();
  return 'delivered';
}

/**
 * May the drain type into this agent's terminal right now?
 *
 * The gate used to be `status === 'idle'`, full stop, and that stranded mail
 * indefinitely. `looping` is not a terminal state the agent recovers from on its
 * own — it is the circuit breaker's PIN, re-asserted on every beat for as long
 * as the agent is `constrained` or `stopped`. The PTY-quiescence fallback only
 * un-pins `working`, so a breaker-armed agent never returned to `idle` and its
 * queue never drained. Observed live: an agent over its token cap sat pinned
 * while a nudge enqueued two seconds after the message landed went undelivered
 * for minutes, until something outside the app woke it.
 *
 * That is self-defeating, because the breaker STEERS by mailing the agent it
 * armed ("stop, write a plan, send it to god"). Under the old gate the one
 * message meant to unwedge a wedged agent was exactly the message that could
 * never arrive.
 *
 * So a pinned agent is deliverable once its terminal has been silent for
 * `quiesceMs` — the same evidence the idle fallback already trusts to decide a
 * turn is over. The pin stays on the avatar and the badge; it just stops
 * doubling as a delivery lock.
 *
 * Everything else still holds the prompt:
 *   - `working` / `thinking`: mid-turn. The quiescence fallback flips a genuinely
 *     finished turn to `idle`, and then the ordinary gate applies.
 *   - `waiting` / `blocked`: an interactive prompt is on screen. The drain ends
 *     every delivery with Enter, which would ANSWER it — the same reason the
 *     one-time TUI seed refuses to type at those two statuses.
 *
 * Fails CLOSED on an unknown `ptyQuietMs` (no reading, or a PTY that has never
 * emitted): silence we cannot measure is not evidence of silence.
 */
export function canDeliverToAgent(
  status: string,
  ptyQuietMs: number | null,
  quiesceMs: number
): boolean {
  if (status === 'idle') return true;
  if (status !== 'looping') return false;
  return ptyQuietMs !== null && ptyQuietMs >= quiesceMs;
}

/** t-591b: a queue item whose stuck text was submitted after the fact — a submit
 *  hook, or the screen, settled its automation draft and `takeLateSubmitted` handed
 *  back its id. The drain must ACKNOWLEDGE it, not type it again. True only when the
 *  settled id is THIS item's, so a late ack can never be mis-applied to a different
 *  item that happens to be at the queue head. */
export function isLateSubmitted(lateSubmittedId: string | undefined, nextId: string): boolean {
  return lateSubmittedId !== undefined && lateSubmittedId === nextId;
}

/** The subset of a QueuedMessage this module needs. Kept structural so the
 *  gate is testable without dragging the store (and zustand) into the test. */
export interface DeliveryGateMessage {
  precondition?: 'inbox-nonempty';
}

export type PreconditionVerdict = 'send' | 'drop';

/** Re-check a queued message's delivery-time precondition, immediately before it
 *  is typed into a PTY.
 *
 *  A queue item is decided at enqueue time and delivered an arbitrary interval
 *  later, so some messages describe a world that may no longer exist by the time
 *  their turn comes. The inbox-wake nudge is the motivating case: an agent that
 *  is already awake routinely drains its whole inbox during the same turn the
 *  nudge was queued from, and delivering it afterwards spends a full turn
 *  discovering there is nothing to read.
 *
 *  Returns 'drop', never 'defer': a stale message left at the head of the queue
 *  would block every message behind it forever.
 *
 *  Fails OPEN. If the inbox cannot be read we send, because a spurious nudge
 *  costs one turn whereas a swallowed one can leave real mail unread
 *  indefinitely. */
export async function checkPrecondition(
  message: DeliveryGateMessage,
  readInbox: () => Promise<{ id?: string }[]>
): Promise<PreconditionVerdict> {
  if (message.precondition !== 'inbox-nonempty') return 'send';
  try {
    return (await readInbox()).length > 0 ? 'send' : 'drop';
  } catch {
    return 'send';
  }
}

/** One of god's boot prompts: the text and, optionally, the settle to pass after it
 *  (the ~1.5 s pause the /remote-control step wants before the next prompt). */
export interface BootPrompt { text: string; settleMs?: number; verifySlash?: boolean }

/** The part of a submit's SubmitResult this helper reacts to. */
export interface BootSubmitResult { outcome: string; typed?: boolean }

/** t-593d: slack past the restarter's budget — the restarted claude's boot, the settles,
 *  a start that hits the screen again. */
export const BOOT_SUBMIT_MARGIN_MS = 90_000;

/**
 * t-593d (Kelly's nit on 6234ae1): the tries submitBootPrompts gets at `retryMs`, sized
 * from the config-error restarter so it outlasts it — the watch of the first start, plus
 * its whole budget after the screen (t-593e: checks every second until 10 min after the
 * first kill, one more 1 s poll and one 500 ms confirming read = 601.5 s, configRestartBudgetMs), plus
 * BOOT_SUBMIT_MARGIN_MS: ~12 min. The sleeps alone (attempts − 1 of them) cover that, so a
 * restart the restarter can still make always lands before the loop gives up. The bound is
 * not what keeps it safe: when the restarter gives up, end() drops the pty and the next
 * submit throws out of the loop.
 */
export function bootSubmitAttempts(retryMs: number): number {
  const budgetMs = CONFIG_RESTART_WATCH_MS + configRestartBudgetMs() + BOOT_SUBMIT_MARGIN_MS;
  return Math.ceil(budgetMs / retryMs) + 1;
}

/**
 * Send god's ONE-SHOT boot prompts — /remote-control, then (a fresh spawn only) the
 * seed and the orientation — in order, each exactly once, the next waiting for the last.
 *
 * t-593b: a boot that races Claude Code's "Configuration error" dialog (or any menu)
 * has its text REFUSED by the submit blocker — outcome 'blocked' with NOTHING typed
 * (typed:false) — so a plain await would DROP these one-shot prompts, and pty.ts's
 * config-error restarter brings claude back with none of them (a resumed god without
 * Remote Control, a fresh god without its orientation). So a prompt the screen refused
 * with nothing typed is a "not yet": retry the SAME prompt, in order, until the
 * restarter has cleared the dialog and it goes in. It is BOUNDED, and stops early on
 * `cancelled()` (teardown) or when `submit` throws (the restarter gave up and the pty
 * died) — so it can never spin forever.
 *
 * A 'blocked' with typed:true (a dialog that appeared AFTER the text went onto a normal
 * prompt) is NOT retried: retyping would duplicate it, and that rare case is left as-is.
 * Any other outcome (submitted / unverified / unsubmitted) moves on to the next prompt.
 */
export async function submitBootPrompts(
  prompts: readonly BootPrompt[],
  submit: (prompt: BootPrompt) => Promise<BootSubmitResult>,
  opts: { attempts: number; retryMs: number; sleep: (ms: number) => Promise<void>; cancelled?: () => boolean }
): Promise<void> {
  for (const prompt of prompts) {
    for (let attempt = 0; attempt < opts.attempts; attempt++) {
      if (opts.cancelled?.()) return;
      const r = await submit(prompt);
      if (r.outcome !== 'blocked' || r.typed) break; // sent, or left on the prompt — done with this one
      if (attempt < opts.attempts - 1) await opts.sleep(opts.retryMs);
    }
  }
}
