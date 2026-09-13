/**
 * t-562c (Nicolás: "it's technically an update of this one to the newer one; everything else
 * should stay the same"). The PACKAGED app is an in-place update of the installed 0.4.6, so it
 * takes 0.4.6's identity: the app name 'munder-difflin' and its folder ~/.config/munder-difflin.
 * That keeps the same config.json, harness.db, secrets (safeStorage is labelled by the app
 * name) and single-instance lock, so the new app and the old one can never run at once.
 *
 * A dev run (`npm run dev`, the tests: not packaged) keeps the isolated 'msp-company' (t-377),
 * so working on the fork never touches the live app's folder. MSPC_ISOLATED_USERDATA=1 keeps
 * a packaged probe build isolated too.
 */

/** 0.4.6's app name, and the name of its folder under ~/.config. */
export const UPSTREAM_APP_NAME = 'munder-difflin';
/** The fork's isolated name for dev and probe runs (t-377). */
export const ISOLATED_APP_NAME = 'msp-company';

export function resolveAppIdentity(
  isPackaged: boolean,
  env: Record<string, string | undefined>
): { name: string; isolated: boolean } {
  if (!isPackaged || env.MSPC_ISOLATED_USERDATA === '1') return { name: ISOLATED_APP_NAME, isolated: true };
  return { name: UPSTREAM_APP_NAME, isolated: false };
}
