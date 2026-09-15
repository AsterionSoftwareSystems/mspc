import { accessSync, constants, existsSync, realpathSync, statSync, type Stats } from 'node:fs';
import { spawnSync } from 'node:child_process';

// These helpers mirror the resolution logic in pty.ts. They exist separately so
// headless child processes can launch `claude` with the same PATH the user's
// interactive shell sees — Electron on macOS starts without the login-shell PATH,
// so a bare `claude` would otherwise fail
// with ENOENT in a packaged build.

let cachedPath: string | null = null;

/** script → captured output, memoised for the process lifetime. Every capture
 *  boots a full interactive login shell (rc files and all) — hundreds of ms of
 *  BLOCKING spawnSync on the main process — and shell PATH / binary locations
 *  don't change mid-session. Only successful captures are cached, so a null
 *  (shell failed / fence missing) stays retryable. */
const shellCapture = new Map<string, string>();

/** Run `script` in the user's INTERACTIVE login shell and return only what the
 *  script itself printed.
 *
 *  An interactive shell is required to pick up nvm/asdf/brew PATH edits, but it
 *  also runs the user's rc files, which are free to print. Some zsh setups emit
 *  `Restored session: <date>` from a session-save plugin BEFORE the script's
 *  own output, which silently poisons every value read back: a plain `.trim()`
 *  on `echo "$PATH"` yields `"Restored session: …\n/opt/homebrew/bin:…"` and
 *  that whole string gets handed to every agent as its PATH. Fencing the output
 *  between two markers makes rc-file chatter (before, after, or both)
 *  impossible to mistake for a result. Returns null when the shell fails or the
 *  fence never appears. */
export function captureFromLoginShell(script: string): string | null {
  const cached = shellCapture.get(script);
  if (cached !== undefined) return cached;
  const value = captureFromLoginShellUncached(script);
  if (value !== null) shellCapture.set(script, value);
  return value;
}

function captureFromLoginShellUncached(script: string): string | null {
  const mark = '__MD_SHELL_FENCE__';
  try {
    const res = spawnSync(
      process.env.SHELL ?? '/bin/zsh',
      ['-ilc', `printf %s ${mark}; ${script}; printf %s ${mark}`],
      { encoding: 'utf8', timeout: 3000 }
    );
    const out = res.stdout ?? '';
    const start = out.indexOf(mark);
    const end = out.lastIndexOf(mark);
    if (start < 0 || end <= start) return null;
    return out.slice(start + mark.length, end);
  } catch {
    return null;
  }
}

/** t-619: an env var NAME the capture below may read. Names are interpolated into the shell script, so only a
 *  plain identifier ever gets there; anything else is dropped. */
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]*$/;

/** t-619 (Kelly's gate): userShellEnvVars' outcome per name set, for the session, a failure's {} included. */
const shellEnvVarsMemo = new Map<string, Record<string, string>>();

/** t-619: the user's login-shell values for an explicit ALLOWLIST of env var names (the MCP catalog's token
 *  names, mcpCatalog.mcpEnvNames), never the whole environment. A packaged app started from the desktop menu
 *  inherits the session env, not what ~/.bashrc exports, so without this a token the user set there never
 *  reaches an agent. One fenced capture whose OUTCOME is memoised for the session, a failure's {} included:
 *  a shell that fails, cannot parse `${NAME-}` (fish) or outlives the 3 s timeout would otherwise block the main
 *  process again on every agent spawn (Kelly's gate). The trade-off is userShellPath's: a token exported later,
 *  or a transient failure, needs an app restart;
 *  each value is NUL-terminated, so spaces and newlines survive; unset or empty values are omitted; a shell
 *  failure or an unexpected count returns {} (fail closed). Values are never logged. Windows: {} (no gap). */
export function userShellEnvVars(names: readonly string[]): Record<string, string> {
  if (process.platform === 'win32') return {};
  const safe = [...new Set(names)].filter((n) => ENV_NAME_RE.test(n)).sort();
  if (!safe.length) return {};
  const key = safe.join(',');
  let vars = shellEnvVarsMemo.get(key);
  if (!vars) {
    vars = parseShellEnvVars(safe, captureFromLoginShell(safe.map((n) => 'printf \'%s\\0\' "${' + n + '-}"').join('; ')));
    shellEnvVarsMemo.set(key, vars);
  }
  return { ...vars };
}

/** The captured NUL-terminated values, or {} when the shell failed or the count does not match the names. */
function parseShellEnvVars(safe: string[], out: string | null): Record<string, string> {
  if (out === null) return {};
  const values = out.split('\0');
  if (values.length !== safe.length + 1 || values[safe.length] !== '') return {};
  const vars: Record<string, string> = {};
  safe.forEach((n, i) => { if (values[i]) vars[n] = values[i]; });
  return vars;
}

/** Tests only: forget userShellEnvVars' memoised outcomes AND the login-shell captures, so a test's fake $SHELL
 *  really runs (captureFromLoginShell caches a successful script too). Production never calls it. */
export function resetShellEnvVarsMemoForTests(): void {
  shellEnvVarsMemo.clear();
  shellCapture.clear();
}

/** The user's interactive-shell PATH, queried once and cached for the session. */
export function userShellPath(): string {
  if (cachedPath !== null) return cachedPath;
  // Windows has no interactive login-shell PATH problem — use the process PATH directly.
  if (process.platform === 'win32') {
    cachedPath = process.env.PATH || '';
    return cachedPath;
  }
  const shellPath = captureFromLoginShell('printf %s "$PATH"')?.trim();
  // A PATH is a single colon-joined line. Anything multi-line is rc-file noise
  // that slipped the fence — fall back rather than hand the agent a corrupt
  // PATH it would carry into every subprocess it spawns.
  cachedPath = shellPath && !shellPath.includes('\n') ? shellPath : process.env.PATH || '';
  return cachedPath;
}

