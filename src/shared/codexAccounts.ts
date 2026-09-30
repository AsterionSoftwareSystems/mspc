// Codex accounts — multi-account for the Codex provider (t-676), the codex
// counterpart of shared/claudeProfiles.ts (t-480, design t-478). t-696 adds the
// app-managed add/remove the Claude block already had (the registry IS the
// filesystem, so "add" is mkdir of the account dir and "remove" MOVES it into
// ~/.codex-accounts/.trash — never a delete; there is still no rename).
//
// An account is a DIRECTORY under ~/.codex-accounts/<name>/ with its own
// `codex login`; ~/.codex stays the default account. The registry IS the
// filesystem — there is no app-side list of codex accounts: a dir appearing
// is an account appearing, and (since t-696) a dir the app moved to .trash is
// an account gone. Dot-dirs under the root (.trash first of all) are NOT
// accounts and are never listed.
//
// Same hard doctrine as the Claude model, enforced by construction:
//  - auth.json is NEVER opened, read, printed or copied by this module. (The
//    legacy Windows copy-fallback in hive.ts's link step predates t-676 and is
//    the ONE place a copy can still happen; reconciliation below never deletes
//    its product — a regular-file authDest is left in place and logged.) Login
//    state is decided by existsSync() on the file NAME; the only writes anywhere
//    near this feature are (a) mkdir of an EMPTY 0700 account dir for the CLI
//    to log into (main/codexAccounts.ts, same move as addClaudeProfile) and
//    (b) hive.ts symlinking auth.json by path, exactly as it already did for
//    the global ~/.codex login, and (c) main/codexAccounts.ts RENAMING an
//    account DIR into ~/.codex-accounts/.trash/<name>-<ts> on the app's own
//    remove action (t-696, god's ruling: rename, NOT rm). The whole dir moves
//    unopened; nothing inside it is read, and nothing is ever deleted — undoing
//    a remove is moving the folder back. ~/.codex (the default account) is
//    refused before any fs call.
//  - Nothing here ever reads, rewrites, moves or deletes an account dir:
//    addCodexAccount/removeCodexAccount/codexTrashTarget below are DECISION
//    functions (sanitize + existsSync probes, codes and paths out) — the
//    mkdir/rename mutations live in main/codexAccounts.ts.
//
// `homeDir` is a parameter with a homedir() default so tests run against
// synthetic homes; unlike shared/claudeProfiles.ts this module DOES touch the
// disk (readdir of the accounts root + existsSync probes) — the decisions it
// makes are only about paths and link plans, never about file contents.

import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The accounts root: every directory directly under it is an account. */
export const CODEX_ACCOUNTS_DIR_NAME = '.codex-accounts';

/** The ONLY file whose existence means "logged in" — never opened. */
export const CODEX_AUTH_FILE = 'auth.json';

/** t-696: where a removed account dir is MOVED (never deleted). A dot-dir, so
 *  it can never collide with an account: sanitize rejects a leading '.', and
 *  listCodexAccounts skips every dot-dir explicitly. */
export const CODEX_TRASH_DIR_NAME = '.trash';

/** The synthetic account id of the global default (~/.codex). */
export const CODEX_DEFAULT_ACCOUNT = 'default';

export function codexAccountsRoot(homeDir: string = homedir()): string {
  return join(homeDir, CODEX_ACCOUNTS_DIR_NAME);
}

/** Lowercase slug `[a-z0-9][a-z0-9_-]*`; anything else (.., slashes, empty,
 *  uppercase-only-by-typo) → null. Because the account id IS the directory
 *  name, accepting only this alphabet makes path traversal impossible by
 *  construction: a returned name can never contain a separator or leave the
 *  accounts root. Uppercase input is lowercased (an operator's "Work" folder
 *  is the "work" account). */
export function sanitizeCodexAccountName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.trim().toLowerCase();
  // 'default' is RESERVED: resolveCodexAccountDir special-cases it to the global
  // ~/.codex BEFORE sanitize runs, so an account dir literally named 'default'
  // could never be assigned or linked — listing it would dangle an unusable
  // entry. Rejecting the name here keeps list and resolve consistent (a
  // 'default' dir under the root is skipped, same as any invalid name).
  if (name === CODEX_DEFAULT_ACCOUNT) return null;
  return /^[a-z0-9][a-z0-9_-]*$/.test(name) ? name : null;
}

