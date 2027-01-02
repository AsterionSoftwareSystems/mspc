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
  /** t-2159 F10a: whichever named, synchronous beat most recently ran to completion (or
   *  null), with `endedAt` and `ms` on the SAME clock as `now` above (monotonic). The event
   *  loop is single-threaded, so only a beat that both ENDED inside the stalled window and
   *  took a real fraction of it is plausibly the cause — one that finished long before the
   *  window even opened is just the most recent name on file, not evidence (Jim's review on
   *  PR #7: the bare-label version blamed exactly that). See `tick()` for the qualification. */
  currentBeat?: () => { label: string; endedAt: number; ms: number } | null;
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
      const windowStart = last;
      const lag = t - windowStart - intervalMs;
      last = t;
      if (lag <= thresholdMs) return;
      if (t - lastLogged < minGapMs) { suppressed++; return; }
      lastLogged = t;
      const event: Record<string, unknown> = { kind: 'main-stall', ms: Math.round(lag), at: wallNow() };
      if (suppressed) { event.suppressed = suppressed; suppressed = 0; }
      try {
        const beat = deps.currentBeat?.();
        if (deps.currentBeat) {
          // t-2159 F10a (Jim's review on PR #7): a beat only qualifies if it ended INSIDE the
          // stalled window (not some earlier tick's leftover label) AND its own duration covers
          // at least about half the stall — a 5 ms beat that happened to finish during a 46 s
          // gap did not cause the 46 s. Anything short of that is 'unattributed', not a guess.
          event.beat = beat && beat.endedAt >= windowStart && beat.endedAt <= t && beat.ms >= lag / 2
            ? beat.label : 'unattributed';
        }
      } catch { event.beat = 'unattributed'; }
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
