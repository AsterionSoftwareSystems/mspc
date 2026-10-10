/**
 * t-2023 — WHY AN AGENT CAN NEVER ACK, as ONE rule, in its own module.
 *
 * It lives here rather than in closingTime.ts for the reason the four inlined copies of t-2006's
 * open-ask rule taught: a rule that is merely CORRECT proves nothing about whether its call sites
 * call it, and a function called from inside its own module cannot be stood in for, so no test can
 * ask that question. Here, both sites import it and a test can prove each one is wired.
 *
 * Measured, not supposed: three closing times (2026-10-06, 10-07, 10-09) were rejected naming the
 * same three workers, and `config.autoDeliveryPausedAgents` held exactly those three ids. The
 * human had paused delivery to them (two of them by dismissing their stuck-terminal card, t-951).
 * A paused agent is never nudged, so the brief sits unread in its inbox, so its ACK can never
 * arrive — and the verification below excused only a dead terminal and an archived record, so the
 * pending list stayed non-empty for ever and the app never closed on its own. The human had to
 * force quit, which is precisely the data loss closing time exists to prevent.
 *
 * The set of flags is NOT invented here: `WorkerWakeWatchdog.screenReady` already treats
 * `autoDeliveryPaused || paused || halted` as "do not even try to reach this agent". Closing time
 * was the one place that asked for a reply from agents the floor itself had silenced. One function
 * now answers "can this agent ACK?", and BOTH sites ask it — the roster at `start()` (so the brief
 * never orders god to wait for someone unreachable) and the conclusion check (so a pause that
 * happens MID-protocol cannot deadlock a shutdown that was already under way).
 *
 * An excuse is never silent: the excused agents are named in the brief, named again in a rejection,
 * and written to the hive log.
 */
export type AckExcuse = 'no-terminal' | 'archived' | 'paused' | 'halted';

/** What the decision looks at. Gathered by the controller from the registry + ControlRegistry. */
export interface AckReachability {
  /** Has a live PTY right now. */
  live: boolean;
  /** Registry record kept, terminal closed. */
  archived?: boolean;
  /** Operator pause: its tool calls are denied, so it cannot write an ACK. */
  paused?: boolean;
  /** The human paused automatic delivery: the brief is written but never delivered. */
  autoDeliveryPaused?: boolean;
  /** A graceful stop was requested: it stops at its next hook boundary. */
  halted?: boolean;
}

/**
 * The reason this agent cannot send a CLOSING-TIME-ACK, or null when it can.
 *
 * Order is precedence, and the first two keep the behaviour this module already had: a worker whose
 * terminal died mid-protocol, or whose record is archived, was already excused at the conclusion.
 */
export function ackExcuse(f: AckReachability): AckExcuse | null {
  if (!f.live) return 'no-terminal';
  if (f.archived) return 'archived';
  if (f.autoDeliveryPaused || f.paused) return 'paused';
  if (f.halted) return 'halted';
  return null;
}

/**
 * The STATE alone, for a sentence that is not about an ACK.
 *
 * `ACK_EXCUSE_TEXT` below explains why a WORKER cannot ACK, which is the right thing to tell god
 * about the workers it is not waiting for. The god agent itself never ACKs — it CONCLUDES — so
 * reusing that sentence in the refusal the human reads would describe the wrong mechanism to the
 * one person who has to decide what to do about it.
 */
export const ACK_EXCUSE_SHORT: Record<AckExcuse, string> = {
  'no-terminal': 'without a live terminal',
  archived: 'archived',
  paused: 'paused by the human',
  halted: 'halted by the operator'
};

/** How each excuse is explained to god, who has to understand why it is not waiting for someone. */
export const ACK_EXCUSE_TEXT: Record<AckExcuse, string> = {
  'no-terminal': 'no live terminal',
  archived: 'archived — its terminal was closed',
  paused: 'PAUSED by the human — nothing is delivered to it, so it can never ACK',
  halted: 'HALTED by the operator — it stops at its next hook boundary, so it can never ACK'
};

