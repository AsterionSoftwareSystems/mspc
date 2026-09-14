'use strict';
/**
 * Electron main fixture for test/t589-stapler.electron.test.cjs — runs INSIDE real
 * Electron. It builds the REAL puck page (src/renderer/puck.html, CSP verbatim) and
 * the REAL puck preload (src/preload/stapler.ts) with esbuild into a temp dir — the
 * app builds the same sources with electron-vite — and opens them in a window made
 * from the SAME options main uses (puckWindowOptions), with the SAME permission rule
 * (allowPuckPermission). Main's four handlers are stand-ins that record what the
 * puck sent; the rules behind them are covered by test/t589-stapler.test.cjs.
 *
 *   --mode=on       Stapler on: surface, CSP, ring, face→open, screen, mic (fake device)
 *   --mode=off      NEGATIVE CONTROL: Stapler off → the mic is refused, nothing transcribed —
 *                   and main hands the puck es-AR words, so its labels and messages are Spanish
 *   --mode=ar       t-598: Arabic words (lang=ar, dir=rtl) and the COMPOSITOR placement (a
 *                   native Wayland window): opening the ring only resizes the window, as main
 *                   does there, and the face must stay in its corner with the ring inside
 * Every mode also reports the page's lang/dir and how much of the puck is a drag area.
 */
const { app, BrowserWindow, ipcMain } = require('electron');
require('./isolatedElectronUserData.cjs').isolateFixtureUserData('t589');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mode = process.argv.find((a) => a.startsWith('--mode='))?.slice('--mode='.length) || 'on';
const result = (o) => { process.stdout.write(`RESULT ${JSON.stringify({ mode, ...o })}\n`); };
const log = (m) => { process.stdout.write(`[fixture:${mode}] ${m}\n`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A fake microphone. NOT `use-fake-ui-for-media-stream`: that switch auto-accepts every
// media request WITHOUT consulting the session's permission handler — the rule under
// test — and made the negative control pass the mic with the Stapler off.
app.commandLine.appendSwitch('use-fake-device-for-media-stream');

const root = path.resolve(__dirname, '..', '..');
const S = require('../load-ts.cjs')('src/shared/stapler.ts');
// What the app window would resolve for a user of that language, orchestrator Michael (t-589 B).
const copyFor = (code) => {
  const st = JSON.parse(fs.readFileSync(path.join(root, `src/renderer/src/i18n/locales/${code}.json`), 'utf8')).stapler;
  return Object.fromEntries(S.flatCopyKeys(st).map((k) => [k, k.split('.').reduce((o, p) => o[p], st).replace(/\{\{godName\}\}/g, 'Michael')]));
};
// What main hands the puck in each mode (t-598: plus lang/dir and who places the window).
const HELLO = {
  on: { copy: null, lng: 'en', placement: 'app' },
  off: { copy: copyFor('es-AR'), lng: 'es-AR', placement: 'app' },
  ar: { copy: copyFor('ar'), lng: 'ar', placement: 'compositor' }
}[mode];

function buildPuck() {
  const esbuild = require('esbuild');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 't589-puck-'));
  esbuild.buildSync({ entryPoints: [path.join(root, 'src/preload/stapler.ts')], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: path.join(out, 'stapler.js'), logLevel: 'silent' });
  esbuild.buildSync({ entryPoints: [path.join(root, 'src/renderer/src/puck/main.ts')], bundle: true, format: 'esm', outfile: path.join(out, 'puck.js'), logLevel: 'silent' });
  const tag = '<script type="module" src="./src/puck/main.ts"></script>';
  const html = fs.readFileSync(path.join(root, 'src/renderer/puck.html'), 'utf8');
  if (!html.includes(tag)) throw new Error('puck.html no longer loads ./src/puck/main.ts — update this fixture');
  fs.writeFileSync(path.join(out, 'puck.html'), html.replace(tag, '<link rel="stylesheet" href="./puck.css"><script type="module" src="./puck.js"></script>'));
  return out;
}

