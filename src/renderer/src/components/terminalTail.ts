/**
 * t-532 (Jim's t-512 backlog item 5, B2): the last few lines of an agent's
 * terminal as PLAIN TEXT, for the live tail on the Pro monitor's agent cards.
 *
 * The source is the xterm buffer terminalPool already keeps for every live pty
 * (App pre-warms one per agent at spawn). It is the rendered screen, so the
 * TUI's cursor moves and repaints are already resolved: there is nothing left
 * to scrape. Reading it costs no IPC and creates no terminal.
 *
 * Pure on purpose (no xterm, no DOM), so the rule can be tested in node.
 */

/** The slice of xterm's IBuffer this reads. */
export interface TailBufferLine {
  translateToString(trimRight?: boolean): string;
}
export interface TailBuffer {
  readonly length: number;
  getLine(y: number): TailBufferLine | undefined;
}

/** The frames (sec-16/17) show three visible lines in the card's box. */
export const TAIL_LINES = 3;
/** Never walk further up than this looking for content: a screen of blank
 *  rows must not turn a 1 s tick into a scan of a 100000-line scrollback. */
export const TAIL_MAX_SCAN = 64;
/** A card is narrow; a line longer than this is cut before it reaches React. */
export const TAIL_MAX_CHARS = 240;

/** A row that is only the box a TUI paints around its input (or blank) says
 *  nothing about what the agent is doing. A row with any text inside is kept. */
const CHROME_ONLY = /^[\s─-╿>❯|]*$/;

/** The last `n` rows with content, top to bottom. */
export function tailFromBuffer(buf: TailBuffer, n: number = TAIL_LINES): string[] {
  if (!(n > 0)) return [];
  const out: string[] = [];
  const stop = Math.max(0, buf.length - TAIL_MAX_SCAN);
  for (let y = buf.length - 1; y >= stop && out.length < n; y--) {
    const line = buf.getLine(y);
    if (!line) continue;
    const text = line.translateToString(true);
    if (CHROME_ONLY.test(text)) continue;
    out.push(text.length > TAIL_MAX_CHARS ? text.slice(0, TAIL_MAX_CHARS) : text);
  }
  return out.reverse();
}
