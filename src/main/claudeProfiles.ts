// Claude accounts — the main-process half (t-480). Everything that touches the
// disk lives here; the rules live in shared/claudeProfiles.ts.
//
// Two hard lines, both enforced by construction:
//  - Credentials are NEVER read, printed or copied. The login state is decided by
//    existsSync() on a file NAME; this module opens no file in a config dir. (t-948:
//    WHO is logged in comes from main/accountIdentity.ts, which reads one field of the
//    CLI's profile record — never the credential — injected here as `identityOf`.)
//  - Nothing here deletes or rewrites a config dir. `remove` drops the config
//    entry only; ~/.claude-alt and ~/.local/bin/claude-alt are never touched (the
//    packaged 0.4.6 app still uses that wrapper for its own agents).
//
// IPC is injected (`registerClaudeProfileIpc`) so this module imports no Electron
// and the tests drive it directly.

import type { IpcMain } from 'electron';
import { existsSync, mkdirSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { mainT } from './i18n';
import { claudeIdentity } from './accountIdentity';
import {
  isAbsolutePath, nextProfileIdentity, profileById, profileForDir, sanitizeClaudeProfiles,
  type ClaudeAccountConfig, type ClaudeProfile
} from '../shared/claudeProfiles';

/** Where the operator's claude-alt wrapper points. */
export function legacyClaudeAltDir(): string {
  return join(homedir(), '.claude-alt');
}

/** The CLI's own default config dir (account 1 when no profile is chosen). */
export function defaultClaudeDir(): string {
  return join(homedir(), '.claude');
}

/** File NAMES whose existence means a login happened in that dir. Existence
 *  only: these files are never opened. */
export const LOGIN_MARKERS = ['.credentials.json'] as const;

/** 'unknown' on macOS: the CLI keeps the token in the Keychain there, so the
 *  absence of a file proves nothing and the badge must not claim "logged out". */
export type LoginState = 'logged-in' | 'logged-out' | 'unknown' | 'missing-dir';

export function probeLogin(dir: string, platform: NodeJS.Platform = process.platform): LoginState {
  if (!existsSync(dir)) return 'missing-dir';
  if (LOGIN_MARKERS.some((n) => existsSync(join(dir, n)))) return 'logged-in';
  return platform === 'darwin' ? 'unknown' : 'logged-out';
}

export interface ClaudeProfileView extends ClaudeProfile {
  login: LoginState;
  isDefault: boolean;
}

/** t-948: who is logged in to a config dir (an email), or undefined. `builtin` = the CLI's
 *  own ~/.claude, whose record lives outside the dir. Injected so tests never read a home. */
export type IdentityOf = (configDir: string, builtin: boolean) => string | undefined;
const defaultIdentityOf: IdentityOf = (dir, builtin) => claudeIdentity(dir, { builtin });

export interface ClaudeProfilesListing {
  profiles: ClaudeProfileView[];
  /** The id new agents get; undefined = the CLI's own login. */
  defaultProfileId?: string;
  /** Set when defaultClaudeProfileId names a profile that is gone. */
  defaultMissing?: boolean;
  /** The CLI's own login (~/.claude): what "no account" means. */
  builtin: { configDir: string; login: LoginState; identity?: string };
  /** ~/.claude-alt exists: offer it as an account. `registered` = already a profile. */
  legacy: { configDir: string; registered: boolean; profileId?: string } | null;
}

export function listClaudeProfiles(cfg: ClaudeAccountConfig, opts: { legacyDir?: string; builtinDir?: string; platform?: NodeJS.Platform; identityOf?: IdentityOf } = {}): ClaudeProfilesListing {
  const legacyDir = opts.legacyDir ?? legacyClaudeAltDir();
  const builtinDir = opts.builtinDir ?? defaultClaudeDir();
  const identityOf = opts.identityOf ?? defaultIdentityOf;
  // t-948: the identity is re-read on every listing (a new login changes it) and replaces
  // whatever the config cached; no login recorded = no identity, not a stale one.
  const withIdentity = <T extends object>(o: T, dir: string, builtin: boolean): T & { identity?: string } => {
    const { identity: _cached, ...rest } = o as T & { identity?: string };
    const identity = identityOf(dir, builtin);
    return { ...(rest as T), ...(identity ? { identity } : {}) };
  };
  const profiles = sanitizeClaudeProfiles(cfg.claudeProfiles);
  const def = cfg.defaultClaudeProfileId;
  const legacyProfile = profileForDir(cfg, legacyDir);
  return {
    profiles: profiles.map((p) => withIdentity({ ...p, login: probeLogin(p.configDir, opts.platform), isDefault: p.id === def }, p.configDir, false)),
    ...(def && profiles.some((p) => p.id === def) ? { defaultProfileId: def } : {}),
    ...(def && !profiles.some((p) => p.id === def) ? { defaultMissing: true } : {}),
    builtin: withIdentity({ configDir: builtinDir, login: probeLogin(builtinDir, opts.platform) }, builtinDir, true),
    legacy: existsSync(legacyDir)
      ? { configDir: legacyDir, registered: !!legacyProfile, ...(legacyProfile ? { profileId: legacyProfile.id } : {}) }
      : null
  };
}

export type ProfileEdit =
  | { ok: true; profile: ClaudeProfile; claudeProfiles: ClaudeProfile[] }
  | { ok: false; error: string };

/**
 * A new profile. With no `configDir`, the app creates an EMPTY dir under
 * `<userData>/claude-profiles/<id>` (mode 0700) for the CLI to log into. With one,
 * it is registered as-is ("use an existing folder") and never created or moved —
 * a missing folder then shows as 'missing-dir' instead of being papered over.
 */
export function addClaudeProfile(
  cfg: ClaudeAccountConfig,
  input: { label?: string; configDir?: string },
  userDataDir: string
): ProfileEdit {
  const profiles = sanitizeClaudeProfiles(cfg.claudeProfiles);
  const ident = nextProfileIdentity(profiles);
  const label = (input.label ?? '').trim() || mainT('mainUi.accountN', { n: ident.n });
  let configDir = input.configDir?.trim();
  if (configDir) {
    if (!isAbsolutePath(configDir)) return { ok: false, error: 'the folder must be an absolute path' };
    if (profileForDir(cfg, configDir)) return { ok: false, error: 'that folder is already an account' };
  } else {
    configDir = join(userDataDir, 'claude-profiles', ident.id);
    try { mkdirSync(configDir, { recursive: true, mode: 0o700 }); }
    catch (e) { return { ok: false, error: `could not create ${configDir}: ${e instanceof Error ? e.message : String(e)}` }; }
  }
  const profile: ClaudeProfile = { id: ident.id, label, configDir };
  const next = sanitizeClaudeProfiles([...profiles, profile]);
  const saved = next.find((p) => p.id === ident.id);
  return saved ? { ok: true, profile: saved, claudeProfiles: next } : { ok: false, error: 'invalid profile' };
}

/** Adopt ~/.claude-alt as-is (its login is kept; nothing inside is touched). */
export function registerLegacyProfile(cfg: ClaudeAccountConfig, legacyDir = legacyClaudeAltDir()): ProfileEdit {
  const already = profileForDir(cfg, legacyDir);
  if (already) return { ok: true, profile: already, claudeProfiles: sanitizeClaudeProfiles(cfg.claudeProfiles) };
  if (!existsSync(legacyDir)) return { ok: false, error: `${legacyDir} does not exist` };
  return addClaudeProfile(cfg, { configDir: legacyDir }, '');
}

/** Drop the config ENTRY only. The folder and its login stay on disk. Agents that
 *  still name this id fall back to the default WITH a warning at their next spawn. */
export function removeClaudeProfile(cfg: ClaudeAccountConfig, id: string): { claudeProfiles: ClaudeProfile[]; defaultClaudeProfileId?: string } {
  const claudeProfiles = sanitizeClaudeProfiles(cfg.claudeProfiles).filter((p) => p.id !== id);
  const def = cfg.defaultClaudeProfileId === id ? undefined : cfg.defaultClaudeProfileId;
  return { claudeProfiles, defaultClaudeProfileId: def };
}

export interface ClaudeProfileIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  readConfig: () => ClaudeAccountConfig;
  writeConfig: (patch: ClaudeAccountConfig) => unknown;
  userDataDir: () => string;
  /** Open an ephemeral PTY running `claude /login` with this CLAUDE_CONFIG_DIR,
   *  its output owned by the calling window. Returns the PTY id to attach to. */
  spawnLogin: (evt: unknown, profile: { id: string; configDir: string }) => { ok: boolean; ptyId?: string; error?: string };
  /** Test seam; defaults to the real reader. */
  identityOf?: IdentityOf;
}

