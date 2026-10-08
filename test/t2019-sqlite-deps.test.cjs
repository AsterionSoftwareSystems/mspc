'use strict';

/**
 * t-2019: better-sqlite3's deps/ (the SQLite source: the amalgamation, gyp files, a download
 * script — ~10 MB unpacked) no longer ships on ANY platform. Measured on a real AppImage in
 * research/munder-difflin/t-2019-sqlite-deps-dwight.md.
 *  - Safe at runtime: lib/binding.js requires prebuilds/<platform>-<arch>.node, else
 *    build/{Debug,Release}/better_sqlite3.node. Nothing under lib/ reads deps/ (checked below on the
 *    installed module, not assumed).
 *  - Safe at package time: npmRebuild compiles in the PROJECT's node_modules before packing; the
 *    `files` filter only shapes the packed copy, so node-gyp still sees deps/.
 *  - Every platform list repeats the line at the same position as the top-level one (the
 *    verbatim-prefix rule of t-573/t-605), so the exclusion holds on linux, win and mac alike.
 * Controls: no exclusion → red; only on one platform → red; a pattern that also drops lib/ or the
 * prebuild → red.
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

const NM = 'node_modules/better-sqlite3';
const DROP = [
  `${NM}/deps`,
  `${NM}/deps/sqlite3/sqlite3.c`,
  `${NM}/deps/sqlite3/sqlite3.h`,
  `${NM}/deps/sqlite3.gyp`,
  `${NM}/deps/download.sh`,
  `${NM}/deps/patches/x.patch`
];
const KEEP = [
  `${NM}/package.json`,
  `${NM}/lib/index.js`,
  `${NM}/lib/binding.js`,
  `${NM}/lib/database.js`,
  `${NM}/prebuilds/linux-x64.node`,
  `${NM}/prebuilds/win32-x64.node`,
  `${NM}/prebuilds/darwin-x64.node`,
  `${NM}/build/Release/better_sqlite3.node`
];
// What each platform actually packs with: its own list, or the top-level one (mac on this base).
const LISTS = { top: CFG.files, linux: CFG.linux?.files ?? CFG.files, win: CFG.win?.files ?? CFG.files, mac: CFG.mac?.files ?? CFG.files };

test('every platform drops better-sqlite3/deps (control: no exclusion, or on one platform only → red)', () => {
  for (const [name, list] of Object.entries(LISTS)) for (const f of DROP) assert.ok(excludes(list, f), `${name} drops ${f}`);
});

test('the deps line drops nothing better-sqlite3 loads: lib/, the prebuilds, build/Release (control: a wider pattern → red)', () => {
  // Only the deps line is judged here: each platform's OTHER exclusions (another platform's
  // prebuilds) are t573/t605/t2013's business.
  for (const [name, list] of Object.entries(LISTS)) {
    const depsLines = list.filter((p) => typeof p === 'string' && p.includes('better-sqlite3/deps'));
    assert.equal(depsLines.length, 1, `${name}: exactly one deps line`);
    for (const f of KEEP) assert.ok(!excludes(depsLines, f), `${name}'s deps line keeps ${f}`);
  }
});

test('the platform lists still start with the top-level list VERBATIM (the deps line included)', () => {
  for (const name of ['linux', 'win']) assert.deepEqual(CFG[name].files.slice(0, CFG.files.length), CFG.files, name);
  if (CFG.mac?.files) assert.deepEqual(CFG.mac.files.slice(0, CFG.files.length), CFG.files, 'mac');
});

test('the INSTALLED better-sqlite3 never reads deps/ at runtime: lib/ does not name it, and the loader is the prebuild/build path', () => {
  const lib = path.join(__dirname, '..', 'node_modules', 'better-sqlite3', 'lib');
  const files = fs.readdirSync(lib, { recursive: true }).filter((f) => String(f).endsWith('.js'));
  assert.ok(files.length > 5, 'the module is installed');
  for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(lib, String(f)), 'utf8'), /\bdeps\b/, `lib/${f} mentions deps`);
  const binding = fs.readFileSync(path.join(lib, 'binding.js'), 'utf8');
  assert.match(binding, /'prebuilds'|prebuilds/, 'loads a prebuild');
  assert.match(binding, /'build', 'Release', 'better_sqlite3\.node'/, 'or build/Release');
});
