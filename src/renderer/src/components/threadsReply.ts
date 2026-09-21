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
 * DRAFT. Everything else keeps it exactly as typed and says why.
 */

/** What `window.cth.hiveSend` resolves. `null` means the call itself was lost — the
 *  bridge rejected, or main is gone — which is a failure, never a success. */
export interface HiveSendReply {
  ok: boolean;
  error?: string;
}

export interface ReplyOutcome {
  /** The drafts map to apply. On failure it is the one that came in, untouched. */
  drafts: Record<string, string>;
  /** Empty when there is nothing to report; otherwise the reason, ready to render. */
  note: string;
  sent: boolean;
}

export function replyOutcome(
  drafts: Record<string, string>,
  conversation: string,
  reply: HiveSendReply | null,
  /** Copy for a refusal that gave no reason of its own. */
  fallbackCopy: string
): ReplyOutcome {
  if (reply && reply.ok) {
    return { drafts: { ...drafts, [conversation]: '' }, note: '', sent: true };
  }
  // Identity on the map, not a copy: nothing about a failed send should touch any
  // draft, including this one. A caller that stores the result still has the same text.
  return { drafts, note: reply?.error || fallbackCopy, sent: false };
}
