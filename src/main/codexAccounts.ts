// The main-process half of Codex accounts (t-676; add/remove IPC t-696): the
// IPC surface the Settings → Cuentas Codex block and the Add/Edit Agent picker
// build on. Same doctrine as main/claudeProfiles.ts and main/providerAccounts.ts:
// login state by file EXISTENCE only, never a token read; the login itself is
// the CLI's own (`codex login`), run in an ephemeral PTY whose ONLY difference
// is CODEX_HOME — the app never sees the credential. The writes near this
// feature are (a) mkdir of an EMPTY 0700 account dir for the CLI to log into
// (the same move as addClaudeProfile) and, since t-696, (b) MOVING an account
// DIR into ~/.codex-accounts/.trash/<name>-<ts> on the app's own remove action.
// god's ruling: rename, NOT rm — this module imports no delete primitive at
// all, so a remove is always undoable by moving the folder back. auth.json
// inside it is never opened, and ~/.codex (the default account) is refused by
// sanitize before any fs call, so the global login can never be moved.
//
// IPC and the spawn are injected (`registerCodexAccountIpc`) so this module
// imports no Electron and the tests drive it directly, same pattern as
import { mainT } from './i18n';
// main/providerAccounts.ts. Split into its own file (rather than extending
// providerAccounts.ts) to keep that file's existsSync-only static guard
// untouched — the account list lives in shared/codexAccounts.ts.

import type { IpcMain } from 'electron';
import { existsSync, lstatSync, mkdirSync, realpathSync, renameSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { AGENT_PROVIDER_PRESETS } from '../shared/agentProvider';
import { PROVIDER_LOGIN_COMMANDS } from '../shared/providerAccounts';
import {
  addCodexAccount,
  CODEX_TRASH_DIR_NAME,
  codexAccountsRoot,
  codexTrashTarget,
  listCodexAccounts,
  removeCodexAccount,
  resolveCodexAccountDir,
  sanitizeCodexAccountLabels,
  sanitizeCodexAccountName,
  CODEX_DEFAULT_ACCOUNT,
  type CodexAccountEntry
} from '../shared/codexAccounts';
import { codexIdentity } from './accountIdentity';

export interface CodexAccountIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  homeDir: () => string;
  /** Ephemeral PTY running `codex login` with CODEX_HOME pointed at the
   *  account dir; its output is owned by the calling window. Returns the
   *  PTY id to attach to. */
  spawnLogin: (evt: unknown, args: { account: string; dir: string; command: string; args: string[] }) => { ok: boolean; ptyId?: string; error?: string };
  /** t-948: the operator's names for the accounts live in the config (`codexAccountLabels`). */
  readConfig?: () => { codexAccountLabels?: Record<string, string> };
  writeConfig?: (patch: { codexAccountLabels: Record<string, string> }) => unknown;
  /** t-948 test seam: who is logged in to an account dir; defaults to the real reader. */
  identityOf?: (dir: string) => string | undefined;
}

/** t-948: the listing with each account's name (alias) and the identity its login recorded. */
export function withCodexLabels(
  entries: CodexAccountEntry[],
  labels: Record<string, string>,
  identityOf: (dir: string) => string | undefined
): CodexAccountEntry[] {
  return entries.map((e) => {
    // Own keys only (Ryan, t-948 R1): 'constructor' is a valid account slug, and a plain
    // lookup on {} hands back Object's inherited function — which then fails the IPC clone.
    const label = Object.hasOwn(labels, e.name) ? labels[e.name] : undefined;
    const identity = e.login === 'logged-in' ? identityOf(e.dir) : undefined;
    return { ...e, ...(label ? { label } : {}), ...(identity ? { identity } : {}) };
  });
}

/** The t-676 IPC: one list channel (accounts + the synthetic default, login by
 *  file existence) and one login channel per account. t-696 adds the add/remove
 *  pair (the registry IS the filesystem: add = mkdir the EMPTY 0700 account
 *  dir, remove = move it into .trash; the renderer chains the login after a
 *  successful add, exactly like ClaudeAccountsSettings). */
