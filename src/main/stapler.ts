/**
 * t-589 — the Stapler puck's main-process side: its window, its four IPC calls,
 * the screenshot, and handing a capture to Michael. index.ts only calls
 * `initStapler(host)` once; everything else about the puck lives here.
 *
 *   - The window appears while `staplerEnabled` is on (default OFF) and at least
 *     one app window is open, and goes away when either stops being true — so it
 *     never keeps the app alive on its own, and `window-all-closed` (t-570's guard)
 *     still fires exactly as before once the last app window is gone.
 *   - Every puck call is answered only when it comes FROM the puck's webContents.
 *   - A message reaches Michael through the composer's own queue: main asks the
 *     app window whose roster holds Michael to enqueue it (useStaplerInbox.ts), so
 *     it is delivered when he is idle, like anything the human types to him.
 *
 * Platform limits (not faked): Wayland compositors decide window placement and
 * stacking, so there the saved position and always-on-top are best-effort, and the
 * screenshot goes through the desktop portal's own picker.
 */
import { app, BrowserWindow, desktopCapturer, ipcMain, screen, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig, onConfigWritten } from './config';
import { transcribeWithGroq } from './freeflow';
import {
  STAPLER_PUCK_CHANNELS as CH, STAPLER_DELIVER_CHANNEL, STAPLER_DELIVERED_CHANNEL, STAPLER_COPY_CHANNEL, sanitizeCopy, type PuckCopy,
  PUCK_COLLAPSED, PUCK_EXPANDED, allowPuckPermission, clampToArea, defaultPuckBounds,
  puckWindowOptions, readSavedBounds, resizeAroundCenter
} from '../shared/stapler';
import { dictateToMichael, screenshotToMichael } from './staplerCore';

export interface StaplerHost {
  /** The app's own windows (never the puck), the one to try first at the front. */
  appWindows: () => BrowserWindow[];
  hiveRoot: () => string | null;
  /** The orchestrator's display name (the hive registry's god), for the puck's labels. */
  godName: () => string;
  isDev: boolean;
  getKv: (key: string) => unknown;
  setKv: (key: string, value: unknown) => void;
}

const BOUNDS_KEY = 'stapler.bounds';
/** How long an app window may take to answer a delivery before we say so. */
const DELIVER_TIMEOUT_MS = 8_000;

let initialised = false;

