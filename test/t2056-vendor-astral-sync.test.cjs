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
const { astralGitState, astralIsAncestorOfMain, checkDest, checkDestContents } = require('../tools/sync-astral-scm.cjs');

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
  // t-2104: the build runs in a private copy now, so the concurrent change is made to the checkout by its path
  pkg.scripts.build = `git -C ${JSON.stringify(dir)} -c user.email=test@test.invalid -c user.name=test commit --allow-empty -q -m sneaky`;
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
    // t-2104: these destinations are scratch dirs outside the repo, on purpose
    env: { ...process.env, ASTRAL_SRC_DIR: srcDir, ASTRAL_VENDOR_DEST_DIR: destDir, ASTRAL_VENDOR_ALLOW_OUTSIDE: '1', ...extraEnv },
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
    // t-2111: pin THIS fixture's own commit, so the pin gate is satisfied and the ANCESTOR gate is
    // what refuses. Without it the pin mismatch threw first and this test still passed — its
    // /release/i alternative matches a pin refusal too — while no longer testing an ancestor at all.
    const err = runSyncExpectFailure(src, dest, { MSPC_RELEASE_BUILD: '1', ASTRAL_PIN_FILE: writeFixturePin(src) });
    assert.ok(err, 'clean + committed is not the same as gated — an unmerged branch must still be refused in release mode');
    assert.match(String(err.message) + String(err.stderr), /not an ancestor/i,
      'the ANCESTOR refusal specifically: a looser pattern let a different gate answer for this one');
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
    const pinFile = writeFixturePin(src);                                  // t-2111
    runSync(src, dest, { MSPC_RELEASE_BUILD: '1', ASTRAL_PIN_FILE: pinFile });
    const meta = JSON.parse(fs.readFileSync(path.join(dest, 'VENDORED.json'), 'utf8'));
    assert.equal(meta.dirty, false);
    assert.equal(meta.releaseBuild, true);
    // t-2111: the stamp records which pin it was checked against, and in a release build that
    // field and the vendored sha must be the same commit.
    assert.equal(meta.pinned, meta.astralSha);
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

// ── t-2104: the destination by real path, and no build inside the checkout ──

