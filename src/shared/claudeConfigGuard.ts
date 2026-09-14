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

/** Waits between checks of the config file (pre-spawn gate) and between restarts of
 *  a claude that hit the screen; the last value repeats. */
export const CONFIG_RETRY_DELAYS_MS: readonly number[] = [3_000, 10_000, 30_000];

export function retryDelay(attempt: number): number {
  return CONFIG_RETRY_DELAYS_MS[Math.min(Math.max(attempt, 0), CONFIG_RETRY_DELAYS_MS.length - 1)];
}

/** The config-error restarter (main/configErrorRestart.ts): how long a claude's start is
 *  watched for the screen, and how many checks it makes before giving up (~10 minutes at
 *  the 30 s cadence). Kept here so the renderer's boot loop can size itself from them (t-593d). */
export const CONFIG_RESTART_WATCH_MS = 30_000;
export const CONFIG_RESTART_MAX_ATTEMPTS = 22;

/** The restarter's whole ladder: the waits before each of its checks, the last of which
 *  gives up — 3 s + 10 s + 20 × 30 s = 613 s. */
export function configRestartLadderMs(maxAttempts: number = CONFIG_RESTART_MAX_ATTEMPTS): number {
  let ms = 0;
  for (let attempt = 0; attempt < maxAttempts; attempt++) ms += retryDelay(attempt);
  return ms;
}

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
 *  own env wins (its account's config dir), then the app's, then the default. */
export function claudeConfigFilePath(agentEnv: Record<string, string | undefined> | undefined, appEnv: Record<string, string | undefined>, home: string): string {
  const dir = agentEnv?.CLAUDE_CONFIG_DIR || appEnv.CLAUDE_CONFIG_DIR || `${home.replace(/[\\/]+$/, '')}/.claude`;
  return `${dir.replace(/[\\/]+$/, '')}/.config.json`;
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
