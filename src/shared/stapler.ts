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
 * t-598 — who places the puck's window. 'app': the app can put it somewhere and read
 * where it is (Windows, macOS, X11) — the saved spot is honoured and the ring opens
 * around the puck's centre. 'compositor': a native Wayland window (KDE Plasma, GNOME…),
 * whose position only the compositor sets and which the app cannot even read
 * (screenX/Y are 0 there, t598-puck-diag-dwight.md): nothing is saved or re-centred,
 * and the ring opens toward the bottom-right, the one way a window grows there (its
 * top-left stays put). Electron ≥ 38 picks Wayland on its own under a Wayland session
 * (`--ozone-platform-hint=auto`); a forced `--ozone-platform` / hint wins. It no longer
 * reads ELECTRON_OZONE_PLATFORM_HINT (Kelly, t-598b: absent from Electron 43's binary).
 */
export type PuckPlacement = 'app' | 'compositor';

export function puckPlacement(
  platform: string,
  env: Record<string, string | undefined>,
  switches: { ozonePlatform?: string; ozonePlatformHint?: string } = {}
): PuckPlacement {
  if (platform !== 'linux') return 'app';
  const forced = switches.ozonePlatform || '';
  if (forced) return forced === 'wayland' ? 'compositor' : 'app';
  const hint = switches.ozonePlatformHint || 'auto';
  if (hint === 'wayland') return 'compositor';
  if (hint !== 'auto') return 'app';
  return env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === 'wayland' ? 'compositor' : 'app';
}

/**
 * t-598 — the size and spot for the ring open or closed. Where the app places windows,
 * the window grows around the puck's centre (`bounds`). Where the compositor does, no
 * position is set at all (`bounds: null`, only a size): the window keeps its top-left
 * and puck.css's compositor layout keeps the face in that corner.
 */
export function puckResize(current: Rect, expanded: boolean, placement: PuckPlacement): { size: number; bounds: Rect | null } {
  const size = expanded ? PUCK_EXPANDED : PUCK_COLLAPSED;
  return { size, bounds: placement === 'app' ? resizeAroundCenter(current, size) : null };
}

/** t-598b: where the ring's buttons and the cancel ✕ sit, from the face's centre, in
 *  each layout. puck.css draws them at these same offsets (a test pins the two equal). */
export const PUCK_RING_OFFSETS: Record<PuckPlacement, ReadonlyArray<readonly [number, number]>> = {
  app: [[-50, -50], [50, -50], [-50, 50], [50, 50]],
  compositor: [[92, 0], [80, 46], [46, 80], [0, 92]]
};
export const PUCK_CANCEL_OFFSET: Record<PuckPlacement, readonly [number, number]> = { app: [0, -52], compositor: [34, 34] };

const clampRect = (b: Rect, size: number): Rect => {
  const x = Math.max(0, b.x);
  const y = Math.max(0, b.y);
  return { x, y, width: Math.min(size, b.x + b.width) - x, height: Math.min(size, b.y + b.height) - y };
};

/**
 * t-598b — the part of the window that IS the puck, as rects for BrowserWindow.setShape:
 * outside them a click reaches the window underneath instead of being eaten (or, since
 * the whole page is a drag area, starting a move) by the transparent square. The disc
 * with its status ring; with the ring open, also each button (and its "soon" badge),
 * the cancel ✕ and the status line along the bottom.
 */
export function puckShape(expanded: boolean, placement: PuckPlacement): Rect[] {
  const size = expanded ? PUCK_EXPANDED : PUCK_COLLAPSED;
  const c = placement === 'compositor' ? PUCK_COLLAPSED / 2 : size / 2;
  const r = 34; // the 30 px disc, its 3 px result ring, 1 px spare
  const rects: Rect[] = [];
  for (let y = -r; y < r; y += 2) {
    const dy = y < 0 && y + 2 > 0 ? 0 : Math.min(Math.abs(y), Math.abs(y + 2));
    const half = Math.ceil(Math.sqrt(r * r - dy * dy));
    rects.push({ x: c - half, y: c + y, width: 2 * half, height: 2 });
  }
  if (expanded) {
    for (const [dx, dy] of PUCK_RING_OFFSETS[placement]) rects.push({ x: c + dx - 21, y: c + dy - 21, width: 42, height: 52 });
    const [cx, cy] = PUCK_CANCEL_OFFSET[placement];
    rects.push({ x: c + cx - 13, y: c + cy - 13, width: 26, height: 26 });
    rects.push({ x: 0, y: size - 22, width: size, height: 22 });
  }
  return rects.map((b) => clampRect(b, size)).filter((b) => b.width > 0 && b.height > 0);
}

/** The app's right-to-left languages — the same set as LANGUAGES' `dir: 'rtl'`
 *  (src/renderer/src/i18n/index.ts; a test pins them equal). */
export const PUCK_RTL_LANGUAGES: ReadonlySet<string> = new Set(['ar']);

/** t-598 — `lang` and `dir` for the puck's page, from the language its words are in. */
export function puckDocumentLocale(lng: unknown): { lang: string; dir: 'ltr' | 'rtl' } {
  const lang = typeof lng === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(lng) ? lng : 'en';
  return { lang, dir: PUCK_RTL_LANGUAGES.has(lang) ? 'rtl' : 'ltr' };
}

/**
 * t-598 — the tray icon, drawn here (no image file to ship): the puck's yellow face
 * with its dark rim on a transparent square, as BGRA pixels for
 * nativeImage.createFromBitmap.
 */
export function puckTrayBitmap(size = 32): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  const c = (size - 1) / 2;
  const outer = size / 2 - 0.5;
  const rim = Math.max(2, Math.round(size / 9));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c);
      if (d > outer) continue;
      const [r, g, b] = d > outer - rim ? [0x3a, 0x2a, 0x12] : [0xf5, 0xc5, 0x42];
      const i = (y * size + x) * 4;
      px[i] = b; px[i + 1] = g; px[i + 2] = r; px[i + 3] = 0xff;
    }
  }
  return px;
}

/**
 * The puck window's options. Plain data (no `electron` import) so the real-Electron
 * test builds its window from the SAME object main does.
 *
 * t-598: `focusable: false` under a compositor (native Wayland) — clicking the puck no
 * longer makes it the active window, so the desktop's shortcuts (maximize…) keep going
 * to the window the user was in; it then takes no keys, so a recording is cancelled with
 * the pointer (puck/main.ts). Everywhere else (X11, Windows, macOS) it stays focusable,
 * as before t-598, until someone checks it there (t-598b, god's call on Kelly's review).
 * Where the compositor places windows, no x/y is passed.
 */
export function puckWindowOptions(preload: string, bounds: Rect, where: { placement: PuckPlacement }) {
  const at = where.placement === 'compositor' ? { width: bounds.width, height: bounds.height } : { ...bounds };
  return {
    ...at,
    title: 'Stapler',
    transparent: true,
    frame: false,
    resizable: false,
    movable: true,
    focusable: where.placement !== 'compositor',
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
