'use strict';

/**
 * t-544 (god, Stanley's suggestion on c115354): cwdHintsOf capped each hint at 1024
 * chars but not their NUMBER, so a package the user opens could list a big dictionary
 * of folders and, through floor:cwdCheck, learn which ones exist (fingerprinting).
 * main now keeps at most MAX_PACKAGE_HINTS distinct hints per package (every agent
 * carries at most one, so this is also never more than the package's agents); the rest
 * are ignored, never reach cwdStatus, and one log line says so.
 *
 * NOT PROVEN: a real Electron dialog (driven through the injected deps).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const MB = loadTs('src/main/floorBackup.ts');

/** A fresh set of handlers; cwdStatus and log are SPIES (valid = the path starts with /ok). */
function harness(file) {
  const handlers = {};
  const probed = [];
  const logs = [];
  MB.registerFloorBackupIpc({
    ipcMain: { handle: (c, fn) => { handlers[c] = fn; } },
    saveDialog: async () => null,
    openDialog: async () => file,
    cwdStatus: (p) => { probed.push(p); return { valid: p.startsWith('/ok'), issue: null }; },
    registeredCwds: () => [],
    log: (e) => { logs.push(e); }
  });
  return { check: (paths) => handlers['floor:cwdCheck']({}, paths), open: () => handlers['floor:openFile']({}), probed, logs };
}

function pkgFile(t, hints) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t544-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = path.join(dir, 'floor.mdfloor.json');
  fs.writeFileSync(f, JSON.stringify({ format: 'x', floor: { agents: hints.map((h, i) => (h ? { name: `a${i}`, cwdHint: h } : { name: `b${i}` })) } }));
  return f;
}

test('the cap is a few hundred', () => {
  assert.equal(typeof MB.MAX_PACKAGE_HINTS, 'number');
  assert.ok(MB.MAX_PACKAGE_HINTS >= 100 && MB.MAX_PACKAGE_HINTS <= 500, String(MB.MAX_PACKAGE_HINTS));
});

test('a package with more hints than the cap: only the first N are answered, the rest never reach cwdStatus, logged once', async (t) => {
  const N = MB.MAX_PACKAGE_HINTS;
  const hints = Array.from({ length: N + 50 }, (_, i) => `/ok/h544-${i}`);
  const h = harness(pkgFile(t, hints));
  assert.equal((await h.open()).ok, true);
  const res = await h.check(hints);
  assert.deepEqual(Object.keys(res), hints.slice(0, N), 'only the first N');
  assert.deepEqual(h.probed, hints.slice(0, N), 'the rest never reached cwdStatus');
  assert.deepEqual(h.logs, [{ kind: 'floor-cwd-hints-capped', kept: N, dropped: 50 }]);
  await h.check(hints);
  assert.equal(h.logs.length, 1, 'logged once per package, not per check');
});

test('a normal restore still works: every hint answered, shared folders count once, nothing logged', async (t) => {
  const N = MB.MAX_PACKAGE_HINTS;
  const many = Array.from({ length: N + 50 }, (_, i) => ['/ok/shared-544', '/nope/gone-544', null][i % 3]);
  const h = harness(pkgFile(t, many));
  assert.equal((await h.open()).ok, true);
  assert.deepEqual(await h.check(['/ok/shared-544', '/nope/gone-544']), { '/ok/shared-544': true, '/nope/gone-544': false });
  assert.deepEqual(h.logs, []);
  const small = harness(pkgFile(t, ['/ok/a-544', '/ok/b-544', null]));
  await small.open();
  assert.deepEqual(await small.check(['/ok/a-544', '/ok/b-544']), { '/ok/a-544': true, '/ok/b-544': true });
  assert.deepEqual(small.logs, []);
});

test('cwdHintsOf keeps the first N distinct hints and reports how many it dropped', () => {
  const N = MB.MAX_PACKAGE_HINTS;
  const text = JSON.stringify({ floor: { agents: Array.from({ length: N + 7 }, (_, i) => ({ cwdHint: `/x/${i}` })) } });
  const dropped = [];
  const got = MB.cwdHintsOf(text, (n) => dropped.push(n));
  assert.equal(got.size, N);
  assert.ok(got.has('/x/0') && got.has(`/x/${N - 1}`) && !got.has(`/x/${N}`));
  assert.deepEqual(dropped, [7]);
  assert.equal(MB.cwdHintsOf('not json', () => dropped.push(-1)).size, 0);
  assert.deepEqual(dropped, [7]);
});

test('main wires the log to the hive log (pin)', () => {
  const idx = code('src/main/index.ts');
  assert.match(idx, /expand: expandTilde,[^\n]*\n\s*log: \(event\) => \{ try \{ hive\.appendLog\(/);
});
