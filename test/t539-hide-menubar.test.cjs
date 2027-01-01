'use strict';

/**
 * t-539 (Nicolás's request): no native menu bar (File / Edit / View / Window) on the app's windows on
 * Linux and Windows, WITHOUT removing the menu: its roles and shortcuts (copy/paste/select all, undo,
 * reload, devtools, zoom, New Floor) keep working. macOS has a global menu and no per-window bar.
 *
 * How: createWindow passes `autoHideMenuBar: false` (so Alt cannot bring the bar back) and calls
 * `win.setMenuBarVisibility(false)` right after construction on non-darwin. The menu is never set to null.
 *
 * WHAT IS PINNED HERE is the source: every window goes through that one constructor, it hides the bar,
 * nothing removes the menu, and the menu's roles are intact. Electron is not run by this suite on Linux.
 * The runtime behaviour was measured separately on Electron 32.3.3 (t-539's commit message): the bar
 * reads hidden after the call, stays hidden when the custom menu is installed later, and the menu keeps
 * its roles.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const INDEX = read('src/main/index.ts');

function mainSources(dir = path.join(ROOT, 'src/main')) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...mainSources(p));
    else if (/\.ts$/.test(e.name)) out.push([path.relative(ROOT, p).split(path.sep).join('/'), fs.readFileSync(p, 'utf8')]);
  }
  return out;
}
/** The body of createWindow, from its signature to the next top-level function. */
function createWindowBody(src) {
  const at = src.indexOf('function createWindow(');
  assert.ok(at >= 0, 'createWindow must exist');
  return src.slice(at, src.indexOf('\nfunction ', at + 1));
}

/** The bar is hidden on every window createWindow makes, and Alt cannot bring it back. */
function hidesBar(src) {
  const body = createWindowBody(src);
  const ctor = body.slice(body.indexOf('new BrowserWindow({'), body.indexOf('});', body.indexOf('new BrowserWindow({')));
  const hide = body.indexOf("if (process.platform !== 'darwin') win.setMenuBarVisibility(false);");
  return /\bautoHideMenuBar: false,/.test(ctor)
    && !/autoHideMenuBar: true/.test(body)
    && hide > body.indexOf('new BrowserWindow({')
    && hide < body.indexOf('allWindows.add(win);');
}
/** Code only: a comment may NAME a call (t-539's own comment says why it avoids setApplicationMenu(null)). */
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
/** Nothing removes the menu (which would drop its accelerators). */
function keepsMenu(sources) {
  return sources.every(([, s]) => !/setApplicationMenu\(\s*null\s*\)|\.removeMenu\(\)|\.setMenu\(\s*null\s*\)/.test(code(s)));
}

test('t539: every app window is built by createWindow (the only other BrowserWindow in src/main is the frameless Stapler puck), and no child window opens', () => {
  const ctors = mainSources().flatMap(([f, s]) => (s.match(/new BrowserWindow\(/g) || []).map(() => f));
  // t-589: the one other constructor is the Stapler puck, an overlay built from puckWindowOptions with
  // frame: false — it has no menu bar to hide, and it is not an app window (createWindow never builds it).
  assert.deepEqual([...ctors].sort(), ['src/main/index.ts', 'src/main/stapler.ts'], 'a further constructor would need the same treatment');
  assert.match(read('src/main/stapler.ts'), /new BrowserWindow\(puckWindowOptions\(/);
  assert.match(read('src/shared/stapler.ts'), /\n    frame: false,\n/);
  assert.ok(createWindowBody(INDEX).includes('new BrowserWindow({'));
  const handler = INDEX.slice(INDEX.indexOf('setWindowOpenHandler('), INDEX.indexOf('});', INDEX.indexOf('setWindowOpenHandler(')));
  assert.match(handler, /return \{ action: 'deny' \};/);
  assert.doesNotMatch(handler, /action: 'allow'/, 'window.open never creates a second, unhidden window');
});

test('t539: createWindow hides the bar on Linux/Windows (autoHideMenuBar false + setMenuBarVisibility(false))', () => {
  assert.equal(hidesBar(INDEX), true);
});

test('t539: the menu is never removed — no setApplicationMenu(null), removeMenu() or setMenu(null) in src/main', () => {
  assert.equal(keepsMenu(mainSources()), true);
});

test('t539: the app menu still exists with its roles (nothing removed from installAppMenu)', () => {
  const at = INDEX.indexOf('function installAppMenu(');
  const menu = INDEX.slice(at, INDEX.indexOf('\n}\n', at));
  for (const role of ['appMenu', 'close', 'quit', 'undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'viewMenu', 'windowMenu']) {
    assert.match(menu, new RegExp(`role: '${role}'`), `role ${role}`);
  }
  assert.match(menu, /accelerator: 'CmdOrCtrl\+Shift\+N'/, 'New Floor keeps its shortcut');
  assert.ok(menu.includes('Menu.setApplicationMenu(Menu.buildFromTemplate(template));'));
  assert.equal((code(menu).match(/registerAccelerator: false/g) || []).length, 6, 'the dictation-paste fix is untouched (6 Edit items)');
});

test('t539 NEGATIVE CONTROL: the checks reject the old window, an Alt-revealable bar, and a removed menu', () => {
  const old = INDEX
    .replace(/\n\s*\/\/ t-539 \(Nicolás\)[^\n]*\n[^\n]*\n\s*autoHideMenuBar: false,/, '')
    .replace(/\s*\/\/ t-539: hide the bar[^\n]*\n[^\n]*\n\s*if \(process\.platform !== 'darwin'\) win\.setMenuBarVisibility\(false\);\n/, '\n');
  assert.notEqual(old, INDEX, 'the t-539 lines were found and stripped');
  assert.equal(hidesBar(old), false, 'the pre-t-539 createWindow does not hide the bar');
  assert.equal(hidesBar(INDEX.replace('autoHideMenuBar: false,', 'autoHideMenuBar: true,')), false, 'Alt would bring it back');
  assert.equal(keepsMenu([['x.ts', 'Menu.setApplicationMenu(null);']]), false);
  assert.equal(keepsMenu([['x.ts', 'win.removeMenu();']]), false);
  assert.equal(keepsMenu([['x.ts', '// we never call Menu.setApplicationMenu(null) here']]), true, 'a comment naming it is not a call');
});
