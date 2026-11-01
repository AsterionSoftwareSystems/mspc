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
  /** t-2085 M2: boot-relative facts about the holder, so a later reclaim decision needs no clock.
   *  `startedTicks` is /proc field 22 for the holder's pid and `bootId` is this boot's id; both are
   *  Linux-only and both are ABSENT on every lock written before 0.4.677, which is why the decision
   *  falls back to the heartbeat when they are missing instead of guessing. */
  startedTicks?: number;
  bootId?: string;
  /** t-2093: seconds since boot at the last beat, written beside `heartbeatAt`. OPTIONAL, and
   *  meaningless on its own: it may only be compared against a reader's own `os.uptime()` when both
   *  sides carry a `bootId` and the two AGREE, because a count since boot taken in another boot is
   *  not a smaller number, it is a different origin (the K3 lesson). Absent on every lock written
   *  before 0.4.677 and on any host where `os.uptime()` throws, which is why the decision falls
   *  back to `heartbeatAt` rather than inventing a verdict.
   *
   *  It exists because `heartbeatAt` is WALL CLOCK on both sides of the staleness subtraction, so a
   *  clock step decides liveness: stepped backward, a dead holder looks fresh for ever and the hive
   *  freezes until someone deletes owner.lock by hand; stepped forward, a LIVE holder reads as stale
   *  and its lock is stolen. A count since boot cannot be stepped. */
  heartbeatBootS?: number;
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
