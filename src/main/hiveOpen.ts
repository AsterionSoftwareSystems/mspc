/**
 * t-562m/t-562t: open the hive's services, turning a THROW into a gate the UI can show.
 *
 * During onboarding (config:update) a throwing bootstrap only reached the console, so the
 * person saw nothing and the first spawn was refused (1c92c4a). A throw here is logged and
 * answered { ok: false, reason: 'error' }, which the locked screen shows with its Try again.
 *
 * THE LOCK IS KEPT ON A THROW (Kelly on 5ed434b; t-562t). bootstrapHiveServices() takes the
 * lock FIRST and then starts its services in order, and the ones that already started — the
 * router above all, which is not lock-gated — keep running after a throw. Releasing the lock
 * there would let a SECOND instance take the hive while they run: two routers on one hive,
 * both delivering from the same inboxes.
 *
 * Releasing was not arbitrary, though; it solved a real bug. The bootstrap used to short-circuit
 * on holdsLock() alone, so after a throw every later "Try again" answered ok over services that
 * had never finished — a hive holding its lock with its services dead. bootstrapPlan() fixes
 * that CAUSE instead of working around it: with the lock ours but the services not ready, the
 * next call RESUMES the steps under the lock we already hold. Every step is idempotent, and the
 * ones that are not re-runnable carry their own once-guard at the call site (t-562t).
 */
import type { HiveOpenGate } from '../shared/hiveLock';

export function openHiveGuarded(bootstrap: () => HiveOpenGate, log: (e: unknown) => void): HiveOpenGate {
  try {
    return bootstrap();
  } catch (e) {
    try { log(e); } catch { /* logging must never mask the failure */ }
    return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) };
  }
}

/** What a bootstrap call must do:
 *  - 'skip':    there is no hive, or the lock is ours AND every step already ran;
 *  - 'resume':  the lock is ours but the last attempt threw part-way, so re-run the steps
 *               under it — and never acquire a lock we already hold;
 *  - 'acquire': take the lock, then run the steps.
 *
 *  Kept as a pure function of three booleans so the decision is testable without electron,
 *  a hive on disk, or a lock: the bug this card exists to close lived in the SHAPE of this
 *  choice, not in any one of the steps. */
export type BootstrapPlan = 'skip' | 'resume' | 'acquire';

export function bootstrapPlan(enabled: boolean, holdsLock: boolean, servicesReady: boolean): BootstrapPlan {
  if (!enabled) return 'skip';
  if (holdsLock) return servicesReady ? 'skip' : 'resume';
  return 'acquire';
}
