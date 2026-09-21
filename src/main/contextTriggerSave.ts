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
 * Same invariant as missionsSave, for the same reason, and kept separate from it on
 * purpose: collapsing the two into one abstraction is the architectural question in t-773,
 * not something to decide from inside a bug fix.
 *
 *   THE ARMED TIMERS FOLLOW WHAT IS PERSISTED, AND THE REPLY SAYS WHETHER WHAT IS
 *   PERSISTED IS WHAT THE USER ASKED FOR.
 *
 * On failure the reply carries the STORED config, so the controls can go back to the
 * cadence that is really running rather than keep displaying one nobody holds.
 */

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

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function storedOr(deps: ContextTriggerSaveDeps, fallback: ContextTriggerConfig): ContextTriggerConfig {
  try {
    return deps.read();
  } catch {
    return fallback;
  }
}

/** `next` is expected already sanitised — the clamping stays in the handler, which is
 *  where the untrusted renderer payload arrives. */
export function saveContextTrigger(
  deps: ContextTriggerSaveDeps,
  next: ContextTriggerConfig
): ContextTriggerSaveReply {
  const before = storedOr(deps, next);

  try {
    deps.write(next);
  } catch (e) {
    try { deps.arm(); } catch { /* the stored arming stands; the reply below says so */ }
    return {
      ok: false,
      error: `the cadence could not be saved, so auto-compact and auto-clear are still running the previous one: ${why(e)}`,
      config: storedOr(deps, before)
    };
  }

  try {
    deps.arm();
  } catch (e) {
    return {
      ok: false,
      error: `the cadence was saved but the timers were not re-armed, so it keeps firing on the old rhythm until the app restarts: ${why(e)}`,
      config: next
    };
  }

  return { ok: true, config: next };
}