test('t-2104: checkDest — inside the repo by real path passes; the repo itself, or out through a symlink, is refused', () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2104-dest-')));
  try {
    const root = path.join(base, 'repo');
    const shared = path.join(base, 'shared');
    fs.mkdirSync(root);
    fs.mkdirSync(shared);
    fs.symlinkSync(shared, path.join(root, 'node_modules'));
    assert.equal(checkDest(root, path.join(root, 'own', 'astral-scm'), { explicit: false, allowOutside: false }), path.join(root, 'own', 'astral-scm'), 'a path that does not exist yet, inside');
    assert.throws(() => checkDest(root, root, { explicit: true, allowOutside: true }), /IS the repo/);
    assert.throws(() => checkDest(root, path.join(root, 'node_modules', 'astral-scm'), { explicit: false, allowOutside: false }), /outside this repo/, 'lexically inside, really in the shared tree');
    assert.throws(() => checkDest(root, path.join(base, 'elsewhere'), { explicit: true, allowOutside: false }), /ASTRAL_VENDOR_ALLOW_OUTSIDE=1/, 'an explicit outside DEST still needs the opt-in');
    assert.throws(() => checkDest(root, path.join(base, 'elsewhere'), { explicit: false, allowOutside: true }), /outside this repo/, 'the opt-in alone is not a destination');
    assert.equal(checkDest(root, path.join(base, 'elsewhere'), { explicit: true, allowOutside: true }), path.join(base, 'elsewhere'));
    assert.throws(() => checkDest(root, path.join(root, '..', 'shared'), { explicit: false, allowOutside: false }), /outside this repo/, 'a .. out');
    // Jim P2: whatever the flags, never a DEST that holds the repo, nor / or the home directory
    assert.throws(() => checkDest(root, base, { explicit: true, allowOutside: true }), /holds the repo/, 'the repo\'s parent');
    assert.throws(() => checkDest(root, path.join(root, '..'), { explicit: true, allowOutside: true }), /holds the repo/, '..');
    // On win32, '/' resolves onto the CURRENT drive (t-2154); when the repo fixture lives on a
    // different drive than that root (as on these CI runners), '/' is not even an ancestor of
    // it, so checkDest correctly reports "file system root" instead of "holds the repo" -- both
    // are a correct refusal, same ambiguity the home-directory case below already allows for.
    assert.throws(() => checkDest(root, '/', { explicit: true, allowOutside: true }), /holds the repo|file system root/, '/ holds every repo');
    assert.throws(() => checkDest(root, os.homedir(), { explicit: true, allowOutside: true }), /home directory|holds the repo/, '~');
    // Jim P3: a name that merely starts with two dots is inside
    assert.equal(checkDest(root, path.join(root, '..foo', 'astral-scm'), { explicit: false, allowOutside: false }), path.join(root, '..foo', 'astral-scm'));
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

/** A fake MSPC repo holding a copy of the real script (ROOT is the script's own parent), with
 *  `node_modules` either a symlink into a "shared" tree (a per-agent clone) or a real directory. */
function makeFakeRepo(base, { sharedNodeModules }) {
  const root = path.join(base, 'mspc');
  fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(root, 'tools', 'sync-astral-scm.cjs'));
  if (sharedNodeModules) {
    const shared = path.join(base, 'shared-node_modules');
    fs.mkdirSync(path.join(shared, 'astral-scm'), { recursive: true });
    fs.writeFileSync(path.join(shared, 'astral-scm', 'SHARED-MARK'), 'the floor\'s shared copy\n');
    fs.symlinkSync(shared, path.join(root, 'node_modules'));
  } else fs.mkdirSync(path.join(root, 'node_modules'));
  return root;
}

/** t-2111: a pin file holding THIS fixture checkout's HEAD, next to the fixture itself. A test
 *  that vendors a fixture cannot use the repo's real pin, and must not skip the gate either. */
function writeFixturePin(srcDir) {
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: srcDir, encoding: 'utf8' }).trim();
  const file = path.join(srcDir, '..', `fixture-${path.basename(srcDir)}.pin`);
  fs.writeFileSync(file, `# fixture pin for ${path.basename(srcDir)}\n${sha}\n`);
  return file;
}

function runFake(root, srcDir) {
  const env = { ...process.env, ASTRAL_SRC_DIR: srcDir };
  delete env.ASTRAL_VENDOR_DEST_DIR;
  delete env.ASTRAL_VENDOR_ALLOW_OUTSIDE;
  return execFileSync(process.execPath, [path.join(root, 'tools', 'sync-astral-scm.cjs')], { env, encoding: 'utf8', stdio: 'pipe' });
}

test('t-2104: the DEFAULT destination through a symlinked node_modules is refused; the shared copy is untouched', () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2104-fake-')));
  const src = makeFixtureAstral();
  try {
    const root = makeFakeRepo(base, { sharedNodeModules: true });
    let err = null;
    try { runFake(root, src); } catch (e) { err = e; }
    assert.ok(err, 'refused');
    assert.match(String(err.stderr) + String(err.message), /outside this repo/);
    assert.ok(fs.existsSync(path.join(base, 'shared-node_modules', 'astral-scm', 'SHARED-MARK')), 'the shared astral-scm was not rm -rf\'d');
    assert.equal(fs.existsSync(path.join(base, 'shared-node_modules', 'astral-scm', 'VENDORED.json')), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
});

test('t-2104: the DEFAULT destination in a clone with its own node_modules vendors there', () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2104-fake-')));
  const src = makeFixtureAstral();
  try {
    const root = makeFakeRepo(base, { sharedNodeModules: false });
    runFake(root, src);
    const meta = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'astral-scm', 'VENDORED.json'), 'utf8'));
    assert.equal(meta.dirty, false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
});

