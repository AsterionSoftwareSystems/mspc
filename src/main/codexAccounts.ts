// The main-process half of Codex accounts (t-676): the IPC surface the
// Settings → Cuentas Codex block and the Add/Edit Agent picker build on.
// Same doctrine as main/claudeProfiles.ts and main/providerAccounts.ts:
// login state by file EXISTENCE only, never a token read; the login itself is
// the CLI's own (`codex login`), run in an ephemeral PTY whose ONLY difference
// is CODEX_HOME — the app never sees the credential. The one write near this
// feature is mkdir of an EMPTY 0700 account dir for the CLI to log into (the
// same move as addClaudeProfile); nothing here deletes or rewrites an account
// dir, and no account is ever removed or renamed from the app (v1).
//
// IPC and the spawn are injected (`registerCodexAccountIpc`) so this module
// imports no Electron and the tests drive it directly, same pattern as
import { mainT } from './i18n';
// main/providerAccounts.ts. Split into its own file (rather than extending
// providerAccounts.ts) to keep that file's existsSync-only static guard
// untouched — the account list lives in shared/codexAccounts.ts.

import type { IpcMain } from 'electron';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT_PROVIDER_PRESETS } from '../shared/agentProvider';
import { PROVIDER_LOGIN_COMMANDS } from '../shared/providerAccounts';
import { listCodexAccounts, resolveCodexAccountDir } from '../shared/codexAccounts';

export interface CodexAccountIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  homeDir: () => string;
  /** Ephemeral PTY running `codex login` with CODEX_HOME pointed at the
   *  account dir; its output is owned by the calling window. Returns the
   *  PTY id to attach to. */
  spawnLogin: (evt: unknown, args: { account: string; dir: string; command: string; args: string[] }) => { ok: boolean; ptyId?: string; error?: string };
}

/** The t-676 IPC: one list channel (accounts + the synthetic default, login by
 *  file existence) and one login channel per account. */
export function registerCodexAccountIpc(d: CodexAccountIpcDeps): void {
  const h = d.ipcMain.handle.bind(d.ipcMain);
  h('accounts:codexList', () => listCodexAccounts(d.homeDir()));
  h('accounts:codexLogin', (evt, account: unknown) => {
    if (typeof account !== 'string' || !account.trim()) return { ok: false, error: 'unknown account' };
    const spec = PROVIDER_LOGIN_COMMANDS.codex;
    const preset = AGENT_PROVIDER_PRESETS.find((p) => p.id === 'codex');
    if (!spec || !preset?.defaultCommand) return { ok: false, error: 'no known login command for codex' };
    const requested = account.trim();
    const resolution = resolveCodexAccountDir(requested, d.homeDir());
    // The refusal is a CODE from shared (never an English sentence there); the
    // human text is composed HERE, where the error is user-facing (rendered by
    // CodexAccountsSettings on login failure) — and it goes through mainT, the
    // same path claudeProfiles uses for accountN (t-676 gate, Kelly).
    if (!resolution.ok) return { ok: false, error: mainT('mainUi.codexAccountInvalidName', { name: requested }) };
    const dir = resolution.dir ?? join(d.homeDir(), '.codex');
    if (!existsSync(dir)) {
      // The dir is missing (e.g. the operator named an account before creating
      // its folder): create an EMPTY 0700 dir for the CLI to log into — the
      // addClaudeProfile move. An empty dir is not a credential; the CLI writes
      // auth.json itself, inside its own PTY session.
      try { mkdirSync(dir, { recursive: true, mode: 0o700 }); }
      catch (e) { return { ok: false, error: `could not create ${dir}: ${e instanceof Error ? e.message : String(e)}` }; }
    }
    return d.spawnLogin(evt, { account: requested, dir, command: preset.defaultCommand, args: spec.args });
  });
}
