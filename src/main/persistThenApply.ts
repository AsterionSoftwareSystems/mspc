/**
 * t-773 phase 1 — one owner for "did the save land?", on the main side.
 *
 * t-774 fixed five content-loss defects and, in doing so, wrote the same twelve lines
 * twice: `missionsSave.ts` and `contextTriggerSave.ts` are the same control flow with two
 * different nouns. They were deliberately left separate there — collapsing them is a
 * design decision, not something to slip into a bug fix — and this module is that decision
 * taken on purpose.
 *
 * The invariant is the one both modules already carry, and it is the whole reason the
 * module exists rather than a `try`/`catch` at each call site:
 *
 *   THE APPLIED SIDE-EFFECTS FOLLOW WHAT IS PERSISTED, AND THE REPLY SAYS WHETHER WHAT IS
 *   PERSISTED IS WHAT THE CALLER ASKED FOR.
 *
 * Three outcomes, and the middle one is the one that keeps getting lost:
 *
 *   - the write throws          → apply from STORED truth anyway, refuse, hand back what
 *                                 is stored (which is NOT what the caller asked for)
 *   - the write lands, apply throws → refuse, but hand back the NEW value, because it
 *                                 really is stored; a restart settles it
 *   - both land                 → ok
 *
 * WHY THIS RETURNS A DISCRIMINANT AND NOT A SENTENCE (a deviation from the phase-0 sketch,
 * which had `error?: string` here): the moment this module renders copy, every domain's
 * user-facing sentence has to live in it — a generic module accumulating "a mission you
 * switched off can still fire" and "auto-compact is still running the previous one". That
 * puts the strings somewhere the domain's own guards do not look, and it erases the
 * distinction between the two failures, which t-774's tests pin BY THEIR COPY. So the
 * helper owns the control flow and names WHICH failure happened; the caller owns the
 * words. This module contains no user-facing text at all, by construction.
 */

/** Which of the two failures happened. The caller turns this into a sentence. */
export type PersistFailure =
  /** Nothing was written. What is applied, and what `value` carries, is the stored truth. */
  | 'not-saved'
  /** It IS written, but the post-write work did not run. `value` is the new value. */
  | 'not-applied';

/**
 * A union rather than `{ ok, failure?, cause? }` on purpose: with optional fields a caller
 * reads `reply.failure!` and the compiler has nothing to say about a refusal that forgot
 * to name itself. Here a failure STRUCTURALLY cannot exist without its discriminant and
 * its cause, and `ok: true` structurally cannot carry one. It is the same move as the
 * renderer's three states — encode the rule so it cannot be skipped, rather than writing
 * it down and hoping.
 */
export type PersistReply<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      failure: PersistFailure;
      /** The underlying cause, already rendered — the caller quotes it, never re-derives it. */
      cause: string;
      /** What is stored now. On `not-saved` this is what the side-effects follow. */
      value: T;
    };

export interface PersistDeps<T> {
  /** What is actually stored. May throw — a read that fails must not mask the write
   *  failure being reported, so this is always called through `readOr`. */
  read(): T;
  /** Persist it. May throw; that is the case this module exists for. */
  write(next: T): void;
  /** Post-write work — arm timers, reconcile a server. May throw. Optional because later
   *  phases migrate writes that have none. */
  apply?(): void;
  /** What `read()` is taken to have said when it throws on the FIRST read, before
   *  anything is known. Each caller decides what "I cannot tell you" looks like for its
   *  own type: an empty list, or the value being requested. */
  whenUnreadable: T;
}

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Read without letting a second failure mask the first one. */
function readOr<T>(deps: PersistDeps<T>, fallback: T): T {
  try {
    return deps.read();
  } catch {
    return fallback;
  }
}

/**
 * `prepare` receives what is stored and returns what should be written. It is a function
 * rather than a plain value because some callers must MERGE with the stored state to build
 * the next one (missions keep scheduler-owned `lastFiredAt` stamps the renderer's array is
 * stale about), and doing that outside would mean reading twice.
 *
 * `prepare` is deliberately NOT wrapped: a caller whose merge throws has a bug in its own
 * logic, not a failed save, and swallowing it here would hide it behind a storage message.
 */
export function persistThenApply<T>(deps: PersistDeps<T>, prepare: (stored: T) => T): PersistReply<T> {
  const stored = readOr(deps, deps.whenUnreadable);
  const next = prepare(stored);

  try {
    deps.write(next);
  } catch (e) {
    // Nothing was stored, so the stored value is still the one the side-effects hold.
    // Apply from it anyway: it costs nothing and makes the invariant true of the failure
    // path too, whatever left the write half-done.
    try { deps.apply?.(); } catch { /* the stored arming stands; the reply below says so */ }
    return { ok: false, failure: 'not-saved', cause: why(e), value: readOr(deps, stored) };
  }

  try {
    deps.apply?.();
  } catch (e) {
    return { ok: false, failure: 'not-applied', cause: why(e), value: next };
  }

  return { ok: true, value: next };
}
