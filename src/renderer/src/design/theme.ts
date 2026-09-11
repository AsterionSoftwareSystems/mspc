/**
 * App-wide theme (v0.3.4) — ONE light/dark switch for the whole UI, not just
 * the terminal.
 *
 * The entire renderer is styled through the `--cth-*` tokens, so dark mode is
 * a token swap: this module stamps `data-cth-theme` on <html> and tokens.css
 * carries the dark overrides. The xterm palette (PtyTerminalView) and the
 * per-agent Claude session theme (config.terminalTheme, applied on spawn)
 * follow the same state, so terminals and TUIs match the chrome.
 *
 * Shared subscribable module (same pattern as terminalFontSize): components
 * read it with `useAppTheme()`; the ONE toggle lives in the title bar.
 */
import { useSyncExternalStore } from 'react';

export type AppTheme = 'light' | 'dark';

const LS_KEY = 'cth.theme';
/** Pre-0.3.4 the terminal had its own theme key — honor it once as the seed. */
const LEGACY_LS_KEY = 'cth.ptyTheme';

function load(): AppTheme {
  try {
    const v = window.localStorage.getItem(LS_KEY) ?? window.localStorage.getItem(LEGACY_LS_KEY);
    if (v === 'dark' || v === 'light') return v;
  } catch { /* noop */ }
  return 'light';
}

let theme: AppTheme = load();
const subscribers = new Set<() => void>();

function apply(): void {
  try { document.documentElement.dataset.cthTheme = theme; } catch { /* SSR/tests */ }
}
apply();

export function appTheme(): AppTheme {
  return theme;
}

export function setAppTheme(next: AppTheme): void {
  if (next === theme) return;
  theme = next;
  try { window.localStorage.setItem(LS_KEY, next); } catch { /* noop */ }
  seenInConfig = next;
  persist(writeToConfig, next);
  apply();
  subscribers.forEach((fn) => fn());
}

/** What config.json last said about the theme. Since t-477 (D5) config is where the
 *  theme LIVES — so a floor package carries it, and a dev run and the packaged app
 *  share it — while localStorage keeps being read and written exactly as before:
 *  it paints the first frame (config arrives async) and it is the fallback.
 *  Nothing is removed from it. */
let seenInConfig: AppTheme | undefined;

type ConfigWrite = (patch: { appTheme: AppTheme }) => unknown;
const writeToConfig: ConfigWrite = (patch) => window.cth?.updateConfig?.(patch);

function persist(write: ConfigWrite, next: AppTheme): void {
  try {
    void Promise.resolve(write({ appTheme: next })).catch(() => { /* localStorage already has it */ });
  } catch { /* same */ }
}

/**
 * Reconcile with a config just read (boot) or just written (any window, an import).
 *  - config has a theme, new to us → adopt it (and mirror it into localStorage);
 *  - config has none, and this origin holds an explicit choice → ONE-TIME migration:
 *    write that choice to config. Only after onboarding, so a bare first run never
 *    conjures a config.json; a default (light) is never written.
 * Idempotent: a second call with the same config does nothing.
 */
export function syncThemeWithConfig(
  cfg: { appTheme?: unknown; onboardingComplete?: unknown } | null | undefined,
  write: ConfigWrite = writeToConfig
): 'adopted' | 'migrated' | 'none' {
  const v = cfg?.appTheme;
  if (v === 'light' || v === 'dark') {
    if (v === seenInConfig) return 'none';
    seenInConfig = v;
    if (v === theme) return 'none';
    theme = v;
    try { window.localStorage.setItem(LS_KEY, v); } catch { /* noop */ }
    apply();
    subscribers.forEach((fn) => fn());
    return 'adopted';
  }
  if (seenInConfig !== undefined || !cfg || cfg.onboardingComplete !== true) return 'none';
  let stored: string | null = null;
  try { stored = window.localStorage.getItem(LS_KEY) ?? window.localStorage.getItem(LEGACY_LS_KEY); } catch { /* noop */ }
  if (!(stored === 'light' || stored === 'dark')) return 'none';
  seenInConfig = theme;
  persist(write, theme);
  return 'migrated';
}

export function toggleAppTheme(): AppTheme {
  const next: AppTheme = theme === 'dark' ? 'light' : 'dark';
  setAppTheme(next);
  return next;
}

export function useAppTheme(): AppTheme {
  return useSyncExternalStore(
    (onChange) => {
      subscribers.add(onChange);
      return () => subscribers.delete(onChange);
    },
    () => theme
  );
}
