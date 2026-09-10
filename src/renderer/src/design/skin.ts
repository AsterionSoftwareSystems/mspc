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
 * Same shape as design/theme.ts on purpose — one localStorage key, one dataset
 * stamp, one subscribable module — so there is one way to do this in the app
 * rather than two.
 */
import { useSyncExternalStore } from 'react';

export type AppSkin = 'office' | 'professional';

const LS_KEY = 'cth.skin';

function load(): AppSkin {
  try {
    const v = window.localStorage.getItem(LS_KEY);
    if (v === 'office' || v === 'professional') return v;
  } catch { /* noop */ }
  // Office is the default and stays the default: the fork adds a skin, it does
  // not replace the one that exists.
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
  apply();
  subscribers.forEach((fn) => fn());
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
