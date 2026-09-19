'use strict';

/**
 * t-744: the t-742 test proves CHANGELOG.md ships by running electron-builder's own FileMatcher — the one INSTALLED in
 * node_modules, not the one package-lock.json pins. That is only as good as the tree being in sync with the lock, and it
 * was not until t-741: the lock said electron-builder 26.16.1 and the machine had 25.1.8, so the pin would have measured
 * a tool the release does not ship (Oscar). Nothing turned that drift red; it was found by reading versions by hand.
 *
 * This file makes it red. Every bare package the t-742 test loads, plus electron-builder itself (the tool that packs the
 * release), must resolve from the repo root to a TOP-LEVEL install whose version is the one this commit's package-lock.json
 * records. The list is read from t-742's own require() calls, so a tool it starts loading tomorrow is covered without
 * anyone remembering to add it here.
 *
 * CONTROL, on every run: the same check over a copy of the lock with one version altered must report exactly that package.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const LOCK = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
const T742 = path.join(__dirname, 't742-changelog-in-asar.test.cjs');

/** Bare package names a test file require()s: not node: builtins, not relative paths. `@scope/name/sub` -> `@scope/name`. */
function requiredPackages(file) {
  const src = fs.readFileSync(file, 'utf8');
  const out = new Set();
  for (const m of src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const spec = m[1];
    if (spec.startsWith('node:') || spec.startsWith('.') || spec.startsWith('/')) continue;
    const parts = spec.split('/');
    out.add(spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]);
  }
  return [...out].sort();
}

/** Where `name` resolves from the repo root, as node would load it, and the version installed there. */
function installed(name) {
  // Resolve the package's entry (package.json itself may be hidden by an `exports` map), then walk up to its root.
  let dir = path.dirname(require.resolve(name, { paths: [ROOT] }));
  for (;;) {
    const pj = path.join(dir, 'package.json');
    if (fs.existsSync(pj)) {
      const j = JSON.parse(fs.readFileSync(pj, 'utf8'));
      if (j.name === name) return { dir, version: j.version };
    }
    const up = path.dirname(dir);
    assert.notEqual(up, dir, `no package.json named ${name} above its entry point`);
    dir = up;
  }
}

/** Every mismatch between what is installed and what `lock` records, for `names`. Empty = in sync. */
function driftAgainstLock(lock, names, where = installed) {
  const drift = [];
  for (const name of names) {
    const got = where(name);
    // Top-level only: the lock key below names the top-level copy, and that is the one a bare require() from the root gets.
    // Compared as REAL paths against <root>/node_modules/<name>: a worktree's node_modules is a symlink, and a suffix test
    // would take `.../node_modules/x/node_modules/<name>` for top-level (the nested control caught exactly that).
    const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
    const topLevel = real(got.dir) === real(path.join(ROOT, 'node_modules', name));
    const pinned = lock.packages?.[`node_modules/${name}`]?.version;
    if (!topLevel) drift.push(`${name}: resolved to a nested copy (${got.dir}), which the lock check cannot name`);
    else if (pinned === undefined) drift.push(`${name}: installed ${got.version}, but the lock has no top-level entry for it`);
    else if (pinned !== got.version) drift.push(`${name}: installed ${got.version}, lock pins ${pinned}`);
  }
  return drift;
}

const GUARDED = [...new Set(['electron-builder', ...requiredPackages(T742)])].sort();

test('t-744: the guard covers every package the t-742 pin loads, and electron-builder itself', () => {
  assert.ok(GUARDED.includes('app-builder-lib'), `t-742 measures with app-builder-lib's FileMatcher; guarded: ${GUARDED.join(', ')}`);
  assert.ok(GUARDED.includes('electron-builder'));
});

test('t-744: the installed tools are the versions package-lock.json pins — else t-742 measures a tool the release does not ship', () => {
  assert.deepEqual(driftAgainstLock(LOCK, GUARDED), [],
    'node_modules is out of sync with package-lock.json: run `npm ci` (t-741) before trusting the t-742 pin');
});

test('t-744 CONTROL: a lock that pins another version is reported, by name, and nothing else is', () => {
  const altered = JSON.parse(JSON.stringify(LOCK));
  const key = 'node_modules/app-builder-lib';
  const real = altered.packages[key].version;
  altered.packages[key].version = '25.1.8'; // the drift t-741 found on this machine
  assert.deepEqual(driftAgainstLock(altered, GUARDED), [`app-builder-lib: installed ${real}, lock pins 25.1.8`]);
});

test('t-744 CONTROL: a package missing from the lock, or installed only nested, is reported rather than passed', () => {
  const missing = JSON.parse(JSON.stringify(LOCK));
  delete missing.packages['node_modules/electron-builder'];
  assert.match(driftAgainstLock(missing, ['electron-builder']).join('\n'), /^electron-builder: installed .*, but the lock has no top-level entry/);
  const nested = () => ({ dir: path.join(ROOT, 'node_modules', 'x', 'node_modules', 'app-builder-lib'), version: '1.0.0' });
  assert.match(driftAgainstLock(LOCK, ['app-builder-lib'], nested).join('\n'), /resolved to a nested copy/);
});