export function initStapler(host: StaplerHost): void {
  if (initialised) return;
  initialised = true;

  let puck: BrowserWindow | null = null;
  let creating = false;
  let expanded = false;
  const staplerOn = (): boolean => readConfig().staplerEnabled === true;
  const fromPuck = (evt: IpcMainInvokeEvent): boolean => !!puck && !puck.isDestroyed() && evt.sender === puck.webContents;
  const appWindowOpen = (): boolean => host.appWindows().some((w) => !w.isDestroyed());

  // ─── Delivery to Michael (through an app window's composer queue) ──────────
  let seq = 0;
  const pending = new Map<number, { wc: WebContents; done: (r: DeliverReply) => void }>();
  ipcMain.on(STAPLER_DELIVERED_CHANNEL, (evt, reply: unknown) => {
    const r = (reply ?? {}) as { nonce?: unknown; ok?: unknown; noMichael?: unknown; error?: unknown };
    if (typeof r.nonce !== 'number') return;
    const entry = pending.get(r.nonce);
    if (!entry || entry.wc !== evt.sender) return;
    entry.done({ ok: r.ok === true, noMichael: r.noMichael === true, error: typeof r.error === 'string' ? r.error : undefined });
  });
  const ask = (wc: WebContents, body: string): Promise<DeliverReply> => new Promise((resolve) => {
    const nonce = ++seq;
    const timer = setTimeout(() => { pending.delete(nonce); resolve({ ok: false, code: 'noAnswer', error: 'the app window did not answer' }); }, DELIVER_TIMEOUT_MS);
    pending.set(nonce, { wc, done: (r) => { clearTimeout(timer); pending.delete(nonce); resolve(r); } });
    wc.send(STAPLER_DELIVER_CHANNEL, { nonce, body });
  });
  const deliver = async (body: string): Promise<{ ok: boolean; code?: string; error?: string }> => {
    let last: { code: string; error: string } = { code: 'noWindow', error: 'no app window is open' };
    for (const w of host.appWindows()) {
      if (w.isDestroyed() || w.webContents.isDestroyed()) continue;
      const r = await ask(w.webContents, body);
      if (r.ok) return { ok: true };
      last = { code: r.code ?? (r.noMichael ? 'noMichael' : 'unknown'), error: r.error || last.error };
      // Only a window that says "Michael isn't here" hands over to the next one. A
      // timeout does not: that window may still have queued it, and a second window
      // queueing the same message would send it twice.
      if (!r.noMichael) break;
    }
    return { ok: false, ...last };
  };

  // ─── The puck's words (t-589 B) ──────────────────────────────────────────
  // Resolved by an app window's i18n and sent here; a change reloads the puck so it
  // re-asks `hello`. Only an app window may set them, and only as a small flat map.
  let copy: PuckCopy | null = null;
  ipcMain.on(STAPLER_COPY_CHANNEL, (evt, value: unknown) => {
    if (!host.appWindows().some((w) => !w.isDestroyed() && w.webContents === evt.sender)) return;
    const next = sanitizeCopy(value);
    if (!next || JSON.stringify(next) === JSON.stringify(copy)) return;
    copy = next;
    if (puck && !puck.isDestroyed()) puck.webContents.reload();
  });

  // ─── The puck window ───────────────────────────────────────────────────────
  const initialBounds = () => {
    const saved = readSavedBounds(host.getKv(BOUNDS_KEY));
    if (saved) {
      const at = resizeAroundCenter(saved, PUCK_COLLAPSED);
      return clampToArea(at, screen.getDisplayMatching(at).workArea);
    }
    return defaultPuckBounds(screen.getPrimaryDisplay().workArea);
  };

  const create = (): void => {
    creating = true;
    let win: BrowserWindow;
    try {
      win = new BrowserWindow(puckWindowOptions(join(__dirname, '../preload/stapler.js'), initialBounds()));
    } finally { creating = false; }
    puck = win;
    expanded = false;
    // Above ordinary windows where the OS lets an app ask for it.
    win.setAlwaysOnTop(true, 'floating');
    if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

    const ses = win.webContents.session;
    ses.setPermissionRequestHandler((_wc, permission, callback, details) => {
      const mediaTypes = details && 'mediaTypes' in details ? details.mediaTypes : undefined;
      callback(allowPuckPermission(permission, staplerOn(), mediaTypes));
    });
    // A permission CHECK carries no media types, so while on it answers "media allowed";
    // the REQUEST handler above is the real gate and refuses video (t589 electron test).
    ses.setPermissionCheckHandler((_wc, permission) => allowPuckPermission(permission, staplerOn()));
    // Nothing opens or navigates from the puck.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());

    // The saved spot is the puck's CENTRE at rest, whether or not the ring is open.
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    win.on('moved', () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        if (win.isDestroyed()) return;
        try { host.setKv(BOUNDS_KEY, resizeAroundCenter(win.getBounds(), PUCK_COLLAPSED)); } catch { /* best-effort */ }
      }, 400);
    });
    win.once('ready-to-show', () => { if (!win.isDestroyed()) win.showInactive(); });
    win.on('closed', () => { if (puck === win) { puck = null; expanded = false; } });

    if (host.isDev && process.env.ELECTRON_RENDERER_URL) void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/puck.html`);
    else void win.loadFile(join(__dirname, '../renderer/puck.html'));
  };

  const sync = (): void => {
    const want = staplerOn() && appWindowOpen();
    if (want && (!puck || puck.isDestroyed())) create();
    else if (!want && puck && !puck.isDestroyed()) puck.close();
  };

  // Follow the toggle, and the app's windows opening and closing. Deferred a tick
  // so index.ts's own window bookkeeping (allWindows) has run first.
  onConfigWritten(() => sync());
  app.on('browser-window-created', (_e, w) => {
    if (creating || w === puck) return;
    w.once('closed', () => setImmediate(sync));
    setImmediate(sync);
  });

  // ─── The puck's four calls ─────────────────────────────────────────────────
  ipcMain.handle(CH.hello, (evt) => (fromPuck(evt) ? { godName: host.godName(), copy } : { godName: '', copy: null }));

  ipcMain.handle(CH.transcribe, async (evt, arg: unknown) => {
    if (!fromPuck(evt)) return { ok: false, error: 'not the Stapler' };
    return dictateToMichael(arg, { config: readConfig(), transcribe: (o) => transcribeWithGroq(o), deliver });
  });

  ipcMain.handle(CH.screenshot, async (evt) => {
    if (!fromPuck(evt)) return { ok: false, error: 'not the Stapler' };
    return screenshotToMichael({
      staplerOn: staplerOn(),
      hiveRoot: host.hiveRoot(),
      now: () => new Date(),
      capture: captureUnderPuck,
      save: saveScreenshot,
      join,
      deliver
    });
  });

  ipcMain.handle(CH.setExpanded, (evt, value: unknown) => {
    if (!fromPuck(evt) || typeof value !== 'boolean' || !puck || value === expanded) return;
    expanded = value;
    // A non-resizable window refuses a new size on some platforms: lift it for the call.
    puck.setResizable(true);
    puck.setBounds(resizeAroundCenter(puck.getBounds(), value ? PUCK_EXPANDED : PUCK_COLLAPSED));
    puck.setResizable(false);
  });

  /** PNG of the display the puck sits on, taken with the puck out of the way. */
  async function captureUnderPuck(): Promise<Uint8Array> {
    const win = puck && !puck.isDestroyed() ? puck : null;
    const display = win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
    if (win) win.hide();
    try {
      await new Promise((r) => setTimeout(r, 150)); // let the compositor repaint without it
      const thumbnailSize = { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) };
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize });
      const source = sources.find((s) => s.display_id === String(display.id)) ?? (sources.length === 1 ? sources[0] : undefined);
      if (!source) throw new Error(sources.length ? 'the puck\'s display is not among the capturable screens' : 'no screen can be captured here');
      return new Uint8Array(source.thumbnail.toPNG());
    } finally {
      if (win && !win.isDestroyed()) win.showInactive();
    }
  }

  sync();
}

interface DeliverReply { ok: boolean; noMichael?: boolean; code?: string; error?: string }

/** Save one screenshot. The Stapler's folder ignores itself in the hive's git, so
 *  captures stay on this machine and never bloat the hive's history. */
function saveScreenshot(dir: string, name: string, png: Uint8Array): void {
  mkdirSync(dir, { recursive: true });
  const ignore = join(dir, '..', '.gitignore');
  if (!existsSync(ignore)) writeFileSync(ignore, '# t-589: Stapler captures stay on this machine, out of the hive\'s git\n*\n', 'utf8');
  writeFileSync(join(dir, name), png, { mode: 0o600 });
}
