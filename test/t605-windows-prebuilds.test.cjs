'use strict';

/**
 * t-605 (mirrors t573's Linux exclusion, for the Windows side this time): a
 * win32-x64 package never loads the other platforms' native prebuilds — kevin's
 * t-601 Windows-portable build carried all of them unpacked (better-sqlite3's
 * darwin/linux/linuxmusl .node files, node-pty's darwin/win32-arm64 prebuild
 * dirs) on top of an already ~112 MB portable. electron-builder.yml's `win.files`
 * now excludes them.
 *  - A win32-x64 package keeps what it loads: better-sqlite3's lib/binding.js
 *    picks prebuilds/win32-x64.node; node-pty's lib/utils.js tries build/Release,
 *    build/Debug, then prebuilds/win32-x64 (there's no build/Release on a
 *    cross-build — build/Release only exists after a HOST rebuild, irrelevant
 *    here); node-pty also loads third_party/conpty/<ver>/win10-x64/* at runtime
 *    (the ConPTY OpenConsole.exe bootstrapping), which must never be excluded.
 *  - A platform `files` REPLACES the top-level list for the app content. An
 *    exclusions-only win.files would make electron-builder fall back to `**\/*`
 *    and pack the whole repo (t-573 measured this exact failure mode on Linux:
 *    app.asar 38 MB -> 132 MB). So win.files starts with the top-level list,
 *    VERBATIM — the same five lines as CFG.files.
 *  - WINDOWS ONLY: the top-level `files` excludes nothing here — Linux has its
 *    own set (t573) and, since t-2013, mac has its own (it drops the Linux/
 *    Windows natives, and must keep both darwin arches: the target is universal).
 * The patterns are checked with minimatch, as electron-builder's FileMatcher does.
 * Controls: no filter -> red; win32-x64 itself dropped too -> red; the filter
 * made global -> red; exclusions only (the whole-repo fallback) -> red.
 *
 * NOT PROVEN here: a real package. That proof is kevin's t-601/win-0.4.646
 * builds (dist/win-unpacked listed, app.asar.unpacked entries checked by hand).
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
// What the win build actually uses: its own `files` when present (it replaces the top-level list).
const WIN = CFG.win?.files ?? CFG.files;

const NM = 'node_modules';
// What a win32-x64 package loads, plus the loaders themselves.
const KEEP = [
  `${NM}/better-sqlite3/prebuilds/win32-x64.node`,
  `${NM}/better-sqlite3/lib/binding.js`,
  `${NM}/better-sqlite3/lib/win32-x64.js`,
  `${NM}/node-pty/prebuilds/win32-x64/pty.node`,
  `${NM}/node-pty/prebuilds/win32-x64/conpty.node`,
  `${NM}/node-pty/prebuilds/win32-x64/conpty_console_list.node`,
  `${NM}/node-pty/prebuilds/win32-x64/winpty.dll`,
  `${NM}/node-pty/prebuilds/win32-x64/winpty-agent.exe`,
  `${NM}/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe`,
  `${NM}/node-pty/lib/utils.js`,
  `${NM}/node-pty/third_party/conpty/1.23.251008001/win10-x64/OpenConsole.exe`,
  `${NM}/node-pty/third_party/conpty/1.23.251008001/win10-x64/conpty.dll`
];
// What it never loads (every other platform's prebuild).
const DROP = [
  ...['darwin-x64', 'darwin-arm64', 'linux-x64', 'linux-arm64', 'linuxmusl-x64', 'linuxmusl-arm64', 'win32-arm64']
    .map((t) => `${NM}/better-sqlite3/prebuilds/${t}.node`),
  `${NM}/node-pty/prebuilds/darwin-x64/pty.node`,
  `${NM}/node-pty/prebuilds/darwin-arm64/pty.node`,
  `${NM}/node-pty/prebuilds/win32-arm64/pty.node`,
  `${NM}/node-pty/prebuilds/win32-arm64/conpty.node`,
  `${NM}/node-pty/third_party/conpty/1.23.251008001/win10-arm64/OpenConsole.exe`
];

test('win.files starts with the top-level files VERBATIM, so the app content is unchanged (control: exclusions only → red)', () => {
  assert.ok(Array.isArray(CFG.win?.files), 'win.files exists');
  assert.deepEqual(CFG.win.files.slice(0, CFG.files.length), CFG.files, 'the top-level list, first and in order');
  assert.ok(CFG.win.files.some((p) => typeof p === 'string' && !p.startsWith('!')), 'at least one inclusive pattern (else electron-builder falls back to **/*)');
});

test('win.files drops every prebuild a win32-x64 package never loads (control: no filter → red)', () => {
  for (const f of DROP) assert.ok(excludes(WIN, f), `dropped on win: ${f}`);
});

test('win keeps what it loads: better-sqlite3 win32-x64, node-pty win32-x64 prebuilds and its ConPTY third_party runtime (control: win32-x64 dropped → red)', () => {
  for (const f of KEEP) assert.ok(!excludes(WIN, f), `kept on win: ${f}`);
});

test('WINDOWS ONLY: the top-level files drop none of these, and mac keeps the darwin ones (control: the filter made global → red)', () => {
  for (const f of [...KEEP, ...DROP]) {
    assert.ok(!excludes(CFG.files, f), `top-level files keeps ${f}`);
    if (/\/darwin-/.test(f)) assert.ok(!excludes(CFG.mac?.files, f), `mac keeps ${f}`); // t-2013: mac drops the rest itself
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
