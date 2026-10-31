/**
 * t-564 — shared TYPE ONLY for the hive-open lock (design note:
 * research/munder-difflin/t564-hive-lock-kevin.md). Lives in `shared/` (no runtime code,
 * no imports) so both `main/hiveLock.ts`/`main/hive.ts` and the renderer
 * (`shared/hiveAtStartup.ts`, preload) can reference the same shape without `shared/`
 * ever depending on `main/` — the same direction every other shared type in this repo
 * already follows.
 */

/** One MSPC-family instance's lock record, written to `<hive>/owner.lock`. */
export interface HiveLockInfo {
  pid: number;
  hostname: string;
  appIdentity: string;
  isolated: boolean;
  version: string;
  startedAt: string;
  heartbeatAt: string;
}

/** What `hive.acquireLock()` / the `hive:lockStatus` IPC reports. `ok:true` covers both
 *  "nothing to lock" (no harnessHome) and "already hold it" — a caller only needs to
 *  react to the two refusal shapes. */
export type HiveOpenGate =
  // t-2085 (#3): 'pid-reused' is the same-host reason the t-2084 incident needed — a live pid that
  // is demonstrably not the process that wrote the lock.
  | { ok: true; reclaimed?: { reason: 'dead' | 'pid-reused' | 'stale-heartbeat' | 'corrupt'; previousPid: number | null } }
  | { ok: false; reason: 'legacy-owner'; pid: number }
  | { ok: false; reason: 'mspc-owner'; info: HiveLockInfo }
  // t-562m: bootstrapping the hive's services THREW (openHiveGuarded). t-562t: the lock is KEPT —
  // the services that already started are not lock-gated, so freeing it would admit a second
  // instance beside them. The next attempt RESUMES the remaining steps under it.
  | { ok: false; reason: 'error'; message: string };
