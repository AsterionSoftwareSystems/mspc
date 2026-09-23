import type { WebhookTriggerView } from '@shared/triggers';

/**
 * t-771 — what the UI does with main's answer to a revoke.
 *
 * Both screens that revoke a webhook (the Triggers section and Settings →
 * Connections) used to drop the row whichever way the call went: one adopted the
 * canonical list only `if (canonical)` and got `null` on failure, the other removed
 * it unconditionally with a comment explaining that the next open would re-read. A
 * row that disappears is the operator's evidence that the URL is dead, so on a
 * failed revoke both were showing evidence of something that had not happened.
 *
 * The rule is the one CommandCenterPanel already uses for a failed optimistic edit:
 * when the write did not land, reconcile the UI with the persisted truth instead of
 * keeping the optimistic guess. Here the persisted truth arrives in the same reply,
 * so no second read is needed.
 *
 * Extracted so the failure path can be driven for real. It is a pure function of
 * (what we showed, what main answered), which is why it can be tested without a DOM.
 */
export interface WebhookRevokeReply {
  ok: boolean;
  list?: WebhookTriggerView[] | null;
  error?: string;
}

export interface RevokeOutcome {
  /** What the list should show now. */
  hooks: WebhookTriggerView[];
  /** A message for the operator, or '' to clear the note. */
  note: string;
  /** True when the endpoint is really gone — the only case that may read as success. */
  revoked: boolean;
}

/**
 * @param shown    the rows on screen before the click (NOT the optimistic result)
 * @param id       the endpoint the operator asked to revoke
 * @param reply    main's answer, or null/undefined if the call itself was lost
 * @param deleted  copy for the success note
 * @param failed   copy for a failure that carried no message of its own
 */
/**
 * The canonical siblings, with the row we are still showing put back if the reply
 * dropped it. Position is preserved so a pending row does not jump to the end
 * between one failed retry and the next.
 */
function keepTarget(
  canonical: readonly WebhookTriggerView[],
  shown: readonly WebhookTriggerView[],
  id: string
): WebhookTriggerView[] {
  if (canonical.some((w) => w.id === id)) return [...canonical];
  const target = shown.find((w) => w.id === id);
  if (!target) return [...canonical];
  const at = shown.findIndex((w) => w.id === id);
  const out = [...canonical];
  out.splice(Math.min(at, out.length), 0, target);
  return out;
}

export function revokeOutcome(
  shown: readonly WebhookTriggerView[],
  id: string,
  reply: WebhookRevokeReply | null | undefined,
  deleted: string,
  failed: string
): RevokeOutcome {
  // A lost call is a failure: we do not know that the endpoint stopped answering,
  // so the row stays exactly as it was.
  if (!reply) return { hooks: [...shown], note: failed, revoked: false };

  // Main hands back the list it believes in, in both outcomes. Adopting it is what
  // keeps the two screens agreeing without a second round trip.
  const canonical = Array.isArray(reply.list) ? reply.list : null;

  if (!reply.ok) {
    // Ryan R2 (MED): ONLY a confirmed success may take the row away. Main rebuilds
    // its answer from the state before THIS attempt, so on a second consecutive
    // failure the endpoint is already off disk and drops out of the reply — and
    // adopting that verbatim would delete the one row the operator needs in order
    // to retry. So we merge: the canonical siblings, plus the target we are still
    // showing. Nothing is re-persisted for display; this is a screen decision about
    // a revoke that has not finished, which is exactly where it belongs.
    return { hooks: keepTarget(canonical ?? [...shown], shown, id), note: reply.error || failed, revoked: false };
  }
  return { hooks: canonical ?? shown.filter((w) => w.id !== id), note: deleted, revoked: true };
}
