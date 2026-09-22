import type { ContextTriggerConfig } from '../shared/triggers';

/**
 * t-774 (4) — saving the context cadence, and re-arming the timers that ARE the setting.
 *
 * `triggers:setContext` already carried the right sentence in a comment — "a cadence
 * saved but not re-armed would keep firing on the old rhythm until the next boot" — and
 * then wrote it as `writeConfig(...)` followed by `syncContextTriggers()`, with nothing
 * between them. `writeConfig` throws on a full disk or a read-only home, and the throw
 * lands BEFORE the re-arm: the write is lost, the timers are never touched, and the
 * renderer wrote fire-and-forget (`void ... .catch(() => {})`), so the new numbers sat on
 * screen while auto-compact went on running the old cadence. Half-applied and silent.
 *
 * Same invariant as missionsSave, and t-774 kept it separate from it on purpose:
 * collapsing the two into one abstraction was the architectural question in t-773, not
 * something to decide from inside a bug fix.
 *
 * t-773 PHASE 1 took that decision. The control flow now lives in `persistThenApply`, and
 * that separation is exactly what made the refactor checkable: two independent modules
 * with measured removal-red tests are a gate the helper has to pass through, rather than
 * a single implementation refactored against itself.
 *
 *   THE ARMED TIMERS FOLLOW WHAT IS PERSISTED, AND THE REPLY SAYS WHETHER WHAT IS
 *   PERSISTED IS WHAT THE USER ASKED FOR.
 *
 * On failure the reply carries the STORED config, so the controls can go back to the
 * cadence that is really running rather than keep displaying one nobody holds.
 */

import { persistThenApply, type PersistFailure } from './persistThenApply';

export interface ContextTriggerSaveDeps {
  /** The cadence as it is actually stored. */
  read(): ContextTriggerConfig;
  /** Persist it. May throw; that is the case this module exists for. */
  write(cfg: ContextTriggerConfig): void;
  /** Clear both context timers and re-arm from the STORED config. May throw. */
  arm(): void;
}

export interface ContextTriggerSaveReply {
  ok: boolean;
  error?: string;
  /** What is stored now — on failure this is the cadence the timers are running. */
  config: ContextTriggerConfig;
}

/** What is at stake here is auto-compact and auto-clear running on a rhythm nobody chose.
 *  The helper reports WHICH failure; these are the words for it. */
const SAY: Record<PersistFailure, (cause: string) => string> = {
  'not-saved': (cause) =>
    `the cadence could not be saved, so auto-compact and auto-clear are still running the previous one: ${cause}`,
  'not-applied': (cause) =>
    `the cadence was saved but the timers were not re-armed, so it keeps firing on the old rhythm until the app restarts: ${cause}`
};

/** `next` is expected already sanitised — the clamping stays in the handler, which is
 *  where the untrusted renderer payload arrives. */
export function saveContextTrigger(
  deps: ContextTriggerSaveDeps,
  next: ContextTriggerConfig
): ContextTriggerSaveReply {
  const reply = persistThenApply<ContextTriggerConfig>(
    {
      read: () => deps.read(),
      write: (cfg) => deps.write(cfg),
      apply: () => deps.arm(),
      // Unlike a list of missions, a cadence has no meaningful "empty". If the stored one
      // cannot be read at all, the requested one is the only value in hand — and it is
      // only ever used as the fallback for a reply that is already a refusal.
      whenUnreadable: next
    },
    () => next
  );

  if (reply.ok) return { ok: true, config: reply.value };
  return { ok: false, error: SAY[reply.failure](reply.cause), config: reply.value };
}
