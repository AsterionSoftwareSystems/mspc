// t-556a (god, from t-556): at restart #31 the renderer did nothing for 302 s and nothing
// recorded why: its console never reaches the run log, and no event says when it is ready.
// This forwards the renderer's WARNINGS and ERRORS to main's stdout, capped, and names the
// two boot events the renderer may write to the hive log. Nothing sensitive: no info or
// debug lines, one line each, cut short, long token-like strings redacted, and a rate cap
// so a loop cannot flood the log.

export type ConsoleLevel = 'info' | 'warning' | 'error' | 'debug';

/** At most this many lines per window; the rest are counted and reported once. */
export const MAX_LINES = 40;
export const WINDOW_MS = 10_000;
export const MAX_LEN = 400;

/** Lines never passed on. The voice actions log their raw args and spoken text on purpose
 *  (realtime/actions.ts), which can carry a dictated message: devtools only (Kelly, 3f772df). */
export const DROP_TAGS = [
  '[realtime-action]',
  // t-556c: the voice SDK's own logger (@openai/agents-realtime) logs the tool call here.
  'Error parsing tool call item'
];

/** t-556d: lines whose ORIGIN is the voice SDK never pass on, whatever they say. Its logger
 *  (agents-core getLogger: error/warn = console.error/warn) cannot be injected, and several
 *  paths interpolate tool arguments (dictated text). The build names that chunk voice-sdk-*
 *  (electron.vite.config.ts chunkFileNames); in dev, vite's pre-bundle is @openai_agents-*. */
export const SDK_SOURCE = /voice-sdk-|@openai[/_]agents/;

export function createConsoleForwarder(
  write: (line: string) => void,
  now: () => number = Date.now,
  setTimer: (fn: () => void, ms: number) => void = (fn, ms) => { setTimeout(fn, ms).unref?.(); }
): (level: ConsoleLevel, message: string, source?: string) => void {
  let windowStart = -Infinity;
  let count = 0;
  let suppressed = 0;
  // A flood that then stops must still report what it hid (Kelly, 3f772df): the count is
  // flushed at the window's end, not only when a later line opens a new window.
  const flush = (): void => {
    if (suppressed > 0) write(`[renderer] ${suppressed} more console lines suppressed`);
    suppressed = 0;
  };
  return (level, message, source) => {
    if (level !== 'warning' && level !== 'error') return;
    if (DROP_TAGS.some((tag) => String(message).includes(tag))) return;
    if (source && SDK_SOURCE.test(String(source))) return;
    const t = now();
    if (t - windowStart >= WINDOW_MS) {
      flush();
      windowStart = t;
      count = 0;
    }
    if (count >= MAX_LINES) {
      if (suppressed === 0) setTimer(flush, Math.max(0, windowStart + WINDOW_MS - t));
      suppressed += 1;
      return;
    }
    count += 1;
    const text = String(message)
      .replace(/\s+/g, ' ')
      .replace(/[A-Za-z0-9_-]{32,}/g, '[…]')
      .slice(0, MAX_LEN);
    const where = source ? ` (${String(source).split('/').pop()})` : '';
    write(`[renderer:${level}] ${text}${where}`);
  };
}

/** The only boot events the renderer may write to the hive log: no free text. */
export const BOOT_EVENT_KINDS = ['renderer-ready', 'hive-picker-open'] as const;
export type BootEventKind = (typeof BOOT_EVENT_KINDS)[number];

export function isBootEventKind(kind: unknown): kind is BootEventKind {
  return typeof kind === 'string' && (BOOT_EVENT_KINDS as readonly string[]).includes(kind);
}
