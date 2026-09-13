/**
 * t-560 (Nicolás, from t-556): the launch hive picker no longer shows on every start.
 *
 * Settings → "Hive at startup" says which hive opens next time:
 *   - 'last' (the default, also for an unset or unknown value): the hive the app was in;
 *   - 'hive': one specific hive from the list (a switch relaunches into it, as the picker does);
 *   - 'ask': the launch picker, exactly as before.
 * A hive that is gone or is not a hive (main probes it BEFORE the boot bootstrap could
 * recreate it, src/main/startupHive.ts) never opens: the picker shows instead.
 *
 * Pure: App.tsx passes the IPC calls and localStorage in, so the tests run it as is.
 */

export type HiveAtStartupMode = 'last' | 'ask' | 'hive';

export interface HiveAtStartup {
  mode: HiveAtStartupMode;
  /** Only for mode 'hive': the hive home folder to open. */
  home?: string;
}

/** What main found at a hive home. reason: 'missing' | 'not-a-folder' | 'not-writable' |
 *  'not-a-hive' | 'not-absolute'. */
export interface HiveProbe {
  home: string;
  ok: boolean;
  reason?: string;
}

/** current = the harness home as it was at boot, before bootstrapHiveServices;
 *  pinned = the hive saved in Settings (mode 'hive'), probed on request. */
export interface StartupProbes {
  current: HiveProbe | null;
  pinned: HiveProbe | null;
}

export type StartupDecision =
  | { kind: 'open' }
  | { kind: 'switch'; home: string }
  | { kind: 'picker'; reason: string };

/** The one-shot flag HivePicker sets before a switch so the relaunch skips the picker. */
export const SKIP_PICKER_ONCE_KEY = 'cth.skipHivePickerOnce';

export function normalizeHiveAtStartup(v: unknown): HiveAtStartup {
  if (!v || typeof v !== 'object') return { mode: 'last' };
  const o = v as { mode?: unknown; home?: unknown };
  if (o.mode === 'ask') return { mode: 'ask' };
  if (o.mode === 'hive' && typeof o.home === 'string' && o.home.trim()) return { mode: 'hive', home: o.home };
  return { mode: 'last' };
}

export function decideStartupHive(pref: unknown, current: string | null, probes: StartupProbes): StartupDecision {
  const p = normalizeHiveAtStartup(pref);
  if (p.mode === 'ask') return { kind: 'picker', reason: 'ask' };
  if (p.mode === 'hive' && p.home !== current) {
    const pinned = probes.pinned;
    if (pinned?.ok) return { kind: 'switch', home: pinned.home };
    return { kind: 'picker', reason: `saved hive ${pinned?.reason ?? 'unchecked'}` };
  }
  if (probes.current?.ok) return { kind: 'open' };
  return { kind: 'picker', reason: `last hive ${probes.current?.reason ?? 'unset'}` };
}

export interface StartupDeps {
  probe: () => Promise<StartupProbes>;
  changeHome: (home: string, mode: 'fresh') => Promise<{ ok: boolean; error?: string }>;
  storage: { setItem(key: string, value: string): void; removeItem(key: string): void } | null;
}

/** 'open' = enter the current hive, 'picker' = show the launch picker, 'switching' =
 *  changeHome accepted and the app is relaunching (render nothing). */
export async function runStartupHive(
  pref: unknown,
  current: string | null,
  deps: StartupDeps
): Promise<'open' | 'picker' | 'switching'> {
  let probes: StartupProbes;
  try { probes = await deps.probe(); } catch { return 'picker'; }
  const d = decideStartupHive(pref, current, probes);
  if (d.kind !== 'switch') return d.kind;
  try { deps.storage?.setItem(SKIP_PICKER_ONCE_KEY, '1'); } catch { /* no storage: the picker shows once */ }
  try {
    const res = await deps.changeHome(d.home, 'fresh');
    if (res.ok) return 'switching';
  } catch { /* fall through to the picker */ }
  try { deps.storage?.removeItem(SKIP_PICKER_ONCE_KEY); } catch { /* ignore */ }
  return 'picker';
}

/** The Settings select: 'last' | 'ask' | 'hive:<home>'. */
export function hiveAtStartupValue(pref: unknown): string {
  const p = normalizeHiveAtStartup(pref);
  return p.mode === 'hive' ? `hive:${p.home}` : p.mode;
}

export function hiveAtStartupFromValue(value: string): HiveAtStartup {
  if (value === 'ask') return { mode: 'ask' };
  if (value.startsWith('hive:') && value.length > 5) return { mode: 'hive', home: value.slice(5) };
  return { mode: 'last' };
}

/** The hives the select offers: the current one, the recents, and a saved one that
 *  dropped out of the recents (so the select never shows a value it cannot display). */
export function hiveStartupChoices(current: string | null | undefined, recents: string[] | undefined, pref: unknown): string[] {
  const p = normalizeHiveAtStartup(pref);
  const all = [current, ...(recents ?? []), p.mode === 'hive' ? p.home : undefined];
  const seen = new Set<string>();
  return all.filter((h): h is string => typeof h === 'string' && !!h.trim() && !seen.has(h) && (seen.add(h), true));
}