test('t-2104: the build runs in a private copy, never in the ASTRAL checkout; ignored files are not vendored', () => {
  const src = makeFixtureAstral();
  const dest = makeDest();
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
    // the build records where it ran and whether an IGNORED directory was copied there (npm pack would drop it
    // from the tarball anyway, so only the build directory itself can show it)
    // Kelly KT6: it also needs a module that exists ONLY in the checkout's node_modules, so a copy built without
    // that link fails here instead of passing by luck
    pkg.scripts.build = 'node -e "require(\'kt6-probe\'); const fs = require(\'fs\'); fs.writeFileSync(\'BUILT_HERE\', JSON.stringify({ cwd: process.cwd(), scratch: fs.existsSync(\'scratch\') }))"';
    fs.writeFileSync(path.join(src, 'package.json'), JSON.stringify(pkg, null, 2));
    fs.writeFileSync(path.join(src, '.gitignore'), 'scratch/\nnode_modules/\n');
    fs.mkdirSync(path.join(src, 'node_modules', 'kt6-probe'), { recursive: true });
    fs.writeFileSync(path.join(src, 'node_modules', 'kt6-probe', 'index.js'), 'module.exports = 1;\n');
    git(['-c', 'user.email=test@test.invalid', '-c', 'user.name=test', 'add', '-A'], src);
    git(['-c', 'user.email=test@test.invalid', '-c', 'user.name=test', 'commit', '-q', '-m', 'build marks its cwd'], src);
    fs.mkdirSync(path.join(src, 'scratch'));
    fs.writeFileSync(path.join(src, 'scratch', 'junk.txt'), 'ignored output\n');
    runSync(src, dest);
    assert.equal(fs.existsSync(path.join(src, 'BUILT_HERE')), false, 'nothing was built in the checkout');
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: src, encoding: 'utf8' }), '', 'the checkout is exactly as it was');
    const built = JSON.parse(fs.readFileSync(path.join(dest, 'BUILT_HERE'), 'utf8'));
    const builtIn = built.cwd;
    assert.equal(built.scratch, false, 'an ignored directory is not copied into the build directory');
    assert.notEqual(builtIn, src, 'the vendored build ran elsewhere'); // its dir is gone by now: compared as text
    assert.notEqual(builtIn, fs.realpathSync(src));
    assert.equal(fs.existsSync(path.join(dest, 'scratch')), false, 'an ignored directory is not copied, so not vendored');
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dest, { recursive: true, force: true });
  }
});

test('t-2104 (Jim P2): an existing DEST is rm -rf\'d only when it is a previous vendoring', () => {
  const dest = makeDest();
  try {
    checkDestContents(path.join(dest, 'missing'));
    checkDestContents(dest); // empty
    fs.writeFileSync(path.join(dest, 'notes.txt'), 'somebody\'s files\n');
    assert.throws(() => checkDestContents(dest), /not a previous astral-scm vendoring/);
    fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify({ name: 'something-else' }));
    assert.throws(() => checkDestContents(dest), /not a previous astral-scm vendoring/);
    fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify({ name: 'astral-scm' }));
    checkDestContents(dest);
    fs.rmSync(path.join(dest, 'package.json'));
    fs.writeFileSync(path.join(dest, 'VENDORED.json'), '{}');
    checkDestContents(dest);
    // and end to end: the real script refuses a populated foreign DEST and leaves it alone
    fs.rmSync(path.join(dest, 'VENDORED.json'));
    const src = makeFixtureAstral();
    try {
      const err = runSyncExpectFailure(src, dest);
      assert.ok(err, 'refused');
      assert.ok(fs.existsSync(path.join(dest, 'notes.txt')), 'the foreign file is still there');
    } finally { fs.rmSync(src, { recursive: true, force: true }); }
  } finally { fs.rmSync(dest, { recursive: true, force: true }); }
});