async function puckRun() {
  const staplerOn = mode !== 'off';
  const dir = buildPuck();
  const calls = { hello: 0, transcribe: [], screenshot: 0, setExpanded: [], perms: [] };
  let win = null;
  const fromPuck = (evt) => !!win && evt.sender === win.webContents;
  ipcMain.handle('stapler:hello', (evt) => {
    calls.hello++;
    if (!fromPuck(evt)) return { godName: '', copy: null };
    return { godName: 'Michael', copy: HELLO.copy, ...S.puckDocumentLocale(HELLO.lng), placement: HELLO.placement };
  });
  ipcMain.handle('stapler:transcribe', (evt, arg) => {
    const a = arg || {};
    calls.transcribe.push({ fromPuck: fromPuck(evt), kind: Object.prototype.toString.call(a.audio), bytes: a.audio ? a.audio.byteLength : 0, mimeType: a.mimeType });
    return { ok: true, text: 'hola' };
  });
  ipcMain.handle('stapler:screenshot', (evt) => { calls.screenshot++; return fromPuck(evt) ? { ok: true, path: '/h/hive/stapler/screenshots/x.png' } : { ok: false }; });
  ipcMain.handle('stapler:setExpanded', (evt, v) => {
    calls.setExpanded.push(v);
    if (!fromPuck(evt)) return;
    // What main does (main/stapler.ts): around the centre, or under a compositor only the size.
    const r = S.puckResize(win.getBounds(), v, HELLO.placement);
    win.setResizable(true);
    if (r.bounds) win.setBounds(r.bounds); else win.setSize(r.size, r.size);
    win.setResizable(false);
  });

  win = new BrowserWindow(S.puckWindowOptions(path.join(dir, 'stapler.js'), { x: 100, y: 100, width: S.PUCK_COLLAPSED, height: S.PUCK_COLLAPSED }, { placement: HELLO.placement }));
  const ses = win.webContents.session;
  ses.setPermissionRequestHandler((_wc, permission, cb, details) => {
    const types = details && 'mediaTypes' in details ? details.mediaTypes : undefined;
    const allowed = S.allowPuckPermission(permission, staplerOn, types);
    calls.perms.push({ permission, types, allowed });
    cb(allowed);
  });
  ses.setPermissionCheckHandler((_wc, permission) => S.allowPuckPermission(permission, staplerOn));
  await win.loadFile(path.join(dir, 'puck.html'));
  const ev = (js) => win.webContents.executeJavaScript(js, true);
  const note = () => ev("document.querySelector('.note').textContent");
  const waitFor = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100); } return false; };

  await waitFor(async () => calls.hello > 0, 3000);
  await sleep(200); // let the labels take the delivered words
  // t-598: the page's language, and the puck's drag area as the real page lays it out —
  // for every pixel of the 60 px disc, the app-region of the element found there.
  const doc = await ev("({ lang: document.documentElement.lang, dir: document.documentElement.dir, placement: document.querySelector('.stage').dataset.placement || '' })");
  const drag = await ev(`(() => {
    const region = (x, y) => {
      for (let n = document.elementFromPoint(x, y); n; n = n.parentElement) {
        const r = getComputedStyle(n).getPropertyValue('-webkit-app-region').trim();
        if (r === 'drag' || r === 'no-drag') return r;
      }
      return 'none';
    };
    const b = document.querySelector('.body').getBoundingClientRect();
    const cx = b.left + b.width / 2, cy = b.top + b.height / 2, R = b.width / 2;
    let dragged = 0, all = 0;
    for (let y = Math.ceil(cy - R); y <= cy + R; y++) for (let x = Math.ceil(cx - R); x <= cx + R; x++) {
      if (Math.hypot(x - cx, y - cy) > R - 0.5) continue;
      all++;
      if (region(x, y) === 'drag') dragged++;
    }
    return { share: dragged / all, centre: region(cx, cy), corner: region(1, 1), faceTarget: document.elementFromPoint(cx, cy).closest('.face') !== null };
  })()`);
  const ring = () => ev("[...document.querySelectorAll('.act')].map((b) => ({ id: b.className.replace(/.*act-/, '').split(' ')[0], disabled: b.disabled, label: b.getAttribute('aria-label') }))");
  const faceAt = () => ev("(() => { const r = document.querySelector('.face').getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()");
  const stage = () => ev("({ m: document.querySelector('.stage').dataset.mode, r: document.querySelector('.stage').dataset.result || '' })");
  // t-598b/c: a POINTER cancel (a non-focusable puck gets no Escape): the ✕ shown while
  // recording, then a right-click on the face. Each: nothing transcribed, back to idle.
  // Run in both layouts — the compositor one (mode ar) is where the ✕ is needed.
  const cancelPhase = async () => {
    const out = [];
    for (const how of ['button', 'contextmenu']) {
      if (!(await ev("document.querySelector('.stage').classList.contains('open')"))) await ev("document.querySelector('.face').click()");
      await sleep(300);
      await ev("document.querySelector('.act-mic').click()");
      await waitFor(async () => (await stage()).m === 'recording', 3000);
      const shown = await ev(`(() => {
        const c = document.querySelector('.cancel'); const r = c.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const top = document.elementFromPoint(cx, cy);
        return { display: getComputedStyle(c).display, topmost: !!top && (top === c || c.contains(top)), region: getComputedStyle(c).getPropertyValue('-webkit-app-region').trim(), label: c.getAttribute('aria-label'), inWindow: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, centre: [Math.round(cx), Math.round(cy)] };
      })()`);
      const before = calls.transcribe.length;
      if (how === 'button') await ev("document.querySelector('.cancel').click()");
      else await ev("document.querySelector('.face').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))");
      await waitFor(async () => (await stage()).m === 'idle', 3000);
      await sleep(1500); // a send would have reached main by now
      out.push({ how, shown, mode: (await stage()).m, transcribed: calls.transcribe.length - before, displayAfter: await ev("getComputedStyle(document.querySelector('.cancel')).display") });
    }
    return out;
  };

  if (mode === 'ar') {
    const closed = { face: await faceAt(), size: await ev('[window.innerWidth, window.innerHeight]') };
    await ev("document.querySelector('.face').click()");
    await waitFor(async () => (await ev('window.innerWidth')) === S.PUCK_EXPANDED, 3000);
    await sleep(400); // the ring's 160 ms transition
    const opened = {
      face: await faceAt(),
      size: await ev('[window.innerWidth, window.innerHeight]'),
      acts: await ev("[...document.querySelectorAll('.act')].map((b) => { const r = b.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); })")
    };
    const cancels = await cancelPhase();
    result({ doc, drag, ring: await ring(), focusable: win.isFocusable(), setExpanded: calls.setExpanded, closed, opened, cancels });
    return;
  }

  const surface = await ev("({ stapler: Object.keys(window.stapler || {}).sort(), cth: typeof window.cth, req: typeof require, proc: typeof process })");
  const net = await ev(`new Promise((resolve) => {
    const v = [];
    document.addEventListener('securitypolicyviolation', (e) => v.push(e.violatedDirective));
    let ws = 'none';
    try { new WebSocket('ws://127.0.0.1:9/'); ws = 'constructed'; } catch (e) { ws = 'threw'; }
    fetch('http://127.0.0.1:9/').then(() => resolve({ fetched: true, ws, v }), () => setTimeout(() => resolve({ fetched: false, ws, v }), 300));
  })`);
  const ringNow = await ring();

  await ev("document.querySelector('.face').click()");
  await waitFor(async () => calls.setExpanded.includes(true), 2000);
  const video = await ev("navigator.mediaDevices.getUserMedia({ video: true }).then((s) => { s.getTracks().forEach((t) => t.stop()); return 'granted'; }, (e) => e.name)");

  let screenNote = null;
  if (staplerOn) {
    await ev("document.querySelector('.act-screen').click()");
    await waitFor(async () => calls.screenshot > 0 && /sent/.test(await note()), 3000);
    screenNote = await note();
    await sleep(2800); // let the success flash finish (the ring closes itself)
  }

  await ev("document.querySelector('.act-mic').click()");
  // Wait on the puck's own state, never on its words (they are in the user's language):
  // recording, or an error result (whose note stays up 6 s — read it at once).
  await waitFor(async () => { const s = await stage(); return s.m === 'recording' || s.r === 'error'; }, 3000);
  const recording = (await stage()).m === 'recording';
  if (recording) {
    await sleep(1200);
    await ev("document.querySelector('.act-mic').click()");
    await waitFor(async () => calls.transcribe.length > 0 && (await stage()).r === 'ok', 5000);
  }
  const micNote = await note();

  let cancels = [];
  if (staplerOn && recording) {
    await sleep(2800); // the success flash closes the ring
    cancels = await cancelPhase();
  }
  result({ cancels, doc, drag, surface, net, ring: ringNow, hello: calls.hello, setExpanded: calls.setExpanded, video, screenshot: calls.screenshot, screenNote, recording, transcribe: calls.transcribe, micNote, perms: calls.perms });
}

app.whenReady().then(async () => {
  try {
    await puckRun();
  } catch (e) {
    log(`error: ${e && e.stack ? e.stack : e}`);
    result({ error: String(e) });
  }
  app.exit(0);
});
app.on('window-all-closed', () => { /* the fixture decides when to exit */ });
