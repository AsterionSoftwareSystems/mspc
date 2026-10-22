'use strict';

/**
 * t-2056 (Jim's first-pass suggestion, research/astral/review-t-2056-mspc-pkg-jim.md):
 * a generalized guard for the exact class of bug the smartUnpack discovery was —
 * electron-builder's asarUnpack only protects what its OWN glob list names.
 * With `asar.smartUnpack: false` (this card), nothing auto-detects a NEW native
 * binary anywhere in the production dependency closure; it would sail straight
 * into app.asar, where Electron cannot dlopen it, and fail only at runtime, on
 * whichever feature first tries to load it.
 *
 * This scans the REAL production dependency closure's REAL files on disk (the
 * same `dependencyClosure()` technique as packed-closure.test.cjs) for anything
 * `isLibOrExe` would flag (electron-builder's OWN definition, app-builder-lib/
 * out/asar/unpackDetector.js: .node/.so/.dll/.exe/.dylib), and asserts every one
 * matches at least one `asarUnpack` glob (minimatch, the same matcher
 * electron-builder's FileMatcher uses — t573/t605's own convention).
 *
 * Control: a devDependency with native binaries (node-gyp-build's prebuilds,
 * if present) must NOT be flagged — this only runs against the installed
 * PRODUCTION closure, never devDependencies (which electron-builder never
 * packs at all).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const mm = require('minimatch');

const match = typeof mm === 'function' ? mm : mm.minimatch;
const ROOT = path.join(__dirname, '..');
const CFG = yaml.load(fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8'));

/** Same technique as packed-closure.test.cjs: the transitive closure of
 *  package.json `dependencies` over package-lock.json — never devDependencies,
 *  which electron-builder's own packer never includes either way. */
function dependencyClosure() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const pkgs = lock.packages ?? {};
  const closure = new Set();
  const stack = Object.keys(pkg.dependencies ?? {});
  while (stack.length) {
    const name = stack.pop();
    if (closure.has(name)) continue;
    const meta = pkgs[`node_modules/${name}`];
    if (!meta) continue;
    closure.add(name);
    for (const dep of Object.keys(meta.dependencies ?? {})) stack.push(dep);
    for (const dep of Object.keys(meta.optionalDependencies ?? {})) stack.push(dep);
  }
  return closure;
}

/** electron-builder's OWN definition (app-builder-lib/out/asar/unpackDetector.js's
 *  `isLibOrExe`) of what smartUnpack auto-detects — the exact set that stays
 *  uncovered once smartUnpack is off and nothing else names it. */
function isNativeBinary(file) {
  return /\.(node|dll|exe|dylib|so)$/.test(file);
}

/** Every file under `node_modules/<name>` for every closure member, as a path
 *  relative to the project root (matching electron-builder's own glob base). */
function nativeBinariesInClosure(closure) {
  const found = [];
  for (const name of closure) {
    const dir = path.join(ROOT, 'node_modules', name);
    let stack;
    try {
      stack = [dir];
    } catch {
      continue;
    }
    while (stack.length) {
      const d = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(d, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) stack.push(p);
        else if (e.isFile() && isNativeBinary(e.name)) found.push(path.relative(ROOT, p));
      }
    }
  }
  return found;
}

test('t-2056: every native binary (.node/.so/.dll/.exe/.dylib) in the production dependency closure matches at least one asarUnpack glob', () => {
  const closure = dependencyClosure();
  assert.ok(closure.size > 0, 'sanity: the closure must not be empty, or this test proves nothing');
  const binaries = nativeBinariesInClosure(closure);
  assert.ok(binaries.length > 0, 'sanity: no native binaries found at all — this environment has not run npm install, or the closure/scan is broken');

  const unpack = CFG.asarUnpack ?? [];
  const uncovered = binaries.filter((f) => !unpack.some((pattern) => match(f, pattern, { dot: true })));
  assert.deepEqual(
    uncovered,
    [],
    `native binar${uncovered.length === 1 ? 'y' : 'ies'} in the production dependency closure with no asarUnpack glob — would ship inside app.asar, unloadable at runtime: ${uncovered.join(', ')}`
  );
});

test('t-2056 control: with asarUnpack emptied, the SAME scan finds every real native binary as uncovered (proves the test can fail)', () => {
  const closure = dependencyClosure();
  const binaries = nativeBinariesInClosure(closure);
  const unpack = []; // mutant: no globs at all
  const uncovered = binaries.filter((f) => !unpack.some((pattern) => match(f, pattern, { dot: true })));
  assert.deepEqual(uncovered.sort(), binaries.slice().sort());
});