export type CodexAccountResolution =
  /** dir = the account's CODEX_HOME; dir null = the global default ~/.codex. */
  | { ok: true; dir: string | null }
  /** Machine-readable refusal — NEVER an English sentence here: the renderer
   *  renders the login error, so the human text is composed at the consumption
   *  point via mainT() (t-676 gate: the guard routes every user-facing string
   *  through t(); a shared-module literal would bypass it). */
  | { ok: false; code: 'invalid-name' };

/** Where an account name points. undefined / null / 'default' → the global
 *  ~/.codex (today's behavior, dir null); a valid slug → its dir under the
 *  accounts root; anything else → not ok, with the reason for the refusal. */
export function resolveCodexAccountDir(account: string | undefined | null, homeDir: string = homedir()): CodexAccountResolution {
  if (account === undefined || account === null || account === CODEX_DEFAULT_ACCOUNT) {
    return { ok: true, dir: null };
  }
  const name = sanitizeCodexAccountName(account);
  if (name === null) return { ok: false, code: 'invalid-name' };
  return { ok: true, dir: join(codexAccountsRoot(homeDir), name) };
}

export type CodexLoginState = 'logged-in' | 'logged-out' | 'missing-dir';

export interface CodexAccountEntry {
  /** The directory name — what an agent's `account` field names. */
  name: string;
  dir: string;
  /** By existsSync(join(dir, 'auth.json')) ONLY — the file is never opened. */
  login: CodexLoginState;
  /** t-948: the operator's name for this account (config `codexAccountLabels`), set by the
   *  main-process list — never by this module, which stays fs-existence-only. */
  label?: string;
  /** t-948: the email the login recorded (main/accountIdentity.ts), same rule. */
  identity?: string;
}

/** t-948: the operator's names for Codex accounts, keyed by account name. Only valid account
 *  names (or 'default', the ~/.codex login) with a non-empty label of at most 80 characters
 *  survive; anything else is dropped at the config boundary. */
export function sanitizeCodexAccountLabels(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const name = k === CODEX_DEFAULT_ACCOUNT ? k : sanitizeCodexAccountName(k);
    if (name === null || name !== k || typeof v !== 'string' || !v.trim()) continue;
    out[name] = v.trim().slice(0, 80);
  }
  return out;
}

/** Every account dir under the root, plus a synthetic 'default' entry for
 *  ~/.codex (first). Directories whose names fail sanitize are skipped: the
 *  account id IS the dir name and only a valid slug can be assigned or linked,
 *  so an invalidly named dir is not an account this app can act on. Existence
 *  only, never contents. */
export function listCodexAccounts(homeDir: string = homedir()): CodexAccountEntry[] {
  const entries: CodexAccountEntry[] = [];
  const globalDir = join(homeDir, '.codex');
  entries.push({ name: CODEX_DEFAULT_ACCOUNT, dir: globalDir, login: probeCodexLogin(globalDir) });
  const root = codexAccountsRoot(homeDir);
  if (!existsSync(root)) return entries;
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue; // a loose file in the root is not an account
    // t-696: dot-dirs are never accounts — .trash holds REMOVED accounts, and
    // listing it (or anything inside a hidden dir) would resurrect them. This is
    // stated here on purpose even though sanitize already rejects a leading '.':
    // the trash must stay hidden even if that slug rule is ever relaxed.
    if (entry.name.startsWith('.')) continue;
    if (sanitizeCodexAccountName(entry.name) === null) continue;
    const dir = join(root, entry.name);
    entries.push({ name: entry.name, dir, login: probeCodexLogin(dir) });
  }
  return entries;
}

function probeCodexLogin(dir: string): CodexLoginState {
  if (!existsSync(dir)) return 'missing-dir';
  return existsSync(join(dir, CODEX_AUTH_FILE)) ? 'logged-in' : 'logged-out';
}

export type CodexAuthLinkPlan =
  /** Link the isolated CODEX_HOME's auth.json at `src`. */
  | { action: 'link'; src: string }
  /** The account dir exists but has no auth.json yet: NO link, NO fallback —
   *  an honest logged-out state; the user logs in via the Cuentas PTY. */
  | { action: 'skip' }
  /** The named account is unusable (dir gone, or name invalid): link the
   *  global default login instead, and the caller MUST surface `warning`
   *  (console + an account-fallback log line), never a silent switch. */
  | { action: 'fallback-default'; src: string; warning: string; requested: string };

