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
  /** t-2029: bare filenames of a directory's entries, or [] when it can't be read (never
   *  throws). Used only to spot npm's own half-renamed temp file next to a missing `.cmd` —
   *  optional, so every caller that doesn't need that one extra confirmation detail (or can't
   *  cheaply provide it) is unaffected; broken-shim detection itself does not depend on it. */
  readDir?(dir: string): string[];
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

function envGet(env: Record<string, string | undefined>, name: string): string {
  const k = Object.keys(env).find((x) => x.toLowerCase() === name.toLowerCase());
  return (k && env[k]) || '';
}

/** Where the engine installers put their binaries, checked directly as a last resort.
 *  %USERPROFILE%\.kimi-code\bin is Kimi's own installer; %APPDATA%\npm is npm -g;
 *  %USERPROFILE%\.local\bin is the uv/pipx convention; the claude dirs are the previous list.
 *
 *  t-2029: the extensionless rung this used to also check (`''`, right next to `.cmd`) is
 *  gone. That candidate is npm's POSIX sh SHIM, the SAME FILE Git Bash's `claude` resolves to
 *  — CreateProcess can never run it, so accepting it as `found` was the bug: a half-finished
 *  npm update that left the shim behind but never wrote the real `claude.cmd` looked installed
 *  right up until spawn died with "not recognized as a command" (t-2028). detectBrokenShim
 *  below is what now answers "is the extensionless file there anyway" — as a DIAGNOSIS, never
 *  a found candidate. */
export function winCandidates(command: string, env: Record<string, string | undefined>): string[] {
  const appData = envGet(env, 'APPDATA'); const localAppData = envGet(env, 'LOCALAPPDATA');
  const home = envGet(env, 'USERPROFILE') || envGet(env, 'HOME');
  const out: string[] = [];
  const dir = (base: string, ...exts: string[]): void => {
    if (!base) return;
    for (const e of exts) out.push(`${base}\\${command}${e}`);
  };
  dir(appData && `${appData}\\npm`, '.cmd');
  dir(localAppData && `${localAppData}\\Programs\\claude`, '.exe');
  dir(home && `${home}\\.claude\\local`, '.cmd');
  dir(home && `${home}\\.kimi-code\\bin`, '.exe', '.cmd');
  dir(home && `${home}\\.local\\bin`, '.exe', '.cmd');
  return out;
}

/** The two directories where an installer places an extensionless POSIX shim directly
 *  beside the real Windows-runnable file (`<command>.cmd`) — npm's global bin and claude's
 *  own local-install dir. Kimi/`.local\bin` always write a real extension (`.exe`/`.cmd`), so
 *  they carry no such shim and are not rungs here. */
function shimRungs(command: string, env: Record<string, string | undefined>): Array<{ dir: string; shim: string; real: string }> {
  const appData = envGet(env, 'APPDATA');
  const home = envGet(env, 'USERPROFILE') || envGet(env, 'HOME');
  const out: Array<{ dir: string; shim: string; real: string }> = [];
  if (appData) out.push({ dir: `${appData}\\npm`, shim: `${appData}\\npm\\${command}`, real: `${appData}\\npm\\${command}.cmd` });
  if (home) out.push({ dir: `${home}\\.claude\\local`, shim: `${home}\\.claude\\local\\${command}`, real: `${home}\\.claude\\local\\${command}.cmd` });
  return out;
}

/** npm writes its global shims as `.<command>.cmd-<random>` first, then renames that temp
 *  file onto `<command>.cmd` as the very last step of the install. An install interrupted
 *  before that rename (t-2028: EBUSY against a live `claude.exe`) leaves the temp file behind
 *  forever with the real `.cmd` never created — the cheapest, most deterministic signal that
 *  the broken shim IS a half-finished `npm install -g`, not some other reason the file is
 *  missing. Never throws: readDir's own contract is to return [] rather than throw, and a
 *  deps object with no readDir at all just means this detail is unavailable, not broken. */
function hasHalfUpdateLeftover(dir: string, command: string, deps: Pick<WinResolveDeps, 'readDir'>): boolean {
  if (!deps.readDir) return false;
  const prefix = `.${command}.cmd-`;
  try { return deps.readDir(dir).some((f) => f.startsWith(prefix)); } catch { return false; }
}

/** Once every rung of resolveWinCommand misses, the one thing worth checking before
 *  reporting a genuinely missing CLI: a shim sitting where the real `.cmd` should be, with no
 *  sibling of that extension next to it. Returns null when nothing like that is present. */
function detectBrokenShim(
  command: string,
  env: Record<string, string | undefined>,
  deps: Pick<WinResolveDeps, 'exists' | 'readDir'>
): { shimPath: string; halfUpdate: boolean } | null {
  for (const { dir, shim, real } of shimRungs(command, env)) {
    if (deps.exists(shim) && !deps.exists(real)) {
      return { shimPath: shim, halfUpdate: hasHalfUpdateLeftover(dir, command, deps) };
    }
  }
  return null;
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
 * the missing-CLI installer may act on — except when a broken shim (t-2029) explains the
 * miss: `brokenShim` names the extensionless file that IS there, so the missing-CLI installer
 * (which would just hit the same EBUSY again) can be skipped in favour of a "close every
 * claude and reinstall" card.
 */
export function resolveWinCommand(
  command: string,
  deps: WinResolveDeps
): { path: string; found: boolean; refreshed: boolean; brokenShim?: string; halfUpdate?: boolean } {
  const first = whereHit(command, deps);
  if (first) return { path: first, found: true, refreshed: false };
  const refreshed = refreshWinPath(deps);
  if (refreshed) {
    const again = whereHit(command, deps);
    if (again) return { path: again, found: true, refreshed };
  }
  for (const c of winCandidates(command, deps.env)) if (deps.exists(c)) return { path: c, found: true, refreshed };
  const broken = detectBrokenShim(command, deps.env, deps);
  if (broken) return { path: command, found: false, refreshed, brokenShim: broken.shimPath, halfUpdate: broken.halfUpdate };
  return { path: command, found: false, refreshed };
}
