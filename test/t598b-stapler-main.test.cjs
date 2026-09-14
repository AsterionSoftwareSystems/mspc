'use strict';

/**
 * t-598b — main's REAL puck wiring (src/main/stapler.ts initStapler), driven with a fake
 * electron (BrowserWindow, Tray, Menu, ipcMain, screen, app). The real-Electron fixture
 * re-implements main's handlers, so these are the checks it cannot make (Kelly's
 * mutants S9 and S14 on f49e069 survived there):
 *   - S14: new words from an app window reach the tray too — its tooltip and its one
 *     menu item — not only the reloaded puck;
 *   - S9: a language change reloads the puck once, only while its page still has the
 *     old language;
 *   - per placement: focusable, the tray, how the ring resizes, the window's shape,
 *     and hello's lang/dir/placement.
 * Each placement runs in a fresh child process: initStapler runs once per process.
 * NOT covered: a real compositor's handling of setShape and of the tray (checklist).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// t-590 S12: main titles the puck window with the puck's own word (stapler.face) in the UI language.
const FACES = ['en', 'es-AR', 'ar', 'zh-CN'].map((c) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/i18n/locales', c + '.json'), 'utf8')).stapler.face);
const { execFileSync } = require('node:child_process');

if (process.env.T598B_CHILD) {
  runChild(process.env.T598B_CHILD).then(
    (r) => { process.stdout.write(`RESULT ${JSON.stringify(r)}\n`); process.exit(0); },
    (e) => { process.stdout.write(`RESULT ${JSON.stringify({ error: String(e && e.stack || e) })}\n`); process.exit(0); }
  );
} else {
  const run = (placement) => {
    const out = execFileSync(process.execPath, [__filename], { env: { ...process.env, T598B_CHILD: placement }, encoding: 'utf8', timeout: 30_000 });
    const line = out.split('\n').find((l) => l.startsWith('RESULT '));
    return line ? JSON.parse(line.slice(7)) : { error: `no RESULT:\n${out}` };
  };
  const S = require('./load-ts.cjs')('src/shared/stapler.ts');

  test('t598b main, compositor (native Wayland): not focusable, a tray that follows the words, size-only ring, shaped window, reload on a language change', { skip: process.platform !== 'linux' }, () => {
    const r = run('compositor');
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.options.focusable, false);
    assert.ok(!('x' in r.options), 'no position asked of the compositor');
    assert.equal(r.trays, 1, 'the tray is there while the puck is wanted');
    assert.deepEqual(r.hello0, { godName: 'Michael', copy: null, lang: 'en', dir: 'ltr', placement: 'compositor' });
    // S14: new words → the puck reloads AND the tray speaks them.
    assert.equal(r.afterCopy.reloads, 1);
    assert.equal(r.afterCopy.tip, 'Abrochadora');
    assert.equal(r.afterCopy.menuLabel, 'Abrochadora');
    // S9: a language change the page has not got yet → one reload; one it already has → none.
    assert.equal(r.afterLang.reloads, 2, 'a stale page language is reloaded');
    assert.deepEqual(r.hello1, { lang: 'ar', dir: 'rtl' });
    assert.equal(r.afterSameLang.reloads, 2, 'no reload when the page already has it');
    // the ring: size only, and the shape follows
    assert.deepEqual(r.expand, [['setSize', 216, 216], ['setShape', S.puckShape(true, 'compositor').length]]);
    assert.equal(r.initialShape, S.puckShape(false, 'compositor').length, 'shaped from the start');
    assert.ok(FACES.includes(r.title), `the OS title is the puck's own word (stapler.face), got ${r.title}`);
    assert.deepEqual(r.bringBack, ['hide', 'showInactive', 'moveTop'], 'the tray brings it back without focus');
    assert.deepEqual(r.off, { closed: true, trayDestroyed: true }, 'Stapler off: puck and tray go');
  });

  test('t598b main, app placement (X11): focusable as before t-598, no tray, ring around the centre, still shaped on Linux', { skip: process.platform !== 'linux' }, () => {
    const r = run('app');
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.options.focusable, true);
    assert.equal(r.trays, 0, 'no tray outside a compositor');
    assert.equal(r.hello0.placement, 'app');
    assert.equal(r.afterCopy.reloads, 1);
    assert.equal(r.expand[0][0], 'setBounds');
    assert.deepEqual(r.expand[0][1], S.resizeAroundCenter(r.boundsBefore, 216));
    assert.deepEqual(r.expand[1], ['setShape', S.puckShape(true, 'app').length]);
    assert.ok(FACES.includes(r.title), `the OS title is the puck's own word (stapler.face), got ${r.title}`);
  });
}

async function runChild(placement) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't598b-'));
  process.env.CTH_TEST_CONFIG_DIR = dir;
  if (placement === 'compositor') { process.env.WAYLAND_DISPLAY = 'wayland-0'; process.env.XDG_SESSION_TYPE = 'wayland'; }
  else { delete process.env.WAYLAND_DISPLAY; process.env.XDG_SESSION_TYPE = 'x11'; }

  const handlers = {}; const listeners = {}; const wins = []; const trays = [];
  const workArea = { x: 0, y: 0, width: 1920, height: 1080 };
  class FakeWin {
    constructor(o) {
      this.o = o; this.calls = []; this.destroyed = false; this.ev = {};
      this.bounds = { x: o.x ?? 0, y: o.y ?? 0, width: o.width, height: o.height };
      this.webContents = { reloads: 0, reload() { this.reloads++; }, send() {}, isDestroyed: () => false, on() {}, setWindowOpenHandler() {},
        session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } };
      wins.push(this);
    }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} setResizable() {}
    on(e, f) { this.ev[e] = f; } once(e, f) { this.ev[e] = f; }
    loadURL() { return Promise.resolve(); } loadFile() { return Promise.resolve(); }
    isDestroyed() { return this.destroyed; } getBounds() { return { ...this.bounds }; }
    setBounds(b) { this.calls.push(['setBounds', b]); this.bounds = b; }
    setSize(w, h) { this.calls.push(['setSize', w, h]); this.bounds = { ...this.bounds, width: w, height: h }; }
    setShape(r) { this.calls.push(['setShape', r.length]); }
    setTitle(t) { this.title = t; }
    hide() { this.calls.push(['hide']); } showInactive() { this.calls.push(['showInactive']); } moveTop() { this.calls.push(['moveTop']); }
    close() { this.destroyed = true; this.ev.closed?.(); }
  }
  class FakeTray {
    constructor() { this.tip = null; this.menus = []; this.ev = {}; this.gone = false; trays.push(this); }
    setToolTip(t) { this.tip = t; } setContextMenu(m) { this.menus.push(m); } on(e, f) { this.ev[e] = f; }
    isDestroyed() { return this.gone; } destroy() { this.gone = true; }
  }
  const electron = {
    app: { on() {}, getPath: () => dir, commandLine: { getSwitchValue: () => '' } },
    BrowserWindow: FakeWin, Tray: FakeTray, desktopCapturer: {},
    ipcMain: { on(ch, f) { (listeners[ch] ??= []).push(f); }, handle(ch, f) { handlers[ch] = f; } },
    Menu: { buildFromTemplate: (t) => ({ template: t }) },
    nativeImage: { createFromBitmap: () => ({}) },
    screen: { getPrimaryDisplay: () => ({ workArea }), getDisplayMatching: () => ({ workArea }) }
  };
  require.cache[require.resolve('electron')] = { id: 'electron', filename: require.resolve('electron'), loaded: true, exports: electron };

  const loadTs = require('./load-ts.cjs');
  const config = loadTs('src/main/config.ts');
  const i18n = loadTs('src/main/i18n.ts');
  const { initStapler } = loadTs('src/main/stapler.ts');
  config.writeConfig({ staplerEnabled: true });
  const appWin = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send() {} } };
  initStapler({ appWindows: () => [appWin], hiveRoot: () => null, godName: () => 'Michael', isDev: false, getKv: () => undefined, setKv() {} });

  const puck = wins[0];
  if (!puck) throw new Error('initStapler made no puck window');
  const fromPuck = { sender: puck.webContents };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const r = { options: puck.o, title: puck.title, trays: trays.length, initialShape: (puck.calls.find((c) => c[0] === 'setShape') || [])[1] ?? null, boundsBefore: puck.getBounds() };
  r.hello0 = await handlers['stapler:hello'](fromPuck);

  const es = { face: 'Abrochadora', mic: 'Dictale a {{godName}}' };
  for (const f of listeners['stapler:copy']) f({ sender: appWin.webContents }, es);
  const tray = trays[0];
  const lastMenu = tray && tray.menus[tray.menus.length - 1];
  r.afterCopy = { reloads: puck.webContents.reloads, tip: tray ? tray.tip : null, menuLabel: lastMenu ? lastMenu.template[0].label : null };

  await handlers['stapler:hello'](fromPuck); // the reloaded page asks again (still 'en')
  i18n.setMainLanguage('ar');
  for (const f of listeners['app:setLanguage']) f({}, 'ar');
  await sleep(700);
  r.afterLang = { reloads: puck.webContents.reloads };
  const h1 = await handlers['stapler:hello'](fromPuck);
  r.hello1 = { lang: h1.lang, dir: h1.dir };
  for (const f of listeners['app:setLanguage']) f({}, 'ar');
  await sleep(700);
  r.afterSameLang = { reloads: puck.webContents.reloads };

  const n = puck.calls.length;
  await handlers['stapler:setExpanded'](fromPuck, true);
  r.expand = puck.calls.slice(n).filter((c) => c[0] !== 'setResizable');

  if (tray) {
    const m = puck.calls.length;
    tray.ev.click();
    r.bringBack = puck.calls.slice(m).map((c) => c[0]);
  }
  config.writeConfig({ staplerEnabled: false });
  await sleep(50);
  r.off = { closed: puck.destroyed, trayDestroyed: tray ? tray.gone : null };
  fs.rmSync(dir, { recursive: true, force: true });
  return r;
}
