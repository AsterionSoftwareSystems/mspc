// Login state for CLI providers OTHER than Claude (t-484, extended t-487).
// Claude keeps its own richer multi-profile model (shared/claudeProfiles.ts,
// main/claudeProfiles.ts) unchanged — this file is deliberately smaller: one
// state per provider, no profiles, existence checks only, never a token read.
//
// Pure on purpose (no fs, no Electron): main and any test drive the SAME
// function, so the rule cannot drift between copies (same doctrine as
// shared/claudeProfiles.ts).

import { join } from 'node:path';
import type { AgentProvider } from './agentProvider';

export type AccountLoginState = 'logged-in' | 'logged-out' | 'unknown' | 'api-key';

export interface ProviderAccountSignal {
  /** Directory name resolved against `base`. */
  dirName: string;
  /** File/dir NAMES under that directory whose existence means a login
   *  happened. Existence only — never opened, matching claudeProfiles.ts's
   *  own LOGIN_MARKERS doctrine. */
  markers: string[];
  /** What `dirName` is relative to. 'home' (default) or 'xdgData' — the
   *  XDG Base Directory data root (`$XDG_DATA_HOME`, falling back to
   *  `~/.local/share`), which is where OpenCode's own docs put its
   *  credential file rather than under a dotfile in $HOME. */
  base?: 'home' | 'xdgData';
  /** An env var that, when set, REPLACES the whole resolved directory
   *  (not just its base) — e.g. `COPILOT_HOME`, which the vendor's own docs
   *  say "replaces the entire ~/.copilot path". */
  dirEnvOverride?: string;
}

/**
 * Known credential signals. codex/kimi are sourced directly from this
 * codebase's own hook installers (main/hive.ts's installCodexHooks /
 * installKimiHooks, which already reference these exact paths for copying a
 * per-agent login). grok/opencode/copilot/gemini are sourced from t-486's
 * vendor-documentation survey (hive/research/munder-difflin/
 * t486-cli-credentials-jim.md §0-1) — every citation there is a vendor doc,
 * the vendor's own repo/issue tracker, or a measured `--help` output, never a
 * guess. gemini is the one MEDIUM-HIGH-confidence entry: the vendor docs
 * confirm credentials are "cached locally" but do not name the path
 * themselves — the path is corroborated by the vendor's own issue tracker
 * plus independent ecosystem docs, not the primary source.
 *
 * A provider absent here (antigravity, qwen, pi, cursor) has no verified file
 * signal anywhere in this codebase: probing it would be exactly the guess
 * this feature's own boundary forbids, so it always reads 'unknown'.
 * antigravity is a NATIVE-KEYRING case specifically (Linux Secret Service /
 * Apple Keychain) — there is no file to stat by construction, not merely one
 * nobody has found. qwen's own OAuth free tier was discontinued 2026-04-15
 * (today `/auth` configures providers/API keys instead), and its path is only
 * MEDIUM-confidence third-party documentation, so it stays unsignalled too.
 * pi's config dir is documented but its credential FILE is not; cursor names
 * neither a dir nor a file. See t486-cli-credentials-jim.md for the full
 * per-provider evidence trail (this file was t484-provider-accounts-kevin.md
 * before t-486/487 added the sourced rows).
 *
 * Crush is a DELIBERATE ABSENCE from this table for a different reason: it
 * has no login concept at all (API keys only), so `probeProviderLogin`
 * special-cases it to `'api-key'` unconditionally rather than reading a
 * signal that does not exist.
 */
export const PROVIDER_ACCOUNT_SIGNALS: Partial<Record<AgentProvider, ProviderAccountSignal>> = {
  codex: { dirName: '.codex', markers: ['auth.json'] },
  kimi: { dirName: '.kimi-code', markers: ['credentials', 'oauth', 'device_id'] },
  // HIGH confidence — vendor doc, quoted verbatim in t486 §1 note 4.
  grok: { dirName: '.grok', markers: ['auth.json'] },
  // HIGH confidence — vendor doc, quoted verbatim in t486 §1 note 5.
  opencode: { dirName: 'opencode', base: 'xdgData', markers: ['auth.json'] },
  // HIGH confidence for the DIRECTORY (vendor doc + COPILOT_HOME override,
  // t486 §1 notes 12-13); existence of config.json is somewhat weaker
  // evidence of a LOGIN specifically, since that same file also holds
  // Copilot's non-auth settings.
  copilot: { dirName: '.copilot', markers: ['config.json'], dirEnvOverride: 'COPILOT_HOME' },
  // MEDIUM-HIGH confidence — see the module comment above.
  gemini: { dirName: '.gemini', markers: ['oauth_creds.json'] }
};

