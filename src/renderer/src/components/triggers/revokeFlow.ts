import type { WebhookTrigger } from '@shared/triggers';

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
  list?: WebhookTrigger[] | null;
  error?: string;
}

export interface RevokeOutcome {
  /** What the list should show now. */
  hooks: WebhookTrigger[];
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
export function revokeOutcome(
  shown: readonly WebhookTrigger[],
  id: string,
  reply: WebhookRevokeReply | null | undefined,
  deleted: string,
  failed: string
): RevokeOutcome {
  // A lost call is a failure: we do not know that the endpoint stopped answering,
  // so the row stays exactly as it was.
  if (!reply) return { hooks: [...shown], note: failed, revoked: false };

  // Main hands back what is really persisted, in both outcomes. Adopting it is what
  // puts a survived endpoint back on screen without a second round trip.
  const canonical = Array.isArray(reply.list) ? reply.list : null;

  if (!reply.ok) {
    return { hooks: canonical ?? [...shown], note: reply.error || failed, revoked: false };
  }
  return { hooks: canonical ?? shown.filter((w) => w.id !== id), note: deleted, revoked: true };
}
