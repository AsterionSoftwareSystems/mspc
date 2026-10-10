'use strict';

/**
 * t-2020 (Kelly's N2 on t-2019): better-sqlite3's src/ (the addon's C++ source, 23 files) no longer
 * ships on any platform. Same reasoning as t-2019's deps/: lib/binding.js loads
 * prebuilds/<platform>-<arch>.node, else build/{Debug,Release}/better_sqlite3.node, and npmRebuild
 * compiles in the PROJECT's node_modules before packing.
 * Judged with electron-builder's OWN node_modules matcher (app-builder-lib getNodeModuleFileMatcher +
 * FileMatcher.createFilter — what copyDir filters with) over the INSTALLED module, per platform:
 * only src/ changes; build/ (the rebuilt .node), lib/, prebuilds and package.json still ship.
 * Controls: no exclusion → red; a wider pattern that also drops build/ or lib/ → red; one platform
 * line missing → the verbatim-prefix test red.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { getNodeModuleFileMatcher } = require('app-builder-lib/out/fileMatcher.js');

const ROOT = path.join(__dirname, '..');
const CFG = yaml.load(fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8'));
const MOD = path.join(ROOT, 'node_modules', 'better-sqlite3');

/** Files of the installed better-sqlite3 that electron-builder would pack for `plat`, counted per
 *  top-level entry. Directories the filter rejects are not descended, as in copyDir. */
function packed(plat) {
  const m = getNodeModuleFileMatcher(ROOT, '/tmp/out', (s) => s, CFG[plat] ?? {}, { config: CFG, debugLogger: { isEnabled: false } });
  const filter = m.createFilter();
  const kept = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir)) {
      const p = path.join(dir, e);
      const st = fs.statSync(p);
      if (!filter(p, st)) continue;
      if (st.isDirectory()) walk(p);
      else { const top = path.relative(MOD, p).split(path.sep)[0]; kept[top] = (kept[top] ?? 0) + 1; }
    }
  };
  walk(MOD);
  return kept;
}

test('the REAL electron-builder matcher: src/ ships on NO platform', () => {
  assert.ok(fs.readdirSync(path.join(MOD, 'src'), { recursive: true }).length > 5, 'the installed module has a src/ to drop');
  for (const plat of ['linux', 'win', 'mac']) assert.equal(packed(plat).src ?? 0, 0, `${plat} packs src/`);
});

test('the REAL matcher: what better-sqlite3 loads still ships on every platform (build/, lib/, a prebuild, package.json)', () => {
  for (const plat of ['linux', 'win', 'mac']) {
    const k = packed(plat);
    assert.ok((k.build ?? 0) > 0, `${plat}: build/ (the rebuilt .node)`);
    assert.ok((k.lib ?? 0) > 5, `${plat}: lib/`);
    assert.ok((k.prebuilds ?? 0) > 0, `${plat}: at least its own prebuild`);
    assert.equal(k['package.json'], 1, `${plat}: package.json`);
  }
});

test('one src line per list, at the verbatim-prefix position (linux/win start with the top-level list)', () => {
  for (const [name, list] of [['top', CFG.files], ['linux', CFG.linux.files], ['win', CFG.win.files]]) {
    assert.equal(list.filter((p) => typeof p === 'string' && p.includes('better-sqlite3/src')).length, 1, name);
  }
  for (const name of ['linux', 'win']) assert.deepEqual(CFG[name].files.slice(0, CFG.files.length), CFG.files, name);
});

test('the INSTALLED better-sqlite3 never reads src/ at runtime: lib/ does not name it', () => {
  const lib = path.join(MOD, 'lib');
  for (const f of fs.readdirSync(lib, { recursive: true }).filter((x) => String(x).endsWith('.js'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(lib, String(f)), 'utf8'), /\bsrc\b/, `lib/${f}`);
  }
});
