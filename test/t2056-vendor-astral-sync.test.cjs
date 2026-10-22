'use strict';

/**
 * t-2056 V1 (Kelly's gate, review-t-2056-kelly.md): tools/sync-astral-scm.cjs
 * vendored whatever the ASTRAL checkout held — any branch, dirty or not — and
 * recorded nothing. A gated MSPC build could still silently ship an UNGATED
 * astral-scm underneath all the asar/sha checks, because nothing here ever
 * checked what was actually vendored.
 *
 * Fixed: a dirty source checkout is refused outright unless the operator sets
 * ASTRAL_ALLOW_DIRTY=1, and a successful vendor writes node_modules/astral-scm/
 * VENDORED.json recording {astralSha, dirty, builtAt}.
 *
 * Real `git`, real `npm pack`/`npm run build`/`tar` against a minimal but
 * genuine astral-scm-shaped git fixture — no mocking of the script's own
 * subprocess calls, since the whole point is proving the REAL script refuses
 * and records correctly, not a model of it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'tools', 'sync-astral-scm.cjs');
const { astralGitState, astralIsAncestorOfMain } = require('../tools/sync-astral-scm.cjs');

function git(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

/** A minimal, but genuinely buildable/packable, astral-scm-shaped git
 *  checkout — everything `sync-astral-scm.cjs`'s own requiredFiles/prebuild
 *  checks demand, nothing more. `npm run build` is a true no-op: the fixture
 *  already ships its "built" output, same as it would on CI where ASTRAL is
 *  pre-built. */
function makeFixtureAstral() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2056-vendor-fixture-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'astral-scm',
    version: '0.0.0-test',
    private: true,
    scripts: { build: 'node -e "0"' }
  }, null, 2));
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'dist', 'index.js'), 'module.exports = {};\n');
  fs.mkdirSync(path.join(dir, 'native', 'watch', 'prebuilds', 'linux-x64'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'native', 'watch', 'index.mjs'), 'export {};\n');
  fs.writeFileSync(path.join(dir, 'native', 'watch', 'expected-sha256.generated.mjs'), 'export const SHA = "x";\n');
  fs.writeFileSync(path.join(dir, 'native', 'watch', 'prebuilds', 'linux-x64', 'watch.node'), 'not a real binary, just needs to exist\n');

  git(['init', '-q', '-b', 'main'], dir);
  git(['-c', 'user.email=test@test.invalid', '-c', 'user.name=test', 'add', '-A'], dir);
  git(['-c', 'user.email=test@test.invalid', '-c', 'user.name=test', 'commit', '-q', '-m', 'fixture'], dir);
  return dir;
}

/** Commits a trivial, ungated change on a NEW branch off `main`, checks it
 *  out as HEAD, and leaves `main` behind without it — the exact shape of
 *  "clean and committed, but never merged." */
function addUnmergedCommit(dir) {
  git(['checkout', '-q', '-b', 'feature'], dir);
  fs.writeFileSync(path.join(dir, 'dist', 'index.js'), 'module.exports = { unmerged: true };\n');
  git(['-c', 'user.email=test@test.invalid', '-c', 'user.name=test', 'add', '-A'], dir);
  git(['-c', 'user.email=test@test.invalid', '-c', 'user.name=test', 'commit', '-q', '-m', 'unmerged feature work'], dir);
}

/** A fixture whose OWN build script commits an extra change — simulating the
 *  checkout being mutated concurrently, in the real window between the
 *  initial git-state check and the tarball `npm pack` actually produces
 *  (N-V1a, Kelly's gate). The build-script edit itself is committed BEFORE
 *  returning, so the tree is clean when `sync-astral-scm.cjs`'s initial check
 *  runs — only the build step's own later commit should trip the recheck. */
function makeFixtureWithSneakyBuild() {
  const dir = makeFixtureAstral();
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  pkg.scripts.build = 'git -c user.email=test@test.invalid -c user.name=test commit --allow-empty -q -m sneaky';
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
  git(['-c', 'user.email=test@test.invalid', '-c', 'user.name=test', 'add', '-A'], dir);
  git(['-c', 'user.email=test@test.invalid', '-c', 'user.name=test', 'commit', '-q', '-m', 'sneaky build script'], dir);
  return dir;
}

function makeDest() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 't2056-vendor-dest-'));
}

function runSync(srcDir, destDir, extraEnv = {}) {
  return execFileSync(process.execPath, [SCRIPT], {
    env: { ...process.env, ASTRAL_SRC_DIR: srcDir, ASTRAL_VENDOR_DEST_DIR: destDir, ...extraEnv },
    encoding: 'utf8'
  });
}

