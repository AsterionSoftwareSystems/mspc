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
 *
 * V1 (Kelly's gate, review-t-2056-kelly.md): this vendored whatever the ASTRAL
 * checkout held — any branch, dirty or not — and recorded nothing. A gated MSPC
 * build (asar contents, sha-matched loader, the works) could still silently ship
 * an UNGATED astral-scm underneath all of that, because nothing here ever checked
 * what was actually vendored. Fixed by recording the ASTRAL commit this build came
 * from (`node_modules/astral-scm/VENDORED.json`) and refusing a dirty source
 * checkout outright unless the operator explicitly overrides it
 * (`ASTRAL_ALLOW_DIRTY=1`, dev-only — never set for a build meant to ship).
 * Not a git repo at all, or `git` itself unreadable, is treated exactly like
 * dirty: the whole point of this record is "never silently vendor something this
 * script could not verify" — same fail-safe-on-ambiguity posture
 * astralCrashRecovery.ts and markerState() already use elsewhere in this card.
 *
 * god (landing 207aa3bb4, widening V1): a clean, committed ASTRAL checkout is
 * not by itself "gated" — a clean commit on an UNREVIEWED feature branch is
 * exactly as ungated as a dirty tree, it just looks tidier. `MSPC_RELEASE_BUILD=1`
 * marks a vendor meant to ship: it additionally requires the vendored commit to
 * be an ancestor of ASTRAL's own `main` (`ASTRAL_MAIN_REF`, default `main`) —
 * "zero ASTRAL code without a gate" — and, since a release has no business ever
 * vendoring something unverified, DISABLES `ASTRAL_ALLOW_DIRTY` entirely rather
 * than letting the two flags combine into "ship a dirty tree, on purpose, in a
 * release." Outside `MSPC_RELEASE_BUILD`, vendoring from an unmerged branch for
 * local dev/testing (as this whole card did against Stanley's branch before it
 * landed) is unaffected — the ancestor check only runs in release mode.
 *
 * t-2104 (Oscar's t-2062 report, two hazards of this step itself):
 *  - DEST is judged by its REAL path. In a per-agent clone `node_modules` is a
 *    symlink chain into the floor's shared checkout, so the default DEST
 *    (ROOT/node_modules/astral-scm) used to `rm -rf` and rewrite the SHARED
 *    astral-scm for every clone. A DEST whose realpath is not strictly inside
 *    the invoking repo's realpath is refused. An explicit ASTRAL_VENDOR_DEST_DIR
 *    outside it (a scratch dir, the tests) needs ASTRAL_VENDOR_ALLOW_OUTSIDE=1
 *    as well: saying where is not the same as saying "outside is fine".
 *  - The build never runs inside the ASTRAL source checkout (someone else's
 *    working tree: `npm run build` there is `rm -rf dist && tsc`). The files the
 *    checkout holds (`git ls-files -co --exclude-standard`: tracked and
 *    untracked, never ignored output) are copied into a private directory; its
 *    `node_modules` is the checkout's, by symlink (a fresh checkout has none,
 *    Oscar's TS2688) -- read only by convention, not enforced (Kelly N1): the
 *    build is the package's own `tsc`, which writes only `dist/` in the copy. Build and pack happen there; the checkout is only
 *    read, and the provenance recheck below still compares it before and after.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DEST = process.env.ASTRAL_VENDOR_DEST_DIR
  ? path.resolve(process.env.ASTRAL_VENDOR_DEST_DIR)
  : path.join(ROOT, 'node_modules', 'astral-scm');
const DEFAULT_SRC = path.join(os.homedir(), 'Escritorio', 'ASTRAL');
const SRC = process.env.ASTRAL_SRC_DIR ? path.resolve(process.env.ASTRAL_SRC_DIR) : DEFAULT_SRC;
const RELEASE_BUILD = process.env.MSPC_RELEASE_BUILD === '1';
const MAIN_REF = process.env.ASTRAL_MAIN_REF || 'main';
const ALLOW_OUTSIDE = process.env.ASTRAL_VENDOR_ALLOW_OUTSIDE === '1';

function log(msg) {
  console.log(`[sync-astral-scm] ${msg}`);
}

/** The ASTRAL commit this vendor would come from, and whether that checkout has
 *  uncommitted changes — `null` sha means "could not tell" (not a git repo, or
 *  `git` is unavailable/fails), which counts as dirty too; see the module doc. */
function astralGitState(srcDir) {
  const run = (args) => {
    try {
      return execFileSync('git', args, { cwd: srcDir, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8').trim();
    } catch {
      return null;
    }
  };
  const astralSha = run(['rev-parse', 'HEAD']);
  const status = run(['status', '--porcelain']);
  const dirty = astralSha === null || status === null || status.length > 0;
  return { astralSha, dirty };
}

/** True only if `sha` is a real commit AND an ancestor of `mainRef` in `srcDir`
 *  — "already merged and gated," not merely "parses as a sha." A missing sha,
 *  an unknown ref, or `git` failing for any reason all read as "cannot prove
 *  it," which must never pass a release-build check. */
function astralIsAncestorOfMain(srcDir, sha, mainRef) {
  if (!sha) return false;
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', sha, mainRef], { cwd: srcDir, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** The real path of `p`, which need not exist yet: the realpath of its nearest
 *  existing ancestor, with the missing rest appended (a symlink anywhere on the
 *  existing part is resolved, which is the whole point). */
function realpathish(p) {
  let head = path.resolve(p);
  const rest = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(head), ...rest);
    } catch {
      const up = path.dirname(head);
      if (up === head) return path.resolve(p);
      rest.unshift(path.basename(head));
      head = up;
    }
  }
}

/** True when `rel` (a path.relative result) climbs out: `..` itself or `../...`, never a name like `..foo`. */
const climbs = (rel) => rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);

/** t-2104: refuse a DEST that is not strictly inside the invoking repo, by real
 *  path (the repo itself, or anything a symlink leads out to, is refused). Never,
 *  whatever the flags: a DEST that holds the repo (its parent, `~`, `..`) or is
 *  the file system root or the home directory -- this step rm -rf's DEST (Jim P2). */
function checkDest(root, dest, { explicit, allowOutside, src }) {
  const realRoot = realpathish(root);
  const realDest = realpathish(dest);
  if (src) {
    // Jim P2-2: the ASTRAL checkout is never a destination (ASTRAL_SRC_DIR and ASTRAL_VENDOR_DEST_DIR swapped would
    // rm -rf a developer's working tree), nor anything inside it or holding it
    const realSrc = realpathish(src);
    if (!climbs(path.relative(realSrc, realDest)) || !climbs(path.relative(realDest, realSrc))) {
      throw new Error(`refusing to vendor into ${dest}: it is, holds or lies inside the ASTRAL checkout (${realSrc}) this step reads`);
    }
  }
  const rel = path.relative(realRoot, realDest);
  if (rel !== '' && !climbs(rel)) return realDest;
  if (rel === '') throw new Error(`refusing to vendor into ${dest}: it IS the repo (${realRoot}), which this step would rm -rf`);
  if (!climbs(path.relative(realDest, realRoot))) throw new Error(`refusing to vendor into ${dest}: it holds the repo (${realRoot}), which this step would rm -rf with it`);
  if (realDest === path.parse(realDest).root || realDest === realpathish(os.homedir())) throw new Error(`refusing to vendor into ${dest}: the file system root or the home directory is never a vendor destination`);
  if (explicit && allowOutside) return realDest;
  throw new Error(
    `refusing to vendor into ${dest}: its real path ${realDest} is outside this repo (${realRoot}) — a symlinked ` +
    'node_modules would make this rewrite a checkout other clones share. ' +
    (explicit ? 'Set ASTRAL_VENDOR_ALLOW_OUTSIDE=1 too if a destination outside the repo is meant.' : 'Give this clone its own node_modules, or set ASTRAL_VENDOR_DEST_DIR (with ASTRAL_VENDOR_ALLOW_OUTSIDE=1) to a private directory.')
  );
}

/** t-2104 (Jim P2): an existing, non-empty DEST is removed only when it is a previous vendoring (a package.json
 *  named astral-scm, or a VENDORED.json): never a directory this step did not make. */
function checkDestContents(dest) {
  let names;
  try {
    names = fs.readdirSync(dest);
  } catch {
    return; // not there yet (or not a directory: mkdir below fails on it)
  }
  // Jim P2-2: a git work tree is never a vendoring (ASTRAL's own checkout has a package.json named astral-scm too)
  if (names.includes('.git')) throw new Error(`refusing to vendor into ${dest}: it is a git work tree, never a previous vendoring`);
  if (names.length === 0 || names.includes('VENDORED.json')) return;
  try {
    if (JSON.parse(fs.readFileSync(path.join(dest, 'package.json'), 'utf8')).name === 'astral-scm') return;
  } catch {
    // no package.json, or not one of ours
  }
  throw new Error(`refusing to vendor into ${dest}: it holds files that are not a previous astral-scm vendoring, and this step would rm -rf them`);
}

/** t-2104: the checkout's files (tracked and untracked, never ignored) copied
 *  into `work`, with the checkout's node_modules linked in (read only by
 *  convention, not enforced: Kelly N1). */
function copySource(srcDir, work) {
  const list = execFileSync('git', ['ls-files', '-z', '-c', '-o', '--exclude-standard'], { cwd: srcDir }).toString('utf8').split('\0').filter(Boolean);
  for (const rel of [...new Set(list)]) {
    const from = path.join(srcDir, rel);
    let st;
    try {
      st = fs.lstatSync(from);
    } catch {
      continue; // a tracked file deleted in the tree: the tree is what is vendored (and it is dirty)
    }
    const to = path.join(work, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (st.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), to);
    else if (st.isFile()) fs.copyFileSync(from, to);
  }
  const nm = path.join(srcDir, 'node_modules');
  if (fs.existsSync(nm)) fs.symlinkSync(fs.realpathSync(nm), path.join(work, 'node_modules'));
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

  const { astralSha, dirty } = astralGitState(SRC);
  // A release build has no business ever vendoring something unverified — the
  // two flags never combine into "ship a dirty tree, on purpose, in a release."
  const allowDirty = process.env.ASTRAL_ALLOW_DIRTY === '1' && !RELEASE_BUILD;
  if (dirty && !allowDirty) {
    throw new Error(
      `ASTRAL checkout at ${SRC} is ${astralSha ? 'dirty (uncommitted changes)' : 'not a readable git repo'} — ` +
      'refusing to vendor it: a gated MSPC build must never silently ship an unverified astral-scm. ' +
      (RELEASE_BUILD
        ? 'MSPC_RELEASE_BUILD=1 is set: commit or stash first — ASTRAL_ALLOW_DIRTY has no effect on a release build.'
        : 'Commit or stash first, or set ASTRAL_ALLOW_DIRTY=1 to vendor it anyway (dev-only — never for a build meant to ship).')
    );
  }

  if (RELEASE_BUILD && !astralIsAncestorOfMain(SRC, astralSha, MAIN_REF)) {
    throw new Error(
      `MSPC_RELEASE_BUILD=1: ASTRAL commit ${astralSha} is not an ancestor of "${MAIN_REF}" — refusing to vendor ` +
      `ungated ASTRAL code into a release build (zero ASTRAL code without a gate). Merge it to ASTRAL ${MAIN_REF} ` +
      'first, or unset MSPC_RELEASE_BUILD for a non-release vendor.'
    );
  }

  const dest = checkDest(ROOT, DEST, { explicit: !!process.env.ASTRAL_VENDOR_DEST_DIR, allowOutside: ALLOW_OUTSIDE, src: SRC });
  checkDestContents(dest);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-astral-scm-'));
  try {
    const work = path.join(tmp, 'src');
    log(`copying ${SRC} into a private build directory (the checkout itself is never built in)...`);
    copySource(SRC, work);
    log('building the copy (npm run build)...');
    execFileSync('npm', ['run', 'build'], { cwd: work, stdio: 'inherit' });
    log('packing (npm pack) so a "files" gap fails here, not silently in the packaged app...');
    const packOut = execFileSync('npm', ['pack', '--json', `--pack-destination=${tmp}`], { cwd: work }).toString('utf8');
    const [{ filename }] = JSON.parse(packOut);
    const tarballPath = path.join(tmp, filename);

    // N-V1a (Kelly's gate): "npm run build" and "npm pack" both take real time;
    // the checkout could change underneath the FIRST check (another commit,
    // a file edited) before the tarball we are about to extract was actually
    // made. Re-checking now and refusing on any mismatch closes that window —
    // VENDORED.json must never record a sha/dirty state that does not match
    // what was actually packed.
    const after = astralGitState(SRC);
    if (after.astralSha !== astralSha || after.dirty !== dirty) {
      throw new Error(
        `ASTRAL checkout at ${SRC} changed during the build/pack (sha ${astralSha} -> ${after.astralSha}, ` +
        `dirty ${dirty} -> ${after.dirty}) — refusing to vendor; its provenance can no longer be trusted. Re-run.`
      );
    }

    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(dest, { recursive: true });
    // npm tarballs always wrap their content in a single top-level "package/" dir.
    execFileSync('tar', ['-xzf', tarballPath, '-C', dest, '--strip-components=1'], { stdio: 'inherit' });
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
    const p = path.join(dest, rel);
    if (!fs.existsSync(p)) throw new Error(`vendored astral-scm is missing ${rel} (check its package.json "files" list)`);
  }

  const prebuildDirs = fs.existsSync(path.join(dest, 'native/watch/prebuilds'))
    ? fs.readdirSync(path.join(dest, 'native/watch/prebuilds')).filter((n) => fs.statSync(path.join(dest, 'native/watch/prebuilds', n)).isDirectory())
    : [];
  if (prebuildDirs.length === 0) {
    throw new Error('vendored astral-scm has no native/watch/prebuilds/<target> directories — the watcher would silently be unavailable in every packaged build');
  }

  const vendoredMeta = { astralSha, dirty, releaseBuild: RELEASE_BUILD, builtAt: new Date().toISOString() };
  fs.writeFileSync(path.join(dest, 'VENDORED.json'), `${JSON.stringify(vendoredMeta, null, 2)}\n`);
  log(`wrote VENDORED.json: ${JSON.stringify(vendoredMeta)}`);

  log(`vendored astral-scm@${pkg.version} into ${path.relative(ROOT, dest) || dest} — prebuilds: ${prebuildDirs.join(', ')}`);
}

if (require.main === module) {
  main();
} else {
  module.exports = { astralGitState, astralIsAncestorOfMain, checkDest, checkDestContents, copySource, main };
}
