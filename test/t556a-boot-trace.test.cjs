'use strict';

/**
 * t-556a (god, from t-556): at restart #31 the renderer did nothing for 302 s and nothing
 * recorded why: the renderer console never reaches the run log, and no event says when the
 * renderer is ready or that the hive picker is waiting. Now:
 *   - main forwards the renderer's WARNINGS and ERRORS to its stdout: prefixed, one line,
 *     cut short, long token-like strings redacted, at most MAX_LINES per window;
 *   - the renderer writes {kind:'renderer-ready'} (App has its config) and
 *     {kind:'hive-picker-open'} to the hive log, through an allowlist of those two kinds.
 *
 * NOT PROVEN: a real slow boot in a real window.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const R = loadTs('src/main/rendererConsole.ts');

function forwarder() {
  const lines = [];
  let t = 1000;
  const fwd = R.createConsoleForwarder((l) => lines.push(l), () => t);
  return { fwd, lines, advance: (ms) => { t += ms; } };
}

test('only warnings and errors are forwarded, prefixed, on one line', () => {
  const f = forwarder();
  f.fwd('info', 'booting');
  f.fwd('debug', 'noise');
  f.fwd('warning', 'config slow\n  second line', 'file:///app/out/renderer/index.js');
  f.fwd('error', 'boom');
  assert.deepEqual(f.lines, ['[renderer:warning] config slow second line (index.js)', '[renderer:error] boom']);
});

test('a line is cut short and a long token-like string is redacted', () => {
  const f = forwarder();
  f.fwd('error', 'x'.repeat(5) + ' ' + 'a'.repeat(40) + ' ' + 'y'.repeat(900));
  assert.ok(f.lines[0].length <= '[renderer:error] '.length + R.MAX_LEN, 'cut short');
  assert.ok(!f.lines[0].includes('a'.repeat(32)), 'token-like string redacted');
  assert.ok(f.lines[0].includes('[…]'));
});

test('at most MAX_LINES per window; the rest are counted and reported once', () => {
  const f = forwarder();
  for (let i = 0; i < R.MAX_LINES + 5; i++) f.fwd('warning', `w${i}`);
  assert.equal(f.lines.length, R.MAX_LINES);
  f.advance(R.WINDOW_MS);
  f.fwd('error', 'after');
  assert.deepEqual(f.lines.slice(-2), ['[renderer] 5 more console lines suppressed', '[renderer:error] after']);
});

test('the hive log takes only the two boot events (no free text)', () => {
  assert.equal(R.isBootEventKind('renderer-ready'), true);
  assert.equal(R.isBootEventKind('hive-picker-open'), true);
  for (const bad of ['message', 'spawn', '', 5, null, {}, 'renderer-ready ']) assert.equal(R.isBootEventKind(bad), false, String(bad));
});

test('main wires the console and the allowlisted boot events; the renderer sends both (pins)', () => {
  const idx = code('src/main/index.ts');
  assert.match(idx, /win\.webContents\.on\('console-message', \(details\) => \{ forwardConsole\(details\.level, details\.message, details\.sourceId\); \}\);/);
  assert.match(idx, /ipcMain\.handle\('hive:bootEvent', \(_evt, kind: unknown\) => \{\s*if \(!isBootEventKind\(kind\)\) return \{ ok: false \};\s*try \{ hive\.appendLog\(\{ kind \}\); \}/);
  assert.match(code('src/preload/index.ts'), /hiveBootEvent: \(kind: 'renderer-ready' \| 'hive-picker-open'\)[^\n]*\n\s*ipcRenderer\.invoke\('hive:bootEvent', kind\)/);
  const app = code('src/renderer/src/App.tsx');
  assert.match(app, /if \(!config \|\| bootLogged\.current\.ready\) return;\s*bootLogged\.current\.ready = true;\s*void window\.cth\.hiveBootEvent\?\.\('renderer-ready'\)/);
  assert.match(app, /if \(!config\?\.onboardingComplete \|\| hiveOpened !== false \|\| bootLogged\.current\.picker\) return;\s*bootLogged\.current\.picker = true;\s*void window\.cth\.hiveBootEvent\?\.\('hive-picker-open'\)/);
});