/** t-948: the profiles with the identities a listing just read, or null when nothing changed —
 *  so the list handler writes the config only when a login (or logout) moved an identity.
 *  Caching it in the config is what lets every picker and agent card show it without probing. */
export function profilesWithFreshIdentity(cfg: ClaudeAccountConfig, listing: ClaudeProfilesListing): ClaudeProfile[] | null {
  const stored = sanitizeClaudeProfiles(cfg.claudeProfiles);
  const fresh = new Map(listing.profiles.map((p) => [p.id, p.identity]));
  let changed = false;
  const next = stored.map((p) => {
    const identity = fresh.get(p.id);
    if (identity === p.identity) return p;
    changed = true;
    const { identity: _old, ...rest } = p;
    return identity ? { ...rest, identity } : rest;
  });
  return changed ? sanitizeClaudeProfiles(next) : null;
}

/** The IPC surface the Accounts UI (Kevin) builds on. See the t-480 report. */
export function registerClaudeProfileIpc(d: ClaudeProfileIpcDeps): void {
  const h = d.ipcMain.handle.bind(d.ipcMain);
  h('claudeProfiles:list', () => {
    const cfg = d.readConfig();
    const listing = listClaudeProfiles(cfg, d.identityOf ? { identityOf: d.identityOf } : {});
    const refreshed = profilesWithFreshIdentity(cfg, listing);
    if (refreshed) d.writeConfig({ claudeProfiles: refreshed });
    return listing;
  });
  h('claudeProfiles:add', (_e, input?: { label?: string; configDir?: string }) => {
    const r = addClaudeProfile(d.readConfig(), input ?? {}, d.userDataDir());
    if (r.ok) d.writeConfig({ claudeProfiles: r.claudeProfiles });
    return r;
  });
  h('claudeProfiles:registerLegacy', () => {
    const r = registerLegacyProfile(d.readConfig());
    if (r.ok) d.writeConfig({ claudeProfiles: r.claudeProfiles });
    return r;
  });
  h('claudeProfiles:rename', (_e, id: string, label: string) => {
    const cfg = d.readConfig();
    if (!profileById(cfg, id) || typeof label !== 'string' || !label.trim()) return { ok: false, error: 'unknown profile or empty label' };
    const claudeProfiles = sanitizeClaudeProfiles(cfg.claudeProfiles).map((p) => (p.id === id ? { ...p, label: label.trim() } : p));
    d.writeConfig({ claudeProfiles });
    return { ok: true, claudeProfiles: sanitizeClaudeProfiles(claudeProfiles) };
  });
  h('claudeProfiles:remove', (_e, id: string) => {
    const r = removeClaudeProfile(d.readConfig(), id);
    d.writeConfig(r);
    return { ok: true, ...r };
  });
  h('claudeProfiles:setDefault', (_e, id: string | null) => {
    const cfg = d.readConfig();
    if (id !== null && !profileById(cfg, id)) return { ok: false, error: 'unknown profile' };
    d.writeConfig({ defaultClaudeProfileId: id ?? undefined });
    return { ok: true, defaultClaudeProfileId: id ?? undefined };
  });
  h('claudeProfiles:login', (evt, id: string) => {
    const p = profileById(d.readConfig(), id);
    if (!p) return { ok: false, error: 'unknown profile' };
    if (!existsSync(p.configDir)) return { ok: false, error: `${p.configDir} does not exist` };
    return d.spawnLogin(evt, { id: p.id, configDir: p.configDir });
  });
}

