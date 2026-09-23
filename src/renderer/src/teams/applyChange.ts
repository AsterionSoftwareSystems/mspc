/**
 * t-772 — the renderer half of the same fail-open. Pure (no React, no window): given a call to
 * the bridge, say what the operator should be told.
 *
 * Every Teams switch was written as `void window.cth.something(...)`. That does two harmful
 * things at once: the `{ ok: false, error }` the main process took care to return is dropped on
 * the floor, and a REJECTED promise (a handler that threw) becomes an unhandled rejection with no
 * UI consequence at all — the switch simply snaps back, or worse stays where the click put it,
 * with nothing on screen. Both failures end the same way: the operator believes a permission was
 * granted, a peer revoked, or the whole layer turned off, and none of it happened.
 *
 * Callers await this and render `error`. Nothing here decides what the app does — only what it
 * is honest to say.
 */

export type TeamsActionOutcome = { ok: true } | { ok: false; error: string };

function messageOf(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const error = (value as { error?: unknown }).error;
  return typeof error === 'string' && error.trim() ? error : null;
}

export async function applyTeamsAction(run: () => Promise<unknown>, fallback: string): Promise<TeamsActionOutcome> {
  try {
    const reply = await run();
    // A handler that answers `{ ok: false, error }` has already explained itself; anything else
    // truthy (an older channel that returns a record, or nothing at all) is taken as success,
    // which is what those channels have always meant.
    if (reply && typeof reply === 'object' && (reply as { ok?: unknown }).ok === false) {
      return { ok: false, error: messageOf(reply) ?? fallback };
    }
    return { ok: true };
  } catch (e) {
    // The rejection path: `void`-ing this call is what made a thrown handler invisible.
    return { ok: false, error: e instanceof Error && e.message ? e.message : fallback };
  }
}
