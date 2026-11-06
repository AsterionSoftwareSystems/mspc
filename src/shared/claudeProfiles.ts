// Claude accounts — multi-account stage 1 (t-480; design t-478 by Jim, all four
// decisions approved by Nicolás).
//
// A profile is a NAMED CLAUDE_CONFIG_DIR with its own CLI login. The app stores
// paths and labels ONLY — never a token: the login is the CLI's, inside its own
// dir, and a profile's "logged in" state is judged by the existence of files,
// never by reading them (main/claudeProfiles.ts).
//
// Pure on purpose (no fs, no Electron): the spawn, the IPC layer and the renderer
// all ask the SAME functions, so the rules below cannot drift between copies.
//
// Assignment is STATIC per agent (Nicolás, t-478 §5): no failover, no rotation.
// Nothing in here ever switches an agent's account on its own; when the account an
// agent names is gone, the fallback is announced (`warning`), never silent.

export interface ClaudeProfile {
  /** Stable slug, e.g. 'cuenta-2'. What an agent's `account` field names. */
  id: string;
  /** What the user sees, e.g. 'Cuenta 2' or 'Max 20 — proyectos B'. */
  label: string;
  /** Absolute path, machine-specific. The CLI's CLAUDE_CONFIG_DIR. */
  configDir: string;
  /** t-948: who the CLI says is logged in there — the email (or user name) the
   *  login recorded, cached so every picker can show it next to the label. Not a
   *  secret and never a token: main reads ONE field of the CLI's profile record
   *  (main/accountIdentity.ts) and this gate keeps only a short plain string. */
  identity?: string;
}

export interface ClaudeAccountConfig {
  claudeProfiles?: ClaudeProfile[];
  /** Unset = the CLI's own default login (~/.claude): exactly today's behaviour. */
  defaultClaudeProfileId?: string;
}

/**
 * t-2116: an EXPLICIT "the CLI's own login, never a profile" choice — what the Account
 * picker's "Default (Account 1)" option now saves (AddAgentModal.tsx / EditAgentModal.tsx),
 * as distinct from `agent.account` being plain `undefined` (never touched at all).
 *
 * Before this, both meant the same falsy value, and `resolveClaudeAccount`'s `fallback()`
 * applied `defaultClaudeProfileId` to EITHER — correct for a brand-new agent that has never
 * named an account (so it lands wherever the operator configured new agents to land), wrong
 * for one whose account was deliberately reset: the human picked "Default" specifically to
 * move OFF the account `defaultClaudeProfileId` names, edited, restarted by hand, and kept
 * landing right back on it — every single restart, because nothing on the resolve path could
 * tell the two intents apart. Reproduced against this floor's own config.json/registry.json
 * (research/munder-difflin/t-2116-accounts-jim.md, P1).
 *
 * Never collides with a real profile id: `nextProfileIdentity` only ever mints `cuenta-<n>`.
 */
export const ACCOUNT_DEFAULT = 'default';

/** The operator's hand-made wrapper for "account 2" (exports
 *  CLAUDE_CONFIG_DIR=$HOME/.claude-alt, then execs claude). The fork stops
 *  depending on it; it is never modified or deleted — the packaged 0.4.6 app
 *  still uses it. */
export const LEGACY_WRAPPER = 'claude-alt';

export function isAbsolutePath(p: string): boolean {
  return /^\//.test(p) || /^[A-Za-z]:[\\/]/.test(p) || /^\\\\/.test(p);
}

const trimSlash = (p: string): string => (p.length > 1 ? p.replace(/[\\/]+$/, '') : p);

/** Keep only well-formed {id, label, configDir} string triples with an absolute
 *  dir and a unique id, plus an optional `identity` that passes `sanitizeAccountIdentity`.
 *  Any other field is DROPPED — this is the gate that keeps a token (or anything
 *  else) from ever being persisted as part of a profile. */
