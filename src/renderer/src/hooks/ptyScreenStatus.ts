/**
 * t-2113: pure screen -> status classification, factored out of usePtyParser so it can be
 * reused OUTSIDE the mounted-only onData stream.
 *
 * usePtyParser's callback is only wired while a PtyTerminalView for this pty is actually
 * attached (PtyTerminalView.tsx sets `entry.onData` on attach and clears it to `undefined`
 * on detach -- "Detach (but DON'T dispose) the terminal"). The pty keeps running and its
 * xterm buffer keeps filling in the background (terminalPool.ts's onPtyData subscription is
 * taken once per pty, for its whole lifetime, independent of any view), but NOTHING re-reads
 * that buffer to update `agent.status` while no view is mounted for it -- useHive.ts's own
 * comment on the QUIESCE backstop says so directly ("usePtyParser ... only runs for the
 * mounted terminal -- a backgrounded god gets none").
 *
 * The QUIESCE idle-drift backstop (useHive.ts) patches ONE direction of that gap: a 'working'
 * agent whose pty has gone quiet gets flipped to 'idle' from main-process lastOutputAt, with
 * no need for a mounted view. It does nothing for 'waiting'/'blocked': those need POSITIVE
 * evidence from the screen, which silence alone cannot supply, and which nothing re-derives
 * for an unmounted pty.
 *
 * Left unpatched, a background agent's status can be wrong in BOTH directions once its tab
 * has not been the open one for a while:
 *  - stale 'waiting'/'blocked': the real prompt the agent was once waiting on got answered
 *    (by a hook event firing from something else entirely, by the agent itself on its next
 *    turn, by a respawn) but nothing ever re-reads the screen to notice it cleared -- so
 *    canDeliverToAgent (queueDelivery.ts) refuses delivery forever. From the outside this
 *    looks exactly like "stopped typing, inbox backlog climbing, never recovers" -- what the
 *    owner's report calls a background delivery failure is this status never un-sticking.
 *  - missed 'waiting'/'blocked': a REAL approval prompt appears while backgrounded and is
 *    never classified, so status drifts (via the QUIESCE backstop, which only ever watches
 *    for silence) to 'idle' while the screen is actually showing a y/n menu. canDeliverToAgent
 *    then waves the drain through, and it types the next queued message's Enter straight into
 *    that menu: no UserPromptSubmit hook fires (it was not an ordinary prompt), so the outcome
 *    is 'unverified', the draft's tail never leaves the screen (`draftConsumedByScreen`
 *    stays false), the bounded hold releases it anyway (`holdResolution: 'released'`), and the
 *    retry schedule (`retryUnsubmittedEnter`) starts resending a bare Enter into the same menu
 *    every 10s/30s/60s/120s -- repeating, 'unverified', `draftConsumed:false` forever, which is
 *    exactly the log.jsonl shape measured in this card (Ryan/angela, hive/log.jsonl): a nudge
 *    -> deliver-unsubmitted(unverified) -> deliver(unverified, draftConsumed:false,
 *    holdResolution:'released') cycle repeating on a short period with no path to 'submitted',
 *    for as long as the tab stays unvisited.
 *
 * classifyPtyScreen below is the SAME two checks usePtyParser already runs (in the same
 * order: a live turn first, then the approval/question hints), pulled out so the background
 * poll (useHive.ts's bgStatusResync effect) can apply them to a buffer tail read straight from
 * the pool (terminalPool.ts's peekTerminalTail, which is NOT gated on mount) instead of from
 * the onData stream. Both call sites now agree on what counts as "blocked", by construction.
 */

// "Blocked" = Claude is genuinely waiting on the user. Match only real prompts (the approval
// menu / a yes-no question). Do NOT match the bare word "permission": the TUI footer always
// shows "bypass permissions on (shift+tab to cycle)", which would otherwise flag a busy agent
// as blocked on every repaint.
export const BLOCK_HINTS = [
  /Do you want to proceed/i,
  /❯\s*\d+\.\s*Yes/i, // numbered approval menu, cursor on "1. Yes"
  /Yes, and don't ask again/i,
  /\(y\/n\)/i,
  /\[y\/n\]/i
];

