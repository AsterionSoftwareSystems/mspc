/**
 * t-752: name the synchronous main-thread work that takes long, by handler.
 *
 * mainStall.ts says HOW LONG the loop was blocked; nothing said WHAT was running (t-748: an 86 s
 * startup freeze took a replay to pin on `telemetry:snapshot`). `timedSync` wraps a handler that runs
 * synchronously on the main thread and appends `{ kind: 'ipc-slow', channel, ms }` to the hive log
 * when it took more than `thresholdMs` (500 by default), so the next stall arrives with its cause.
 *
 * It only measures: the handler's result, and its exception, pass through untouched, and a failing sink
 * is swallowed. No electron import, so it is testable as a plain Node module.
 */

export const IPC_SLOW_MS = 500;

export interface TimedSyncDeps {
  append: (event: Record<string, unknown>) => void;
  /** Monotonic milliseconds (default performance.now). */
  now?: () => number;
  thresholdMs?: number;
}

export function timedSync<T>(channel: string, fn: () => T, deps: TimedSyncDeps): T {
  const now = deps.now ?? (() => performance.now());
  const started = now();
  try {
    return fn();
  } finally {
    try {
      const ms = now() - started;
      if (ms > (deps.thresholdMs ?? IPC_SLOW_MS)) deps.append({ kind: 'ipc-slow', channel, ms: Math.round(ms) });
    } catch { /* the log is best-effort; never let it change what the handler returns or throws */ }
  }
}