export function sanitizeClaudeProfiles(raw: unknown): ClaudeProfile[] {
  if (!Array.isArray(raw)) return [];
  const out: ClaudeProfile[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const { id, label, configDir } = r as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || seen.has(id)) continue;
    if (typeof label !== 'string' || !label.trim()) continue;
    if (typeof configDir !== 'string' || !isAbsolutePath(configDir)) continue;
    seen.add(id);
    const identity = sanitizeAccountIdentity((r as Record<string, unknown>).identity);
    out.push({ id, label: label.trim().slice(0, 80), configDir: trimSlash(configDir), ...(identity ? { identity } : {}) });
  }
  return out;
}

/** t-948: an account identity as the app will keep and show it — an email or a user
 *  name. A short single-line printable string without spaces, or undefined. A JWT or a
 *  key is refused by shape (no dots-and-base64 blobs, nothing longer than an address),
 *  so even a wrong field handed in cannot reach the config. */
export function sanitizeAccountIdentity(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  if (!s || s.length > 254 || /[\s\u0000-\u001f\u007f]/.test(s)) return undefined;
  if (/^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\./.test(s)) return undefined; // a JWT
  if (/^(sk-|ghp_|gho_|xox[abp]-)/i.test(s)) return undefined; // a key, not a person
  return s;
}

/** t-948: the alias next to the identity the login reported — "Trabajo · ana@x.com".
 *  Just the label when there is no identity, or when the label already IS it. */
export function labelWithIdentity(label: string, identity: string | undefined): string {
  return identity && identity !== label ? `${label} · ${identity}` : label;
}

export function profileById(cfg: ClaudeAccountConfig, id: string | undefined): ClaudeProfile | undefined {
  if (!id) return undefined;
  return sanitizeClaudeProfiles(cfg.claudeProfiles).find((p) => p.id === id);
}

export function profileForDir(cfg: ClaudeAccountConfig, dir: string): ClaudeProfile | undefined {
  const d = trimSlash(dir);
  return sanitizeClaudeProfiles(cfg.claudeProfiles).find((p) => p.configDir === d);
}

/** What a roster row shows for an agent's account — subtly, and ONLY when it
 *  names a real, resolvable, non-default profile. An unset `account`, an id
 *  that no longer resolves, or a config with zero profiles (the CLI's own
 *  account is never a config entry) all yield undefined here on purpose: the
 *  caller appends this to an existing line rather than adding a new one, so
 *  "nothing to show" must mean "render exactly what was there before" (t-481
 *  follow-up — shared by AgentCard/AgentStrip and FullscreenTerminal's
 *  SidebarRow, which used to duplicate this one-liner each). */
export function agentAccountLabel(agent: { account?: string }, cfg: ClaudeAccountConfig | null | undefined): string | undefined {
  if (!agent.account || !cfg) return undefined;
  return profileById(cfg, agent.account)?.label;
}

/** True when the command's executable is the claude-alt wrapper (bare or by path). */
export function usesClaudeAltWrapper(command: string | undefined): boolean {
  const first = (command ?? '').trim().split(/\s+/)[0] ?? '';
  return first.replace(/\\/g, '/').split('/').pop() === LEGACY_WRAPPER;
}

/** Swap ONLY the wrapper for the plain `claude` binary; every argument is kept
 *  byte for byte. A command that is not the wrapper is returned unchanged. */
export function normalizeLegacyCommand(command: string): string {
  return usesClaudeAltWrapper(command) ? command.trim().replace(/^\S+/, 'claude') : command;
}

export interface ClaudeAccountResolution {
  /** The profile whose dir becomes CLAUDE_CONFIG_DIR. Undefined = no env is set:
   *  the CLI's own default login, exactly as before this feature. */
  profile?: ClaudeProfile;
  /** What to spawn. Unchanged, except that the claude-alt wrapper is swapped for
   *  `claude` whenever the account travels by env instead — the wrapper would
   *  otherwise force its own dir over the agent's account. */
  command: string;
  /** The account the agent (or the default) names no longer exists and a
   *  fallback is in use. Must reach the user: never a silent account switch. */
  warning?: string;
  /** The agent ran through claude-alt and now runs on the matching registered
   *  profile: the caller should persist `account` + the normalised command. */
  migratedFromWrapper?: boolean;
  /** claude-alt is in use but its dir is not registered as a profile. Nothing
   *  changes (the wrapper still selects its account); the UI can offer to
   *  register it. */
  legacyUnregistered?: boolean;
  /** t-2116: this `profile`-less resolution is an EXPLICIT "the CLI's own login, no
   *  profile, ever" choice (ACCOUNT_DEFAULT) — not merely "nothing else matched". Read by
   *  `claudeConfigDirOverride`: an explicit choice must win over an inherited
   *  CLAUDE_CONFIG_DIR (P2); the ordinary "nothing configured at all" case must not touch
   *  it at all, preserving the zero-change guarantee below for an agent/config this
   *  feature was never involved with. */
  explicitDefault?: boolean;
}

