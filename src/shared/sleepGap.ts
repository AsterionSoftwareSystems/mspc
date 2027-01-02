/**
 * t-2159 F2a — the machine suspending/locking has its own console.log, but never a
 * log.jsonl event, so a long gap in the floor's activity (god's turn ending with a bare
 * "API Error: Connection lost mid-response", then nothing for hours) looked unexplained from
 * the log alone. Our own ~6h gap (08:02-13:24Z) was exactly this: a Linux suspend, then a
 * hybrid-sleep, neither written anywhere a human or a later beat could read back.
 *
 * Pure so the threshold and the wording god reads are each independently testable; main/index.ts
 * wires these to powerMonitor's suspend/resume listeners and hive.appendLog/hive.send.
 */

/** Below this, a lock-screen/resume blip is routine and not worth a message to god — only a
 *  gap long enough that an in-flight turn plausibly dropped mid-response. */
export const SYSTEM_RESUME_NOTIFY_MS = 5 * 60_000;

/** "2h 31m", "47s" — whichever units the gap actually spans, coarsest first. */
export function describeSleepGap(awayMs: number): string {
  const totalSec = Math.max(0, Math.round(awayMs / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return s > 0 ? `${m}m ${s}s` : `${m}m`;
  return `${s}s`;
}

/** The exact line god reads on resume, once the gap clears SYSTEM_RESUME_NOTIFY_MS. */
export function sleepResumeMessage(awayMs: number): string {
  return `the machine slept ${describeSleepGap(awayMs)}; in-flight turns may have dropped`;
}
