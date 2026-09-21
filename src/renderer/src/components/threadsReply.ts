/**
 * t-774 (1) — a thread reply that fails must not take the user's words with it.
 *
 * `ThreadsPanel.sendReply` was:
 *
 *     await window.cth.hiveSend({ ... }, 'human');
 *     setDrafts(d => ({ ...d, [last.conversation]: '' }));
 *
 * `hiveSend` RESOLVES `{ ok, error? }` — it does not throw when the send is refused. So
 * on a refusal the clear ran anyway: the reply was never delivered AND what the user
 * typed was erased, with nothing on screen to say either had happened. The one thing a
 * text box must never do on an error path is destroy the text.
 *
 * (The rejecting case was no better: an unhandled rejection, draft kept by accident, and
 * still silent. Both shapes have to reach the same visible message — the t-769 lesson.)
 *
 * The rule is one line and it is the whole module: ONLY A CONFIRMED SEND MAY CLEAR THE
 * DRAFT. Everything else leaves draft state untouched and says why.
 *
 * RYAN H1, and the reason this module no longer handles the drafts map at all: my first
 * version took the whole map as an argument and handed a new one back, which the caller
 * wrote into state. That map was captured BEFORE the await. A send that took two seconds
 * and then failed would restore every draft to what it had been two seconds ago —
 * wiping edits made meanwhile in this conversation AND in every other one. The old
 * fire-and-forget code got that right by accident, with a functional setter, and my
 * "fix" was a regression on the promise it was making. A helper test with an unchanged
 * input cannot see a stale closure; only the caller's timing can, which is why the fix
 * is a shape that makes the mistake unavailable rather than a rule to remember.
 */

/** What `window.cth.hiveSend` resolves. `null` means the call itself was lost — the
 *  bridge rejected, or main is gone — which is a failure, never a success. */
export interface HiveSendReply {
  ok: boolean;
  error?: string;
}

export interface ReplyOutcome {
  /** Empty when there is nothing to report; otherwise the reason, ready to render. */
  note: string;
  sent: boolean;
}

export function replyOutcome(
  reply: HiveSendReply | null,
  /** Copy for a refusal that gave no reason of its own. */
  fallbackCopy: string
): ReplyOutcome {
  if (reply && reply.ok) return { note: '', sent: true };
  return { note: reply?.error || fallbackCopy, sent: false };
}

/**
 * The updater for a CONFIRMED send: clears one conversation's draft, and only if it is
 * still, character for character, the text that was sent.
 *
 * Returning an updater rather than a new map is the point — it runs against whatever
 * state React holds at the moment it is applied, not against a snapshot from before the
 * await. And the equality check is not belt-and-braces: a user who starts typing the
 * NEXT reply while the previous one is in flight would otherwise have that new text
 * deleted by the old send's success.
 */
export function clearSubmitted(conversation: string, submitted: string) {
  return (drafts: Record<string, string>): Record<string, string> => {
    if ((drafts[conversation] ?? '') !== submitted) return drafts;
    return { ...drafts, [conversation]: '' };
  };
}
