'use strict';

/**
 * t-2013 (mirrors t573/t605, for the mac side): a mac package never loads the Linux or Windows
 * natives, and the 0.4.674 x64 zip carried every one of them in app.asar.unpacked — better-sqlite3's
 * win32/linux/linuxmusl .node files, node-pty's win32 prebuild dirs, its Linux build/Release/pty.node
 * and bin/linux-x64-148 (measured with file(1) on the packaged .app; numbers in
 * research/munder-difflin/t-2013-mac-slim-dwight.md). `mac.files` now drops them.
 *  - BOTH darwin arches stay (god, option 1): mac.target is universal, and an arm64 slice without
 *    node-pty's darwin-arm64 prebuild (or better-sqlite3's darwin-arm64.node) would ship dead
 *    agent terminals / no database on Apple Silicon. So the list drops only what NO mac build loads.
 *  - node-pty's lib/utils.js tries build/Release, build/Debug, then prebuilds/<platform>-<arch>, so
 *    dropping build/Release (the Linux ELF on a cross-build; a host rebuild on a Mac) is safe: the
 *    N-API prebuild for the running arch is what loads.
 *  - A platform `files` REPLACES the top-level list, so mac.files starts with it VERBATIM (an
 *    exclusions-only list falls back to **\/* and packs the whole repo — t-573 measured 38 → 132 MB).
 * Checked with minimatch, as electron-builder's FileMatcher does. Controls: no filter → red;
 * darwin-x64 or darwin-arm64 dropped → red; exclusions only → red; the filter made global → red.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const mm = require('minimatch');

const match = typeof mm === 'function' ? mm : mm.minimatch;
const CFG = yaml.load(fs.readFileSync(path.join(__dirname, '..', 'electron-builder.yml'), 'utf8'));
const excludes = (patterns, file) => (patterns ?? [])
  .filter((p) => typeof p === 'string' && p.startsWith('!'))
  .some((p) => match(file, p.slice(1), { dot: true }));
const MAC = CFG.mac?.files ?? CFG.files;

const NM = 'node_modules';
// What a mac package loads, for BOTH arches (universal), plus the loaders.
const KEEP = [
  `${NM}/better-sqlite3/prebuilds/darwin-x64.node`,
  `${NM}/better-sqlite3/prebuilds/darwin-arm64.node`,
  `${NM}/better-sqlite3/lib/binding.js`,
  `${NM}/node-pty/prebuilds/darwin-x64/pty.node`,
  `${NM}/node-pty/prebuilds/darwin-x64/spawn-helper`,
  `${NM}/node-pty/prebuilds/darwin-arm64/pty.node`,
  `${NM}/node-pty/prebuilds/darwin-arm64/spawn-helper`,
  `${NM}/node-pty/lib/utils.js`,
  `${NM}/node-pty/package.json`
];
// Exactly the 14 non-Mach-O natives the 0.4.674 mac x64 .app shipped (file(1): ELF or PE32+).
const DROP = [
  ...['linux-x64', 'linux-arm64', 'linuxmusl-x64', 'linuxmusl-arm64', 'win32-x64', 'win32-arm64']
    .map((t) => `${NM}/better-sqlite3/prebuilds/${t}.node`),
  `${NM}/node-pty/bin/linux-x64-148/node-pty.node`,
  `${NM}/node-pty/build/Release/pty.node`,
  `${NM}/node-pty/prebuilds/win32-x64/pty.node`,
  `${NM}/node-pty/prebuilds/win32-x64/conpty.node`,
  `${NM}/node-pty/prebuilds/win32-x64/conpty_console_list.node`,
  `${NM}/node-pty/prebuilds/win32-arm64/pty.node`,
  `${NM}/node-pty/prebuilds/win32-arm64/conpty.node`,
  `${NM}/node-pty/prebuilds/win32-arm64/conpty_console_list.node`
];

test('mac.files starts with the top-level files VERBATIM, so the app content is unchanged (control: exclusions only → red)', () => {
  assert.ok(Array.isArray(CFG.mac?.files), 'mac.files exists');
  assert.deepEqual(CFG.mac.files.slice(0, CFG.files.length), CFG.files, 'the top-level list, first and in order');
  assert.ok(CFG.mac.files.includes('CHANGELOG.md'), 't-742: the changelog still ships');
});

test('mac.files drops every Linux/Windows native the 0.4.674 mac .app carried (control: no filter → red)', () => {
  for (const f of DROP) assert.ok(excludes(MAC, f), `dropped on mac: ${f}`);
});

test('mac keeps BOTH darwin arches (universal target) and the loaders (control: darwin-x64 or darwin-arm64 dropped → red)', () => {
  for (const f of KEEP) assert.ok(!excludes(MAC, f), `kept on mac: ${f}`);
  assert.deepEqual(CFG.mac.target.map((t) => t.arch), [['universal'], ['universal']], 'the reason both arches stay');
});

test('MAC ONLY: the top-level files drop none of these, and linux/win still keep what THEY load', () => {
  for (const f of [...KEEP, ...DROP]) assert.ok(!excludes(CFG.files, f), `top-level files keeps ${f}`);
  assert.ok(!excludes(CFG.linux.files, `${NM}/better-sqlite3/prebuilds/linux-x64.node`));
  assert.ok(!excludes(CFG.linux.files, `${NM}/node-pty/build/Release/pty.node`));
  assert.ok(!excludes(CFG.win.files, `${NM}/better-sqlite3/prebuilds/win32-x64.node`));
  assert.ok(!excludes(CFG.win.files, `${NM}/node-pty/prebuilds/win32-x64/conpty.node`));
});
