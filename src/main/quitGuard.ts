// t-554: a terminal that exits while the app is closing is not archived.
//
// teardownPty archived the agent of every PTY that exited. A normal quit is safe because
// teardownAndQuit's killAll() unhooks the exit handler first, but a scope stop SIGTERMs
// the claude PTYs and main at the same instant: a PTY exit processed before main's signal
// handler runs was archived like a closed tab (restart #31: god and Jim). Here a NATURAL
// exit (one no kill of ours caused) waits a short grace and re-checks: if the app is
// closing by then (or already was), the agent is marked disconnected (t-545), so the next
// launch treats it like any agent that had a terminal open. Deliberate kills never come
// through here and archive at once, as before.

/** Long enough for main's signal handler to run after a shared SIGTERM; short enough that
 *  a real death with the app alive still reads as archived at once to a person. */
export const EXIT_ARCHIVE_GRACE_MS = 1500;

export interface ExitActions {
  archive: (agentId: string) => void;
  disconnect: (agentId: string) => void;
  /** t-554b: is this agent live again (respawned within the grace)? Then it is left alone. */
  isLive?: (agentId: string) => boolean;
}

export interface QuitGuard {
  markClosing(): void;
  isClosing(): boolean;
  onNaturalExit(agentId: string, act: ExitActions): void;
}

export function createQuitGuard(
  setTimer: (fn: () => void, ms: number) => void = (fn, ms) => { setTimeout(fn, ms).unref?.(); }
): QuitGuard {
  let closing = false;
  return {
    markClosing: () => { closing = true; },
    isClosing: () => closing,
    onNaturalExit: (agentId, act) => {
      if (closing) { act.disconnect(agentId); return; }
      setTimer(() => {
        if (closing) act.disconnect(agentId);
        else if (act.isLive?.(agentId)) return; // t-554b: respawned within the grace: live, not archived
        else act.archive(agentId);
      }, EXIT_ARCHIVE_GRACE_MS);
    }
  };
}
