/**
 * Environment construction for agent PTYs, as a pure function so the layering
 * is testable off-process (the same trick `buildMissingCliScript` uses for its
 * `platform` parameter).
 *
 * The layering rule, bottom to top:
 *   1. the inherited environment, minus the parent Claude session's identity
 *   2. the app's own defaults (PATH, terminal identity, locale)
 *   3. per-agent values (`opts.env`) — always win, even over the strip below
 */

/**
 * The app is often launched from INSIDE a Claude Code session (`npm run dev`
 * typed into a claude terminal), so that session's identity markers arrive via
 * `process.env` and would flow into every agent CLI. CLAUDE_CODE_CHILD_SESSION
 * makes the agent believe it is a child session and silently DISABLES
 * transcript saving ("Transcript saving is off — inherited
 * CLAUDE_CODE_CHILD_SESSION marker"), which breaks --resume for every agent of
 * that run: their sessions never reach disk (bit us live 2026-08-16/17 — no
 * worker transcript ever existed). The session id, pid, messaging socket+token,
 * effort, execpath and entrypoint likewise all describe the PARENT session,
 * never a fresh agent.
 *
 * Stripped by PREFIX rather than by name: the CLI grows new markers faster
 * than a hardcoded list keeps up (a five-name list was already seven short of
 * a live session's dump when review caught it). Agents are top-level sessions
 * regardless of how the app was launched, so they inherit NONE of the parent's
 * Claude identity.
 */
const CLAUDE_MARKER_RE = /^CLAUDE(CODE|_)/;

/**
 * Configuration, not identity: these share the prefix but are the OPERATOR's
 * own choices — where the CLI keeps its config, how it authenticates, which
 * backend serves it. An operator who exported them wants agents to see them,
 * and stripping them breaks agents in exactly the quiet way the strip above
 * exists to prevent. Everything session-scoped stays out of this list.
 */
const CLAUDE_CONFIG_KEEP = new Set([
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX'
]);

export function buildPtyEnv(
  parentEnv: NodeJS.ProcessEnv,
  userPath: string,
  agentEnv?: Record<string, string>,
  platform: NodeJS.Platform = process.platform,
  unset?: string[]
): Record<string, string> {
  // Layer 1 — inherit, minus the parent session's Claude identity. Only this
  // layer is stripped: a marker set deliberately via `agentEnv` below survives,
  // so per-agent environment overrides (and future per-agent env features)
  // cannot be silently wiped by the strip.
  const inherited: Record<string, string> = {};
  for (const [k, v] of Object.entries(parentEnv)) {
    if (v === undefined) continue;
    if (CLAUDE_MARKER_RE.test(k) && !CLAUDE_CONFIG_KEEP.has(k)) continue;
    inherited[k] = v;
  }
  // t-2121 (Jim's review, same class as D2 below, extended): layer 2 (PATH/TERM/COLORTERM/
  // FORCE_COLOR/LANG/LC_CTYPE) and layer 3 (agentEnv) computed together, FIRST, as `own` — the
  // single source of truth for both what this function actually sets and what the win32 dedup
  // below must protect. D2 (just below) originally deduped `inherited` only against `agentEnv`
  // (layer 3); it missed layer 2, which this function sets UNCONDITIONALLY regardless of
  // agentEnv. The live bug that leaves open: pty.ts spreads `process.env` (Windows' own `Path`,
  // cased however Windows wrote it) into `parentEnv`, so it survives into `inherited` as `Path`
  // — a key D2's old dedup never looked at, since it only matched `agentEnv`'s keys — while this
  // function separately sets `PATH: userPath` below. Two case-differing keys in the one JS
  // object Windows cannot tell apart: node-pty emits them in object order and Windows' env-block
  // lookup takes the first match, so the agent likely ran on the INHERITED Path, never
  // `userPath`.
  const own: Record<string, string> = {
    PATH: userPath,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    // Help apps that look for a real interactive shell
    FORCE_COLOR: '1',
    // A Finder/Dock-launched Electron app inherits NO locale from launchd
    // (`launchctl getenv LANG` is empty), so without this every child runs in
    // the C/POSIX locale — where macOS's CoreFoundation default text encoding
    // is Mac OS Roman (__CF_USER_TEXT_ENCODING=<uid>:0:0). Any locale-sensitive
    // tool an agent runs then decodes UTF-8 as MacRoman and paints mojibake
    // into the grid ("—" → "‚Äî"), which copy faithfully reproduces. This
    // terminal IS UTF-8 (xterm.js + Unicode11), so say so.
    //
    // LC_CTYPE only, deliberately: it is the character-encoding category. Using
    // LC_ALL would also override collation and date formatting for every user
    // who never exported a locale. A locale the user really did export wins.
    ...(platform === 'win32'
      ? {}
      : {
          LANG: parentEnv.LANG ?? 'en_US.UTF-8',
          LC_CTYPE:
            parentEnv.LC_ALL ?? parentEnv.LC_CTYPE ?? parentEnv.LANG ?? 'en_US.UTF-8'
        }),
    // Per-agent hive identity (AGENT_ID, HIVE_ROOT, …) when provided.
    ...(agentEnv ?? {})
  };
  // t-2116 (D2, Jim's review, win32 only): the OS env block is case-INSENSITIVE on Windows,
  // but this object's keys are not — an inherited `Claude_Config_Dir` (a Windows `setx`, cased
  // however the operator typed it once) and our own `CLAUDE_CONFIG_DIR` would both survive
  // into this SAME JS object as two distinct keys, and which one wins once Windows actually
  // merges them into one process env block is undefined (CreateProcessW's own rules, not
  // ours). Every OTHER platform keeps env vars genuinely case-sensitive, where a
  // differently-cased key is a real, different variable — this must never run there.
  // t-2121 extends this to EVERY key `own` holds (layer 2 included), not just agentEnv's.
  if (platform === 'win32') {
    const overriding = new Set(Object.keys(own).map((k) => k.toLowerCase()));
    for (const k of Object.keys(inherited)) {
      if (!(k in own) && overriding.has(k.toLowerCase())) delete inherited[k];
    }
  }
  // t-2133 (Jim's correction — F1 reproduces on 2.1.319, AND an empty CLAUDE_CONFIG_DIR is
  // NOT equivalent to unset: the CLI resolves its config dir, credentials file, transcripts
  // and backups against the agent's CWD instead, which is the human's exact Windows "/login
  // can't save credentials" and a live Linux bug (writes projects//backups/plugins into the
  // repo cwd)). The explicit-default/no-profile Claude account needs CLAUDE_CONFIG_DIR
  // GENUINELY ABSENT from the final env — not merely excluded from `own` above, which only
  // stops THIS layer from setting it; CLAUDE_CONFIG_KEEP (above) deliberately lets an
  // inherited one through for an operator who exported it on purpose, and that is exactly
  // what must NOT survive here. `unset` names are deleted from `inherited` directly,
  // case-insensitively on win32 (so an inherited `Claude_Config_Dir`, cased however an
  // operator's old `setx` typed it, cannot survive either) — checked unconditionally, not
  // gated on whether `own` happens to hold the same key, unlike the dedup immediately above.
  if (unset?.length) {
    const toDrop = platform === 'win32' ? new Set(unset.map((k) => k.toLowerCase())) : new Set(unset);
    for (const k of Object.keys(inherited)) {
      const match = platform === 'win32' ? toDrop.has(k.toLowerCase()) : toDrop.has(k);
      if (match) delete inherited[k];
    }
  }
  return { ...inherited, ...own };
}