/** t-840: the config dir the RESUME lookup must search, chosen from the three sources a spawn
 *  has, in the order the PTY env ends up in — the account profile wins, then a value handed to
 *  this spawn, then whatever the process inherited.
 *
 *  Pure and exported so the ORDER is pinned by BEHAVIOUR. It used to be an inline `||` chain at
 *  the call site, and the gate on t-835 showed what that costs: inverting the precedence,
 *  disabling the profile route, and emptying the profile list all survived every behavioural
 *  test and died only against a regex over the source. A rule that only a spelling test can see
 *  is a rule that moves the day somebody reformats the line.
 *
 *  It deliberately does NOT trim. A whitespace-only value is truthy here and stays the winner,
 *  to be resolved downstream where the trim already lives and is already pinned; trimming here
 *  would put a load-bearing guard in two places and silently change which source wins. */
export function resolveResumeConfigDir(
  profileConfigDir: string | undefined,
  // Named key AND an index signature, not `{ CLAUDE_CONFIG_DIR?: string }` alone: an all-optional
  // shape is a WEAK TYPE, and the weak-type check demands overlapping properties, which
  // `process.env` (a pure index signature) cannot give — so TS2559 rejected the real caller while
  // every test double satisfied it. The narrow shape typechecked in isolation and failed at the
  // call site, which is where the value actually comes from. The intersection keeps the type
  // saying WHICH key this function reads, which a bare index signature throws away.
  // (Angela's form, from the t-840 review; she verified it applied before proposing it.)
  spawnEnv: ({ CLAUDE_CONFIG_DIR?: string | undefined } & Record<string, string | undefined>) | undefined,
  processEnv: { CLAUDE_CONFIG_DIR?: string | undefined } & Record<string, string | undefined>
): string | undefined {
  return profileConfigDir || spawnEnv?.CLAUDE_CONFIG_DIR || processEnv.CLAUDE_CONFIG_DIR || undefined;
}

/** t-840: every config dir this install knows about — the built-in login, each registered
 *  profile, and an unregistered legacy dir when one is there. The pure half of the caller that
 *  answers `session:resolveCwd`, so "every profile is offered" is a behavioural claim rather
 *  than a regex over the function that builds the list. */
export function configDirsFromListing(listing: ClaudeProfilesListing): string[] {
  return [
    listing.builtin.configDir,
    ...listing.profiles.map((p) => p.configDir),
    ...(listing.legacy ? [listing.legacy.configDir] : [])
  ];
}
