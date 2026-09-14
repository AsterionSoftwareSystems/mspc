/**
 * t-562m: open the hive's services, turning a THROW into a gate the UI can show.
 *
 * bootstrapHiveServices() takes the hive lock FIRST, then starts everything else.
 * A throw after the lock was taken left a hive that holds its lock with its services
 * dead, and because the bootstrap is idempotent on holdsLock(), every later "Try
 * again" answered ok over it. During onboarding (config:update) the throw only
 * reached the console, so the person saw nothing and the first spawn was refused
 * (1c92c4a). So a throw here logs, releases the lock (the next attempt re-runs the
 * whole bootstrap) and answers { ok: false, reason: 'error' }, which the locked
 * screen shows with its Try again.
 */
import type { HiveOpenGate } from '../shared/hiveLock';

export function openHiveGuarded(
  bootstrap: () => HiveOpenGate,
  releaseLock: () => void,
  log: (e: unknown) => void
): HiveOpenGate {
  try {
    return bootstrap();
  } catch (e) {
    try { log(e); } catch { /* logging must never mask the failure */ }
    try { releaseLock(); } catch { /* nothing was held */ }
    return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) };
  }
}
