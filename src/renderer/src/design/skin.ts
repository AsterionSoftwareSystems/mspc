/**
 * App-wide SKIN — a second set of values for the same `--cth-*` tokens.
 *
 * `office` is the pixel look this app has always had and is the DEFAULT;
 * `professional` is a denser, dark-first look for people using the app as a
 * tool rather than as an office. It is not a re-layout: spacing is identical in
 * both, and every component keeps its markup. The skin only changes what the
 * tokens EVALUATE to, so a new skin costs a block of CSS, not a rewrite.
 *
 * ORTHOGONAL TO THE THEME. `data-cth-theme` (light/dark) and `data-cth-skin`
 * (office/professional) are two independent axes and both are stamped on
 * <html>: office+light, office+dark, professional+light, professional+dark are
 * all real states. tokens.css carries the four blocks.
 *
 * Same shape as design/theme.ts on purpose — one localStorage key (mirrored into
 * config.json since t-477 D5: see syncSkinWithConfig), one dataset stamp, one
 * subscribable module — so there is one way to do this in the app
 * rather than two.
 */
import { useSyncExternalStore } from 'react';
import { firstFrameSkin } from '@/store/focusMode';

export type AppSkin = 'office' | 'professional';

const LS_KEY = 'cth.skin';
/** t-730: read directly rather than imported from the store, which would pull
 *  zustand (and the whole roster) into the module that paints the first frame. */
const LS_FOCUS_MODE = 'cth.prefersFocusMode';

function load(): AppSkin {
  try {
    // t-730: an EXPLICIT stored skin still wins; only the fallback changed. With
    // no stored skin the first frame follows the stored VIEW instead of assuming
    // the classic floor, so a Pro profile no longer opens in Chill and jumps.
    // Office is still the default for a profile whose view is Chill: the fork
    // adds a skin, it does not replace the one that exists.
    return firstFrameSkin(
      window.localStorage.getItem(LS_KEY),
      window.localStorage.getItem(LS_FOCUS_MODE)
    );
  } catch { /* noop */ }
  return 'office';
}

let skin: AppSkin = load();
const subscribers = new Set<() => void>();

function apply(): void {
  // Stamped for BOTH values, not only for professional. The CSS only needs the
  // professional selector, but an explicit `office` on <html> is what makes the
  // current state readable from the DOM (and from a screenshot of it).
  try { document.documentElement.dataset.cthSkin = skin; } catch { /* SSR/tests */ }
}
apply();

export function appSkin(): AppSkin {
  return skin;
}

export function setAppSkin(next: AppSkin): void {
  if (next === skin) return;
  skin = next;
  try { window.localStorage.setItem(LS_KEY, next); } catch { /* noop */ }
  seenInConfig = next;
  persist(writeToConfig, next);
  apply();
  subscribers.forEach((fn) => fn());
}

/** What config.json last said about the skin. Since t-477 (D5) config is where the
 *  skin LIVES — so a floor package carries it, and a dev run and the packaged app
 *  share it — while localStorage keeps being read and written exactly as before:
 *  it paints the first frame (config arrives async) and it is the fallback.
 *  Nothing is removed from it. */
let seenInConfig: AppSkin | undefined;

type ConfigWrite = (patch: { appSkin: AppSkin }) => unknown;
const writeToConfig: ConfigWrite = (patch) => window.cth?.updateConfig?.(patch);

function persist(write: ConfigWrite, next: AppSkin): void {
  try {
    void Promise.resolve(write({ appSkin: next })).catch(() => { /* localStorage already has it */ });
  } catch { /* same */ }
}

/**
 * Reconcile with a config just read (boot) or just written (any window, an import).
 *  - config has a skin, new to us → adopt it (and mirror it into localStorage);
 *  - config has none, and this origin holds an explicit choice → ONE-TIME migration:
 *    write that choice to config. Only after onboarding, so a bare first run never
 *    conjures a config.json; a default (office) is never written.
 * Idempotent: a second call with the same config does nothing.
 */
export function syncSkinWithConfig(
  cfg: { appSkin?: unknown; onboardingComplete?: unknown } | null | undefined,
  write: ConfigWrite = writeToConfig
): 'adopted' | 'migrated' | 'none' {
  const v = cfg?.appSkin;
  if (v === 'office' || v === 'professional') {
    if (v === seenInConfig) return 'none';
    seenInConfig = v;
    if (v === skin) return 'none';
    skin = v;
    try { window.localStorage.setItem(LS_KEY, v); } catch { /* noop */ }
    apply();
    subscribers.forEach((fn) => fn());
    return 'adopted';
  }
  if (seenInConfig !== undefined || !cfg || cfg.onboardingComplete !== true) return 'none';
  let stored: string | null = null;
  try { stored = window.localStorage.getItem(LS_KEY); } catch { /* noop */ }
  if (!(stored === 'office' || stored === 'professional')) return 'none';
  seenInConfig = skin;
  persist(write, skin);
  return 'migrated';
}

export function useAppSkin(): AppSkin {
  return useSyncExternalStore(
    (onChange) => {
      subscribers.add(onChange);
      return () => subscribers.delete(onChange);
    },
    () => skin
  );
}
