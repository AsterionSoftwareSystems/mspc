/**
 * t-2017 (Steady Monitor BUG 2): resolve an engine CLI on Windows against the CURRENT PATH,
 * not the one MSPC was launched with.
 *
 * A CLI installed while MSPC is running (the Kimi installer adds %USERPROFILE%\.kimi-code\bin
 * to the USER Path in the registry) is invisible to `where` under the process's PATH, which
 * Windows froze at launch. Every spawn then said "Engine CLI not found: kimi" and re-ran a
 * 54 MiB installer: a download loop. So on a miss this re-reads Path from the registry
 * (HKLM system + HKCU user), merges any NEW entries into process.env.PATH (which the child
 * PTY also inherits), asks `where` again, and finally checks the known install dirs directly.
 *
 * Imports nothing from electron and runs nothing itself: `where`, `reg` and the filesystem
 * come in as deps, so the whole Windows ladder executes in a test on any OS.
 */

export interface RunResult { status: number | null; stdout: string }

export interface WinResolveDeps {
  /** spawnSync-shaped: `where <cmd>` and `reg query …`. Never through a shell. */
  run(file: string, args: string[]): RunResult;
  exists(path: string): boolean;
  /** The process environment. PATH is READ from it and, when the registry adds entries, WRITTEN. */
  env: Record<string, string | undefined>;
}

const HKCU_ENV = 'HKCU\\Environment';
const HKLM_ENV = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';

/** The value of `Path` from `reg query <key> /v Path`, or null. The value-type tokens
 *  (REG_SZ / REG_EXPAND_SZ) are not localized, so this never parses localized text. */
export function parseRegPath(stdout: string): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s+Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/i.exec(line);
    if (m) return m[1].trim();
  }
  return null;
}

/** %NAME% → its value (Windows env names are case-insensitive). An unknown name is left as is. */
export function expandWinVars(value: string, env: Record<string, string | undefined>): string {
  const lower = new Map<string, string>();
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string') lower.set(k.toLowerCase(), v);
  return value.replace(/%([^%;]+)%/g, (whole, name: string) => lower.get(name.toLowerCase()) ?? whole);
}

const norm = (p: string): string => p.trim().replace(/[\\/]+$/, '').toLowerCase();

/** `current` first (its order is what the user's processes already see), then every entry of
 *  `extra` it does not already have. Duplicates compare case-insensitively, ignoring a trailing
 *  backslash; empty entries are dropped. */
export function mergeWinPath(current: string, extra: readonly string[]): string {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const p of [...current.split(';'), ...extra]) {
    const t = p.trim();
    if (!t || seen.has(norm(t))) continue;
    seen.add(norm(t));
    out.push(t);
  }
  return out.join(';');
}

/** Machine Path then user Path, expanded, as Windows itself composes a new process's PATH. */
export function registryPathEntries(deps: WinResolveDeps): string[] {
  const entries: string[] = [];
  for (const key of [HKLM_ENV, HKCU_ENV]) {
    let res: RunResult;
    try { res = deps.run('reg', ['query', key, '/v', 'Path']); } catch { continue; }
    if (res.status !== 0) continue;
    const raw = parseRegPath(res.stdout ?? '');
    if (raw) entries.push(...expandWinVars(raw, deps.env).split(';'));
  }
  return entries;
}

function pathKey(env: Record<string, string | undefined>): string {
  return Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
}

/** Merge the registry's Path into env.PATH. Returns true when it added anything. */
export function refreshWinPath(deps: WinResolveDeps): boolean {
  const key = pathKey(deps.env);
  const current = deps.env[key] ?? '';
  const merged = mergeWinPath(current, registryPathEntries(deps));
  if (merged === mergeWinPath(current, [])) return false;
  deps.env[key] = merged;
  return true;
}

/** Where the engine installers put their binaries, checked directly as a last resort.
 *  %USERPROFILE%\.kimi-code\bin is Kimi's own installer; %APPDATA%\npm is npm -g;
 *  %USERPROFILE%\.local\bin is the uv/pipx convention; the claude dirs are the previous list. */
export function winCandidates(command: string, env: Record<string, string | undefined>): string[] {
  const get = (name: string): string => {
    const k = Object.keys(env).find((x) => x.toLowerCase() === name.toLowerCase());
    return (k && env[k]) || '';
  };
  const appData = get('APPDATA'); const localAppData = get('LOCALAPPDATA');
  const home = get('USERPROFILE') || get('HOME');
  const out: string[] = [];
  const dir = (base: string, ...exts: string[]): void => {
    if (!base) return;
    for (const e of exts) out.push(`${base}\\${command}${e}`);
  };
  dir(appData && `${appData}\\npm`, '.cmd', '');
  dir(localAppData && `${localAppData}\\Programs\\claude`, '.exe');
  dir(home && `${home}\\.claude\\local`, '.cmd', '');
  dir(home && `${home}\\.kimi-code\\bin`, '.exe', '.cmd');
  dir(home && `${home}\\.local\\bin`, '.exe', '.cmd');
  return out;
}

/** `where <command>`: the first hit with a PATHEXT extension that exists (an extensionless npm
 *  shim is skipped — CreateProcess cannot run it). */
function whereHit(command: string, deps: WinResolveDeps): string | null {
  let res: RunResult;
  try { res = deps.run('where', [command]); } catch { return null; }
  const lines = (res.stdout ?? '').trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const pathExts = (deps.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.trim().toUpperCase()).filter(Boolean);
  const hasExt = (p: string): boolean => {
    const dot = p.lastIndexOf('.');
    const sep = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
    return dot > sep && pathExts.includes(p.slice(dot).toUpperCase());
  };
  return lines.find((p) => hasExt(p) && deps.exists(p)) ?? null;
}

/**
 * The Windows ladder: `where` → (miss) refresh PATH from the registry and `where` again →
 * the known install dirs. `found:false` only when every rung missed, which is the one signal
 * the missing-CLI installer may act on.
 */
export function resolveWinCommand(command: string, deps: WinResolveDeps): { path: string; found: boolean; refreshed: boolean } {
  const first = whereHit(command, deps);
  if (first) return { path: first, found: true, refreshed: false };
  const refreshed = refreshWinPath(deps);
  if (refreshed) {
    const again = whereHit(command, deps);
    if (again) return { path: again, found: true, refreshed };
  }
  for (const c of winCandidates(command, deps.env)) if (deps.exists(c)) return { path: c, found: true, refreshed };
  return { path: command, found: false, refreshed };
}
