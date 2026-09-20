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
 *   - the server reconcile throws   → the config forgot it and authorization WAS
 *     withdrawn (the id map is rebuilt before any teardown), but the teardown did
 *     not complete, so we cannot say the endpoint is gone. Dangerous because on
 *     disk it looks done. Ryan R2: do not overstate this as "still being served" —
 *     his close-failure probe shows the secret is already refused at that point.
 *     What is unknown is the cleanup, not the authorization.
 * In both cases the list handed back is the one that is really SERVED — which is the
 * persisted list when the write failed, and the persisted list plus the endpoint we
 * could not stop when the reconcile failed. Persisted and live are different
 * questions, and a UI that adopts the wrong one hides an endpoint that still answers.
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
  /** What should be shown now — never the optimistic list on failure. This is the
   *  SERVED view, which is the persisted list when the write failed, and the
   *  persisted list plus the endpoint whose teardown did not finish when the
   *  reconcile failed. (Was documented as "actually persisted"; that went stale
   *  when the two stopped being the same question — Ryan R2.) */
  list: WebhookTrigger[];
  /** Present whenever `ok` is false; safe to show to the operator. */
  error?: string;
}

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * What must still be SHOWN after a write that landed and a reconcile that did not:
 * everything the config now keeps, plus the endpoint we failed to take out of the
 * server. Persisted and live are different questions, and after this failure they
 * have different answers — a caller that shows the persisted list would tell the
 * operator a live endpoint is gone.
 */
function stillServed(
  before: readonly WebhookTrigger[],
  persisted: readonly WebhookTrigger[],
  id: string
): WebhookTrigger[] {
  const target = before.find((t) => t.id === id);
  if (!target || persisted.some((t) => t.id === id)) return [...persisted];
  // Put it back where it was, so the row does not jump to the end of the list.
  const at = before.findIndex((t) => t.id === id);
  const out = [...persisted];
  out.splice(Math.min(at, out.length), 0, target);
  return out;
}

export function revokeWebhook(deps: WebhookRevokeDeps, rawId: unknown): WebhookRevokeResult {
  // Normalised for the type's sake, not for safety: the id is only compared with `!==`
  // against string ids below, so a non-string already fails to match. Kept deliberately,
  // and deliberately NOT claimed as a guard — no test can turn red for its removal.
  const id = typeof rawId === 'string' ? rawId : '';
  const before = deps.readTriggers();
  const next = before.filter((t) => t.id !== id);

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
    // Forgotten by the config, refused by the server (authorization is withdrawn
    // before any teardown), but not cleanly shut down — so "gone" is exactly what
    // we cannot claim. The dangerous part is that a later read of the config agrees
    // it is gone, which is why this has to be reported rather than assumed.
    //
    // Ryan H2: the list here may NOT be the persisted one. The write landed, so the
    // config has already forgotten this endpoint, and handing that back would take
    // the row off the screen — hiding the very endpoint that is still dispatching.
    // What the operator needs to see is what is LIVE, so the target stays in the
    // list until something actually stops serving it.
    return {
      ok: false,
      list: stillServed(before, next, id),
      error: `the endpoint no longer accepts its secret, but the server did not shut down cleanly, so it cannot be confirmed gone: ${reason(e)}`
    };
  }

  return { ok: true, list: next };
}
