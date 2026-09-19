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

// t-751 (t-749 cut b, t-729 #5): a PTY that exits on its own this soon after its spawn is a
// start that FAILED, not a tab someone closed. Archiving it after the grace hid the failure:
// three Codex agents archived themselves ~99 s into every launch and read as closed. It is
// left DISCONNECTED instead, with the cause on its card, and a respawn brings it back.
// Measured deaths ran 65-117 s after spawn (t-749 §2); five minutes leaves room for a slow boot.
export const FAILED_START_MS = 5 * 60_000;

export interface ExitActions {
  archive: (agentId: string) => void;
  disconnect: (agentId: string) => void;
  /** t-554b: is this agent live again (respawned within the grace)? Then it is left alone. */
  isLive?: (agentId: string) => boolean;
  /** t-751: a natural exit `ageMs` after the spawn, under FAILED_START_MS: disconnected with its cause, not archived. */
  failedStart?: (agentId: string, ageMs: number) => void;
}

export interface QuitGuard {
  markClosing(): void;
  isClosing(): boolean;
  /** `ageMs`: how long the exiting PTY had lived since its spawn (undefined = unknown: archived as before). */
  onNaturalExit(agentId: string, act: ExitActions, ageMs?: number): void;
}

export function createQuitGuard(
  setTimer: (fn: () => void, ms: number) => void = (fn, ms) => { setTimeout(fn, ms).unref?.(); }
): QuitGuard {
  let closing = false;
  return {
    markClosing: () => { closing = true; },
    isClosing: () => closing,
    onNaturalExit: (agentId, act, ageMs) => {
      if (closing) { act.disconnect(agentId); return; }
      setTimer(() => {
        if (closing) act.disconnect(agentId);
        else if (act.isLive?.(agentId)) return; // t-554b: respawned within the grace: live, not archived
        else if (act.failedStart && isFailedStart(ageMs)) act.failedStart(agentId, ageMs as number);
        else act.archive(agentId);
      }, EXIT_ARCHIVE_GRACE_MS);
    }
  };
}

/** t-751: did a PTY that lived `ageMs` die as a failed start? Unknown age is not one (archived as before). */
export function isFailedStart(ageMs: number | undefined): boolean {
  return typeof ageMs === 'number' && Number.isFinite(ageMs) && ageMs >= 0 && ageMs < FAILED_START_MS;
}