export type PtyScreenClass = 'working' | 'waiting' | 'blocked' | 'idle';

/** `isGod` picks 'blocked' vs 'waiting' the same way usePtyParser does: only the god agent
 *  talks to the human, so only it is truly "blocked" (needs you); a sub-agent at the same
 *  prompt is autonomous and reads as 'waiting'. */
export function classifyPtyScreen(text: string, isGod: boolean): PtyScreenClass {
  if (!text.trim()) return 'idle';
  // The "esc to interrupt" footer is only shown while a turn is in progress.
  if (/esc to interrupt/i.test(text)) return 'working';
  const recent = text.slice(-400);
  if (BLOCK_HINTS.some((re) => re.test(recent))) return isGod ? 'blocked' : 'waiting';
  return 'idle';
}

export interface ScreenResyncDecision {
  status: 'waiting' | 'blocked' | 'idle';
  /** Whether to clear a (possibly stale) `blockReason`. Only true when lifting a hold this
   *  function itself did not set (clearing the god banner once the prompt it described is
   *  genuinely gone). */
  clearBlockReason: boolean;
}

/** t-2113: given the CURRENT stored status and a fresh classification of the live screen,
 *  decide whether status needs correcting -- in EITHER direction -- or null when the two
 *  already agree (the common case: no update, no churn).
 *
 *  Deliberately narrow: this only ever moves status into or out of 'waiting'/'blocked'. It
 *  never touches 'working' <-> 'idle' on its own (the QUIESCE backstop already owns that
 *  transition from pty silence, and duplicating it here from a coarser, polled screen read
 *  would just race it) and it never fires while `screenClass` is 'working' (a model mid-turn,
 *  streaming prose with no fresh tool line, reads as 'working' here too -- see
 *  classifyPtyScreen -- and a turn in progress is not evidence the earlier prompt is gone).
 */
export function resyncBlockStatus(
  status: string,
  screenClass: PtyScreenClass
): ScreenResyncDecision | null {
  const screenBlocked = screenClass === 'waiting' || screenClass === 'blocked';
  if (screenBlocked) {
    // A real prompt is on screen right now and status does not already say so -- the
    // missed-block direction (a queued delivery would otherwise answer this prompt instead
    // of submitting its own text).
    return status === screenClass ? null : { status: screenClass, clearBlockReason: false };
  }
  const storedBlocked = status === 'waiting' || status === 'blocked';
  // Only lift on a SETTLED read ('idle'): 'working' means a turn looks live right now, which
  // is not evidence the prompt this status was set for has actually been answered.
  if (storedBlocked && screenClass === 'idle') {
    return { status: 'idle', clearBlockReason: true };
  }
  return null;
}

export interface AgentTickInput {
  id: string;
  ptyId?: string;
  status: string;
  isGod?: boolean;
}

export interface TickDecision {
  id: string;
  decision: ScreenResyncDecision;
}

/** t-2113 (Kelly's review, KB5): the useHive.ts background poll's per-agent loop, pulled out
 *  pure so WHICH agents get re-checked each tick -- not just resyncBlockStatus's own math --
 *  is directly testable. The mutant Kelly found on the inline loop
 *  (`if (!a.ptyId) continue;` -> `if (!a.ptyId || a.status !== 'idle') continue;`) changes
 *  nothing resyncBlockStatus can see from the inside: it skips calling
 *  classifyPtyScreen/resyncBlockStatus AT ALL for any agent not currently 'idle' -- exactly
 *  the STALE 'waiting'/'blocked' agents the missed-direction fix exists to lift. 212 existing
 *  tests (t591b, t532, every fleet.json test) stayed green under that mutant because none of
 *  them drove this loop directly, only resyncBlockStatus's pure math in isolation; this does. */
export function tick(
  agents: AgentTickInput[],
  peek: (ptyId: string) => string
): TickDecision[] {
  const out: TickDecision[] = [];
  for (const a of agents) {
    if (!a.ptyId) continue;
    const decision = resyncBlockStatus(a.status, classifyPtyScreen(peek(a.ptyId), !!a.isGod));
    if (decision) out.push({ id: a.id, decision });
  }
  return out;
}
