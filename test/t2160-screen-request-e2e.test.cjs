'use strict';

/**
 * t-2160, end to end (god's explicit ask: "one end-to-end test that a request produces
 * screen.txt"): the REAL `captureAgentScreen` + `runScreenRequestBeat`, extracted together by
 * AST from src/main/index.ts (same technique as t758's loadFns — runScreenRequestBeat calls
 * captureAgentScreen by name, so they must share a scope), driving the REAL writeScreenCapture
 * (src/main/screenCapture.ts, not stubbed) against a real temp hive root. Only `hive` and the
 * PTY tail are faked; everything from "a screen.request file exists" to "screen.txt is on
 * disk, classified and sanitized" is the real code path.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');
const INDEX_FILE = path.join(root, 'src/main/index.ts');
const { writeScreenCapture } = loadTs('src/main/screenCapture.ts');
const { ScreenCaptureBook } = loadTs('src/shared/screenClassify.ts');

function loadFns() {
  const src = fs.readFileSync(INDEX_FILE, 'utf8');
  const sourceFile = ts.createSourceFile('index.ts', src, ts.ScriptTarget.Latest, true);
  const names = ['captureAgentScreen', 'runScreenRequestBeat'];
  const found = {};
  for (const stmt of sourceFile.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && names.includes(stmt.name.text)) found[stmt.name.text] = stmt;
  }
  for (const n of names) assert.ok(found[n], `${n} not found by AST — has it moved or been renamed?`);
  const text = names.map((n) => found[n].getText(sourceFile)).join('\n');
  const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const f = new Function(
    'hive', 'ptyForAgent', 'ptyManager', 'lastAutoCaptureAt', 'loginRequiredNotified',
    'SCREEN_ON_DEMAND_MIN_GAP_MS', 'SCREEN_AUTO_CAPTURE_MIN_GAP_MS',
    'join', 'writeScreenCapture', 'screenCapture', 'existsSync', 'unlinkSync',
    `${js};return { captureAgentScreen, runScreenRequestBeat };`
  );
  return f;
}

function tmpHiveRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 't2160-e2e-'));
}

function fakeHive(hiveRoot, agents) {
  const logs = [];
  return {
    enabled: () => true,
    root: () => hiveRoot,
    registry: () => ({ agents }),
    appendLog: (e) => logs.push(e),
    send: () => {},
    _logs: logs
  };
}

test('t-2160 e2e: a screen.request file produces screen.txt, classified, and is itself deleted', () => {
  const hiveRoot = tmpHiveRoot();
  const agentDir = path.join(hiveRoot, 'agents', 'fixture');
  fs.mkdirSync(agentDir, { recursive: true });
  const reqPath = path.join(agentDir, 'screen.request');
  fs.writeFileSync(reqPath, '');

  const hive = fakeHive(hiveRoot, { fixture: { name: 'Fixture' } });
  const { join } = require('node:path');
  const { existsSync, unlinkSync } = require('node:fs');
  const f = loadFns();
  const { runScreenRequestBeat } = f(
    hive,
    () => 'pty-1',
    { tail: () => "You've hit your usage limit. Upgrade to Pro or try again at Oct 9th, 2026 7:43 PM." },
    new Map(), new Set(),
    5_000, 60_000,
    join, writeScreenCapture, new ScreenCaptureBook(), existsSync, unlinkSync
  );

  runScreenRequestBeat();

  assert.equal(fs.existsSync(reqPath), false, 'the request file is consumed');
  const screenTxt = path.join(agentDir, 'screen.txt');
  assert.equal(fs.existsSync(screenTxt), true, 'screen.txt now exists');
  const written = fs.readFileSync(screenTxt, 'utf8');
  assert.match(written, /trigger=on-demand reason=usage-limit/);
  assert.match(written, /try again at Oct 9th/);
  assert.equal(hive._logs.some((e) => e.kind === 'screen-capture' && e.reason === 'usage-limit'), true, 'a screen-capture event is logged too');

  fs.rmSync(hiveRoot, { recursive: true, force: true });
});

test('t-2160 e2e: no screen.request file means no capture at all', () => {
  const hiveRoot = tmpHiveRoot();
  fs.mkdirSync(path.join(hiveRoot, 'agents', 'fixture'), { recursive: true });

  const hive = fakeHive(hiveRoot, { fixture: { name: 'Fixture' } });
  const { join } = require('node:path');
  const { existsSync, unlinkSync } = require('node:fs');
  const f = loadFns();
  const { runScreenRequestBeat } = f(
    hive, () => 'pty-1', { tail: () => 'anything' },
    new Map(), new Set(), 5_000, 60_000,
    join, writeScreenCapture, new ScreenCaptureBook(), existsSync, unlinkSync
  );

  runScreenRequestBeat();
  assert.equal(fs.existsSync(path.join(hiveRoot, 'agents', 'fixture', 'screen.txt')), false);

  fs.rmSync(hiveRoot, { recursive: true, force: true });
});
