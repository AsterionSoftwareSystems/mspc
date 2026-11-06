/**
 * t-593 — Claude's "Configuration error" screen, and the config file behind it.
 *
 * While a Claude Code Bash command runs in its sandbox, bubblewrap leaves
 * ~/.claude/.config.json on the host as a 0-byte read-only placeholder (it comes
 * and goes). A `claude` that starts in that window prints
 *   "Claude configuration file at ~/.claude/.config.json is corrupted: JSON Parse error …"
 * and stops at
 *   "Configuration error — 1. Exit and fix manually (default) / 2. Reset with default configuration".
 * Our automation types Enter into a fresh agent (the seed, god's boot, a nudge),
 * and Enter picks Exit. So: recognise the screen, never answer it, wait for the
 * file to be absent or valid, and try again.
 *
 * Pure (no fs, no electron): the main process reads the file and feeds bytes in.
 * Nothing in the app ever creates, edits or deletes that file — only reads it.
 */

/** t-593e: how often the pre-spawn gate and the restarter re-read the config file. The
 *  0-byte placeholder comes and goes in seconds — Claude Code's own Bash sandbox, from any
 *  session on this account, puts it there for as long as a sandboxed command runs
 *  (hive/research/munder-difflin/t593e-config-empty-stanley.md) — so a fast poll up to a
 *  TIME cap finds the absent windows that the old 3/10/30 s back-off kept missing (fork
 *  #57 took 9 minutes to come back). One stat/read of one small file per second. */
export const CONFIG_POLL_MS = 1_000;
/** Before any claude is started, a second read this long after an OK one: both must say
 *  absent or valid. It narrows the race with a placeholder that appears between our check
 *  and claude's own read of the file (the restarter still covers what is left of it). */
export const CONFIG_CONFIRM_MS = 500;
/** The pre-spawn gate's cap: past it the spawn goes ahead anyway (the restarter is the net). */
export const CONFIG_GATE_MAX_WAIT_MS = 5 * 60_000;

/** The config-error restarter (main/configErrorRestart.ts): how long a claude's start is
 *  watched for the screen, and how long after its FIRST kill it keeps checking the file
 *  before giving up. Kept here so the renderer's boot loop can size itself from them (t-593d). */
export const CONFIG_RESTART_WATCH_MS = 30_000;
export const CONFIG_RESTART_GIVE_UP_MS = 10 * 60_000;

/** The restarter's whole budget after it first sees the screen: a check made just before
 *  CONFIG_RESTART_GIVE_UP_MS schedules one more CONFIG_POLL_MS later, and an OK one is
 *  confirmed CONFIG_CONFIRM_MS after that — so its last possible restart comes at 601.5 s
 *  (Kelly's nit on 966f118: the helper used to leave that last poll out). (t-593e; the
 *  3/10/30 s ladder it replaces gave 613 s.) */
export function configRestartBudgetMs(): number {
  return CONFIG_RESTART_GIVE_UP_MS + CONFIG_POLL_MS + CONFIG_CONFIRM_MS;
}

/** t-637: how long the file may keep a claude from starting before the operator and god are told. A live sandbox
 *  placeholder normally comes and goes in seconds; one that stays a minute is the leaked kind that stops every spawn. */
export const CONFIG_NOTICE_AFTER_MS = 60_000;

export type ClaudeConfigState = 'absent' | 'valid' | 'invalid';

/** `null` = the file does not exist. Anything that is not a JSON document (a 0-byte
 *  placeholder included) is 'invalid' — exactly what makes claude stop at the screen. */
export function classifyClaudeConfig(raw: Uint8Array | string | null): ClaudeConfigState {
  if (raw === null) return 'absent';
  const text = typeof raw === 'string' ? raw : new TextDecoder('utf-8', { fatal: false }).decode(raw);
  try {
    JSON.parse(text);
    return 'valid';
  } catch {
    return 'invalid';
  }
}

/** A state that lets claude start without the screen. */
export function configAllowsStart(s: ClaudeConfigState): boolean {
  return s === 'absent' || s === 'valid';
}

/** The file a claude reads: `<CLAUDE_CONFIG_DIR or ~/.claude>/.config.json`. The agent's
 *  own env wins (its account's config dir), then the app's, then the default.
 *
 * t-2116 (D1, Jim's review): "the agent's own env wins" means winning on PRESENCE of the
 * key, not on its truthiness. An agent that names CLAUDE_CONFIG_DIR at all (even as '', the
 * shape this used to see before t-2133) keeps deciding for itself; appEnv is reached only
 * when the agent's own env never touched this at all (a non-Claude spawn, or any caller from
 * before this feature existed).
 *
 * t-2133 (P2, Kelly's review, same root as the fix that touched ptyEnv.ts/index.ts): since
 * round 3, a Claude spawn choosing the explicit-default/no-profile case no longer carries
 * CLAUDE_CONFIG_DIR in its env AT ALL — not even as '' — so the `'CLAUDE_CONFIG_DIR' in
 * agentEnv` check above can no longer tell "this agent explicitly wants the default" apart
 * from "this spawn never touched the question" (a non-Claude provider). Without `unset`, that
 * made the guard fall through to appEnv (the APP's own inherited CLAUDE_CONFIG_DIR — a
 * Windows `setx`, say) for exactly the spawn whose CHILD env was deliberately stripped of
 * that inherited value (ptyEnv.ts's `unset`) — the guard would then watch a DIFFERENT
 * account's config file than the one the CLI the child actually runs. `unset` names (mirrors
 * buildPtyEnv's own parameter) are checked AFTER `agentEnv`'s own presence (a real profile's
 * dir still wins, same as always) but BEFORE `appEnv` — forcing `defaultDir` for exactly the
 * case the caller already knows resolves there, instead of falling through to whatever the
 * app itself happens to have inherited. */
