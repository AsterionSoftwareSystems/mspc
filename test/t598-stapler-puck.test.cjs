'use strict';

/**
 * t-598 — the Stapler puck on KDE Plasma Wayland (Nicolás: "we cannot move it, it
 * disappears sometimes and doesn't let me maximize"; diagnosis:
 * hive/research/munder-difflin/t598-puck-diag-dwight.md).
 *
 * What these tests hold:
 *   - who places the window is decided once (puckPlacement): a native Wayland window is
 *     'compositor', Windows/macOS/X11 are 'app';
 *   - the puck never takes focus (focusable: false), except on X11 where the window
 *     manager runs the drag; under a compositor no position is passed, saved or re-centred
 *     — opening the ring only resizes, and the page keeps the face in its corner;
 *   - a tray icon brings a covered puck back (hide + show inactive + raise), and exists
 *     exactly as long as the puck is wanted;
 *   - the page's lang and dir follow the language of its words (es-AR → ltr, ar → rtl).
 * The real page's drag area, its lang/dir and the corner layout on a real Wayland window
 * are measured in test/t598-stapler-puck.electron.test.cjs. NOT held (named): that the
 * compositor really lets a person drag it and raises it from the tray — that needs a
 * person on the screen (the checklist sent to Nicolás).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const S = require('./load-ts.cjs')('src/shared/stapler.ts');
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

test('t598: a native Wayland window is placed by the compositor; Windows, macOS and X11 by the app', () => {
  const P = S.puckPlacement;
  assert.equal(P('linux', { WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland' }), 'compositor', 'KDE Wayland, Electron\'s default hint (auto)');
  assert.equal(P('linux', { XDG_SESSION_TYPE: 'wayland' }), 'compositor');
  assert.equal(P('linux', { DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' }), 'app', 'an X11 session');
  assert.equal(P('linux', { WAYLAND_DISPLAY: 'wayland-0' }, { ozonePlatform: 'x11' }), 'app', 'forced onto Xwayland');
  assert.equal(P('linux', { WAYLAND_DISPLAY: 'wayland-0', ELECTRON_OZONE_PLATFORM_HINT: 'x11' }), 'app');
  assert.equal(P('linux', { WAYLAND_DISPLAY: 'wayland-0' }, { ozonePlatformHint: 'x11' }), 'app');
  assert.equal(P('linux', { DISPLAY: ':0' }, { ozonePlatform: 'wayland' }), 'compositor');
  assert.equal(P('linux', { DISPLAY: ':0' }, { ozonePlatformHint: 'wayland' }), 'compositor');
  assert.equal(P('win32', { WAYLAND_DISPLAY: 'x' }), 'app');
  assert.equal(P('darwin', {}), 'app');
  const main = read('src/main/stapler.ts');
  assert.match(main, /const placement = puckPlacement\(process\.platform, process\.env, \{\n\s*ozonePlatform: app\.commandLine\.getSwitchValue\('ozone-platform'\),\n\s*ozonePlatformHint: app\.commandLine\.getSwitchValue\('ozone-platform-hint'\)/);
});

test('t598: the puck never takes focus (so maximize keeps going to the user\'s window) — except on X11', () => {
  const b = { x: 10, y: 20, width: 76, height: 76 };
  const opts = (placement, platform) => S.puckWindowOptions('/p.js', b, { placement, platform });
  assert.equal(opts('compositor', 'linux').focusable, false, 'KDE Wayland');
  assert.equal(opts('app', 'win32').focusable, false);
  assert.equal(opts('app', 'darwin').focusable, false);
  assert.equal(opts('app', 'linux').focusable, true, 'X11: the window manager runs the drag');
  const c = opts('compositor', 'linux');
  assert.ok(!('x' in c) && !('y' in c), 'no position is asked of a compositor');
  assert.deepEqual([c.width, c.height], [76, 76]);
  const a = opts('app', 'win32');
  assert.deepEqual([a.x, a.y, a.width, a.height], [10, 20, 76, 76], 'the saved spot where the app places windows');
  for (const o of [c, a]) assert.equal(o.skipTaskbar, true, 'still no taskbar entry: the tray is the way back');
});

test('t598: opening the ring re-centres only where the app places windows; under a compositor only the size changes', () => {
  const rest = { x: 100, y: 200, width: 76, height: 76 };
  assert.deepEqual(S.puckResize(rest, true, 'app'), { size: 216, bounds: S.resizeAroundCenter(rest, 216) });
  assert.deepEqual(S.puckResize({ x: 30, y: 130, width: 216, height: 216 }, false, 'app').bounds, rest);
  assert.deepEqual(S.puckResize(rest, true, 'compositor'), { size: 216, bounds: null });
  assert.deepEqual(S.puckResize(rest, false, 'compositor'), { size: 76, bounds: null });
  const main = strip(read('src/main/stapler.ts'));
  const handler = main.slice(main.indexOf('ipcMain.handle(CH.setExpanded'), main.indexOf('async function captureUnderPuck'));
  assert.match(handler, /const next = puckResize\(puck\.getBounds\(\), value, placement\);/);
  assert.match(handler, /if \(next\.bounds\) puck\.setBounds\(next\.bounds\);\n\s*else puck\.setSize\(next\.size, next\.size\);/);
  assert.equal((handler.match(/setBounds\(/g) || []).length, 1, 'no other setBounds');
  assert.ok(!/setPosition\(/.test(main), 'never fights the compositor with setPosition');
  assert.match(main, /if \(placement === 'app'\) win\.on\('moved', /, 'the spot is saved only where the app places windows');
});

test('t598: the tray brings a covered puck back without taking focus, and lives exactly as long as the puck is wanted', () => {
  const main = strip(read('src/main/stapler.ts'));
  const back = main.slice(main.indexOf('const bringBack'), main.indexOf('function refreshTray'));
  assert.match(back, /if \(!staplerOn\(\) \|\| !appWindowOpen\(\)\) return;/, 'never brings back a puck that is switched off');
  assert.match(back, /if \(!puck \|\| puck\.isDestroyed\(\)\) \{ create\(\); return; \}/);
  assert.match(back, /puck\.hide\(\);\n\s*puck\.showInactive\(\);\n\s*puck\.moveTop\(\);/);
  assert.ok(!/\.show\(\)|\.focus\(\)/.test(back), 'never a focusing show');
  assert.match(main, /tray\.on\('click', bringBack\);/);
  assert.match(main, /Menu\.buildFromTemplate\(\[\{ label: trayLabel\(\), click: bringBack \}\]\)/);
  assert.match(main, /const trayLabel = \(\): string => copy\?\.face \|\| 'Stapler';/, 'its label is the puck\'s own word, in the user\'s language');
  assert.match(main, /const want = staplerOn\(\) && appWindowOpen\(\);\n\s*syncTray\(want\);/);
  assert.match(main, /else if \(!want && tray && !tray\.isDestroyed\(\)\) \{\n\s*tray\.destroy\(\);/);
});

test('t598: the tray icon is the puck\'s face — yellow inside, dark rim, transparent corners (BGRA)', () => {
  const px = S.puckTrayBitmap(32);
  assert.equal(px.length, 32 * 32 * 4);
  const at = (x, y) => Array.from(px.slice((y * 32 + x) * 4, (y * 32 + x) * 4 + 4));
  assert.deepEqual(at(16, 16), [0x42, 0xc5, 0xf5, 0xff], 'yellow centre');
  assert.deepEqual(at(16, 1), [0x12, 0x2a, 0x3a, 0xff], 'dark rim');
  assert.equal(at(0, 0)[3], 0, 'transparent corner');
});

test('t598: the page\'s lang and dir are its words\' language — es-AR → ltr, ar → rtl', () => {
  assert.deepEqual(S.puckDocumentLocale('es-AR'), { lang: 'es-AR', dir: 'ltr' });
  assert.deepEqual(S.puckDocumentLocale('ar'), { lang: 'ar', dir: 'rtl' });
  assert.deepEqual(S.puckDocumentLocale('zh-CN'), { lang: 'zh-CN', dir: 'ltr' });
  for (const bad of [undefined, null, '', 'x', '"><script>', 42]) assert.deepEqual(S.puckDocumentLocale(bad), { lang: 'en', dir: 'ltr' }, String(bad));
  // The same RTL set as the app's LANGUAGES (the main window's useDirectionSync gate).
  const langs = [...read('src/renderer/src/i18n/index.ts').matchAll(/\{ code: '([^']+)', label: '[^']*', dir: '(ltr|rtl)' \}/g)];
  assert.ok(langs.length >= 4, 'sanity: LANGUAGES found');
  for (const [, code, dir] of langs) assert.equal(S.puckDocumentLocale(code).dir, dir, code);
  assert.deepEqual([...S.PUCK_RTL_LANGUAGES].sort(), langs.filter((l) => l[2] === 'rtl').map((l) => l[1]).sort());
  const main = strip(read('src/main/stapler.ts'));
  assert.match(main, /const \{ lang, dir \} = puckDocumentLocale\(currentMainLanguage\(\)\);/, 'main hands the page the language it answers in');
  const page = strip(read('src/renderer/src/puck/main.ts'));
  assert.match(page, /if \(h\.lang\) document\.documentElement\.lang = h\.lang;/);
  assert.match(page, /if \(h\.dir === 'rtl' \|\| h\.dir === 'ltr'\) document\.documentElement\.dir = h\.dir;/);
  assert.match(read('src/renderer/puck.html'), /<html lang="en" dir="ltr">/, 'English until the words arrive');
});

test('t598: the whole puck is a drag area but a 28 px click target in the middle of its face', () => {
  const css = strip(read('src/renderer/src/puck/puck.css').replace(/\/\*[\s\S]*?\*\//g, ''));
  const rule = (sel) => { const m = css.match(new RegExp(`(^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`)); return m ? m[2] : ''; };
  assert.match(rule('html, body'), /-webkit-app-region: drag;/);
  assert.match(rule('.body'), /-webkit-app-region: drag;/);
  const face = rule('.face');
  assert.match(face, /-webkit-app-region: no-drag;/);
  assert.match(face, /width: 28px; height: 28px;/);
  assert.match(rule('.act'), /-webkit-app-region: no-drag;/, 'the ring\'s buttons stay clickable');
});