/**
 * Which account a Claude agent spawns on. `legacyDir` is where claude-alt points
 * (~/.claude-alt), passed in so this stays pure.
 *
 * Zero-change guarantee: no profiles, no default, no account and a plain command
 * resolve to `{ command }` — no env, no rewrite, nothing.
 */
export function resolveClaudeAccount(
  cfg: ClaudeAccountConfig,
  agent: { account?: string; command: string },
  legacyDir: string
): ClaudeAccountResolution {
  const fallback = (): { profile?: ClaudeProfile; note: string; warn?: string } => {
    const id = cfg.defaultClaudeProfileId;
    if (!id) return { note: 'the default Claude login' };
    const d = profileById(cfg, id);
    return d ? { profile: d, note: d.label }
      : { note: 'the default Claude login', warn: `the default account "${id}" no longer exists` };
  };
  const wrapper = usesClaudeAltWrapper(agent.command);
  // t-2116: the explicit sentinel short-circuits BEFORE the generic truthy branch below and
  // never reaches `fallback()` — that is the whole point of it existing. Any wrapper command
  // is dropped too (a contradictory state in practice, but "explicit default" must win: no
  // CLAUDE_CONFIG_DIR, no migratedFromWrapper, nothing to persist as the migration target).
  if (agent.account === ACCOUNT_DEFAULT) {
    return { command: normalizeLegacyCommand(agent.command), explicitDefault: true };
  }
  if (agent.account) {
    const p = profileById(cfg, agent.account);
    if (p) {
      return { profile: p, command: normalizeLegacyCommand(agent.command), ...(wrapper ? { migratedFromWrapper: true } : {}) };
    }
    const f = fallback();
    return {
      ...(f.profile ? { profile: f.profile } : {}),
      command: normalizeLegacyCommand(agent.command),
      warning: `The Claude account "${agent.account}" this agent was assigned no longer exists; `
        + `it is running on ${f.note} instead.${f.warn ? ` (Also: ${f.warn}.)` : ''}`
    };
  }
  if (wrapper) {
    const p = profileForDir(cfg, legacyDir);
    return p
      ? { profile: p, command: normalizeLegacyCommand(agent.command), migratedFromWrapper: true }
      : { command: agent.command, legacyUnregistered: true };
  }
  const f = fallback();
  return {
    ...(f.profile ? { profile: f.profile } : {}),
    command: agent.command,
    ...(f.warn ? { warning: `${f.warn[0].toUpperCase()}${f.warn.slice(1)}; new agents run on the default Claude login.` } : {})
  };
}

