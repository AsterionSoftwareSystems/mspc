'use strict';

/**
 * t-863: the release version lives in FIVE places, and two of them had no check that any of us runs.
 *
 * The 0.4.657 cut shipped four live version defects past a reviewer's first pass. Kelly then measured
 * the coverage per site, by reverting the bump at each one and seeing what goes red:
 *
 *   package.json                                     suite + check:links
 *   src/shared/releaseDrop.ts DROP_VERSION           suite (t636 (a))
 *   RELEASE.md / docs/index.html / docs/llms.txt      ONLY check:links
 *   package-lock.json                                 NOTHING
 *
 * Two things that check:links already being in CI does NOT change (ci.yml:28, push/PR to
 * main and release/**):
 *
 *  1. CI runs on main and release/** only, and this repo lands by merging branches straight to main.
 *     So CI catches a version defect AFTER the release tree is on main — the fix is then a commit on
 *     top of a landed release. The suite is what every author and reviewer actually runs on a branch,
 *     and it never ran this gate against the real tree. t636 (b) DOES execute the tool, but against
 *     throwaway fixtures, deliberately, because it resolves paths relative to itself: that proves the
 *     tool's LOGIC, and says nothing about whether this tree is consistent.
 *  2. package-lock.json is read by nobody — not the suite, not check:links (verified in its source),
 *     not CI, and RELEASE-CHECKLIST.md never mentioned it. In a cut package.json is edited by hand,
 *     so the lock does not follow.
 *
 * So this file runs the real gate against the real tree, pins the lock, and keeps Kelly's per-site
 * reversion as a permanent control rather than a one-off measurement.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const TOOL = path.join(ROOT, 'tools', 'check-release-links.cjs');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const VERSION = readJson(path.join(ROOT, 'package.json')).version;

/** Run the gate in `cwd`, returning its exit code and output instead of throwing. */
function gate(toolPath, cwd) {
  try {
    const stdout = execFileSync(process.execPath, [toolPath], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out: stdout };
  } catch (e) {
    return { code: e.status, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

/** A throwaway tree carrying the REAL release files, so a mutation of one is a mutation of the thing
 *  that ships. (t636 (b) uses synthetic fixtures to test the tool; this uses the real files to test
 *  the tree. Both are needed — neither substitutes for the other.) */
/** The files the copy must carry, DECLARED (t-879). It was an inline array, and what made it
 *  correct was emergent: leave one out and the suite goes red — but by two DIFFERENT mechanisms,
 *  neither written down. A set whose completeness nobody states is a set the next person adds to
 *  without noticing that nothing checks the new member. `(b2)` below turns that into an assertion. */
const TREE_FILES = ['package.json', 'RELEASE.md', 'docs/index.html', 'docs/llms.txt', 'electron-builder.yml'];

function realTreeCopy(omit = null) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't863-'));
  fs.mkdirSync(path.join(tmp, 'tools'));
  fs.mkdirSync(path.join(tmp, 'docs'), { recursive: true });
  fs.copyFileSync(TOOL, path.join(tmp, 'tools', 'check-release-links.cjs'));
  for (const rel of TREE_FILES) {
    if (rel === omit) continue;
    fs.copyFileSync(path.join(ROOT, rel), path.join(tmp, rel));
  }
  return tmp;
}

test('(premise) the gate exists, needs no build, and this tree is the one being checked', () => {
  assert.ok(fs.existsSync(TOOL), 'tools/check-release-links.cjs is gone — check:links cannot be the gate');
  assert.equal(
    readJson(path.join(ROOT, 'package.json')).scripts['check:links'],
    'node tools/check-release-links.cjs',
    'the check:links script changed shape — this test runs the tool directly and must keep matching it'
  );
  const src = fs.readFileSync(TOOL, 'utf8');
  // Artifact checks only engage with --artifacts, so running it bare needs no dist/. Its own header
  // says "Run this BEFORE building, when the artifacts do not exist yet".
  assert.match(src, /--artifacts/, 'the tool no longer has an --artifacts mode; re-check that a bare run stays build-free');
  assert.doesNotMatch(src, /package-lock/, 'the gate now reads package-lock.json — then test (c) below is no longer the only cover for it');
});

