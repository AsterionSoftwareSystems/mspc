// The main-process half of the general "Cuentas" section (t-484): login state
// for every provider OTHER than Claude, by file EXISTENCE only, same doctrine
// as main/claudeProfiles.ts (never read, print or copy a credential; nothing
// here deletes or rewrites anything).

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
}

/** Every provider except claude (its own richer flow, unchanged) and custom
 *  (not a real CLI). */
export function listProviderAccountStatus(
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform
): ProviderAccountStatus[] {
  return AGENT_PROVIDER_PRESETS
    .filter((p) => p.id !== 'claude' && p.id !== 'custom')
    .map((p) => ({
      provider: p.id,
      login: probeProviderLogin(p.id, home, existsSync, platform),
      canLogin: !!PROVIDER_LOGIN_COMMANDS[p.id]
    }));
}

export interface ProviderAccountIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  homeDir: () => string;
  /** Ephemeral PTY running the provider's OWN login subcommand — the CLI's
   *  default/global home, no env override (there is nothing app-managed to
   *  point it at, unlike Claude's per-profile CLAUDE_CONFIG_DIR). */
  spawnLogin: (evt: unknown, args: { provider: AgentProvider; command: string; args: string[] }) => { ok: boolean; ptyId?: string; error?: string };
}

export function registerProviderAccountIpc(d: ProviderAccountIpcDeps): void {
  const h = d.ipcMain.handle.bind(d.ipcMain);
  h('accounts:providerStatus', () => listProviderAccountStatus(d.homeDir()));
  h('accounts:login', (evt, provider: AgentProvider) => {
    const loginArgs = PROVIDER_LOGIN_COMMANDS[provider];
    if (!loginArgs) return { ok: false, error: 'no known login command for this provider' };
    const preset = AGENT_PROVIDER_PRESETS.find((p) => p.id === provider);
    if (!preset?.defaultCommand) return { ok: false, error: 'unknown provider' };
    return d.spawnLogin(evt, { provider, command: preset.defaultCommand, args: loginArgs });
  });
}
