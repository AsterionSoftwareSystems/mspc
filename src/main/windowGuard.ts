/**
 * t-570 guard: losing the window must not take the agents with it.
 *
 * Both deaths of the dev fork (02:30:44, 03:20:44) — and the live 0.4.6's at
 * 03:20:44 — were the app quitting itself: the last window went away WITHOUT a
 * user close (a renderer/GPU death, a programmatic destroy), `window-all-closed`
 * ran `teardownAndQuit()`, every PTY was killed and the app quit (t-569, Jim).
 * The primary window's close intercept only guards a USER close; nothing guarded
 * a window lost any other way.
 *
 * The rules this module decides (index.ts carries them out):
 *   - `window-all-closed`:
 *       macOS              → nothing, as before (the app stays up with no window)
 *       an explicit quit   → the same teardown as today (allowQuit is set by every
 *                            explicit path: the confirm button, Closing Time, an
 *                            OS signal, a relaunch)
 *       no live PTYs       → the same teardown as today (nothing to lose)
 *       live PTYs, no quit → RECREATE the window instead of killing the floor
 *   - a renderer process gone (crashed, OOM, killed …) → RELOAD it, unless the app
 *     is quitting or the renderer exited cleanly.
 * Both recoveries share one budget (default 3 per 10 minutes) so a renderer that
 * keeps dying cannot loop forever. Past the cap the answer is "ask": index.ts
 * shows a visible dialog (reopen / quit and stop the agents) — never a silent kill.
 */

export type AllClosedAction = 'none' | 'teardown' | 'recreate' | 'ask';
export type RendererGoneAction = 'none' | 'reload' | 'ask';

export interface WindowGuardOptions {
  /** Recoveries allowed inside `windowMs` before the guard asks instead. */
  maxRecoveries?: number;
  windowMs?: number;
  now?: () => number;
}

export interface GuardDecision<A> {
  action: A;
  reason: string;
  /** Which recovery this is inside the current window (0 when none is taken). */
  attempt: number;
}

export interface WindowGuard {
  onAllClosed(s: { platform: string; allowQuit: boolean; livePtys: number }): GuardDecision<AllClosedAction>;
  onRendererGone(s: { allowQuit: boolean; reason: string }): GuardDecision<RendererGoneAction>;
  recentRecoveries(): number;
}

export const DEFAULT_MAX_RECOVERIES = 3;
export const DEFAULT_WINDOW_MS = 10 * 60_000;

export function createWindowGuard(o: WindowGuardOptions = {}): WindowGuard {
  const max = o.maxRecoveries ?? DEFAULT_MAX_RECOVERIES;
  const windowMs = o.windowMs ?? DEFAULT_WINDOW_MS;
  const now = o.now ?? Date.now;
  let stamps: number[] = [];

  const recent = (): number => {
    const t = now();
    stamps = stamps.filter((s) => t - s < windowMs);
    return stamps.length;
  };
  const take = (): { ok: boolean; attempt: number } => {
    const n = recent();
    if (n >= max) return { ok: false, attempt: n };
    stamps.push(now());
    return { ok: true, attempt: n + 1 };
  };

  return {
    onAllClosed({ platform, allowQuit, livePtys }) {
      if (platform === 'darwin') return { action: 'none', reason: 'darwin', attempt: 0 };
      if (allowQuit) return { action: 'teardown', reason: 'explicit-quit', attempt: 0 };
      if (livePtys <= 0) return { action: 'teardown', reason: 'no-agents', attempt: 0 };
      const t = take();
      return t.ok
        ? { action: 'recreate', reason: 'window-lost-with-agents', attempt: t.attempt }
        : { action: 'ask', reason: 'recovery-cap', attempt: t.attempt };
    },

    onRendererGone({ allowQuit, reason }) {
      if (allowQuit) return { action: 'none', reason: 'quitting', attempt: 0 };
      if (reason === 'clean-exit') return { action: 'none', reason: 'clean-exit', attempt: 0 };
      const t = take();
      return t.ok
        ? { action: 'reload', reason: `renderer-${reason}`, attempt: t.attempt }
        : { action: 'ask', reason: 'recovery-cap', attempt: t.attempt };
    },

    recentRecoveries: recent
  };
}
