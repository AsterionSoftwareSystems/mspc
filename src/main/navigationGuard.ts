/**
 * t-526 F3 (Jim's platform audit): the app never navigates its own window
 * legitimately, so a renderer-initiated navigation is allowed only inside the
 * app's own page — the dev server's origin, or the packaged index.html itself.
 * Anything else (a plain <a href> left to its default, a `location =`) is
 * cancelled. External links are not this module's job: they already go to the
 * OS browser through the scheme-checked setWindowOpenHandler / openExternal.
 * Pure (no electron import) so the decision is testable on its own.
 */
export function isInAppNavigation(target: string, current: string): boolean {
  let t: URL;
  let c: URL;
  try {
    t = new URL(target);
    c = new URL(current);
  } catch {
    return false; // unparseable, or no page loaded yet: not provably in-app
  }
  // file:// has an opaque origin ('null' for every file), so compare the page itself.
  if (t.protocol === 'file:' || c.protocol === 'file:') return t.protocol === c.protocol && t.pathname === c.pathname;
  return t.origin === c.origin;
}
