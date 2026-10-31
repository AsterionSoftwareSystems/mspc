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
 *
 * t-564: an 'open' decision now also has to survive a hive-lock check (another app
 * instance — the live 0.4.6, another MSPC, a Kimi-launcher build, or another isolated
 * MSPC process — may already have this exact hive open). See
 * research/munder-difflin/t564-hive-lock-kevin.md.
 */
import type { HiveOpenGate } from './hiveLock';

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

/** t-2085 (#4): the folder NAME that tells two harness configs apart, on both platforms. The
 *  renderer used to split on '/' only, so every row and every warning on Windows showed the whole
 *  C:\\Users\\...\\hive path — on the floor where the t-2084 incident happened. */
export function configFolderName(path: string): string {
  return path.split(/[/\\]/).filter(Boolean).pop() ?? path;
}

/** t-2085 (#4): should the picker ASK before it re-points the app at this folder?
 *
 *  Only for "open an existing config": landing on a folder that has never been one is almost
 *  always the wrong folder, and re-pointing at it is how the t-2084 floor ended up looking at an
 *  empty board with its real team untouched on disk. "Create new" is not asked — an empty folder
 *  is the point — and neither is a folder we could not probe, or one we have nothing to offer
 *  instead of: a warning whose only answer is the same click is noise.
 *
 *  A pure decision rather than a condition inside the component, so the test runs THIS and not a
 *  copy of it. */
export function shouldWarnNotAConfig(
  intent: 'open' | 'create',
  probe: HiveProbe | null | undefined,
  knownConfig: string | null | undefined
): boolean {
  return intent === 'open' && !!probe && !probe.ok && probe.reason === 'not-a-hive' && !!knownConfig;
}

export interface StartupDeps {
  probe: () => Promise<StartupProbes>;
  /** t-564: re-checked (and re-attempted, if refused) every call — see the IPC handler's
   *  own doc. Only consulted for an 'open' decision: a 'switch' relaunches, and the new
   *  process's own boot/startup check covers it; 'picker' never touches the hive at all. */
  lockStatus: () => Promise<HiveOpenGate>;
  changeHome: (home: string, mode: 'fresh') => Promise<{ ok: boolean; error?: string }>;
  storage: { setItem(key: string, value: string): void; removeItem(key: string): void } | null;
}

/** 'open' = enter the current hive, 'picker' = show the launch picker, 'switching' =
 *  changeHome accepted and the app is relaunching (render nothing), 'locked' = another
 *  app instance already has this hive open — the caller should query `lockStatus()`
 *  again itself to get the holder detail for display (kept out of this return value so
 *  the outward type stays a plain string union, same as before t-564). */
export async function runStartupHive(
  pref: unknown,
  current: string | null,
  deps: StartupDeps
): Promise<'open' | 'picker' | 'switching' | 'locked'> {
  let probes: StartupProbes;
  try { probes = await deps.probe(); } catch { return 'picker'; }
  const d = decideStartupHive(pref, current, probes);
  if (d.kind === 'switch') {
    try { deps.storage?.setItem(SKIP_PICKER_ONCE_KEY, '1'); } catch { /* no storage: the picker shows once */ }
    try {
      const res = await deps.changeHome(d.home, 'fresh');
      if (res.ok) return 'switching';
    } catch { /* fall through to the picker */ }
    try { deps.storage?.removeItem(SKIP_PICKER_ONCE_KEY); } catch { /* ignore */ }
    return 'picker';
  }
  if (d.kind === 'open') {
    try {
      const gate = await deps.lockStatus();
      if (!gate.ok) return 'locked';
    } catch { /* lockStatus itself failing is not a reason to block opening */ }
    return 'open';
  }
  return 'picker';
}

/** t-564: the SKIP_PICKER_ONCE fast path (right after a switch-relaunch) already knows
 *  the decision is 'open' — it skips `decideStartupHive`'s probe entirely — but it must
 *  NOT also skip the lock check, or a hive that turned out to be locked would render the
 *  normal app shell over a silently-dead hive (every write a no-op, no explanation). Same
 *  gate `runStartupHive`'s 'open' branch uses, exposed separately for this one caller. */
export async function checkHiveLockOnly(deps: Pick<StartupDeps, 'lockStatus'>): Promise<'open' | 'locked'> {
  try {
    const gate = await deps.lockStatus();
    return gate.ok ? 'open' : 'locked';
  } catch {
    return 'open'; // lockStatus itself failing is not a reason to block a switch we just asked for
  }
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
