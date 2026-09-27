export interface TerminalRecoveryState {
  initialRedrawRequested: boolean;
  webglRecoveryPending: boolean;
  pendingRedrawTimer: ReturnType<typeof setTimeout> | null;
}

export function createTerminalRecoveryState(): TerminalRecoveryState {
  return { initialRedrawRequested: false, webglRecoveryPending: false, pendingRedrawTimer: null };
}

/** React key for one disposable xterm instance attached to a stable PTY id. */
export function terminalInstanceKey(ptyId: string, generation = 0): string {
  return `${ptyId}:${generation}`;
}

/** Accept output from the current string protocol and the short-lived replay
 * protocol so a renderer hot reload stays usable until the app next exits. */
export function normalizePtyChunk(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'data' in value) {
    const data = (value as { data?: unknown }).data;
    if (typeof data === 'string') return data;
  }
  return '';
}

/** Request exactly one redraw after the renderer has subscribed to PTY output.
 *
 *  The latch is only set once the redraw has actually SUCCEEDED. It used to be
 *  set up front, before the fire-and-forget IPC resolved — so a redraw that
 *  failed or raced left a terminal that had already consumed its one chance,
 *  with no output to repaint it and no retry path. That is a blank pane with a
 *  perfectly healthy pty behind it. A rejected redraw now leaves the latch clear
 *  so the next attach tries again. */
export function requestInitialPtyRedraw(
  state: TerminalRecoveryState,
  requestRedraw: () => void | Promise<unknown>
): boolean {
  if (state.initialRedrawRequested) return false;
  // Set before awaiting so two attaches in the same tick can't both fire; a
  // failure clears it again below.
  state.initialRedrawRequested = true;
  try {
    const result = requestRedraw();
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      void (result as Promise<unknown>).catch(() => {
        state.initialRedrawRequested = false;
      });
    }
  } catch {
    state.initialRedrawRequested = false;
  }
  return true;
}

/** t-876/O1: Ink (the pty's TUI) repaints for a NEW row/col count only once it
 *  processes the SIGWINCH a resize sends — while busy (streaming, a stall) it
 *  keeps drawing its OLD frame, leaving blank rows at the foot (grew) or a
 *  clipped last row (shrank) until its next real output happens to land. This
 *  schedules a same-size `redrawPty` (a resize with unchanged geometry, purely
 *  to force another SIGWINCH) shortly after a fit that actually changed the
 *  grid, giving Ink a nudge even when no new output arrives on its own.
 *
 *  Debounced, unlike `requestInitialPtyRedraw`'s one-shot-forever latch above:
 *  a fit that lands mid-wait just reschedules, so dragging the composer's
 *  resize handle (many fits in a row) queues at most one poke, not one per
 *  frame. Deliberately does NOT also fire on the next output chunk: real
 *  output already makes Ink repaint at its current size on its own, so a
 *  forced redraw on top of that would just push a redundant frame into the
 *  scrollback for no visible gain — the risk this function's own callers are
 *  told to avoid. */
export function schedulePtyRedraw(
  state: TerminalRecoveryState,
  requestRedraw: () => void | Promise<unknown>,
  delayMs = 200
): void {
  if (state.pendingRedrawTimer) clearTimeout(state.pendingRedrawTimer);
  state.pendingRedrawTimer = setTimeout(() => {
    state.pendingRedrawTimer = null;
    try { void requestRedraw(); } catch { /* best-effort poke; never throws to the caller */ }
  }, delayMs);
}

/** Cancel a pending poke from `schedulePtyRedraw` — call on unmount/detach so a
 *  stale timer never fires a redraw for a pty whose view is already gone. */
export function cancelPtyRedraw(state: TerminalRecoveryState): void {
  if (state.pendingRedrawTimer) {
    clearTimeout(state.pendingRedrawTimer);
    state.pendingRedrawTimer = null;
  }
}

/** Wait two paint frames after WebGL disposal so the DOM renderer can repaint.
 *
 *  `recover` reports whether it actually repainted. When it could not (the host
 *  is detached or still unsized), the pending flag is cleared AND the caller
 *  keeps its needs-repaint marker, so a later attach can schedule another
 *  attempt. Clearing the flag unconditionally before the repaint was confirmed
 *  is what made the blank terminal recover "sometimes" — whether a later resize
 *  happened to rebuild the renderer was pure luck. */
export function scheduleWebglRecovery(
  state: TerminalRecoveryState,
  requestFrame: (cb: () => void) => void,
  recover: () => void
): boolean {
  if (state.webglRecoveryPending) return false;
  state.webglRecoveryPending = true;
  requestFrame(() => requestFrame(() => {
    state.webglRecoveryPending = false;
    recover();
  }));
  return true;
}