test('t-2104 (Jim P2-2): the ASTRAL checkout is never a destination, and no git work tree is ever rm -rf\'d', () => {
  const src = makeFixtureAstral();
  const other = makeDest();
  try {
    const root = path.join(other, 'repo');
    fs.mkdirSync(root);
    const opts = { explicit: true, allowOutside: true, src };
    assert.throws(() => checkDest(root, src, opts), /ASTRAL checkout/, 'the checkout itself (SRC and DEST swapped)');
    assert.throws(() => checkDest(root, path.join(src, 'dist'), opts), /ASTRAL checkout/, 'inside it');
    assert.throws(() => checkDest(root, path.dirname(src), opts), /ASTRAL checkout|holds the repo|home directory/, 'holding it');
    // the end to end swap: the checkout survives, untouched
    const err = runSyncExpectFailure(src, src);
    assert.ok(err, 'refused');
    assert.match(String(err.stderr) + String(err.message), /ASTRAL checkout/);
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: src, encoding: 'utf8' }), '', 'the checkout is exactly as it was');
    // any git work tree, even one whose package.json is named astral-scm and not reached as SRC
    const wt = makeFixtureAstral();
    try {
      assert.throws(() => checkDestContents(wt), /git work tree/);
      fs.writeFileSync(path.join(wt, 'VENDORED.json'), '{}');
      assert.throws(() => checkDestContents(wt), /git work tree/, 'a VENDORED.json does not make a work tree a vendoring');
    } finally { fs.rmSync(wt, { recursive: true, force: true }); }
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

// ── t-2125: npm's node_modules/astral-scm -> ../vendor/astral-scm-stub link is replaced, never written through ──

/** A fake MSPC repo shaped like a real `npm ci` one: its own node_modules, where astral-scm is npm's
 *  relative link to the tracked stub (`"astral-scm": "file:vendor/astral-scm-stub"`). */
function makeFakeRepoWithStubLink(base) {
  const root = makeFakeRepo(base, { sharedNodeModules: false });
  const stub = path.join(root, 'vendor', 'astral-scm-stub');
  fs.mkdirSync(stub, { recursive: true });
  fs.writeFileSync(path.join(stub, 'package.json'), JSON.stringify({ name: 'astral-scm', version: '0.0.0-stub' }));
  fs.writeFileSync(path.join(stub, 'index.js'), 'module.exports = { stub: true };\n');
  fs.symlinkSync(path.join('..', 'vendor', 'astral-scm-stub'), path.join(root, 'node_modules', 'astral-scm'));
  return { root, stub };
}

test('t-2125: checkDest judges a symlinked DEST as the link itself, not the tracked stub it points at', () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2125-dest-')));
  try {
    const { root } = makeFakeRepoWithStubLink(base);
    const link = path.join(root, 'node_modules', 'astral-scm');
    assert.equal(checkDest(root, link, { explicit: false, allowOutside: false }), link, 'the link, never vendor/astral-scm-stub');
    checkDestContents(link); // a link is replaced, so what it points at is not inspected
    // a link out of the repo is still the link (inside), and is replaced, not followed
    const outside = path.join(base, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'notes.txt'), 'somebody\'s files\n');
    const link2 = path.join(root, 'node_modules', 'other');
    fs.symlinkSync(outside, link2);
    assert.equal(checkDest(root, link2, { explicit: false, allowOutside: false }), link2);
    checkDestContents(link2);
    // a symlink ABOVE the DEST is still resolved (t-2104 unchanged)
    fs.mkdirSync(path.join(base, 'b2'));
    const shared = makeFakeRepo(path.join(base, 'b2'), { sharedNodeModules: true });
    assert.throws(() => checkDest(shared, path.join(shared, 'node_modules', 'astral-scm'), { explicit: false, allowOutside: false }), /outside this repo/);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('t-2125: the DEFAULT destination being npm\'s link to the tracked stub: the link is replaced, the stub is untouched', () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2125-fake-')));
  const src = makeFixtureAstral();
  try {
    const { root, stub } = makeFakeRepoWithStubLink(base);
    const before = fs.readdirSync(stub).sort().map((n) => [n, fs.readFileSync(path.join(stub, n), 'utf8')]);
    runFake(root, src);
    const dest = path.join(root, 'node_modules', 'astral-scm');
    assert.equal(fs.lstatSync(dest).isSymbolicLink(), false, 'node_modules/astral-scm is now a real directory');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dest, 'VENDORED.json'), 'utf8')).dirty, false, 'vendored there');
    assert.ok(fs.existsSync(path.join(dest, 'dist', 'index.js')));
    const after = fs.readdirSync(stub).sort().map((n) => [n, fs.readFileSync(path.join(stub, n), 'utf8')]);
    assert.deepEqual(after, before, 'the tracked stub is byte for byte what it was: nothing removed, nothing written into it');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
});