/** Resolve a bare command (e.g. 'claude') against the user's PATH + common
 *  install locations. Returns the input unchanged if it already looks like a path. */
/** A plain executable name — the only shape we resolve against the user's PATH.
 *  A resolver may interpolate this token into a shell (`$SHELL -ilc "… which
 *  <it> …"`), so it is constrained to characters that are unambiguously part of
 *  a binary name (`[A-Za-z0-9._+-]`); anything else is not a command name and is
 *  refused rather than resolved. Callers early-return real paths (containing `/`
 *  or `\`) before this, so the only input that reaches a resolver is meant to be
 *  a bare binary name. */
export function isSafeCommandName(command: string): boolean {
  return /^[A-Za-z0-9._+-]+$/.test(command);
}

/** t-611: whether `path` can be handed to execvp. 'ok' = an executable REGULAR file (symlinks
 *  followed); 'blocked' = a file that is there but lacks the exec bit (execvp → EACCES, "Permission
 *  denied"); 'missing' = nothing there, or not a file (a directory named claude is never a binary).
 *  existsSync alone accepted both of the last two. */
export function executableState(path: string): 'ok' | 'blocked' | 'missing' {
  let st: Stats;
  try { st = statSync(path); } catch { return 'missing'; }
  if (!st.isFile()) return 'missing';
  try { accessSync(path, constants.X_OK); return 'ok'; } catch { return 'blocked'; }
}

/** t-611: the first path that is an executable file; failing that, the first one that is there but
 *  not executable (so the caller can name it and the fix); or neither. */
export function firstExecutable(paths: readonly string[]): { path?: string; blocked?: string } {
  let blocked: string | undefined;
  for (const p of paths) {
    const s = executableState(p);
    if (s === 'ok') return { path: p };
    if (s === 'blocked' && blocked === undefined) blocked = p;
  }
  return blocked === undefined ? {} : { blocked };
}

/** t-611: the @anthropic-ai/claude-code npm package a (blocked) binary resolves into, or null.
 *  Nicolás's Inspiron: /usr/local/bin/claude → …/node_modules/@anthropic-ai/claude-code/bin/claude.exe,
 *  a 500-byte NON-executable stub left by an npm install whose postinstall never ran. chmod alone
 *  cannot fix that; the package's install.cjs (or a reinstall) does, so the pane says so. */
export function claudeNpmPackageOf(path: string): string | null {
  let real: string;
  try { real = realpathSync(path); } catch { return null; }
  const m = /^(.*[\\/]node_modules[\\/]@anthropic-ai[\\/]claude-code)(?:[\\/]|$)/.exec(real);
  return m ? m[1] : null;
}

/** t-611: the POSIX pane notice for a blocked binary: prints $1 verbatim and exits 1, like the failed
 *  exec did. The message is an ARGUMENT, never interpolated into the script, so no text in it can
 *  reach the shell. */
export const BLOCKED_NOTICE_SCRIPT = 'printf \'%s\\n\' "$1"; exit 1';

export function resolveCommand(command: string): string {
  // Already an absolute/relative path (Unix `/` or Windows `\`) — pass through.
  if (command.includes('/') || command.includes('\\')) return command;
  // Not a plain command name → nothing to resolve. Returned unchanged so the
  // caller's spawn ENOENTs it, and no shell ever sees it.
  if (!isSafeCommandName(command)) return command;
  if (process.platform === 'win32') {
    // `where` is the Windows equivalent of `which`. No `shell:true`: the command
    // is already proven metacharacter-free above, and running `where` directly
    // (libuv resolves it to where.exe via PATHEXT) keeps cmd.exe out of the loop.
    try {
      const res = spawnSync('where', [command], { encoding: 'utf8', timeout: 3000 });
      const path = (res.stdout ?? '').trim().split(/\r?\n/)[0];
      if (path && existsSync(path)) return path;
    } catch { /* fall through */ }
    const appData = process.env.APPDATA ?? '';
    const localAppData = process.env.LOCALAPPDATA ?? '';
    const home = process.env.USERPROFILE ?? process.env.HOME ?? '';
    const winCandidates = [
      `${appData}\\npm\\${command}.cmd`,
      `${appData}\\npm\\${command}`,
      `${localAppData}\\Programs\\claude\\${command}.exe`,
      `${home}\\.claude\\local\\${command}.cmd`,
      `${home}\\.claude\\local\\${command}`
    ];
    for (const c of winCandidates) if (existsSync(c)) return c;
    return command;
  }
  const which = captureFromLoginShell(`which ${command}`);
  const whichPath = which ? which.trim().split('\n').map((l) => l.trim()).filter(Boolean).pop() : undefined;
  const candidates = [
    `/opt/homebrew/bin/${command}`,
    `/usr/local/bin/${command}`,
    `${process.env.HOME ?? ''}/.local/bin/${command}`,
    `${process.env.HOME ?? ''}/.claude/local/${command}`,
    `${process.env.HOME ?? ''}/.volta/bin/${command}`
  ];
  // t-611: an EXECUTABLE regular file only; a non-executable one or a directory is skipped.
  return firstExecutable([...(whichPath ? [whichPath] : []), ...candidates]).path ?? command;
}
