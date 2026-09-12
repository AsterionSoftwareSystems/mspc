/**
 * t-526 F6 (Jim's platform audit): permissions are deny-by-default. Before, every
 * permission except the mic was allowed. What the app uses today, enumerated
 * from the renderer (t-526 report):
 *   - 'media': the mic, for Free Flow dictation and the Realtime voice session —
 *     still gated on those features being on, exactly as before;
 *   - 'clipboard-sanitized-write': navigator.clipboard.writeText (Files, Git,
 *     Setup and Add-agent copy buttons).
 * Everything else (geolocation, notifications, midi, hid, serial, …) is refused.
 * Pure (no electron import) so the decision is testable on its own.
 */
export const USED_PERMISSIONS: readonly string[] = ['media', 'clipboard-sanitized-write'];

/** setPermissionRequestHandler. `wantsAudio`: the media request includes audio (or names no type). */
export function allowPermissionRequest(permission: string, micLive: boolean, wantsAudio: boolean): boolean {
  if (permission === 'media') return micLive && wantsAudio;
  return USED_PERMISSIONS.includes(permission);
}

/** setPermissionCheckHandler. */
export function allowPermissionCheck(permission: string, micLive: boolean): boolean {
  if (permission === 'media') return micLive;
  return USED_PERMISSIONS.includes(permission);
}