// ── t-2124: in release mode a missing ASTRAL source is a hard failure, never "skip and ship the stub" ──

/** Runs the real script with exactly `env` on top of a scrubbed process.env (no inherited ASTRAL_* / release flag). */
function runScrubbed(env) {
  const base = { ...process.env };
  for (const k of ['ASTRAL_SRC_DIR', 'ASTRAL_VENDOR_DEST_DIR', 'ASTRAL_VENDOR_ALLOW_OUTSIDE', 'MSPC_RELEASE_BUILD', 'ASTRAL_ALLOW_DIRTY']) delete base[k];
  try {
    return { code: 0, out: execFileSync(process.execPath, [SCRIPT], { env: { ...base, ...env }, encoding: 'utf8', stdio: 'pipe' }) };
  } catch (e) {
    return { code: e.status, out: String(e.stdout) + String(e.stderr) };
  }
}

test('t-2124: MSPC_RELEASE_BUILD=1 with ASTRAL_SRC_DIR pointing at nothing -> throws, DEST untouched', () => {
  const dest = makeDest();
  try {
    fs.writeFileSync(path.join(dest, 'VENDORED.json'), '{"mark":"previous"}');
    const r = runScrubbed({ MSPC_RELEASE_BUILD: '1', ASTRAL_SRC_DIR: path.join(dest, 'no-such-astral'), ASTRAL_VENDOR_DEST_DIR: dest, ASTRAL_VENDOR_ALLOW_OUTSIDE: '1' });
    assert.notEqual(r.code, 0, 'a release vendor with no source fails the build');
    assert.match(r.out, /MSPC_RELEASE_BUILD=1: no ASTRAL checkout/);
    assert.doesNotMatch(r.out, /skipping/);
    assert.equal(fs.readFileSync(path.join(dest, 'VENDORED.json'), 'utf8'), '{"mark":"previous"}');
  } finally { fs.rmSync(dest, { recursive: true, force: true }); }
});

test('t-2124: MSPC_RELEASE_BUILD=1 with no ASTRAL_SRC_DIR -> throws even when the default ~/Escritorio/ASTRAL exists', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2124-home-')));
  const src = makeFixtureAstral();
  const dest = makeDest();
  try {
    fs.mkdirSync(path.join(home, 'Escritorio'));
    fs.renameSync(src, path.join(home, 'Escritorio', 'ASTRAL')); // a clean, on-main checkout at the default path
    // USERPROFILE too (t-2154): os.homedir() reads USERPROFILE on win32, not HOME, and
    // runScrubbed's base spreads the REAL process.env first -- without this, the default
    // ~/Escritorio/ASTRAL resolves against the real CI user's home on Windows, not `home`.
    const r = runScrubbed({ HOME: home, USERPROFILE: home, MSPC_RELEASE_BUILD: '1', ASTRAL_VENDOR_DEST_DIR: dest, ASTRAL_VENDOR_ALLOW_OUTSIDE: '1' });
    assert.notEqual(r.code, 0);
    assert.match(r.out, /without ASTRAL_SRC_DIR/);
    assert.deepEqual(fs.readdirSync(dest), [], 'nothing vendored from the default checkout');
    // control: the same default checkout, release flag off -> vendors from it (the dev path is unchanged)
    const ok = runScrubbed({ HOME: home, USERPROFILE: home, ASTRAL_VENDOR_DEST_DIR: dest, ASTRAL_VENDOR_ALLOW_OUTSIDE: '1' });
    assert.equal(ok.code, 0, ok.out);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dest, 'VENDORED.json'), 'utf8')).releaseBuild, false);
  } finally {
    for (const d of [home, src, dest]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('t-2124 control: outside release mode a missing source still logs and exits 0 (dev machines without ASTRAL)', () => {
  const dest = makeDest();
  try {
    const r = runScrubbed({ ASTRAL_SRC_DIR: path.join(dest, 'no-such-astral'), ASTRAL_VENDOR_DEST_DIR: dest, ASTRAL_VENDOR_ALLOW_OUTSIDE: '1' });
    assert.equal(r.code, 0);
    assert.match(r.out, /skipping/);
  } finally { fs.rmSync(dest, { recursive: true, force: true }); }
});
