/**
 * t-2017 (Steady Monitor BUG 2, part d): notice an engine CLI that started but is not signed in.
 *
 * Kimi with no session prints "No model configured. Run kimi and use /login" and then does
 * nothing: to the operator the agent just looks idle. This reads the START of a PTY's output for
 * the CLIs' own sign-in messages so main can put a badge on the agent's card (hive.markDegraded),
 * which clears on the agent's first readable hook event — i.e. once it actually works.
 *
 * Only the first LOGIN_WATCH_BYTES of a session are watched: these messages come from the
 * startup screen, and an agent that later prints "/login" while editing auth code must not be
 * flagged for it. Pure and electron-free so a test executes it.
 */

/** How much of a session's output (from its start) the watch reads before it stops. */
export const LOGIN_WATCH_BYTES = 64 * 1024;

// The CLIs' own wording, matched after ANSI is stripped. Kept narrow on purpose: each one is a
// sentence a CLI prints about ITSELF, not a word that appears in ordinary code or prose.
const PATTERNS: readonly RegExp[] = [
  /No model configured/i, // kimi-code: "No model configured. Run kimi and use /login"
  /\bNot logged in\b/i, // claude: "Not logged in · Please run /login"
  /\bPlease run \/login\b/i // claude: "Invalid API key · Please run /login"
];

// CSI/OSC sequences and lone ESC pairs: enough to read a TUI's text, not a full terminal model.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

/** True when `text` contains one of the CLIs' "not signed in" messages. */
export function loginRequiredIn(text: string): boolean {
  const plain = stripAnsi(text);
  return PATTERNS.some((re) => re.test(plain));
}

/**
 * One session's watch: feed it every output chunk; it answers true ONCE, on the chunk that
 * completes a match, and never again (so a CLI that repeats the message raises one badge).
 * A match split across two chunks is still found: a small overlap of the previous text is kept.
 */
export class LoginWatch {
  private seen = 0;
  private carry = '';
  private done = false;

  feed(chunk: string): boolean {
    if (this.done) return false;
    if (this.seen >= LOGIN_WATCH_BYTES) { this.done = true; return false; }
    const room = LOGIN_WATCH_BYTES - this.seen;
    const part = chunk.length > room ? chunk.slice(0, room) : chunk;
    this.seen += part.length;
    const text = this.carry + part;
    if (loginRequiredIn(text)) { this.done = true; return true; }
    this.carry = text.slice(-256);
    return false;
  }
}

/** The sign-in command the badge tells the operator to run, for the engine binary `bin`. */
export function loginCommandFor(bin: string): string {
  const safe = (bin || '').replace(/[^A-Za-z0-9._-]/g, '');
  if (safe === 'claude') return '`claude` then /login';
  return safe ? `\`${safe} login\`` : 'its login command';
}
