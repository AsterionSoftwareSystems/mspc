import type { WebhookEndpoint } from './webhook';

/**
 * t-771 (Ryan H1) — the ORDER in which a revoke reaches the live server, and what a
 * failed teardown is allowed to claim.
 *
 * This used to sit inline in index.ts, which is why it went unpinned: the decision
 * was unreachable from a test, so nothing could fail when the order was wrong. Both
 * rules below are security-relevant, so they live where a test can drive them:
 *
 *  1. AUTHORIZATION IS WITHDRAWN FIRST. `setEndpoints` rebuilds the id map wholesale,
 *     so a revoked id stops resolving on the very next request. Doing that before the
 *     best-effort stop means a close that fails cannot leave the old secret
 *     dispatching — the socket may outlive us, but it serves nothing.
 *  2. A STOP THAT FAILED IS NOT A STOP. The handle is kept (it is the only way back
 *     to that socket) and the failure is handed to the caller, so no revoke reports
 *     success over a server that may still be listening.
 */
export interface ReconcileDeps {
  /** The endpoints that should be served right now. */
  endpoints(): WebhookEndpoint[];
  /** The live server, or null when nothing is running. */
  server(): { setEndpoints(list: WebhookEndpoint[]): void } | null;
  /** Tear the server down. Throws if the socket did not close. */
  stop(): void;
  /** Bring a server up for a list that is no longer empty. */
  start(): void;
}

export function reconcileWebhooks(deps: ReconcileDeps): void {
  const list = deps.endpoints();

  // (1) first, always — even on the path that is about to stop the server.
  deps.server()?.setEndpoints(list);

  if (list.length === 0) { deps.stop(); return; }
  if (deps.server()) return; // already re-pointed above
  deps.start();
}

/**
 * Stop a server and say what to keep. Returns the handle the caller should hold
 * afterwards — null once the socket really closed, the SAME handle when it did not —
 * and the failure, for a caller that must not report success.
 *
 * Shaped as a return rather than a throw because the caller has to update its handle
 * either way; a throw invites exactly the `catch` that swallowed this before.
 */
export function stopServing<T>(server: T | null, stop: (s: T) => void): { handle: T | null; error?: unknown } {
  if (!server) return { handle: null };
  try {
    stop(server);
  } catch (error) {
    return { handle: server, error };
  }
  return { handle: null };
}
