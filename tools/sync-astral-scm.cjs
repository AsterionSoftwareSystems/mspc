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
 * Missing source directory -> log and exit 0, not a build failure -- EXCEPT with MSPC_RELEASE_BUILD=1 (t-2124),
 * where ASTRAL_SRC_DIR must be set and hold a checkout, or the step throws.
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
 * t-2111 (god's decision, 2026-11-05): MSPC now carries a COMMITTED pin of the ASTRAL sha,
 * `vendor/astral-scm.pin`. Before it, "which ASTRAL does this release ship?" could only be
 * answered by asking the machine that built it: the vendored package is in node_modules
 * (gitignored) and VENDORED.json is written here, at build time, so nothing in main recorded it —
 * the previous pin, 8a4a5b1, appeared in ZERO tracked files. A release build now refuses to
 * vendor anything but the pinned commit, so a release is reproducible by reading main. Outside
 * MSPC_RELEASE_BUILD a mismatch is a loud WARNING and not a refusal, because vendoring an
 * unmerged branch for local dev is exactly what this script's existing posture allows.
 *
 *  - The build never runs inside the ASTRAL source checkout (someone else's
 *    working tree: `npm run build` there is `rm -rf dist && tsc`). The files the
 *    checkout holds (`git ls-files -co --exclude-standard`: tracked and
 *    untracked, never ignored output) are copied into a private directory; its
 *    `node_modules` is the checkout's, by symlink (a fresh checkout has none,
 *    Oscar's TS2688) -- read only by convention, not enforced (Kelly N1): the
 *    build is the package's own `tsc`, which writes only `dist/` in the copy. Build and pack happen there; the checkout is only
 *    read, and the provenance recheck below still compares it before and after.
 *
 * t-2125 (found in the 0.4.677 cut): `"astral-scm": "file:vendor/astral-scm-stub"` makes npm install
 * node_modules/astral-scm as a SYMLINK to the tracked stub. DEST was judged by its full real path, so the
 * link was followed: the stub (inside the repo, so allowed) was rm -rf'd and ASTRAL extracted INTO it,
 * dirtying the tracked tree. A DEST that is itself a symlink is now judged as the link (the real path of
 * its parent, plus its own name) and is replaced: the link is unlinked, never followed, and what it points
 * at is not read, removed or written. Symlinks above DEST are still resolved (t-2104).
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
/** t-2111: where the committed pin lives. `ASTRAL_PIN_FILE` overrides it, for the same reason
 *  ASTRAL_SRC_DIR and ASTRAL_VENDOR_DEST_DIR already do: t2056 vendors FIXTURE repos, whose shas
 *  can never equal the repo's real pin, and a test that had to bypass the gate to run would leave
 *  the gate untested. It does not weaken anything — the comparison still happens, against whichever
 *  pin is named, and anyone able to set this variable can already run the vendor however they like. */
const PIN_FILE = process.env.ASTRAL_PIN_FILE
  ? path.resolve(process.env.ASTRAL_PIN_FILE)
  : path.join(ROOT, 'vendor', 'astral-scm.pin');

/**
 * t-2111: read the committed pin. Returns `{ sha, problem }` — exactly one of them set.
 *
 * Strict on purpose, in the same fail-safe-on-ambiguity posture as astralGitState: a pin file this
 * function cannot read UNAMBIGUOUSLY must never resolve to a best guess, because every reading of
 * it decides what a release is allowed to ship.
 *   * '#' comments and blank lines are dropped, so the file can carry its own explanation;
 *   * EXACTLY ONE value may remain — two shas would make a careless merge ship the first one
 *     silently;
 *   * it must be a FULL 40-hex sha — a short sha names one commit only until it doesn't, and a
 *     pin whose meaning can change is not a pin. A short one is refused BY NAME, because
 *     "522614a" is what a human would naturally paste in.
 */
function readAstralPin(pinFile = PIN_FILE) {
  let text;
  try {
    text = fs.readFileSync(pinFile, 'utf8');
  } catch {
    return { sha: null, problem: `no pin file at ${pinFile}` };
  }
  const values = text.split(/\r?\n/).map((l) => l.replace(/#.*$/, '').trim()).filter((l) => l.length > 0);
  if (values.length === 0) return { sha: null, problem: `${pinFile} has no pin in it (only comments or blank lines)` };
  if (values.length > 1) {
    return { sha: null, problem: `${pinFile} has ${values.length} values in it (${values.join(', ')}) — a pin is exactly one commit` };
  }
  const value = values[0];
  if (/^[0-9a-f]{7,39}$/i.test(value)) {
    return { sha: null, problem: `${pinFile} holds the SHORT sha "${value}" — pin the full 40-character sha, which names one commit for good` };
  }
  if (!/^[0-9a-f]{40}$/i.test(value)) return { sha: null, problem: `${pinFile} holds "${value}", which is not a 40-character sha` };
  return { sha: value.toLowerCase(), problem: null };
}

/**
 * t-2111: may this vendor go ahead, given the pin and what is actually about to be vendored?
 *
 * Pure so the decision is testable without a build: `{ ok, reason }`, where `reason` is the
 * message to throw (release) or to warn with (dev). A release build refuses BOTH a mismatch and an
 * unreadable pin — "cannot prove it" has never been allowed to pass a release check here.
 */
function checkAstralPin({ pin, vendoredSha, releaseBuild }) {
  if (pin.problem) {
    return {
      ok: !releaseBuild,
      reason: `${pin.problem}. ` + (releaseBuild
        ? 'MSPC_RELEASE_BUILD=1 refuses to vendor against a pin it cannot read: a release must be reproducible from main alone.'
        : 'Vendoring anyway (not a release build), but main does not record what this produced.')
    };
  }
  if (!vendoredSha) {
    return {
      ok: !releaseBuild,
      reason: `the ASTRAL checkout's commit could not be read, so it cannot be compared with the pin ${pin.sha}.`
    };
  }
  if (vendoredSha.toLowerCase() !== pin.sha) {
    return {
      ok: !releaseBuild,
      reason: `vendor/astral-scm.pin pins ASTRAL ${pin.sha} but the checkout is at ${vendoredSha}. ` + (releaseBuild
        ? 'MSPC_RELEASE_BUILD=1: refusing to ship an astral-scm main does not record. Bump the pin in the same commit as the vendor, or unset MSPC_RELEASE_BUILD for a dev vendor.'
        : 'Vendoring the checkout anyway (not a release build) — this build does NOT match the pin.')
    };
  }
  return { ok: true, reason: null };
}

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

/** t-2125: true when `p` itself (not a parent) is a symbolic link. */
function isSymlink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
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
  // t-2125: a DEST that is itself a symlink is the link, not what it points at (it is replaced, never followed)
  const realDest = isSymlink(dest) ? path.join(realpathish(path.dirname(path.resolve(dest))), path.basename(path.resolve(dest))) : realpathish(dest);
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
  if (isSymlink(dest)) return; // t-2125: only the link is removed; what it points at is never read or touched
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
  // t-2124 (Jim K1, 0.4.677 cut): a release vendor with no ASTRAL source used to log "skipping" and exit 0, so the
  // build went on and shipped the stub. In release mode the source must be named (ASTRAL_SRC_DIR: never the
  // default ~/Escritorio/ASTRAL, somebody's working tree) and must be there; either missing is a hard failure.
  if (RELEASE_BUILD && !process.env.ASTRAL_SRC_DIR) {
    throw new Error(
      'MSPC_RELEASE_BUILD=1 without ASTRAL_SRC_DIR: a release vendors ASTRAL from an explicitly named checkout at ' +
      `the pin, never the default ${DEFAULT_SRC} — refusing, or the release would ship the astral-scm stub.`
    );
  }
  if (!fs.existsSync(path.join(SRC, 'package.json'))) {
    if (RELEASE_BUILD) {
      throw new Error(`MSPC_RELEASE_BUILD=1: no ASTRAL checkout at ASTRAL_SRC_DIR=${SRC} (no package.json) — refusing, or the release would ship the astral-scm stub.`);
    }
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

  // t-2111: the committed pin decides what a release may ship. Checked here, next to the other
  // provenance gates, so all three refusals read the same way and in the same place.
  const pin = readAstralPin();
  const pinCheck = checkAstralPin({ pin, vendoredSha: astralSha, releaseBuild: RELEASE_BUILD });
  if (!pinCheck.ok) throw new Error(`MSPC_RELEASE_BUILD=1: ${pinCheck.reason}`);
  if (pinCheck.reason) log(`WARNING: ${pinCheck.reason}`);
  else log(`pin: ASTRAL ${pin.sha} (vendor/astral-scm.pin) matches the checkout`);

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
    // On Windows, the real executable is npm.cmd — execFileSync looks up `npm`
    // literally (no shell, no PATHEXT resolution) and dies with ENOENT without
    // shell: true (t-2154).
    const npmOpts = { shell: process.platform === 'win32' };
    log('building the copy (npm run build)...');
    execFileSync('npm', ['run', 'build'], { cwd: work, stdio: 'inherit', ...npmOpts });
    log('packing (npm pack) so a "files" gap fails here, not silently in the packaged app...');
    const packOut = execFileSync('npm', ['pack', '--json', `--pack-destination=${tmp}`], { cwd: work, ...npmOpts }).toString('utf8');
    const [{ filename }] = JSON.parse(packOut);
    const tarballPath = path.join(tmp, filename);

    // N-V1a (Kelly's gate): "npm run build" and "npm pack" both take real time;
    // the checkout could change underneath the FIRST check (another commit,
    // a file edited) before the tarball we are about to extract was actually
    // made. Re-checking now and refusing on any mismatch closes that window —
    // VENDORED.json must never record a sha/dirty state that does not match
    // what was actually packed.
    const after = astralGitState(SRC);
    // t-2111, by N-V1a's own argument one file over: the pin is read before a build and a pack
    // that both take real time, and it is an ordinary file an operator can edit in between. If it
    // moved, what we are about to extract is no longer what the pin was checked against.
    const pinAfter = readAstralPin();
    if (pinAfter.sha !== pin.sha || pinAfter.problem !== pin.problem) {
      throw new Error(
        `vendor/astral-scm.pin changed during the build/pack (${pin.sha ?? pin.problem} -> ` +
        `${pinAfter.sha ?? pinAfter.problem}) — refusing to vendor; the pin this build was checked against is gone. Re-run.`
      );
    }
    if (after.astralSha !== astralSha || after.dirty !== dirty) {
      throw new Error(
        `ASTRAL checkout at ${SRC} changed during the build/pack (sha ${astralSha} -> ${after.astralSha}, ` +
        `dirty ${dirty} -> ${after.dirty}) — refusing to vendor; its provenance can no longer be trusted. Re-run.`
      );
    }

    // t-2125: a symlinked DEST (npm's link to the tracked stub) is unlinked, never rm -rf'd through
    if (isSymlink(dest)) fs.unlinkSync(dest);
    else fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(dest, { recursive: true });
    // npm tarballs always wrap their content in a single top-level "package/" dir.
    // --force-local (t-2154): a Windows path's drive-letter colon (C:\...) otherwise reads
    // as a GNU-tar remote host:path spec ("tar: Cannot connect to C: resolve failed"). Forward
    // slashes (tar/MSYS tools accept them fine on Windows) avoid a second, path-dependent bug:
    // GNU tar's own argv handling there can read a literal "\t"/"\n" etc. inside a backslash
    // path (e.g. a random temp-dir suffix that happens to start with "t") as an escape sequence.
    const forTar = (p) => p.split(path.sep).join('/');
    execFileSync(
      'tar',
      ['-xzf', forTar(tarballPath), '-C', forTar(dest), '--strip-components=1', '--force-local'],
      { stdio: 'inherit' },
    );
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

  // t-2111: `pinned` travels with the artifact, so a packaged build can be compared against main
  // without re-deriving anything. null when the pin was unreadable (dev builds only — a release
  // threw above).
  const vendoredMeta = { astralSha, dirty, releaseBuild: RELEASE_BUILD, pinned: pin.sha, builtAt: new Date().toISOString() };
  fs.writeFileSync(path.join(dest, 'VENDORED.json'), `${JSON.stringify(vendoredMeta, null, 2)}\n`);
  log(`wrote VENDORED.json: ${JSON.stringify(vendoredMeta)}`);

  log(`vendored astral-scm@${pkg.version} into ${path.relative(ROOT, dest) || dest} — prebuilds: ${prebuildDirs.join(', ')}`);
}

if (require.main === module) {
  main();
} else {
  module.exports = { astralGitState, astralIsAncestorOfMain, checkDest, checkDestContents, copySource, isSymlink, main, readAstralPin, checkAstralPin, PIN_FILE };
}
