import type { WebhookTrigger } from '../shared/triggers';

/**
 * t-771 — REVOKING AN ENDPOINT IS A SECURITY ACTION, so it may never report a
 * success it did not achieve.
 *
 * The old handler did `writeConfig(...)` and then `reconcileWebhookServer()`, and
 * let both throw at the caller. A failed write therefore left the endpoint LIVE
 * while every UI path removed the row anyway — the operator believed a leaked URL
 * was dead and it was still answering. The failure that matters here is not "the
 * file did not change", it is "the endpoint still accepts calls".
 *
 * So the decision lives here, away from `index.ts`, with its three effects passed
 * in: the answer can be driven through a write that really throws, which is the
 * only way to test a fail-open. A source-level assertion cannot fail for a path
 * that is open (t-769 escaped exactly that way).
 *
 * Two distinct ways to not land, and both must report failure:
 *   - the config write throws       → nothing was persisted, the endpoint lives;
 *   - the server reconcile throws   → the config forgot it, but the process kept
 *     serving it. This one is the more dangerous of the two, because on disk it
 *     looks done.
 * In both cases the list handed back is the one that is REALLY persisted, so a UI
 * that adopts our answer shows the endpoint that is really there.
 */
export interface WebhookRevokeDeps {
  /** The endpoints as persisted right now. */
  readTriggers(): WebhookTrigger[];
  /** Persist the new list. May throw (disk full, EACCES, a validating writer). */
  writeTriggers(list: WebhookTrigger[]): void;
  /** Re-point the live server at the persisted list. May throw. */
  reconcile(): void;
}

export interface WebhookRevokeResult {
  /** True only when the endpoint is both forgotten AND no longer served. */
  ok: boolean;
  /** What is actually persisted now — never the optimistic list on failure. */
  list: WebhookTrigger[];
  /** Present whenever `ok` is false; safe to show to the operator. */
  error?: string;
}

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function revokeWebhook(deps: WebhookRevokeDeps, rawId: unknown): WebhookRevokeResult {
  // Normalised for the type's sake, not for safety: the id is only compared with `!==`
  // against string ids below, so a non-string already fails to match. Kept deliberately,
  // and deliberately NOT claimed as a guard — no test can turn red for its removal.
  const id = typeof rawId === 'string' ? rawId : '';
  const next = deps.readTriggers().filter((t) => t.id !== id);

  try {
    deps.writeTriggers(next);
  } catch (e) {
    // Nothing was persisted, so the endpoint is still configured and still served.
    // Reconciling here is not a retry of the revoke: it re-points the live server at
    // what is really on disk, so the process cannot be left serving something else.
    try {
      deps.reconcile();
    } catch {
      /* the write already failed; the reconcile's own failure adds nothing to report */
    }
    return { ok: false, list: deps.readTriggers(), error: `the endpoint is still live: ${reason(e)}` };
  }

  try {
    deps.reconcile();
  } catch (e) {
    // Persisted but still being served — the worst shape, because a later read of
    // the config agrees it is gone. Report the truth: it still answers.
    return {
      ok: false,
      list: deps.readTriggers(),
      error: `the endpoint was removed from the configuration but is still being served: ${reason(e)}`
    };
  }

  return { ok: true, list: next };
}
