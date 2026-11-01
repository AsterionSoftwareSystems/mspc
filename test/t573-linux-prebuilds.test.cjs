'use strict';

/**
 * t-573 (Kelly's size note on t-572): the linux x64 AppImage carried ~16 MB of native prebuilds it never
 * loads, in app.asar.unpacked: better-sqlite3 win32/darwin/linuxmusl/linux-arm64, and node-pty win32/darwin.
 * electron-builder.yml's `linux.files` now excludes them.
 *  - A linux-x64 image keeps what it loads. better-sqlite3's lib/binding.js picks prebuilds/linux-x64.node
 *    on glibc (linuxmusl only without glibc). node-pty's lib/utils.js tries build/Release, then build/Debug,
 *    then prebuilds/<platform>-<arch>, and there is no linux prebuild.
 *  - A platform `files` REPLACES the top-level list for the app content. An exclusions-only linux.files made
 *    electron-builder fall back to **\/* and pack the whole repo (measured in t-573: app.asar 38 MB → 132 MB,
 *    +2694 entries: docs, blog, src, test fixtures…). So linux.files starts with the top-level list, verbatim.
 *  - LINUX ONLY at the time of t-573: the Windows build (t-563) needed the win32 prebuilds, so the
 *    top-level `files` excluded none, and neither did win/mac. t-605 later gave Windows its OWN
 *    exclusion list (win32-x64 needs none of the others either) — see t605-windows-prebuilds.test.cjs
 *    for that side. t-2013 gave mac its own list too (test/t2013-mac-prebuilds.test.cjs): it drops the
 *    Linux/Windows natives, so below mac is only required to KEEP the darwin ones (both arches).
 * The patterns are checked with minimatch, as electron-builder's FileMatcher does.
 * Controls (mut492): no filter → red; linux-x64 dropped too → red; the filter made global → red;
 * exclusions only (the 132 MB asar) → red.
 *
 * NOT PROVEN here: a real package. That proof is the t-573 build (linux-unpacked listed, asar entries diffed).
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
// What the linux build actually uses: its own `files` when present (it replaces the top-level list).
const LINUX = CFG.linux?.files ?? CFG.files;

const NM = 'node_modules';
// What a linux-x64 (glibc) image loads, plus the loaders themselves (the t-572 layout of 5fcf49d).
const KEEP = [
  `${NM}/better-sqlite3/prebuilds/linux-x64.node`,
  `${NM}/better-sqlite3/lib/binding.js`,
  `${NM}/better-sqlite3/lib/linux-x64.js`,
  `${NM}/node-pty/build/Release/pty.node`,
  `${NM}/node-pty/bin/linux-x64-148/node-pty.node`,
  `${NM}/node-pty/lib/utils.js`
];
// What it never loads (every other prebuild in the t-572 package).
const DROP = [
  ...['win32-x64', 'win32-arm64', 'darwin-x64', 'darwin-arm64', 'linuxmusl-x64', 'linuxmusl-arm64', 'linux-arm64']
    .map((t) => `${NM}/better-sqlite3/prebuilds/${t}.node`),
  `${NM}/node-pty/prebuilds/win32-x64/pty.node`,
  `${NM}/node-pty/prebuilds/win32-x64/conpty.node`,
  `${NM}/node-pty/prebuilds/win32-x64/conpty_console_list.node`,
  `${NM}/node-pty/prebuilds/win32-arm64/pty.node`,
  `${NM}/node-pty/prebuilds/darwin-x64/pty.node`,
  `${NM}/node-pty/prebuilds/darwin-arm64/pty.node`
];
const WIN_NEEDS = [`${NM}/better-sqlite3/prebuilds/win32-x64.node`, `${NM}/node-pty/prebuilds/win32-x64/pty.node`, `${NM}/node-pty/prebuilds/win32-x64/conpty.node`];

test('linux.files starts with the top-level files VERBATIM, so the app content is unchanged (control: exclusions only → red)', () => {
  assert.ok(Array.isArray(CFG.linux?.files), 'linux.files exists');
  assert.deepEqual(CFG.linux.files.slice(0, CFG.files.length), CFG.files, 'the top-level list, first and in order');
  assert.ok(CFG.linux.files.some((p) => typeof p === 'string' && !p.startsWith('!')), 'at least one inclusive pattern (else electron-builder falls back to **/*)');
});

test('linux.files drops every prebuild a linux-x64 image never loads (control: no filter → red)', () => {
  for (const f of DROP) assert.ok(excludes(LINUX, f), `dropped on linux: ${f}`);
});

test('linux keeps what it loads: better-sqlite3 linux-x64, node-pty build/Release and bin/linux-x64-148 (control: linux-x64 dropped → red)', () => {
  for (const f of KEEP) assert.ok(!excludes(LINUX, f), `kept on linux: ${f}`);
});

test('the top-level files drop no prebuild, and mac keeps every darwin one (control: the filter made global → red); win (t-605) and mac (t-2013) have their OWN lists', () => {
  for (const f of [...WIN_NEEDS, ...DROP]) {
    assert.ok(!excludes(CFG.files, f), `top-level files keeps ${f}`);
    if (/\/darwin-/.test(f)) assert.ok(!excludes(CFG.mac?.files, f), `mac keeps ${f}`); // t-2013: the rest is mac's to drop
  }
});

test('the natives stay unpacked and rebuilt as before', () => {
  // t-2056: astral-watch's prebuilds joined the set (a narrower glob than the
  // other two on purpose — see electron-builder.yml's own comment on why that
  // narrowness only holds with `asar.smartUnpack: false`, pinned below).
  assert.deepEqual(CFG.asarUnpack, [
    '**/node_modules/node-pty/**',
    '**/node_modules/better-sqlite3/**',
    '**/node_modules/astral-scm/native/watch/prebuilds/**',
    '**/node_modules/astral-scm/native/core/prebuilds/**' // t-2096
  ]);
  assert.equal(CFG.npmRebuild, true);
  assert.equal(CFG.asar?.smartUnpack, false, 't-2056: smartUnpack unpacks a package\'s WHOLE node_modules dir on any .node file found anywhere inside it, regardless of asarUnpack\'s own glob — defeating the narrower astral-scm entry above (and Kelly\'s gate condition #1, which depends on it staying narrow)');
});