/** The t-676 link decision table (LOCKED DESIGN 4), computed by the same
 *  shared code the tests drive, so installCodexHooks cannot drift from the
 *  rule. `src` is a PATH: hive.ts links it with a symlink (copy-fallback on
 *  Windows) and only when it exists — this module never opens it. */
export function codexAuthLinkPlan(account: string | undefined | null, homeDir: string = homedir()): CodexAuthLinkPlan {
  const globalAuth = join(homeDir, '.codex', CODEX_AUTH_FILE);
  const resolution = resolveCodexAccountDir(account, homeDir);
  if (!resolution.ok) {
    return {
      action: 'fallback-default',
      src: globalAuth,
      requested: String(account),
      warning: `The Codex account "${account}" this agent was assigned is not a valid account name; `
        + 'it is running on the default Codex login instead.'
    };
  }
  if (resolution.dir === null) return { action: 'link', src: globalAuth };
  const name = sanitizeCodexAccountName(account)!;
  if (!existsSync(resolution.dir)) {
    return {
      action: 'fallback-default',
      src: globalAuth,
      requested: name,
      warning: `The Codex account "${name}" this agent was assigned no longer exists (~/.codex-accounts/${name} is gone); `
        + 'it is running on the default Codex login instead.'
    };
  }
  if (!existsSync(join(resolution.dir, CODEX_AUTH_FILE))) return { action: 'skip' };
  return { action: 'link', src: join(resolution.dir, CODEX_AUTH_FILE) };
}

/** The t-696 add decision (LOCKED DESIGN 2): may main mkdir this account dir?
 *  DECISION ONLY — this module never mutates; the handler in
 *  main/codexAccounts.ts does the mkdir (recursive, mode 0700) when ok. Codes,
 *  never English sentences: the human text is composed at the user-facing
 *  consumption point via mainT(). A duplicate is refused BEFORE any write, so
 *  an existing dir (and whatever the CLI wrote inside it) is never touched. */
export type CodexAccountAddOutcome =
  | { ok: true; name: string; dir: string }
  | { ok: false; code: 'invalid-name' | 'duplicate' };

export function addCodexAccount(raw: unknown, homeDir: string = homedir()): CodexAccountAddOutcome {
  const name = sanitizeCodexAccountName(raw);
  if (name === null) return { ok: false, code: 'invalid-name' };
  const dir = join(codexAccountsRoot(homeDir), name);
  if (existsSync(dir)) return { ok: false, code: 'duplicate' };
  return { ok: true, name, dir };
}

/** The t-696 remove decision: may main move this account dir to the trash?
 *  DECISION ONLY — the handler in main/codexAccounts.ts performs the move, and
 *  only after checking on disk that the dir is a REAL directory (not a symlink)
 *  whose realpath is a DIRECT child of the accounts root's realpath (god's
 *  ruling). sanitize rejects 'default' (and every traversal), so the global
 *  ~/.codex can never reach the move. Codes, never English sentences. */
export type CodexAccountRemoveOutcome =
  | { ok: true; name: string; dir: string }
  | { ok: false; code: 'invalid-name' | 'not-found' };

export function removeCodexAccount(raw: unknown, homeDir: string = homedir()): CodexAccountRemoveOutcome {
  const name = sanitizeCodexAccountName(raw);
  if (name === null) return { ok: false, code: 'invalid-name' };
  const dir = join(codexAccountsRoot(homeDir), name);
  if (!existsSync(dir)) return { ok: false, code: 'not-found' };
  return { ok: true, name, dir };
}

/** The t-696 trash destination for a removed account: ROOT/.trash/<name>-<ts>,
 *  ts = UTC yyyymmddThhmmssZ (sortable, no ':' so it is a valid name on every
 *  OS). DECISION ONLY (existsSync probes). If that path is already taken — the
 *  same account removed twice within one second — a -2, -3... suffix is added:
 *  renaming onto an existing EMPTY dir succeeds silently on POSIX and would
 *  REPLACE the earlier trashed copy, so the target must never pre-exist. */
export function codexTrashTarget(name: string, now: Date, homeDir: string = homedir()): string {
  const ts = now.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
  const base = join(codexAccountsRoot(homeDir), CODEX_TRASH_DIR_NAME, `${name}-${ts}`);
  if (!existsSync(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!existsSync(candidate)) return candidate;
  }
}
