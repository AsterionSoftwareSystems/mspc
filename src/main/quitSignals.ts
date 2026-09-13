/**
 * t-552: an OS signal that means "go away" must run the SAME orderly teardown as
 * "kill all & quit", never hang on the live-PTY close confirmation until the OS
 * SIGKILLs the app.
 *
 * Today a SIGTERM to the fork's main process (an OS shutdown/logout, `systemctl
 * stop`, a plain `kill`) enters app.quit → before-quit, which with live PTYs
 * calls preventDefault and shows the app:closeRequested dialog — nobody is there
 * to answer it, so the process idles until it is SIGKILLed and its agents die
 * without a clean close (seen in restart #30). The fix hands the signal to the
 * same teardownAndQuit() the "kill all & quit" button uses (procTree
 * SIGTERM→grace→SIGKILL, sidecars, analytics flush bounded by will-quit).
 * teardownAndQuit sets `allowQuit`, so the before-quit handler short-circuits
 * and the confirmation is never sent — the user-initiated quits (Cmd-Q, the red
 * button, the menu) still ask, exactly as before.
 *
 * Signals: SIGTERM (shutdown/logout/systemctl stop/kill) and SIGHUP (the
 * controlling terminal vanished) are the core cases. SIGINT (Ctrl-C from a
 * launching terminal) is included too: it is the same "go away" intent, and it
 * still exits cleanly (teardown → quit → will-quit → app.exit), so a terminal
 * that started the app can stop it without stranding agents.
 *
 * POSIX only. Windows has no these signals — Node never delivers them there —
 * so registration is skipped and the confirmation flow is left exactly as it is.
 * Idempotent: a second signal while the first teardown is in flight is ignored.
 */

export const QUIT_SIGNALS = ['SIGTERM', 'SIGHUP', 'SIGINT'] as const;

/** The slice of `process` this needs — narrowed so a test can inject a fake. */
export interface SignalTarget {
  on(signal: NodeJS.Signals, listener: (sig: NodeJS.Signals) => void): unknown;
  off(signal: NodeJS.Signals, listener: (sig: NodeJS.Signals) => void): unknown;
}

export interface QuitSignalDeps {
  /** process.platform — Windows (win32) registers nothing. */
  platform: NodeJS.Platform;
  /** Runs the orderly teardown (index.ts passes teardownAndQuit). Called at
   *  most once, no matter how many quit signals arrive. */
  onQuit: (signal: NodeJS.Signals) => void;
  /** Defaults to the real process; injectable for tests. */
  proc?: SignalTarget;
}

/**
 * Register the quit-signal handlers. Returns a disposer that removes them.
 * On Windows it registers nothing and the disposer is a no-op.
 */
export function installQuitSignals(deps: QuitSignalDeps): () => void {
  if (deps.platform === 'win32') return () => { /* no POSIX signals on Windows */ };
  const proc = deps.proc ?? process;
  let quitting = false;
  const handler = (signal: NodeJS.Signals): void => {
    if (quitting) return; // idempotent: a repeated or second signal does nothing
    quitting = true;
    deps.onQuit(signal);
  };
  for (const sig of QUIT_SIGNALS) proc.on(sig, handler);
  return () => { for (const sig of QUIT_SIGNALS) proc.off(sig, handler); };
}
