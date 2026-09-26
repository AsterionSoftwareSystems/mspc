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
function realTreeCopy() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't863-'));
  fs.mkdirSync(path.join(tmp, 'tools'));
  fs.mkdirSync(path.join(tmp, 'docs'), { recursive: true });
  fs.copyFileSync(TOOL, path.join(tmp, 'tools', 'check-release-links.cjs'));
  for (const rel of ['package.json', 'RELEASE.md', 'docs/index.html', 'docs/llms.txt']) {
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

test('(b) CONTROL, per site: reverting the bump at each doc site makes the gate red and names it', () => {
  // Kelly's measurement, kept. Each entry is a real site with the real string that carries the
  // version, so this also fails if a site stops carrying it (the line moved) rather than only when
  // it drifts.
  const SITES = [
    { rel: 'RELEASE.md', find: `MSPC-${VERSION}-`, repl: 'MSPC-0.0.0-', names: /RELEASE\.md/ },
    { rel: 'docs/index.html', find: `var REL = '${VERSION}'`, repl: "var REL = '0.0.0'", names: /docs\/index\.html/ },
    { rel: 'docs/llms.txt', find: `Current version: ${VERSION}`, repl: 'Current version: 0.0.0', names: /docs\/llms\.txt/ }
  ];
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