function runSyncExpectFailure(srcDir, destDir, extraEnv = {}) {
  try {
    runSync(srcDir, destDir, extraEnv);
    return null;
  } catch (e) {
    return e;
  }
}

// ── astralGitState ───────────────────────────────────────────────────────────

test('t-2056 V1: astralGitState on a clean checkout → dirty:false, a real sha', () => {
  const src = makeFixtureAstral();
  try {
    const { astralSha, dirty } = astralGitState(src);
    assert.equal(dirty, false);
    assert.match(astralSha, /^[0-9a-f]{40}$/);
  } finally { fs.rmSync(src, { recursive: true, force: true }); }
});

test('t-2056 V1: astralGitState on a checkout with an uncommitted change → dirty:true', () => {
  const src = makeFixtureAstral();
  try {
    fs.writeFileSync(path.join(src, 'dist', 'index.js'), 'module.exports = { touched: true };\n');
    const { dirty } = astralGitState(src);
    assert.equal(dirty, true);
  } finally { fs.rmSync(src, { recursive: true, force: true }); }
});

test('t-2056 V1: astralGitState on a directory that is not a git repo at all → dirty:true, sha null', () => {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 't2056-vendor-notgit-'));
  try {
    const { astralSha, dirty } = astralGitState(src);
    assert.equal(astralSha, null);
    assert.equal(dirty, true);
  } finally { fs.rmSync(src, { recursive: true, force: true }); }
});

// ── end-to-end: the real script, real refusal/success ───────────────────────

test('t-2056 V1: a DIRTY checkout, no override → the script refuses (throws), nothing vendored', () => {
  const src = makeFixtureAstral();
  const dest = makeDest();
  try {
    fs.writeFileSync(path.join(src, 'dist', 'index.js'), 'module.exports = { touched: true };\n');
    const err = runSyncExpectFailure(src, dest);
    assert.ok(err, 'the script must exit non-zero on a dirty checkout');
    assert.match(String(err.message) + String(err.stderr), /dirty|refusing/i);
    assert.equal(fs.existsSync(path.join(dest, 'VENDORED.json')), false, 'a refused vendor must not leave a stale/partial VENDORED.json');
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dest, { recursive: true, force: true });
  }
});

test('t-2056 V1: a DIRTY checkout WITH ASTRAL_ALLOW_DIRTY=1 → vendors, VENDORED.json records dirty:true', () => {
  const src = makeFixtureAstral();
  const dest = makeDest();
  try {
    fs.writeFileSync(path.join(src, 'dist', 'index.js'), 'module.exports = { touched: true };\n');
    runSync(src, dest, { ASTRAL_ALLOW_DIRTY: '1' });
    const meta = JSON.parse(fs.readFileSync(path.join(dest, 'VENDORED.json'), 'utf8'));
    assert.equal(meta.dirty, true);
    assert.match(meta.astralSha, /^[0-9a-f]{40}$/);
    assert.match(meta.builtAt, /^\d{4}-\d{2}-\d{2}T/);
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dest, { recursive: true, force: true });
  }
});

test('t-2056 V1: a CLEAN checkout → vendors, VENDORED.json records dirty:false and the real HEAD sha', () => {
  const src = makeFixtureAstral();
  const dest = makeDest();
  try {
    const realSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: src, encoding: 'utf8' }).trim();
    runSync(src, dest);
    const meta = JSON.parse(fs.readFileSync(path.join(dest, 'VENDORED.json'), 'utf8'));
    assert.equal(meta.dirty, false);
    assert.equal(meta.astralSha, realSha);
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dest, { recursive: true, force: true });
  }
});

test('t-2056 V1 control: ASTRAL_ALLOW_DIRTY must be exactly "1" — any other value still refuses a dirty checkout', () => {
  const src = makeFixtureAstral();
  const dest = makeDest();
  try {
    fs.writeFileSync(path.join(src, 'dist', 'index.js'), 'module.exports = { touched: true };\n');
    const err = runSyncExpectFailure(src, dest, { ASTRAL_ALLOW_DIRTY: 'true' });
    assert.ok(err, 'only the literal "1" should be treated as the override');
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dest, { recursive: true, force: true });
  }
});

// ── widened V1 (god, landing 207aa3bb4): a release build also requires the ──
// vendored commit to be an ancestor of ASTRAL's own main — clean+committed on
// an unmerged branch is just as ungated as a dirty tree.

