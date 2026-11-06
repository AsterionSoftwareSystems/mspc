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

test('t-2131 (Jim B1): losing the lock on Windows shows the dialog 3 s after ready, "Salir" is the default AND the cancel, and the text warns about the agents', () => {
  const { lose } = losing();
  const w = lose.slice(lose.indexOf("process.platform === 'win32'"), lose.indexOf('} else {\n    app.quit();'));
  assert.ok(w.length > 0, 'a win32 branch, and a non-win32 app.quit() branch');
  assert.match(w, /app\.whenReady\(\)\.then\(\(\) => setTimeout\(\(\) => \{/);
  assert.match(w, /\}, SINGLE_INSTANCE_DIALOG_DELAY_MS\)\);/, 'the whole dialog runs in the delayed timer');
  assert.match(SRC, /const SINGLE_INSTANCE_DIALOG_DELAY_MS = 3_000;/);
  assert.match(w, /dialog\.showMessageBoxSync\(/);
  assert.ok(w.includes("'Ya hay otra copia de Michael Scott Paper Company abierta. Si su ventana no apareció, puede estar colgada. «Cerrarla y abrir esta» también corta a sus agentes.'"));
  assert.ok(w.includes("['Cerrarla y abrir esta', 'Salir']"));
  assert.match(w, /defaultId: 1,\n\s*cancelId: 1,/, 'Enter and Esc both quit: a healthy copy is never killed by default');
  assert.doesNotMatch(w, /defaultId: 0/);
});

test('t-2131: "Cerrarla y abrir esta" kills only the PIDs otherCopiesOfThisApp() lists (by PID, no /T, no /IM), then relaunches; both choices end in app.exit', () => {
  const { lose } = losing();
  const k = lose.indexOf('if (choice === 0) {');
  assert.ok(k > 0);
  const yes = lose.slice(k, lose.indexOf('app.exit(0);', k));
  assert.match(yes, /others = otherCopiesOfThisApp\(\);/);
  assert.ok(yes.includes("execFileSync('taskkill', ['/F', '/FI', `USERNAME eq ${userInfo().username}`, '/PID', String(pid)]"), 'only this user\'s processes');
  assert.doesNotMatch(lose, /'\/IM'|'\/T'/, 'never by image name (it would kill this process), never the whole tree');
  assert.match(yes, /try \{[\s\S]*taskkill[\s\S]*\} catch/, 'a taskkill failure is ignored');
  assert.ok(yes.indexOf('app.relaunch(') > yes.indexOf('taskkill'), 'relaunch after the kill');
  assert.match(lose, /\}\n      app\.exit\(0\);\n    \}, SINGLE_INSTANCE_DIALOG_DELAY_MS\)\);/, 'app.exit(0) runs for either choice');
});

test('t-2131 (Jim 1+3): otherCopiesOfThisApp lists only same-exe, same-session processes that are neither this one nor its children', () => {
  const i = SRC.indexOf('function otherCopiesOfThisApp(): number[] {');
  assert.ok(i > 0);
  const f = SRC.slice(i, SRC.indexOf('\n}\n', i));
  assert.ok(f.includes('($_.ExecutablePath -ieq $exe)'), 'same executable path');
  assert.ok(f.includes('($_.ProcessId -ne $self)'), 'never this process');
  assert.ok(f.includes('($_.ParentProcessId -ne $self)'), 'never one of this process\'s children');
  assert.ok(f.includes('($_.SessionId -eq $sid)'), 'never another Windows session');
  assert.match(f, /MSPC_SELF_PID: String\(process\.pid\), MSPC_SELF_EXE: process\.execPath/);
  assert.match(f, /n !== process\.pid\)/, 'this pid is dropped again on the JS side');
});

test('t-2131 (Jim 2): the relaunch carries --mspc-relaunched once; a relaunched start that loses the lock reports it and quits (no loop)', () => {
  const { lose } = losing();
  assert.match(SRC, /const SINGLE_INSTANCE_RELAUNCHED_FLAG = '--mspc-relaunched';/);
  const r = lose.indexOf('if (process.argv.includes(SINGLE_INSTANCE_RELAUNCHED_FLAG)) {');
  assert.ok(r > 0 && r < lose.indexOf("'Cerrarla y abrir esta'"), 'checked before the kill-and-relaunch dialog');
  const branch = lose.slice(r, lose.indexOf('return;', r));
  assert.match(branch, /showMessageBoxSync\([\s\S]*app\.exit\(0\);\n\s*$/);
  assert.ok(branch.includes("'No se pudo cerrar la otra copia. Reiniciá Windows y volvé a abrir.'"));
  assert.ok(branch.includes("buttons: es ? ['Salir'] : ['Quit'],"), 'only Salir');
  assert.doesNotMatch(branch, /relaunch|taskkill/);
  assert.ok(lose.includes('args: [...process.argv.slice(1).filter((a) => a !== SINGLE_INSTANCE_RELAUNCHED_FLAG), SINGLE_INSTANCE_RELAUNCHED_FLAG]'));
});

test('t-2131 (Jim P2): the portable build relaunches its wrapper (PORTABLE_EXECUTABLE_FILE), not the inner exe in the temp folder', () => {
  const { lose } = losing();
  assert.match(lose, /app\.relaunch\(\{\n\s*execPath: process\.env\.PORTABLE_EXECUTABLE_FILE \|\| process\.execPath,/);
});

test('t-2131: a non-Windows start that loses the lock still quits (today\'s behavior)', () => {
  const { lose } = losing();
  assert.match(lose, /allowQuit = true;/);
  assert.match(lose, /\} else \{\n    app\.quit\(\);\n  \}/);
});

test('t-2131: second-instance opens a window when the running copy has none (null or destroyed), then restores/shows/focuses it', () => {
  const { win } = losing();
  assert.match(win, /if \(\(!mainWindow \|\| mainWindow\.isDestroyed\(\)\) && !allowQuit\) \{[\s\S]*?createWindow\(\);[\s\S]*?\}/, 'not during teardown');
  assert.ok(win.indexOf('createWindow();') < win.indexOf('mainWindow.focus();'));
  assert.match(win, /if \(mainWindow && !mainWindow\.isDestroyed\(\)\) \{[\s\S]*mainWindow\.show\(\);[\s\S]*mainWindow\.focus\(\);/);
  assert.match(win, /munderdifflin:\/\//, 'deep links still forwarded');
});

test('t-2131: execFileSync is imported from node:child_process', () => {
  assert.match(SRC, /import \{ execFileSync, spawn \} from 'node:child_process';/);
});

test('t-2131 (Jim P3): the app\'s main whenReady returns at once in a start that lost the lock', () => {
  assert.match(SRC, /app\.whenReady\(\)\.then\(\(\) => \{\n  if \(!gotInstanceLock\) return;/);
  assert.match(SRC, /import \{ freemem, homedir, hostname, totalmem, userInfo \} from 'node:os';/);
});

test('t-2131 (Kelly P3, K7/K15): a throwing PowerShell lookup or taskkill is caught — never an uncaught main-process exception before app.exit', () => {
  const { lose } = losing();
  assert.match(lose, /try \{ others = otherCopiesOfThisApp\(\); \} catch \{/, 'the CIM lookup is wrapped');
  assert.match(lose, /for \(const pid of others\) \{\n\s*try \{\n\s*execFileSync\('taskkill'[^\n]*\n\s*\} catch \{/, 'each taskkill is wrapped');
});
