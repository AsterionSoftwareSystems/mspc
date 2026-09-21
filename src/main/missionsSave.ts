import type { ScheduledMission } from './config';

/**
 * t-774 (3) — saving the schedule, with the guarantee a disable actually needs.
 *
 * `missions:save` used to read: merge, `writeConfig`, `syncMissions()`, `return { ok: true }`.
 * Every one of those steps can fail and none of them was allowed to say so:
 *
 *   - `writeConfig` THROWS on a full disk or a read-only home. An ipcMain handler that
 *     throws makes `invoke()` reject, and the renderer's write was `.catch(noop)` — so
 *     the row stayed switched off on screen, nothing was stored, `syncMissions()` never
 *     ran, and THE OLD TIMER KEPT FIRING. A mission the user switched off went on
 *     dispatching work, on a cadence the screen said was disabled.
 *   - even when the write lands, `syncMissions()` can throw, and the timers then keep
 *     the previous arming until the next boot — the same fail-open, one step later.
 *
 * The invariant this module keeps, and the reason it is a module rather than four more
 * lines in the handler (an inline guard in index.ts cannot be driven by a test — the
 * mutant that survives it is asking for a seam, t-771):
 *
 *   THE ARMED TIMERS FOLLOW WHAT IS PERSISTED, AND THE REPLY SAYS WHETHER WHAT IS
 *   PERSISTED IS WHAT THE USER ASKED FOR.
 *
 * So a failure is a VALUE, never an exception, and it carries the stored list back with
 * it. The renderer puts the switch back where the stored truth has it: a mission that is
 * still armed shows as ON, with the reason. That is uncomfortable to look at, and it is
 * the point — the alternative is a switch that reads OFF over a mission that is firing.
 */

export interface MissionsSaveDeps {
  /** The missions as they are actually stored. */
  readMissions(): ScheduledMission[];
  /** Persist the merged list. May throw; that is the case this module exists for. */
  writeMissions(missions: ScheduledMission[]): void;
  /** Clear every timer and re-arm from the STORED config. May throw. */
  arm(): void;
}

export interface MissionsSaveReply {
  ok: boolean;
  error?: string;
  /** What is stored now — on failure this is the list the timers are running, which
   *  is not the list the caller sent. */
  missions: ScheduledMission[];
}

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * `lastFiredAt` is scheduler-owned. The renderer loads once and later sends back a STALE
 * array, so a wholesale write would clobber every stamp taken since. Merge by id and keep
 * the newer stamp (almost always the persisted one).
 */
export function mergeLastFired(
  incoming: ScheduledMission[],
  persisted: ScheduledMission[]
): ScheduledMission[] {
  const persistedById = new Map(persisted.map((m) => [m.id, m] as const));
  return incoming.map((m) => {
    const prevLastFired = persistedById.get(m.id)?.lastFiredAt ?? 0;
    const lastFiredAt = Math.max(m.lastFiredAt ?? 0, prevLastFired) || undefined;
    return { ...m, lastFiredAt };
  });
}

/** Read the stored list without letting a second failure mask the first one. */
function storedOr(deps: MissionsSaveDeps, fallback: ScheduledMission[]): ScheduledMission[] {
  try {
    return deps.readMissions();
  } catch {
    return fallback;
  }
}

export function saveMissions(deps: MissionsSaveDeps, raw: unknown): MissionsSaveReply {
  const incoming = (Array.isArray(raw) ? raw : []) as ScheduledMission[];
  const persisted = storedOr(deps, []);
  const merged = mergeLastFired(incoming, persisted);

  try {
    deps.writeMissions(merged);
  } catch (e) {
    // Nothing was stored, so the stored list is still the one the timers hold. Re-arm
    // from it anyway: this costs nothing and makes the invariant true of the failure
    // path too, whatever left the write half-done.
    try { deps.arm(); } catch { /* the stored arming stands; the reply below says so */ }
    return {
      ok: false,
      error: `the schedule could not be saved, so what is running is still the old one — a mission you switched off can still fire: ${why(e)}`,
      missions: storedOr(deps, persisted)
    };
  }

  try {
    deps.arm();
  } catch (e) {
    // The list IS stored, so a restart settles it — but until then the timers hold the
    // previous arming, which is precisely "a disabled mission still fires".
    return {
      ok: false,
      error: `the schedule was saved but the timers were not re-armed, so a mission you switched off can keep firing until the app restarts: ${why(e)}`,
      missions: merged
    };
  }

  return { ok: true, missions: merged };
}