export function registerCodexAccountIpc(d: CodexAccountIpcDeps): void {
  const h = d.ipcMain.handle.bind(d.ipcMain);
  h('accounts:codexList', () => withCodexLabels(
    listCodexAccounts(d.homeDir()),
    sanitizeCodexAccountLabels(d.readConfig?.().codexAccountLabels),
    d.identityOf ?? codexIdentity
  ));
  // t-948: name an account (or clear its name with an empty label). The account itself — its
  // dir, its login — is untouched: this is a label in the config, nothing on disk moves.
  h('accounts:codexRename', (_evt, rawName: unknown, rawLabel: unknown) => {
    if (!d.readConfig || !d.writeConfig) return { ok: false, error: 'unavailable' };
    const name = rawName === CODEX_DEFAULT_ACCOUNT ? CODEX_DEFAULT_ACCOUNT : sanitizeCodexAccountName(rawName);
    if (name === null || name !== rawName || typeof rawLabel !== 'string') {
      return { ok: false, error: mainT('mainUi.codexAccountInvalidName', { name: String(rawName).trim() }) };
    }
    const labels = { ...sanitizeCodexAccountLabels(d.readConfig().codexAccountLabels) };
    if (rawLabel.trim()) labels[name] = rawLabel.trim().slice(0, 80); else delete labels[name];
    d.writeConfig({ codexAccountLabels: labels });
    return { ok: true, codexAccountLabels: sanitizeCodexAccountLabels(labels) };
  });
  h('accounts:codexAdd', (_evt, raw: unknown) => {
    // t-696: the shared decision is a CODE (never an English sentence there);
    // the human refusal text is composed HERE via mainT, same gate as the
    // t-676 login refusal below.
    const decision = addCodexAccount(raw, d.homeDir());
    if (!decision.ok) {
      return {
        ok: false,
        error: mainT(decision.code === 'duplicate'
          ? 'mainUi.codexAccountDuplicate'
          : 'mainUi.codexAccountInvalidName', { name: String(raw).trim() })
      };
    }
    // An empty dir is not a credential; the CLI writes auth.json itself, inside
    // its own PTY session (started by the renderer right after this resolves).
    try { mkdirSync(decision.dir, { recursive: true, mode: 0o700 }); }
    catch (e) { return { ok: false, error: `could not create ${decision.dir}: ${e instanceof Error ? e.message : String(e)}` }; }
    // The SANITIZED name comes back so the renderer chains startLogin with the
    // exact name the list will show (an operator's "Work" is the work account).
    return { ok: true, name: decision.name };
  });
  h('accounts:codexRemove', (_evt, raw: unknown) => {
    const decision = removeCodexAccount(raw, d.homeDir());
    if (!decision.ok) {
      return {
        ok: false,
        error: mainT(decision.code === 'not-found'
          ? 'mainUi.codexAccountNotFound'
          : 'mainUi.codexAccountInvalidName', { name: String(raw).trim() })
      };
    }
    // t-696 (god's ruling): the dir must be a REAL directory whose realpath is a
    // DIRECT child of the root's realpath. sanitize makes the NAME safe, but a
    // name is not a path on disk: ~/.codex-accounts/work can be a symlink to
    // anywhere, and a lexical startsWith(root) check passes it. So the check is
    // made on the filesystem, immediately before the move, and a symlink is
    // refused outright rather than followed. Anything that fails it is left
    // exactly where it is.
    const unsafe = { ok: false, error: mainT('mainUi.codexAccountUnsafePath', { name: decision.name }) };
    const root = codexAccountsRoot(d.homeDir());
    const trashRoot = join(root, CODEX_TRASH_DIR_NAME);
    try {
      const st = lstatSync(decision.dir);
      if (st.isSymbolicLink() || !st.isDirectory()) return unsafe;
      const realRoot = realpathSync(root);
      const realDir = realpathSync(decision.dir);
      if (dirname(realDir) !== realRoot || basename(realDir) !== decision.name) return unsafe;
      // The trash is held to the same standard: a .trash that is a symlink would
      // carry the account out of the root on the rename.
      mkdirSync(trashRoot, { recursive: true, mode: 0o700 });
      const tst = lstatSync(trashRoot);
      if (tst.isSymbolicLink() || !tst.isDirectory() || dirname(realpathSync(trashRoot)) !== realRoot) return unsafe;
    } catch (e) {
      return { ok: false, error: `could not check ${decision.dir}: ${e instanceof Error ? e.message : String(e)}` };
    }
    const target = codexTrashTarget(decision.name, new Date(), d.homeDir());
    try { renameSync(decision.dir, target); }
    catch (e) { return { ok: false, error: `could not move ${decision.dir} to the trash: ${e instanceof Error ? e.message : String(e)}` }; }
    // t-948: the account is gone, so is its name (a new account with the same slug starts unnamed).
    if (d.readConfig && d.writeConfig) {
      const labels = { ...sanitizeCodexAccountLabels(d.readConfig().codexAccountLabels) };
      if (Object.hasOwn(labels, decision.name)) { delete labels[decision.name]; d.writeConfig({ codexAccountLabels: labels }); }
    }
    return { ok: true, name: decision.name, trashedTo: target };
  });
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
