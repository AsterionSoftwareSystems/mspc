/**
 * t-562r: name the main process's stalls.
 *
 * KWin dropped MSPC twice (0.4.6 on 2026-09-13 03:20, 0.4.646 on 2026-09-14 19:03,
 * right after the cutover) with "error in client communication": libwayland-server
 * could not queue events because this process had stopped reading its Wayland
 * socket. Something blocked the event loop, and nothing recorded what or for how
 * long (t-562q).
 *
 * This timer measures its own lateness. A tick due every intervalMs that arrives
 * more than thresholdMs late means the loop was blocked about that long, and it
 * appends { kind: 'main-stall', ms, at } to the hive's log.jsonl (and a line to
 * stdout). `at` is the wall time the loop came back. Lateness is measured on a
 * monotonic clock, so a laptop suspend or an NTP step is not a stall.
 *
 * Known synchronous blockers on this thread: hive.git()'s spawnSync (up to 8 s a
 * call, hive.ts) and the other spawnSync/execFileSync helpers (3-5 s timeouts).
 *
 * It never throws (a sink error is swallowed), it is rate-limited (at most one
 * event per minGapMs; stalls in between are counted into the next event's
 * `suppressed`), and its timer is unref'd so it never keeps a quitting app alive.
 */

export interface StallWatchDeps {
  append: (event: Record<string, unknown>) => void;
  writeStdout?: (line: string) => void;
  /** Monotonic milliseconds (default performance.now). */
  now?: () => number;
  /** Wall-clock milliseconds for `at` (default Date.now). */
  wallNow?: () => number;
  intervalMs?: number;
  thresholdMs?: number;
  minGapMs?: number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (timer: unknown) => void;
  /** t-2159 F10a: the label of whichever named, synchronous beat most recently ran to
   *  completion (or null). The event loop is single-threaded, so the one beat that COULD
   *  have caused a given stall is the last one to finish before this watchdog's own timer
   *  got a turn to fire — there is no ordering to disambiguate. Previously the 46 s stalls
   *  this watchdog found were never attributed to anything (Jim's assessment, F10). */
  currentBeat?: () => string | null;
}

export interface StallWatch {
  /** One timer tick (the timer calls it; tests call it directly). */
  tick(): void;
  stop(): void;
}

export function startStallWatch(deps: StallWatchDeps): StallWatch {
  const now = deps.now ?? (() => performance.now());
  const wallNow = deps.wallNow ?? Date.now;
  const intervalMs = deps.intervalMs ?? 500;
  const thresholdMs = deps.thresholdMs ?? 1000;
  const minGapMs = deps.minGapMs ?? 10_000;
  let last = now();
  let lastLogged = -Infinity;
  let suppressed = 0;

  const tick = (): void => {
    try {
      const t = now();
      const lag = t - last - intervalMs;
      last = t;
      if (lag <= thresholdMs) return;
      if (t - lastLogged < minGapMs) { suppressed++; return; }
      lastLogged = t;
      const event: Record<string, unknown> = { kind: 'main-stall', ms: Math.round(lag), at: wallNow() };
      if (suppressed) { event.suppressed = suppressed; suppressed = 0; }
      try {
        const beat = deps.currentBeat?.();
        if (beat) event.beat = beat;
      } catch { /* attribution must never block the event itself */ }
      try { deps.writeStdout?.(`[main-stall] event loop blocked ~${event.ms} ms`); } catch { /* stdout gone */ }
      try { deps.append(event); } catch { /* hive not up yet */ }
    } catch { /* a watchdog must never throw */ }
  };

  const timer = (deps.setInterval ?? ((fn, ms) => setInterval(fn, ms)))(tick, intervalMs);
  try { (timer as { unref?: () => void }).unref?.(); } catch { /* not a Node timer */ }
  return {
    tick,
    stop: () => { try { (deps.clearInterval ?? ((x) => clearInterval(x as NodeJS.Timeout)))(timer); } catch { /* already gone */ } }
  };
}