test('(a) THE REAL TREE passes the release-links gate — the check CI runs, run where we can see it', () => {
  const r = gate(TOOL, ROOT);
  assert.equal(r.code, 0, `check:links failed on this tree:\n${r.out}`);
  assert.match(r.out, new RegExp(`consistent at v${VERSION.replace(/\./g, '\\.')}`), r.out);
});

/** Kelly's measurement, kept: each entry is a real site with the real string that carries the
 *  version, so a site that STOPS carrying it fails here too, not only one that drifts. At module
 *  scope so (b2) reads the same table (b) does — a second copy would let the two disagree about
 *  which sites are covered, which is the failure this whole file is about. */
const SITES = [
  { rel: 'RELEASE.md', find: `MSPC-${VERSION}-`, repl: 'MSPC-0.0.0-', names: /RELEASE\.md/ },
  { rel: 'docs/index.html', find: `var REL = '${VERSION}'`, repl: "var REL = '0.0.0'", names: /docs\/index\.html/ },
  { rel: 'docs/llms.txt', find: `Current version: ${VERSION}`, repl: 'Current version: 0.0.0', names: /docs\/llms\.txt/ }
];

test('(b) CONTROL, per site: reverting the bump at each doc site makes the gate red and names it', () => {
  // Kelly's measurement, kept. Each entry is a real site with the real string that carries the
  // version, so this also fails if a site stops carrying it (the line moved) rather than only when
  // it drifts.
  for (const s of SITES) {
    const tmp = realTreeCopy();
    try {
      const p = path.join(tmp, s.rel);
      const before = fs.readFileSync(p, 'utf8');
      assert.ok(before.includes(s.find), `${s.rel} no longer contains "${s.find}" — the site moved, so this control is not testing it`);
      fs.writeFileSync(p, before.split(s.find).join(s.repl), 'utf8');
      const r = gate(path.join(tmp, 'tools', 'check-release-links.cjs'), tmp);
      assert.equal(r.code, 1, `reverting ${s.rel} left the gate GREEN — it does not actually cover that site:\n${r.out}`);
      assert.match(r.out, s.names, `the gate went red for ${s.rel} but does not name it:\n${r.out}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test('(b2) MEASURED: which missing release files the gate reports, and which it skips in silence', () => {
  // t-879, the hardening asked for after t-863 landed. (b) is only as good as the tree it copies,
  // and what made that copy correct was EMERGENT — leave a file out and something goes red, but
  // nobody had written down what or why. Measured here, per file, with nothing mutated:
  //
  //   package.json     MISSING -> rc 1, named. The gate cannot learn the expected version.
  //   RELEASE.md       MISSING -> rc 1, named.
  //   docs/index.html  MISSING -> rc 0, SILENT.
  //   docs/llms.txt    MISSING -> rc 0, SILENT.
  //   electron-builder.yml MISSING -> rc 1, named. t-901: the artifact names are read from it.
  //
  // THE ASYMMETRY IS THE POINT, and it is not obvious: the tool guards each doc with
  // `if (fs.existsSync(...))`, so for those two a DELETED file and a correct one are the same
  // answer. `check:links` therefore does not protect docs/index.html or docs/llms.txt from
  // disappearing — only from drifting while present. The thing that covers their absence is this
  // file's own copy-and-mutate control, which needs the file there to mutate it.
  //
  // So this is a pin on a shape, not a bug report. If someone makes the tool report a missing doc,
  // that is an improvement and this test goes red naming the file whose answer changed — which is
  // the only way a change of that kind gets noticed instead of quietly rewriting what (b) means.
  const EXPECTED = {
    'package.json': { code: 1, named: true },
    'RELEASE.md': { code: 1, named: true },
    'docs/index.html': { code: 0, named: false },
    'docs/llms.txt': { code: 0, named: false },
    'electron-builder.yml': { code: 1, named: true }
  };
  assert.deepEqual(Object.keys(EXPECTED).sort(), [...TREE_FILES].sort(),
    'TREE_FILES and this table disagree. A file added to the copy with no row here is a file whose '
    + 'absence nothing has measured — add the row (by MEASURING it, not by guessing).');

  // Premise: the complete tree is green, or every row below is red for the wrong reason.
  {
    const tmp = realTreeCopy();
    try {
      const r = gate(path.join(tmp, 'tools', 'check-release-links.cjs'), tmp);
      assert.equal(r.code, 0, `the COMPLETE tree does not pass the gate, so nothing below measures an omission:\n${r.out}`);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }

  for (const rel of TREE_FILES) {
    const tmp = realTreeCopy(rel);
    try {
      assert.ok(!fs.existsSync(path.join(tmp, rel)), `${rel} was supposed to be omitted from this copy`);
      const r = gate(path.join(tmp, 'tools', 'check-release-links.cjs'), tmp);
      const exp = EXPECTED[rel];
      assert.equal(r.code, exp.code,
        `with ${rel} MISSING the gate exited ${r.code}, expected ${exp.code}. If it now reports a `
        + `missing file that it used to skip, that is an improvement — record it here. If it now `
        + `SKIPS one it used to report, a release file can vanish unnoticed:\n${r.out}`);
      const mentions = new RegExp(rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(r.out);
      assert.equal(mentions, exp.named,
        `with ${rel} missing the gate ${mentions ? 'names' : 'does not name'} it, expected the `
        + `opposite. A gate that goes red without naming the file it is red about sends the next `
        + `person looking:\n${r.out}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

/** The pin itself, as a function of a tree, so the control below can run THIS EXACT CODE against a
 *  mutated copy instead of re-implementing it. Angela's R1: the first version of the control mutated
 *  an in-memory object and asserted the object had changed — a tautology that never touched these
 *  assertions, so with the real defect installed (c) went red and the control stayed GREEN. A control
 *  that survives the defect it exists for is decoration that reads as coverage. */
function assertLockMatches(root, version) {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  assert.equal(lock.version, version,
    `package-lock.json "version" is ${lock.version} but package.json says ${version} — bump the lock (root and packages[""]), do not edit this test`);
  assert.equal(lock.packages[''].version, version,
    `package-lock.json packages[""]."version" is ${lock.packages[''].version} but package.json says ${version} — the lock records the version TWICE and a cut must move both`);
}

test('(c) package-lock.json carries the SAME version as package.json — covered by nothing else', () => {
  // The 0.4.657 cut had lock lines 3 and 9 still on 0.4.656 with package.json on 0.4.657, and the
  // whole suite was green. In a cut package.json is edited by hand, so the lock does not follow;
  // `npm install --package-lock-only` or a two-line edit is the fix, never a change to this test.
  assertLockMatches(ROOT, VERSION);
});

test('(d) CONTROL for (c): the pin is what catches a stale lock — proved by running it on one', () => {
  // Angela R1. The control writes the mutation to a real tree and runs assertLockMatches against
  // it, per field, and REQUIRES a throw. That is the only version of this test that can fail when
  // the pin stops working: delete either assertion inside assertLockMatches and one case below goes
  // red, because mutating that field stops being detected.
  const FIELDS = [
    { label: 'root "version"', mutate: (l) => { l.version = '0.0.0'; }, names: /"version" is 0\.0\.0/ },
    { label: 'packages[""]."version"', mutate: (l) => { l.packages[''].version = '0.0.0'; }, names: /packages\[""\]/ }
  ];
  for (const f of FIELDS) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't863-lock-'));
    try {
      const lock = readJson(path.join(ROOT, 'package-lock.json'));
      f.mutate(lock);
      fs.writeFileSync(path.join(tmp, 'package-lock.json'), JSON.stringify(lock, null, 2), 'utf8');
      assert.throws(
        () => assertLockMatches(tmp, VERSION),
        (e) => e instanceof assert.AssertionError && f.names.test(e.message),
        `a stale ${f.label} was NOT caught by the pin — (c) passing therefore proves nothing about that field`
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test('(e) RELEASE-CHECKLIST.md tells a human to bump package-lock.json', () => {
  // The gap was not only in the suite: the document a person follows while cutting never mentioned
  // the lock, which is why working the checklist did not save me — there was nothing there to work.
  const checklist = fs.readFileSync(path.join(ROOT, 'RELEASE-CHECKLIST.md'), 'utf8');
  assert.match(
    checklist,
    /package-lock\.json/,
    'RELEASE-CHECKLIST.md does not mention package-lock.json — a human following it will leave the lock behind, as happened in 0.4.657'
  );
});
