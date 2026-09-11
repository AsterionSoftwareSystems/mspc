// Login state for CLI providers OTHER than Claude (t-484). Claude keeps its
// own richer multi-profile model (shared/claudeProfiles.ts, main/claudeProfiles.ts)
// unchanged — this file is deliberately smaller: one state per provider, no
// profiles, existence checks only, never a token read.
//
// Pure on purpose (no fs, no Electron): main and any test drive the SAME
// function, so the rule cannot drift between copies (same doctrine as
// shared/claudeProfiles.ts).

import { join } from 'node:path';
import type { AgentProvider } from './agentProvider';

export type AccountLoginState = 'logged-in' | 'logged-out' | 'unknown';

export interface ProviderAccountSignal {
  /** Config dir name, relative to the user's home. */
  dirName: string;
  /** File/dir NAMES under that config dir whose existence means a login
   *  happened. Existence only — never opened, matching claudeProfiles.ts's
   *  own LOGIN_MARKERS doctrine. */
  markers: string[];
}

/**
 * Known credential signals, sourced directly from this codebase's own hook
 * installers (main/hive.ts's installCodexHooks / installKimiHooks, which
 * already reference these exact paths for copying a per-agent login) — not
 * guessed. A provider absent here (grok, gemini, antigravity, opencode,
 * crush, pi, qwen, copilot, cursor) has no verified file signal anywhere in
 * this codebase: probing it would be exactly the guess this feature's own
 * boundary forbids, so it always reads 'unknown'. See
 * hive/research/munder-difflin/t484-provider-accounts-kevin.md for the
 * per-provider evidence trail.
 */
export const PROVIDER_ACCOUNT_SIGNALS: Partial<Record<AgentProvider, ProviderAccountSignal>> = {
  codex: { dirName: '.codex', markers: ['auth.json'] },
  kimi: { dirName: '.kimi-code', markers: ['credentials', 'oauth', 'device_id'] }
};

/**
 * Known CLI login subcommands — the ONLY providers the UI may offer an
 * "iniciar sesión" action for, rather than a state label alone. Deliberately
 * short: a wrong guess here would run an unverified command on someone's
 * machine (visibly, in an ephemeral PTY, but still a real spawn) — every
 * entry is that vendor's own documented login subcommand, never inferred
 * from the binary name or this app's defaultCommand convention.
 */
export const PROVIDER_LOGIN_COMMANDS: Partial<Record<AgentProvider, string[]>> = {
  codex: ['login']
};

/**
 * `home` and `platform` are parameters, never read internally, so this is
 * directly testable against a fake home (same shape as claudeProfiles.ts's
 * probeLogin).
 *
 * Zero-signal guarantee: a provider with no entry in PROVIDER_ACCOUNT_SIGNALS
 * always returns 'unknown' — never 'logged-out', which would claim a check
 * that never happened.
 */
export function probeProviderLogin(
  provider: AgentProvider,
  home: string,
  existsSync: (p: string) => boolean,
  platform: NodeJS.Platform = process.platform
): AccountLoginState {
  const sig = PROVIDER_ACCOUNT_SIGNALS[provider];
  if (!sig) return 'unknown';
  // Same caveat as Claude's own probe: a CLI may keep its token in the
  // Keychain on macOS, where a missing marker file proves nothing. No
  // provider here is verified NOT to do that, so macOS is 'unknown' across
  // the board — conservative, not a guess in either direction.
  if (platform === 'darwin') return 'unknown';
  const dir = join(home, sig.dirName);
  if (!existsSync(dir)) return 'logged-out';
  return sig.markers.some((m) => existsSync(join(dir, m))) ? 'logged-in' : 'logged-out';
}
