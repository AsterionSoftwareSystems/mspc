/**
 * Copy that names an OS-specific thing — a key, an app, a settings pane — is
 * split per platform, never neutralised (t-437): a neutral sentence does not
 * lie, but it does not help either. Same pattern `f34697f` set for
 * `onboarding.permissions.stayAwakeDesc{Mac,Windows,Linux}`. The key a caller
 * builds is `<base><variant>`, so every variant must exist in every locale —
 * `test/platform-copy.test.cjs` pins that.
 */
export type OsVariant = 'Mac' | 'Windows' | 'Linux';

export function osVariant(platform: string = window.cth.platform): OsVariant {
  return platform === 'darwin' ? 'Mac' : platform === 'win32' ? 'Windows' : 'Linux';
}

/**
 * The hold-to-talk key (`freeflow/holdOption.ts`): Option on a Mac, where both
 * Options arm; Alt on Windows and Linux, where the LEFT Alt always arms and the
 * right one only on layouts without AltGr. Two variants, not three: the key and
 * its caveat read the same on Windows and Linux.
 */
export type HoldKeyVariant = 'Mac' | 'Alt';

export function holdKeyVariant(platform: string = window.cth.platform): HoldKeyVariant {
  return platform === 'darwin' ? 'Mac' : 'Alt';
}