export function claudeConfigFilePath(
  agentEnv: Record<string, string | undefined> | undefined,
  appEnv: Record<string, string | undefined>,
  home: string,
  unset?: string[]
): string {
  const defaultDir = `${home.replace(/[\\/]+$/, '')}/.claude`;
  const dir = (agentEnv && 'CLAUDE_CONFIG_DIR' in agentEnv)
    ? (agentEnv.CLAUDE_CONFIG_DIR || defaultDir)
    : unset?.includes('CLAUDE_CONFIG_DIR')
      ? defaultDir
      : (appEnv.CLAUDE_CONFIG_DIR || defaultDir);
  return `${dir.replace(/[\\/]+$/, '')}/.config.json`;
}

/** t-637: what is wrong with a claude config file. 'missing' and 'ok' let claude start; the other three stop it at
 *  its "Configuration error" screen. */
export type ClaudeConfigDetail = 'missing' | 'empty' | 'unparsable' | 'unreadable' | 'ok';
/** READ-ONLY facts main gathers about the file: a stat and a read, nothing else. */
export interface ClaudeConfigFacts {
  exists: boolean;
  size?: number;
  /** stat's mode; only its permission bits are shown. */
  mode?: number;
  /** The file's text, or undefined when it could not be read. */
  text?: string;
}
export interface ClaudeConfigDiagnosis { path: string; detail: ClaudeConfigDetail; size: number | null; mode: string | null }

/** t-637: name the cause. Claude reads this legacy <CLAUDE_CONFIG_DIR or ~/.claude>/.config.json BEFORE its main
 *  ~/.claude.json whenever it exists, so an empty (a leaked 0-byte sandbox placeholder), unparsable or unreadable
 *  one stops every new claude session. The mode is the permission bits in octal, e.g. '0444'. */
export function diagnoseClaudeConfig(path: string, f: ClaudeConfigFacts): ClaudeConfigDiagnosis {
  const mode = typeof f.mode === 'number' ? '0' + (f.mode & 0o777).toString(8).padStart(3, '0') : null;
  const size = typeof f.size === 'number' ? f.size : null;
  if (!f.exists) return { path, detail: 'missing', size: null, mode: null };
  if (f.text === undefined) return { path, detail: 'unreadable', size, mode };
  if (f.text.trim() === '') return { path, detail: 'empty', size, mode };
  return { path, detail: classifyClaudeConfig(f.text) === 'valid' ? 'ok' : 'unparsable', size, mode };
}

/** A detail that stops claude at its "Configuration error" screen. */
export function configDetailBlocks(d: ClaudeConfigDetail): boolean {
  return d === 'empty' || d === 'unparsable' || d === 'unreadable';
}

/** Terminal output → plain text: CSI and OSC sequences and other escapes removed. */
export function stripTerminal(s: string): string {
  return s
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '');
}

/**
 * Does this text show the screen? Compared with every space removed: a TUI often
 * places words with cursor moves instead of spaces, so after stripping the escapes
 * "Configuration error" can arrive as "Configurationerror".
 */
export function showsConfigErrorScreen(plain: string): boolean {
  const c = plain.replace(/\s+/g, '').toLowerCase();
  // Either line of the real screen, never a bare word: "no configuration errors" must not match.
  return (c.includes('configurationfileat') && c.includes('iscorrupted'))
    || (c.includes('configurationerror') && (c.includes('resetwithdefaultconfiguration') || c.includes('exitandfixmanually')));
}

/**
 * Feeds raw PTY chunks and answers "the screen is up" once. Only ARMED during the
 * start of a claude: an agent that later prints these words while working (say, one
 * working on this very card) must never be mistaken for the screen. Keeps a short
 * tail so text split across chunks still matches.
 */
export class ConfigScreenWatch {
  private tail = '';
  private armed = true;
  constructor(private readonly maxChars = 4000) {}
  feed(chunk: string): boolean {
    if (!this.armed) return false;
    this.tail = (this.tail + stripTerminal(chunk)).slice(-this.maxChars);
    return showsConfigErrorScreen(this.tail);
  }
  disarm(): void { this.armed = false; this.tail = ''; }
  rearm(): void { this.armed = true; this.tail = ''; }
  get isArmed(): boolean { return this.armed; }
}

/** How much of the END of a screen the submit blocker reads: the dialog is the last
 *  thing a claude draws, so text that merely mentions it higher up — an agent quoting
 *  it while working — never blocks a delivery. */
export const BLOCKER_TAIL_CHARS = 2000;

export const CONFIG_ERROR_REASON = 'config error: claude is at its "Configuration error" screen (an Enter would pick "Exit")';

/**
 * t-593 stage 2: a SUBMIT_BLOCKERS entry (src/shared/submitVerify.ts). With it, no
 * automated writer (the renderer queue, main's nudge, a hidden session) ever types onto
 * that screen or sends it an Enter; the hidden session fails with this reason, which
 * starts with "config error".
 */
export function configErrorBlocker(screen: string): string | null {
  return showsConfigErrorScreen(stripTerminal(screen).slice(-BLOCKER_TAIL_CHARS)) ? CONFIG_ERROR_REASON : null;
}
