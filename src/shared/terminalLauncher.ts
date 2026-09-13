/**
 * Which terminal emulator to try, in order, for "open a terminal at this folder".
 *
 * WHY THIS EXISTS. The handler ran `open -a Terminal <cwd>` with no platform
 * guard at all. That is macOS syntax, and this build runs on Linux, where the
 * outcome is NOT the clean ENOENT you would hope for: on a Debian-family box
 * `open` is an alternatives symlink to `xdg-open`, which parses `-a` in its
 * `-*` branch and answers `exit_failure_syntax "unexpected option '-a'"` — so
 * the user pressed a button and got xdg-open's usage text in an error strip,
 * which reads like a bug in their folder path. Measured on this machine
 * (/usr/bin/open -> /etc/alternatives/open -> /usr/bin/xdg-open), by reading
 * xdg-open's own argument loop rather than firing it at the user's desktop.
 *
 * THE FOLDER IS THE SPAWN'S `cwd`, NOT A FLAG, on Linux. Every emulator here
 * inherits its working directory from the process that starts it, and the flags
 * that set it explicitly disagree with each other (`--working-directory`,
 * `--workdir`, `-d`, none). Inheriting is the one mechanism all of them share,
 * so there is no flag table to get wrong. macOS is the exception: `open` hands
 * the path to Terminal.app as an argument, which is why the shape is recorded
 * per candidate instead of assumed.
 *
 * ORDER: what the user chose, then what the distribution chose, then the common
 * emulators. `$TERMINAL` first because it is an explicit answer to this exact
 * question; `x-terminal-emulator` second because on Debian/Ubuntu it IS the
 * distribution's own alternatives entry for "the terminal", so it respects a
 * choice the user may have made outside this app.
 *
 * WINDOWS (t-563a). Preference order: Windows Terminal, then PowerShell, then
 * Command Prompt. The untrusted folder (it can be an agent's cwd) is NEVER
 * interpolated into a command string:
 *   - `wt -d <dir>`: the dir is a DISCRETE argv element handed to a non-shell
 *     binary (wt parses via CommandLineToArgvW), so spaces, quotes and cmd
 *     metacharacters in the path are literal, not executable.
 *   - powershell / cmd: the folder is the spawn's WORKING DIRECTORY
 *     (`cwdAsArg: false`), never on the command line at all — so cmd.exe's own
 *     re-parser (which honours & | < > ^ " and would otherwise be an injection
 *     surface) never sees the path. This is deliberately NOT `cmd /K cd /d <dir>`:
 *     that would put the untrusted path into cmd's command line; inheriting the
 *     cwd lands the same interactive shell in the same folder with nothing for any
 *     shell to interpret. Verified against the launch handler, which spawns with
 *     an argv array and no shell (src/main/index.ts terminal:openAtFolder). Real
 *     window behaviour is left to the running app — there is no Windows here.
 */

export interface TerminalCandidate {
  /** Binary to look for on PATH. */
  bin: string;
  /** Arguments before the folder. */
  args: string[];
  /** true → the folder is appended to `args` (macOS). false → the folder is the
   *  spawn's working directory and the emulator inherits it (Linux). */
  cwdAsArg: boolean;
}

/** Emulators tried on Linux, after the user's and the distribution's choice. */
const LINUX_FALLBACKS = [
  'konsole', 'gnome-terminal', 'xfce4-terminal', 'ptyxis', 'tilix', 'terminator',
  'alacritty', 'kitty', 'wezterm', 'foot', 'xterm'
];

/** Windows, in preference order (see the header for the injection-safety rules).
 *  `wt` takes the folder as a discrete `-d` argument; PowerShell and Command
 *  Prompt inherit it as the spawn's working directory, so the path never touches
 *  a shell parser. `powershell` is Windows PowerShell 5.1 (always present) rather
 *  than `pwsh` (may not be installed); `cmd` is the guaranteed last resort. */
const WINDOWS_TERMINALS: readonly TerminalCandidate[] = [
  { bin: 'wt', args: ['-d'], cwdAsArg: true },
  { bin: 'powershell', args: [], cwdAsArg: false },
  { bin: 'cmd', args: [], cwdAsArg: false }
];

export function terminalCandidates(
  platform: string,
  env: Record<string, string | undefined> = {},
  // Windows only: keep just the terminals that exist. Production passes none, so
  // all three are returned in preference order and the launch handler's own PATH
  // check picks the first that resolves (mirroring how Linux returns every
  // fallback and lets the handler try them). Tests inject a fake to pin the
  // selection (wt present / only PowerShell / only cmd). Ignored off Windows.
  which: (bin: string) => boolean = () => true
): TerminalCandidate[] {
  if (platform === 'darwin') {
    return [{ bin: 'open', args: ['-a', 'Terminal'], cwdAsArg: true }];
  }
  if (platform === 'win32') {
    return WINDOWS_TERMINALS.filter((c) => which(c.bin)).map((c) => ({ ...c, args: [...c.args] }));
  }
  if (platform !== 'linux') return [];

  const ordered: string[] = [];
  // `$TERMINAL` may carry arguments ("kitty --single-instance"); only the binary
  // is used, because appending our own argv after a user's flags is how you get
  // a launch that fails in a way nobody can explain.
  const chosen = (env.TERMINAL ?? '').trim().split(/\s+/)[0];
  if (chosen) ordered.push(chosen);
  ordered.push('x-terminal-emulator', ...LINUX_FALLBACKS);

  const seen = new Set<string>();
  return ordered
    .filter((bin) => bin && !seen.has(bin) && (seen.add(bin), true))
    .map((bin) => ({ bin, args: [], cwdAsArg: false }));
}

/** The refusal shown when no candidate could be started, or the platform has none. */
export function noTerminalMessage(platform: string, tried: readonly string[]): string {
  if (platform === 'win32') {
    return tried.length
      ? `no terminal could be started (tried: ${tried.join(', ')}). `
        + 'Install Windows Terminal, or make sure cmd.exe is on your PATH.'
      : 'no terminal (Windows Terminal, PowerShell or Command Prompt) was found on PATH.';
  }
  if (platform === 'darwin' || platform === 'linux') {
    return tried.length
      ? `no terminal emulator could be started (tried: ${tried.join(', ')}). `
        + 'Set $TERMINAL to the one you use, or install x-terminal-emulator.'
      : 'no terminal emulator was found on PATH. Set $TERMINAL to the one you use.';
  }
  return `opening a terminal is not wired up on ${platform} yet — `
    + 'the folder path is on the clipboard-free path, so open your terminal and cd there.';
}