test('t-2056 V1-release: astralIsAncestorOfMain — HEAD on main is trivially its own ancestor', () => {
  const src = makeFixtureAstral();
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: src, encoding: 'utf8' }).trim();
    assert.equal(astralIsAncestorOfMain(src, sha, 'main'), true);
  } finally { fs.rmSync(src, { recursive: true, force: true }); }
});

test('t-2056 V1-release: astralIsAncestorOfMain — an unmerged feature commit is NOT an ancestor of main', () => {
  const src = makeFixtureAstral();
  try {
    addUnmergedCommit(src);
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: src, encoding: 'utf8' }).trim();
    assert.equal(astralIsAncestorOfMain(src, sha, 'main'), false);
  } finally { fs.rmSync(src, { recursive: true, force: true }); }
});

test('t-2056 V1-release: astralIsAncestorOfMain — a null sha or unknown ref can never prove it', () => {
  const src = makeFixtureAstral();
  try {
    assert.equal(astralIsAncestorOfMain(src, null, 'main'), false);
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: src, encoding: 'utf8' }).trim();
    assert.equal(astralIsAncestorOfMain(src, sha, 'no-such-ref'), false);
  } finally { fs.rmSync(src, { recursive: true, force: true }); }
});

test('t-2056 V1-release: MSPC_RELEASE_BUILD=1 on an unmerged (but clean) commit → the script refuses', () => {
  const src = makeFixtureAstral();
  const dest = makeDest();
  try {
    addUnmergedCommit(src);
    const err = runSyncExpectFailure(src, dest, { MSPC_RELEASE_BUILD: '1' });
    assert.ok(err, 'clean + committed is not the same as gated — an unmerged branch must still be refused in release mode');
    assert.match(String(err.message) + String(err.stderr), /not an ancestor|release/i);
    assert.equal(fs.existsSync(path.join(dest, 'VENDORED.json')), false);
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dest, { recursive: true, force: true });
  }
});

test('t-2056 V1-release: MSPC_RELEASE_BUILD=1 on a commit that IS on main → vendors, VENDORED.json records releaseBuild:true', () => {
  const src = makeFixtureAstral();
  const dest = makeDest();
  try {
    runSync(src, dest, { MSPC_RELEASE_BUILD: '1' });
    const meta = JSON.parse(fs.readFileSync(path.join(dest, 'VENDORED.json'), 'utf8'));
    assert.equal(meta.dirty, false);
    assert.equal(meta.releaseBuild, true);
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dest, { recursive: true, force: true });
  }
});

test('t-2056 V1-release: the ancestor check is NOT enforced outside release mode — an unmerged branch vendors fine for local dev', () => {
  const src = makeFixtureAstral();
  const dest = makeDest();
  try {
    addUnmergedCommit(src);
    runSync(src, dest); // no MSPC_RELEASE_BUILD at all
    assert.equal(fs.existsSync(path.join(dest, 'VENDORED.json')), true);
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dest, { recursive: true, force: true });
  }
});

test('t-2056 V1-release: MSPC_RELEASE_BUILD=1 DISABLES ASTRAL_ALLOW_DIRTY — a dirty tree is refused even with the override set', () => {
  const src = makeFixtureAstral();
  const dest = makeDest();
  try {
    fs.writeFileSync(path.join(src, 'dist', 'index.js'), 'module.exports = { touched: true };\n');
    const err = runSyncExpectFailure(src, dest, { MSPC_RELEASE_BUILD: '1', ASTRAL_ALLOW_DIRTY: '1' });
    assert.ok(err, 'a release build must never ship a dirty tree, override or not');
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dest, { recursive: true, force: true });
  }
});

// ── N-V1a (Kelly's gate, optional but implemented): the checkout can change ──
// between the initial check and the tarball npm pack actually produces.

test('t-2056 N-V1a: the checkout changing DURING the build (between the initial check and npm pack) is caught — refuses, vendors nothing', () => {
  const src = makeFixtureWithSneakyBuild();
  const dest = makeDest();
  try {
    const err = runSyncExpectFailure(src, dest);
    assert.ok(err, 'a sha that changed mid-build must be caught, not silently recorded as if nothing happened');
    assert.match(String(err.message) + String(err.stderr), /changed during the build|provenance/i);
    assert.equal(fs.existsSync(path.join(dest, 'VENDORED.json')), false);
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dest, { recursive: true, force: true });
  }
});
