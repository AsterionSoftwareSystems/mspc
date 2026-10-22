'use strict';

/**
 * Packed-closure guard (t-420): every package the COMPILED main-process code can
 * load at runtime must fall inside the transitive closure of package.json
 * `dependencies` — because that closure is exactly what electron-builder packs.
 *
 * Why this test reads out/ and not src/: build-time constants change the answer.
 * `import type` is erased, and a lazy `import('electron-updater')` behind
 * UPDATES_DISABLED (or `import('posthog-node')` behind an empty __POSTHOG_KEY__)
 * is CONSTANT-FOLDED OUT of the shipped bundle entirely — measured: zero
 * mentions of either in out/main today. The bundle is the ground truth of what
 * the packaged app can reach; src/ lies whenever a define kills a branch.
 *
 * The two failure classes this guard catches WITHOUT running the app:
 *   1. The package doesn't ship what it needs (a runtime dep drifts out of
 *      `dependencies` — e.g. the planned t-421 move puts one wrong package in
 *      devDependencies): the require/import literal is still in the bundle, the
 *      closure no longer contains it, red — naming the package.
 *   2. Someone re-enables a switched-off integration. THE TRAP, spelled out:
 *      `posthog-node` and `electron-updater` are absent from the bundles TODAY
 *      only because the fork's kill-switches fold them away. The day analytics
 *      or updates are turned back on, their import() literals reappear here —
 *      and they must then RETURN to `dependencies`, or the packaged app boots
 *      fine and dies at first use (the long-fuse failure this guard exists for;
 *      tunnelmole's webhook tunnel is the live example of a lazy runtime dep).
 *
 * Scope: main + preload + the .cjs sidecars. The renderer is deliberately out:
 * it is a browser context and cannot require() from node_modules at all, which
 * is the whole reason renderer-only packages are packable-residue (t-346).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const { builtinModules } = require('node:module');

const ROOT = join(__dirname, '..');

// The complete set of files that can require() from node_modules at runtime.
const RUNTIME_BUNDLES = [
  'out/main/index.js',
  'out/preload/index.js',
  // require()'d sidecars, copied (not bundled) next to the main bundle — their
  // requires never pass through rollup, so they are scanned as shipped.
  'out/main/slack-trigger.cjs',
  'out/main/kg-core.cjs'
];

// Provided by the Electron binary itself, never packed from node_modules.
const RUNTIME_PROVIDED = new Set(['electron']);

const BUILTINS = new Set(builtinModules);

/** "@scope/pkg/deep/path" -> "@scope/pkg"; "pkg/deep" -> "pkg". */
function packageOf(specifier) {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/** Every bare-package literal a bundle can load: require("x") and import("x"). */
function packageLiterals(source) {
  const found = new Set();
  const re = /(?:require|import)\(\s*(["'])([^"')]+)\1\s*\)/g;
  for (let m; (m = re.exec(source)); ) {
    const spec = m[2];
    if (spec.startsWith('.') || spec.startsWith('/')) continue; // relative/abs
    if (spec.startsWith('node:')) continue;
    const pkg = packageOf(spec);
    if (BUILTINS.has(pkg)) continue;
    found.add(pkg);
  }
  return found;
}

/** Transitive closure of package.json `dependencies` over package-lock. */
function dependencyClosure() {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));
  const pkgs = lock.packages ?? {};
  const closure = new Set();
  const stack = Object.keys(pkg.dependencies ?? {});
  while (stack.length) {
    const name = stack.pop();
    if (closure.has(name)) continue;
    const meta = pkgs[`node_modules/${name}`];
    if (!meta) continue; // not installed at the root — nothing to walk
    closure.add(name);
    for (const dep of Object.keys(meta.dependencies ?? {})) stack.push(dep);
    for (const dep of Object.keys(meta.optionalDependencies ?? {})) stack.push(dep);
  }
  return closure;
}

test('every runtime require/import in the compiled bundles is packed (dependency closure)', () => {
  const closure = dependencyClosure();
  const offenders = [];
  for (const rel of RUNTIME_BUNDLES) {
    const abs = join(ROOT, rel);
    // Fail LOUD rather than skip: a guard that silently passes with no bundle
    // to measure certifies nothing. This test measures the COMPILED app.
    assert.ok(
      existsSync(abs),
      `${rel} is missing — run \`npm run build\` first; this guard measures the compiled bundles, not src/`
    );
    for (const pkg of packageLiterals(readFileSync(abs, 'utf8'))) {
      if (RUNTIME_PROVIDED.has(pkg)) continue;
      if (!closure.has(pkg)) offenders.push(`${pkg} (reached from ${rel})`);
    }
  }
  const reEnabled = offenders.filter((o) => /^(posthog-node|electron-updater) /.test(o));
  assert.deepEqual(
    offenders,
    [],
    reEnabled.length
      ? `re-enabled integration without restoring its runtime dep — move back to "dependencies": ${reEnabled.join(', ')}`
      : `runtime require/import of package(s) outside the packed dependency closure — the packaged app would boot and then die at first use: ${offenders.join(', ')}`
  );
});

test('the closure itself still contains the measured lazy runtime dep (tunnelmole)', () => {
  // Belt to the braces above: tunnelmole is loaded LAZILY (webhook tunnel), so
  // a bad t-421 move would otherwise only fail at first tunnel use in the
  // packaged app. The literal-scan test already catches it; this one states the
  // known-required set explicitly so the red names the intent, not just the scan.
  const closure = dependencyClosure();
  for (const required of ['better-sqlite3', 'node-pty', 'tunnelmole']) {
    assert.ok(
      closure.has(required),
      `"${required}" left the dependencies closure — it is a measured runtime dep (t-346) and must stay in "dependencies"`
    );
  }
});

test('the closure contains astral-scm (t-2056) — a dynamic import() literal, invisible to the scan above', () => {
  // select.ts's loadAstral() does `import(modulePath)` where modulePath is a
  // VARIABLE (DEFAULT_ASTRAL_MODULE = 'astral-scm'), by design, for a backend
  // that's optional even to LOAD — so the literal-scan test above can never see
  // it (there is no `import("astral-scm")` string anywhere in the compiled
  // bundle to match). Without this package in `dependencies`, electron-builder
  // never packs node_modules/astral-scm at all — not "boots then dies at first
  // use" like the trap above, but a silent, permanent "ASTRAL unavailable" in
  // every packaged build regardless of whether a real build was ever vendored
  // (tools/sync-astral-scm.cjs). The entry is a `file:` dependency on a
  // committed stub (vendor/astral-scm-stub/) specifically so this stays true
  // with zero ASTRAL checkout anywhere — `npm install` always resolves it.
  const closure = dependencyClosure();
  assert.ok(
    closure.has('astral-scm'),
    '"astral-scm" left the dependencies closure — electron-builder would stop packing node_modules/astral-scm, and the vendored watcher/backend (tools/sync-astral-scm.cjs) would silently be unreachable in every packaged build'
  );
});
