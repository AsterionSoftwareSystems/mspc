#!/usr/bin/env node
'use strict';
/**
 * t-2056 (MSPC packaging side, Kevin) — vendors astral-scm into node_modules/
 * astral-scm so the DEFAULT bare specifier `astral-scm` (src/main/scm/select.ts's
 * DEFAULT_ASTRAL_MODULE) resolves inside a packaged app, with no per-deployment
 * config needed, and so electron-builder's normal node_modules packaging (and the
 * asarUnpack glob in electron-builder.yml) picks up native/watch/prebuilds the
 * same way it already does for any other native dependency.
 *
 * astral-scm is not npm-published (ASTRAL is Stanley's separate repo). This does
 * the same thing `npm install <path>` would — `npm pack` the real package (so a
 * "files" gap, like the one just fixed upstream, fails this step loudly instead of
 * shipping a half-built package) and extract that tarball — rather than a straight
 * recursive copy that would silently include whatever happens to be lying around
 * (dev node_modules, .git, scratch test output) in the source checkout.
 *
 * Opt-in, never run by `postinstall` or the default `build`: most dev machines and
 * every CI runner building a real release do not have an ASTRAL checkout, and
 * MSPC already works with no astral-scm at all (mode:'git' unaffected; mode:'auto'
 * falls back; mode:'astral' throws the same actionable error it throws today).
 * Missing source directory -> log and exit 0, not a build failure.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DEST = path.join(ROOT, 'node_modules', 'astral-scm');
const DEFAULT_SRC = path.join(os.homedir(), 'Escritorio', 'ASTRAL');
const SRC = process.env.ASTRAL_SRC_DIR ? path.resolve(process.env.ASTRAL_SRC_DIR) : DEFAULT_SRC;

function log(msg) {
  console.log(`[sync-astral-scm] ${msg}`);
}

function main() {
  if (!fs.existsSync(path.join(SRC, 'package.json'))) {
    log(`no ASTRAL checkout at ${SRC} (set ASTRAL_SRC_DIR to override) — skipping; MSPC runs without the astral-scm backend, same as today.`);
    return;
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(SRC, 'package.json'), 'utf8'));
  if (pkg.name !== 'astral-scm') {
    throw new Error(`${SRC}/package.json is "${pkg.name}", not "astral-scm" — ASTRAL_SRC_DIR points at the wrong directory`);
  }

  log(`building ${SRC} (npm run build)...`);
  execFileSync('npm', ['run', 'build'], { cwd: SRC, stdio: 'inherit' });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-astral-scm-'));
  try {
    log('packing (npm pack) so a "files" gap fails here, not silently in the packaged app...');
    const packOut = execFileSync('npm', ['pack', '--json', `--pack-destination=${tmp}`], { cwd: SRC }).toString('utf8');
    const [{ filename }] = JSON.parse(packOut);
    const tarballPath = path.join(tmp, filename);

    fs.rmSync(DEST, { recursive: true, force: true });
    fs.mkdirSync(DEST, { recursive: true });
    // npm tarballs always wrap their content in a single top-level "package/" dir.
    execFileSync('tar', ['-xzf', tarballPath, '-C', DEST, '--strip-components=1'], { stdio: 'inherit' });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const requiredFiles = [
    'package.json',
    'dist/index.js',
    'native/watch/index.mjs',
    'native/watch/expected-sha256.generated.mjs',
  ];
  for (const rel of requiredFiles) {
    const p = path.join(DEST, rel);
    if (!fs.existsSync(p)) throw new Error(`vendored astral-scm is missing ${rel} (check its package.json "files" list)`);
  }

  const prebuildDirs = fs.existsSync(path.join(DEST, 'native/watch/prebuilds'))
    ? fs.readdirSync(path.join(DEST, 'native/watch/prebuilds')).filter((n) => fs.statSync(path.join(DEST, 'native/watch/prebuilds', n)).isDirectory())
    : [];
  if (prebuildDirs.length === 0) {
    throw new Error('vendored astral-scm has no native/watch/prebuilds/<target> directories — the watcher would silently be unavailable in every packaged build');
  }

  log(`vendored astral-scm@${pkg.version} into ${path.relative(ROOT, DEST)} — prebuilds: ${prebuildDirs.join(', ')}`);
}

main();
