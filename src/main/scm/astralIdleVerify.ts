/**
 * t-2062 S9 — the FULL store verification MSPC runs when the floor is idle.
 *
 * ASTRAL already verifies on its own at the moments that matter to a single operation: it
 * re-reads what a checkpoint writes, and it runs a full pass every 50 checkpoints per workspace
 * and when a store is opened after a crash (the human's 2026-10-20 decision on t-2053). What none
 * of those cover is the object nobody has touched for weeks: bit rot in an old object is found
 * only when something finally needs it — a restore, a publish — which is the worst moment to
 * learn. This is the pass that goes looking instead of waiting.
 *
 * It is EXPENSIVE on purpose: `Astral.verify()` re-reads and re-hashes every object every verified
 * checkpoint names, and it takes the store lock while it does. That is why the decision below is
 * deliberately conservative, and why the decision is a pure function — so it can be tested without
 * an Electron main, a store, or a clock.
 *
 * "Idle" is NOT a new notion invented here: it is `isFloorQuiet()`, which main already derives from
 * log.jsonl's mtime, every agent's inbox/outbox mtimes and every live PTY's lastOutputAt — and
 * which returns false when it has nothing to judge, so it never fires blindly.
 */

/** Quiet for this long before a verify is even considered. Longer than the inbox-wake idle window:
 *  a floor that has merely paused between turns is not idle, it is mid-task. */
export const IDLE_VERIFY_QUIET_MS = 15 * 60_000;
/** At most one full pass this often, however long the floor stays quiet. A weekend of silence
 *  should not re-hash the whole store every tick. */
export const IDLE_VERIFY_MIN_GAP_MS = 6 * 60 * 60_000;

export interface IdleVerifyFacts {
  /** `sourceControl.idleVerify`. OFF in 0.4.677 (god's D1): the pass blocks Electron's main
   *  thread for its whole duration, because ASTRAL's `verifyAll` is synchronous and astral-scm
   *  runs in-process. First fact checked, so the refusal is cheap and unambiguous. */
  enabled: boolean;
  /** ASTRAL stores open in this process right now. Zero = nothing to verify. */
  storesOpen: number;
  /** `isFloorQuiet(IDLE_VERIFY_QUIET_MS)`. */
  floorQuiet: boolean;
  /** A pass started and has not finished. They must never overlap: the second would block on the
   *  store lock the first holds, and then so would the first agent to come back. */
  running: boolean;
  /** Closing time is running. A shutdown is not the moment to take the store lock for minutes. */
  closing: boolean;
  /** When the last pass FINISHED (null = never in this process). */
  lastRunAt: number | null;
  now: number;
}

export type IdleVerifyDecision = { run: true } | { run: false; skip: string };

/** Whether to start a full verify now. Every `false` names its reason, so a pass that never runs
 *  can be explained from the log instead of guessed at. */
export function shouldIdleVerify(f: IdleVerifyFacts): IdleVerifyDecision {
  if (!f.enabled) return { run: false, skip: 'the idle verify is off' };
  if (f.storesOpen === 0) return { run: false, skip: 'no astral store open' };
  if (f.running) return { run: false, skip: 'a verify is already running' };
  if (f.closing) return { run: false, skip: 'closing time is running' };
  if (!f.floorQuiet) return { run: false, skip: 'the floor is not quiet' };
  if (f.lastRunAt !== null && f.now - f.lastRunAt < IDLE_VERIFY_MIN_GAP_MS) {
    return { run: false, skip: 'the last verify was too recent' };
  }
  return { run: true };
}

/** What a finished pass found. `ok` is false when anything is corrupt or a purge is blocked —
 *  `healed` is good news (t-2067 rewrote a damaged object from a live workspace), not a fault. */
export interface IdleVerifyOutcome {
  ok: boolean;
  checkpoints?: number;
  objects?: number;
  corrupt?: string[];
  purgeBlocked?: unknown;
  healed?: number;
  error?: string;
}

interface VerifyLike {
  verify?: () => Promise<unknown>;
}

/**
 * Run one pass against one store and say what it found.
 *
 * Never throws: a verify that fails is a finding to report, not a reason to take the floor down,
 * and this runs on a timer nobody is watching. A build of astral-scm with no `verify()` is
 * reported as such rather than silently counting as a clean store — "we did not look" and "we
 * looked and it is fine" must never read the same.
 */
export async function verifyOneStore(astral: VerifyLike | undefined): Promise<IdleVerifyOutcome> {
  if (typeof astral?.verify !== 'function') {
    return { ok: false, error: 'this build of astral-scm has no verify()' };
  }
  try {
    const r = (await astral.verify()) as {
      checkpoints?: number; objects?: number; corrupt?: string[]; purgeBlocked?: unknown; healed?: unknown[];
    } | undefined;
    const corrupt = Array.isArray(r?.corrupt) ? r.corrupt : [];
    const healed = Array.isArray(r?.healed) ? r.healed.length : 0;
    return {
      ok: corrupt.length === 0 && !r?.purgeBlocked,
      checkpoints: r?.checkpoints,
      objects: r?.objects,
      corrupt,
      ...(r?.purgeBlocked ? { purgeBlocked: r.purgeBlocked } : {}),
      healed
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
