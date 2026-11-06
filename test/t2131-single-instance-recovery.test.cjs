'use strict';

/**
 * t-2131 (0.4.679 hotfix): a start that loses the single-instance lock must not quit silently. On Windows it shows
 * a dialog and can kill the other (maybe hung) copy and relaunch; elsewhere it quits as before. A second start
 * against a running copy with no window opens one. Static: the block runs at main-process load, before any test seam.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');

function block() {
  const i = SRC.indexOf('const gotInstanceLock = app.requestSingleInstanceLock();');
  assert.ok(i > 0, 'the single-instance lock is taken');
  const j = SRC.indexOf("app.on('open-url'", i);
  assert.ok(j > i);
  return SRC.slice(i, j);
}

function losing() {
  const b = block();
  const k = b.indexOf("app.on('second-instance'");
  assert.ok(k > 0);
  return { lose: b.slice(0, k), win: b.slice(k) };
}

test('t-2131: losing the lock on Windows shows the dialog (Spanish text, "Cerrarla y abrir esta" default, "Salir" cancel) inside whenReady', () => {
  const { lose } = losing();
  const w = lose.slice(lose.indexOf("process.platform === 'win32'"), lose.indexOf('} else {\n    app.quit();'));
  assert.ok(w.length > 0, 'a win32 branch, and a non-win32 app.quit() branch');
  assert.match(w, /app\.whenReady\(\)\.then\(/);
  assert.match(w, /dialog\.showMessageBoxSync\(/);
  assert.ok(w.includes("'Ya hay otra copia de Michael Scott Paper Company abierta (puede estar colgada).'"));
  assert.ok(w.includes("['Cerrarla y abrir esta', 'Salir']"));
  assert.match(w, /defaultId: 0,/);
  assert.match(w, /cancelId: 1,/);
});

test('t-2131: "Cerrarla y abrir esta" force-kills every other copy (never this one), then relaunches; both choices end in app.exit', () => {
  const { lose } = losing();
  const k = lose.indexOf('if (choice === 0) {');
  assert.ok(k > 0);
  const yes = lose.slice(k, lose.indexOf('app.exit(0);', k));
  assert.ok(yes.includes("execFileSync('taskkill', ['/F', '/T', '/FI', `PID ne ${process.pid}`, '/IM', basename(process.execPath)]"));
  assert.match(yes, /try \{[\s\S]*taskkill[\s\S]*\} catch/, 'a taskkill failure is ignored');
  assert.ok(yes.indexOf('app.relaunch();') > yes.indexOf('taskkill'), 'relaunch after the kill');
  assert.match(lose, /\}\n      app\.exit\(0\);\n    \}\);/, 'app.exit(0) runs for either choice, synchronously in the handler');
  assert.doesNotMatch(lose, /app\.quit\(\);[\s\S]*process\.platform === 'win32'/, 'win32 no longer quits before the dialog');
});

test('t-2131: a non-Windows start that loses the lock still quits (today\'s behavior)', () => {
  const { lose } = losing();
  assert.match(lose, /allowQuit = true;/);
  assert.match(lose, /\} else \{\n    app\.quit\(\);\n  \}/);
});

test('t-2131: second-instance opens a window when the running copy has none (null or destroyed), then restores/shows/focuses it', () => {
  const { win } = losing();
  assert.match(win, /if \(!mainWindow \|\| mainWindow\.isDestroyed\(\)\) \{[\s\S]*?createWindow\(\);[\s\S]*?\}/);
  assert.ok(win.indexOf('createWindow();') < win.indexOf('mainWindow.focus();'));
  assert.match(win, /if \(mainWindow && !mainWindow\.isDestroyed\(\)\) \{[\s\S]*mainWindow\.show\(\);[\s\S]*mainWindow\.focus\(\);/);
  assert.match(win, /munderdifflin:\/\//, 'deep links still forwarded');
});

test('t-2131: execFileSync is imported from node:child_process', () => {
  assert.match(SRC, /import \{ execFileSync, spawn \} from 'node:child_process';/);
});
