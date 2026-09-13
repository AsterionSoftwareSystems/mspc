/**
 * t-589 — the Stapler: a small floating puck, OS-wide and always on top, that
 * opens a ring of actions (mic / screen / camera / eye). This module is the part
 * of it with no `electron` import, so every rule it decides is testable on its own:
 * the IPC channel names, the puck's geometry, its permission rule, the window
 * options, and how a capture is worded as a message to Michael.
 *
 * The puck is a separate window with its own narrow preload (src/preload/stapler.ts)
 * and a CSP with no network at all (src/renderer/puck.html): it captures audio and
 * hands the bytes to main; main is the only side that reaches the transcriber
 * (Free Flow's Groq path, src/main/freeflow.ts) or writes a file.
 */

/** Channels between the puck window and main. The puck's preload repeats these
 *  literals (a sandboxed preload imports nothing but `electron`); a test pins them equal. */
export const STAPLER_PUCK_CHANNELS = {
  hello: 'stapler:hello',
  transcribe: 'stapler:transcribe',
  screenshot: 'stapler:screenshot',
  setExpanded: 'stapler:setExpanded'
} as const;

/** Channels between main and an app window: main asks the window holding Michael to
 *  queue a message for him (the composer's own queue), the window answers. */
export const STAPLER_DELIVER_CHANNEL = 'stapler:deliver';
export const STAPLER_DELIVERED_CHANNEL = 'stapler:delivered';
/** t-589 B: an app window hands main the puck's words, resolved by its own i18n
 *  (the user's language, the orchestrator's live name); main passes them on in `hello`. */
export const STAPLER_COPY_CHANNEL = 'stapler:copy';

export type PuckCopy = Record<string, string>;

/** Dotted leaf keys of a nested copy section (`errors.micDenied`). */
export function flatCopyKeys(o: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? flatCopyKeys(v as Record<string, unknown>, `${prefix}${k}.`) : [`${prefix}${k}`]));
}

/** Words arriving over IPC are only trusted as a small flat map of short strings. */
export function sanitizeCopy(v: unknown): PuckCopy | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: PuckCopy = {};
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 100) return null;
  for (const [k, s] of entries) {
    if (!/^[A-Za-z]+(\.[A-Za-z]+)?$/.test(k) || typeof s !== 'string' || s.length > 300) return null;
    out[k] = s;
  }
  return out;
}

/** The puck at rest, and with its ring open. The window grows around the puck's centre. */
export const PUCK_COLLAPSED = 76;
export const PUCK_EXPANDED = 216;
/** Gap to the work-area edge for the first placement (bottom-right corner). */
export const PUCK_MARGIN = 24;

export type PuckActionId = 'mic' | 'screen' | 'camera' | 'eye';

/** The ring, in order. Camera and eye are shown but not built yet ("soon"). */
export const PUCK_ACTIONS: ReadonlyArray<{ id: PuckActionId; enabled: boolean }> = [
  { id: 'mic', enabled: true },
  { id: 'screen', enabled: true },
  { id: 'camera', enabled: false },
  { id: 'eye', enabled: false }
];

export interface Rect { x: number; y: number; width: number; height: number }

/** A square of `size` with the same centre as `b` (rounded to whole pixels). */
export function resizeAroundCenter(b: Rect, size: number): Rect {
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  return { x: Math.round(cx - size / 2), y: Math.round(cy - size / 2), width: size, height: size };
}

/** Keep `b` inside `area` (a rect larger than the area is pinned to its top-left). */
export function clampToArea(b: Rect, area: Rect): Rect {
  const x = Math.min(Math.max(b.x, area.x), area.x + Math.max(0, area.width - b.width));
  const y = Math.min(Math.max(b.y, area.y), area.y + Math.max(0, area.height - b.height));
  return { ...b, x, y };
}

/** First placement: the bottom-right corner of the work area. */
export function defaultPuckBounds(area: Rect, size = PUCK_COLLAPSED, margin = PUCK_MARGIN): Rect {
  return { x: area.x + area.width - size - margin, y: area.y + area.height - size - margin, width: size, height: size };
}

/** A saved placement is only trusted if it is a finite rect; anything else → null. */
export function readSavedBounds(v: unknown): Rect | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const nums = ['x', 'y', 'width', 'height'].map((k) => r[k]);
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const [x, y, width, height] = nums as number[];
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/**
 * The puck's session permission rule. Its only permission is the microphone,
 * and only while the Stapler is switched on and the request is audio-only: a
 * request that also asks for video is refused (camera is not built yet), and so
 * is everything else (clipboard, notifications, display capture…). The screenshot
 * is taken by main, so the puck never needs a capture permission.
 */
export function allowPuckPermission(permission: string, staplerOn: boolean, mediaTypes?: readonly string[]): boolean {
  if (permission !== 'media' || !staplerOn) return false;
  if (!mediaTypes || mediaTypes.length === 0) return true;
  return mediaTypes.every((t) => t === 'audio');
}

/** `shot-20260913-201755-067.png` (UTC), sortable and collision-safe to the millisecond. */
export function screenshotFileName(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `shot-${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-${p(d.getUTCMilliseconds(), 3)}.png`;
}

/**
 * What lands in Michael's queue. A dictation is the transcript itself, exactly as
 * if the human had typed it into his composer. A screenshot uses the composer's
 * own attachment convention (MessageQueueComposer.queueIt: "Attached files:" then
 * "- <path> (<name>)"), so Michael reads the file by path like any attachment.
 */
export function staplerMessage(m: { kind: 'dictation'; text: string } | { kind: 'screenshot'; path: string; name: string }): string {
  if (m.kind === 'dictation') return m.text;
  return `Screenshot from the Stapler.\n\nAttached files:\n- ${m.path} (${m.name})`;
}

/** Which agent in a window's roster is Michael (the god); null when this window has none. */
export function pickMichael<A extends { id: string; isGod?: boolean }>(agents: readonly A[]): A | null {
  return agents.find((a) => a.isGod === true) ?? null;
}

/**
 * The puck window's options. Plain data (no `electron` import) so the real-Electron
 * test builds its window from the SAME object main does.
 */
export function puckWindowOptions(preload: string, bounds: Rect) {
  return {
    ...bounds,
    title: 'Stapler',
    transparent: true,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Its own session: the puck's permission rule never touches the app's, and
      // the app's mic gate (Free Flow / Realtime) never opens the puck's.
      partition: 'stapler',
      spellcheck: false,
      backgroundThrottling: false
    }
  };
}
