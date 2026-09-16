/**
 * t-653: back-off and give-up for a delivery the terminal keeps refusing.
 *
 * Measured on this hive's log.jsonl (Jim's t-652 audit, re-verified): of 2,430 `nudge` events,
 * 1,422 went to one agent, and ONE message id (`q-1789515604851-172`) accounts for 1,275 of those
 * nudges — 127 minutes at a median gap of 6 s, every attempt refused with "an interactive menu is
 * open (an Enter would choose an option)". (1,275 is the attempt count and is Jim's figure exactly;
 * the same id also appears on 2 non-nudge delivery events.) A Codex approval dialog had wedged that
 * PTY, so the screen could not accept the text, and both wake paths kept re-typing it.
 *
 * Retrying a delivery the screen REFUSES is not resilience: the blocker is a dialog waiting for a
 * human, not a transient. So a blocked attempt now costs the next one a wait that doubles, and
 * after BLOCKED_GIVE_UP_AFTER consecutive blocks on the same key the delivery stops being retried
 * at all until something clears it (a successful delivery, a respawn, the operator).
 *
 * Keyed by whatever the caller can key on: the renderer's queue drain uses `<source>:<messageId>`,
 * main's watchdog uses the agent id. Pure and clock-injected, so both paths test the same rules.
 */

/** The wait after the FIRST blocked attempt; it doubles from there. */
export const BLOCKED_FIRST_WAIT_MS = 30_000;
/** The ceiling for one wait, so a long wedge settles at a slow poll rather than growing forever. */
export const BLOCKED_MAX_WAIT_MS = 10 * 60_000;
/** Consecutive blocked attempts on one key before it is given up entirely. */
export const BLOCKED_GIVE_UP_AFTER = 6;

export interface BlockedState {
  /** Consecutive blocked attempts on this key. */
  attempts: number;
  /** When the first of those blocks happened (how long the wedge has lasted). */
  firstAt: number;
  /** No further attempt before this time. */
  until: number;
  /** Given up: no further attempt at all until the key is cleared. */
  gaveUp: boolean;
}

/** t-653 (god's correction): how long a screen must have been refusing before every consumer calls
 *  the agent wedged. ONE definition, because three separate layers asked this question their own way
 *  and all three answered "fine" about an agent that had produced nothing for 28 hours: the roster
 *  (fleet.json), t-620a availability, and UNSTICK's own stuck-detector — the rescue tool shared the
 *  blindness of the thing it rescues. Two refusals AND this long: a dialog the agent clears within a
 *  beat is not a wedge. */
export const TERMINAL_WEDGE_MS = 120_000;

/** Is this agent's terminal wedged (refusing input), by the one rule all consumers read? */
export function isWedged(st: BlockedState | null | undefined, now: number): boolean {
  return !!st && st.attempts >= 2 && now - st.firstAt >= TERMINAL_WEDGE_MS;
}

export class BlockedBackoff {
  private states = new Map<string, BlockedState>();

  /** May this key be attempted now? False while backing off, and forever once given up. */
  ready(key: string, now = Date.now()): boolean {
    const st = this.states.get(key);
    if (!st) return true;
    return st.gaveUp ? false : now >= st.until;
  }

  /** Record that an attempt was refused by the screen, and return the new state. */
  blocked(key: string, now = Date.now()): BlockedState {
    const prev = this.states.get(key);
    const attempts = (prev?.attempts ?? 0) + 1;
    const wait = Math.min(BLOCKED_FIRST_WAIT_MS * 2 ** (attempts - 1), BLOCKED_MAX_WAIT_MS);
    const st: BlockedState = {
      attempts,
      firstAt: prev?.firstAt ?? now,
      until: now + wait,
      gaveUp: attempts >= BLOCKED_GIVE_UP_AFTER
    };
    this.states.set(key, st);
    return st;
  }

  /** The current state for a key, or null when it has never been blocked. */
  state(key: string): BlockedState | null {
    return this.states.get(key) ?? null;
  }

  gaveUp(key: string): boolean {
    return this.states.get(key)?.gaveUp ?? false;
  }

  /** Anything that proves the screen accepts input again: a delivery, a respawn, the operator. */
  clear(key: string): void {
    this.states.delete(key);
  }

  /** Clear every key of one sender/agent (the renderer keys per message). */
  clearPrefix(prefix: string): void {
    for (const k of [...this.states.keys()]) if (k.startsWith(prefix)) this.states.delete(k);
  }
}
