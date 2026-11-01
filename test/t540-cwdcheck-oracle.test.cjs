'use strict';

/**
 * t-540 (god, after Kelly's review of cc4e3ab): floor:cwdCheck (t-477) answered
 * cwdStatus(p).valid for up to 1000 paths FROM THE RENDERER, an existence oracle for
 * arbitrary paths (the same class 3d04f32 closed for the stuck banner). main now answers
 * ONLY for folders it already knows:
 *   - the folders registered to the floor's agents;
 *   - folders its own picker (dialog:chooseFolder) returned (Recover: change folder);
 *   - the cwd hints of the floor package it read itself (floor:openFile, a file the user
 *     chose in main's dialog), which the backup restore checks.
 * Any other path gets no answer and never reaches the filesystem.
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

/** A fresh set of handlers; cwdStatus is a SPY (valid = the path starts with /ok). */
function harness({ registered = [], file = () => null } = {}) {
  const handlers = {};
  const probed = [];
  MB.registerFloorBackupIpc({
    ipcMain: { handle: (c, fn) => { handlers[c] = fn; } },
    saveDialog: async () => null,
    openDialog: async () => file(),
    cwdStatus: (p) => { probed.push(p); return { valid: p.startsWith('/ok'), issue: null }; },
    registeredCwds: () => registered,
    expand: (p) => p.replace(/^~(?=\/|$)/, '/home/u')
  });
  return { check: (paths) => handlers['floor:cwdCheck']({}, paths), open: () => handlers['floor:openFile']({}), probed };
}

function pkgFile(t, hints) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t540-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = path.join(dir, 'floor.mdfloor.json');
  fs.writeFileSync(f, JSON.stringify({ format: 'x', floor: { agents: hints.map((h) => (h ? { name: 'a', cwdHint: h } : { name: 'b' })) } }));
  return f;
}

test('a path main does not know gets NO answer and never reaches the filesystem (spy)', async () => {
  const h = harness({ registered: ['/ok/pam-540'] });
  assert.deepEqual(await h.check(['/etc/shadow', '/home/other/secret', '/ok/unknown-540', '/ok/pam-540', 7]), { '/ok/pam-540': true });
  assert.deepEqual(h.probed, ['/ok/pam-540'], 'only the known folder was ever checked');
});

test('a registered folder is answered, also when the renderer spells it with ~', async () => {
  const h = harness({ registered: ['/home/u/proj-540'] });
  assert.deepEqual(Object.keys(await h.check(['~/proj-540'])), ['~/proj-540']);
  assert.deepEqual(h.probed, ['~/proj-540']);
});

test('a folder main\'s own picker returned is answered (Recover: change folder); one it did not is not', async () => {
  MB.noteKnownFolder('/ok/picked-540');
  const h = harness();
  assert.deepEqual(await h.check(['/ok/picked-540', '/ok/not-picked-540']), { '/ok/picked-540': true });
});

test('the cwd hints of the package main read are answered; the next package replaces them; bad text gives none', async (t) => {
  let current = pkgFile(t, ['/ok/hint-a-540', '/nope/hint-b-540', null]);
  const h = harness({ file: () => current });
  assert.equal((await h.open()).ok, true);
  assert.deepEqual(await h.check(['/ok/hint-a-540', '/nope/hint-b-540', '/ok/hint-c-540']), { '/ok/hint-a-540': true, '/nope/hint-b-540': false });
  current = pkgFile(t, ['/ok/hint-c-540']);
  await h.open();
  assert.deepEqual(await h.check(['/ok/hint-a-540', '/ok/hint-c-540']), { '/ok/hint-c-540': true }, 'only the package read last');
  assert.deepEqual([...MB.cwdHintsOf('not json')], []);
  assert.deepEqual([...MB.cwdHintsOf('{"floor":{"agents":"nope"}}')], []);
});

test('main wires it: its picker notes the folder, the registry supplies the agents\' folders, expandTilde canonicalises', () => {
  const idx = code('src/main/index.ts');
  // t-2085 #4 (god's decision, 2026-11-01): `dialog:chooseFolder` now also returns
  // `probe: probeHive(res.filePaths[0])`, so the picker can warn when the chosen folder is not a
  // config. That made this pin's exact object literal impossible to satisfy while making the
  // change at all — there is no way to return a probe and still end at `path: res.filePaths[0] };`.
  // Relaxed to admit EXTRA FIELDS after `path`, and nothing more: what t-540 protects is that main
  // NOTES the folder immediately before handing that SAME path to the renderer, and both halves of
  // that are still pinned below.
  assert.match(idx, /noteKnownFolder\(res\.filePaths\[0\]\);[^\n]*\n\s*return \{ ok: true as const, path: res\.filePaths\[0\](,[^\n]*)? \};/);
  assert.match(idx, /registerFloorBackupIpc\(\{\s*ipcMain,\s*registeredCwds: \(\) => Object\.values\(hive\.registry\(\)\.agents\)/);
  assert.match(idx, /expand: expandTilde,/);
});