export interface ProviderLoginSpec {
  /** Argv appended to the provider's own default command. */
  args: string[];
  /** An i18n key for a short hint shown above the login PTY, for a CLI whose
   *  login isn't completed by argv alone — Copilot's `/login` lives inside
   *  its own TUI, so the "login" here is just launching the bare CLI. */
  hintKey?: string;
}

/**
 * Known CLI login subcommands — the ONLY providers the UI may offer an
 * "iniciar sesión" action for, rather than a state label alone. Every entry
 * is that vendor's own documented login subcommand, never inferred from the
 * binary name or this app's defaultCommand convention:
 *   - codex/grok/opencode/cursor: a real login subcommand exists (t486 §0),
 *     even where the CREDENTIAL PATH is undocumented (cursor — the state
 *     stays 'unknown' while the action is still offered, since the two are
 *     independently sourced facts).
 *   - copilot: no login subcommand exists — `/login` is a TUI-internal slash
 *     command, not argv. `args: []` launches the bare CLI in the ephemeral
 *     PTY and `hintKey` tells the user to type it themselves.
 * A wrong guess here would run an unverified command on someone's machine
 * (visibly, in an ephemeral PTY, but still a real spawn) — kimi is
 * deliberately absent (never run kimi from this surface).
 */
export const PROVIDER_LOGIN_COMMANDS: Partial<Record<AgentProvider, ProviderLoginSpec>> = {
  codex: { args: ['login'] },
  grok: { args: ['login'] },
  opencode: { args: ['auth', 'login'] },
  cursor: { args: ['login'] },
  copilot: { args: [], hintKey: 'settings.accounts.login.copilotHint' }
};

function resolveSignalDir(sig: ProviderAccountSignal, home: string, env: NodeJS.ProcessEnv): string {
  if (sig.dirEnvOverride && env[sig.dirEnvOverride]) return env[sig.dirEnvOverride]!;
  const base = sig.base === 'xdgData' ? env.XDG_DATA_HOME || join(home, '.local', 'share') : home;
  return join(base, sig.dirName);
}

/**
 * `home`, `platform` and `env` are parameters, never read internally, so this
 * is directly testable against a fake home (same shape as claudeProfiles.ts's
 * probeLogin).
 *
 * Zero-signal guarantee: a provider with no entry in PROVIDER_ACCOUNT_SIGNALS
 * (and that isn't Crush) always returns 'unknown' — never 'logged-out', which
 * would claim a check that never happened.
 */
export function probeProviderLogin(
  provider: AgentProvider,
  home: string,
  existsSync: (p: string) => boolean,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = {}
): AccountLoginState {
  // Crush has no login at all — API keys only (env var or pasted into its
  // TUI). This is a fact about the provider, not a filesystem probe, so it
  // does not depend on home/platform/env the way every other row does.
  if (provider === 'crush') return 'api-key';
  const sig = PROVIDER_ACCOUNT_SIGNALS[provider];
  if (!sig) return 'unknown';
  // Same caveat as Claude's own probe: a CLI may keep its token in the
  // Keychain on macOS, where a missing marker file proves nothing. No
  // provider here is verified NOT to do that, so macOS is 'unknown' across
  // the board — conservative, not a guess in either direction.
  if (platform === 'darwin') return 'unknown';
  const dir = resolveSignalDir(sig, home, env);
  if (!existsSync(dir)) return 'logged-out';
  return sig.markers.some((m) => existsSync(join(dir, m))) ? 'logged-in' : 'logged-out';
}
