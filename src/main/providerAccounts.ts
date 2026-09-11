// The main-process half of the general "Cuentas" section (t-484, extended
// t-487): login state for every provider OTHER than Claude, by file
// EXISTENCE only, same doctrine as main/claudeProfiles.ts (never read, print
// or copy a credential; nothing here deletes or rewrites anything).

import type { IpcMain } from 'electron';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { AGENT_PROVIDER_PRESETS, type AgentProvider } from '../shared/agentProvider';
import { PROVIDER_LOGIN_COMMANDS, probeProviderLogin, type AccountLoginState } from '../shared/providerAccounts';

export interface ProviderAccountStatus {
  provider: AgentProvider;
  login: AccountLoginState;
  /** A known CLI login subcommand exists — the UI may offer an action. */
  canLogin: boolean;
  /** i18n key for a hint shown above the login PTY, when the "login" here is
   *  just launching the bare CLI (Copilot: `/login` lives inside its TUI). */
  loginHintKey?: string;
}

/** Every provider except claude (its own richer flow, unchanged) and custom
 *  (not a real CLI).
 *
 *  IMPORTANT CAVEAT (t-486 §2.3): this fork injects PER-AGENT config homes
 *  for several of these CLIs (CODEX_HOME, KIMI_CODE_HOME, PI_CODING_AGENT_DIR,
 *  OPENCODE_CONFIG_DIR — main/hive.ts:803-850), so an individual agent can be
 *  logged in inside its own private home even when the machine-wide state
 *  probed here says logged out, or vice versa. This function only ever reads
 *  the process's OWN home/env, never an agent's — the renderer surfaces that
 *  distinction as a note rather than a guarantee this covers every agent. */
export function listProviderAccountStatus(
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): ProviderAccountStatus[] {
  return AGENT_PROVIDER_PRESETS
    .filter((p) => p.id !== 'claude' && p.id !== 'custom')
    .map((p) => {
      const spec = PROVIDER_LOGIN_COMMANDS[p.id];
      return {
        provider: p.id,
        login: probeProviderLogin(p.id, home, existsSync, platform, env),
        canLogin: !!spec,
        loginHintKey: spec?.hintKey
      };
    });
}

export interface ProviderAccountIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  homeDir: () => string;
  /** Ephemeral PTY running the provider's OWN login subcommand (or, for a
   *  provider whose login lives inside its TUI, just the bare CLI) — the
   *  CLI's default/global home, no env override (there is nothing
   *  app-managed to point it at, unlike Claude's per-profile
   *  CLAUDE_CONFIG_DIR). */
  spawnLogin: (evt: unknown, args: { provider: AgentProvider; command: string; args: string[] }) => { ok: boolean; ptyId?: string; error?: string };
}

export function registerProviderAccountIpc(d: ProviderAccountIpcDeps): void {
  const h = d.ipcMain.handle.bind(d.ipcMain);
  h('accounts:providerStatus', () => listProviderAccountStatus(d.homeDir()));
  h('accounts:login', (evt, provider: AgentProvider) => {
    const spec = PROVIDER_LOGIN_COMMANDS[provider];
    if (!spec) return { ok: false, error: 'no known login command for this provider' };
    const preset = AGENT_PROVIDER_PRESETS.find((p) => p.id === provider);
    if (!preset?.defaultCommand) return { ok: false, error: 'unknown provider' };
    return d.spawnLogin(evt, { provider, command: preset.defaultCommand, args: spec.args });
  });
}