/**
 * t-2116 (P2, F1) / t-2133 (P0, both F1 and the original t-2116 fix corrected a second time —
 * human report, Windows, 2026-11-06, then Jim's re-measurement against the real CLI): what
 * CLAUDE_CONFIG_DIR EVERY claude spawn sets, given its `resolveClaudeAccount` result.
 *
 * - A resolution WITH a profile: that profile's dir. Unaffected by anything below, on every
 *   platform.
 * - Anything else (an EXPLICIT "default" choice, OR no profiles/no default/no account ever
 *   named at all): `undefined` — on EVERY platform, no exceptions. Two prior answers were
 *   tried here and both were wrong, for the same underlying reason (Jim, 2026-11-06, CLI
 *   2.1.319, decoy HOME, cwd deliberately NOT $HOME):
 *   - F1's answer, the EMPTY STRING, assumed `''` resolves identically to the var being
 *     unset. It does not: with `CLAUDE_CONFIG_DIR=''`, the CLI reads `.claude.json` from
 *     $HOME (so F1's narrower claim about THAT file held), but resolves its CONFIG DIR
 *     (`projects/`, credentials, backups, plugins) against the spawn's CURRENT WORKING
 *     DIRECTORY, not $HOME/.claude — exactly the human's Windows "/login can't save
 *     credentials" (nothing under the agent's cwd is where the CLI's own later reads expect
 *     it) and a live Linux bug besides (an agent writes `projects/`/`backups/`/`plugins/`
 *     into its repo cwd, which can get committed, and `--resume` looks in the wrong `projects/`).
 *   - t-2133's first correction, naming `defaultClaudeDir()` out loud on win32/linux, undid
 *     that but reopened F1's ORIGINAL finding: the CLI keeps its real profile record
 *     (`.claude.json`) as a SIBLING of that dir when the var is unset, and MOVES it INSIDE
 *     the dir the instant the var names it explicitly — Jim confirmed this still reproduces
 *     on 2.1.319, not merely on the older build F1 was measured against.
 *   - The one answer with no failure mode on any platform is for the var to be GENUINELY
 *     ABSENT from the child's env — not `''`, not the default dir named out loud, and
 *     (critically, on every platform, not just darwin) not merely unwritten by THIS layer
 *     either: an inherited CLAUDE_CONFIG_DIR (an operator's old Windows `setx`, or any
 *     parent-process export) must be stripped too, or it silently wins instead. That
 *     stripping is the caller's job (ptyEnv.ts's `unset` parameter, index.ts's call site
 *     below) — this function only answers whether a DIR NAME should be set at all.
 */
export function claudeConfigDirOverride(
  resolution: { profile?: Pick<ClaudeProfile, 'configDir'>; explicitDefault?: boolean }
): string | undefined {
  return resolution.profile ? resolution.profile.configDir : undefined;
}

/** The account id a command implies — for seeding an Add/Edit form from a
 *  legacy claude-alt command BEFORE the model picker rebuilds that command. */
export function accountForCommand(cfg: ClaudeAccountConfig, command: string | undefined, legacyDir: string): string | undefined {
  return usesClaudeAltWrapper(command) ? profileForDir(cfg, legacyDir)?.id : undefined;
}

/** Changing an agent's account starts a NEW session: transcripts live inside the
 *  config dir, so `--resume` cannot cross accounts. The UI warns when this is true. */
export function accountChangeStartsNewSession(cfg: ClaudeAccountConfig, from: string | undefined, to: string | undefined): boolean {
  const dir = (a: string | undefined): string => resolveClaudeAccount(cfg, { account: a, command: 'claude' }, '').profile?.configDir ?? '';
  return dir(from) !== dir(to);
}

/** id and number of the next profile. The CLI's own login is account 1, so the first
 *  added profile is number 2. The default LABEL is main's to word, in the UI language
 *  (`mainUi.accountN`, t-590 S12); the id `cuenta-N` is config data and never changes. */
export function nextProfileIdentity(profiles: ClaudeProfile[]): { id: string; n: number } {
  const ids = new Set(profiles.map((p) => p.id));
  let n = profiles.length + 2;
  while (ids.has(`cuenta-${n}`)) n++;
  return { id: `cuenta-${n}`, n };
}

/**
 * Rebuilding a command from the preset (the model picker, the provider picker,
 * Edit Agent's save) used to turn `claude-alt …` into `claude …` — the agent
 * silently fell to account 1 (AddAgentModal.tsx, t-478 §1.3.1). Keep the
 * wrapper when the previous command had it and the rebuilt one runs plain
 * `claude`; the spawn then moves the account onto CLAUDE_CONFIG_DIR once the
 * wrapper's dir is a registered profile (resolveClaudeAccount).
 */
export function keepLegacyWrapper(previous: string | undefined, rebuilt: string): string {
  if (!usesClaudeAltWrapper(previous)) return rebuilt;
  const exe = (rebuilt.trim().split(/\s+/)[0] ?? '').replace(/\\/g, '/').split('/').pop();
  if (exe !== 'claude') return rebuilt;
  const wrapper = (previous ?? '').trim().split(/\s+/)[0];
  return rebuilt.trim().replace(/^\S+/, wrapper);
}
