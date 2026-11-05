'use strict';

/**
 * t-2111: MSPC carries a COMMITTED pin of the ASTRAL sha, and a release build refuses to vendor
 * anything else.
 *
 * Why the card exists (god's decision, after t-2109's measurement turned it up): the vendored
 * package lives in `node_modules/astral-scm`, which is the FIRST line of .gitignore, and its
 * VENDORED.json is written at build time — so "which astral-scm does this release ship?" could
 * only be answered by asking the machine that built it. Nothing in main recorded it: the pin the
 * floor believed was in force, 8a4a5b1, appeared in ZERO tracked files, and no vendor-bump commit
 * had ever existed in main's history. Now `vendor/astral-scm.pin` answers, and
 * MSPC_RELEASE_BUILD=1 refuses a vendor that does not match it.
 *
 * A DELIBERATE NON-CHECK, and the reason it is deliberate: nothing here compares the pin to
 * whatever ~/Escritorio/ASTRAL's main happens to be right now. That tree belongs to another agent
 * and is built on its own schedule, so a test that read it would change verdict with no MSPC
 * commit at all and disagree between two machines — the exact fragility god ruled on for t2045
 * ("measure against the vendored copy, not against the checkout"). This file pins the pin's SHAPE
 * and the parser's behaviour, and the value against the one this card committed. Whether that
 * value is still ASTRAL's main is the vendor step's job, under MSPC_RELEASE_BUILD=1, where git is
 * the authority and the answer is a refusal rather than a red test.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tool = require('../tools/sync-astral-scm.cjs');
const { readAstralPin, checkAstralPin, PIN_FILE } = tool;
const ROOT = path.join(__dirname, '..');
const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// The sha this card pins: ASTRAL 522614a = t-2102, carrying the whole 677 set (t-2097, t-2099).
const PINNED = '522614a053c2714cfa8d780f96c86e32c959901f';

const withPin = (body, fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2111-pin-'));
  const file = path.join(dir, 'astral-scm.pin');
  try {
    if (body !== null) fs.writeFileSync(file, body);
    return fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

// ------------------------------------------------------------------ the committed file

test('t-2111: the committed pin reads as exactly one full sha — the one this card pinned', () => {
  assert.equal(PIN_FILE, path.join(ROOT, 'vendor', 'astral-scm.pin'));
  const pin = readAstralPin();
  assert.equal(pin.problem, null);
  assert.equal(pin.sha, PINNED);
  assert.match(pin.sha, /^[0-9a-f]{40}$/, 'a full sha: a short one names a commit only until it does not');
});

test('t-2111: the file explains itself and still parses — comments and blanks are dropped', () => {
  const text = src('vendor/astral-scm.pin');
  const lines = text.split('\n');
  assert.ok(lines.filter((l) => l.startsWith('#')).length >= 10, 'the reasoning lives beside the value');
  assert.equal(lines.filter((l) => l.trim() && !l.startsWith('#')).length, 1, 'exactly one value line');
});

// ------------------------------------------------------------------ the parser

test('t-2111: a pin file it cannot read UNAMBIGUOUSLY never resolves to a best guess', () => {
  withPin('# only a comment\n\n   \n', (f) => {
    const p = readAstralPin(f);
    assert.equal(p.sha, null);
    assert.match(p.problem, /no pin in it/);
  });
  withPin(`${PINNED}\n0000000000000000000000000000000000000000\n`, (f) => {
    const p = readAstralPin(f);
    assert.equal(p.sha, null, 'two values must not silently resolve to the first');
    assert.match(p.problem, /2 values in it/);
    assert.match(p.problem, /a pin is exactly one commit/);
  });
  withPin('522614a\n', (f) => {
    const p = readAstralPin(f);
    assert.equal(p.sha, null);
    assert.match(p.problem, /SHORT sha "522614a"/, 'refused BY NAME: this is what a human pastes');
    assert.match(p.problem, /full 40-character sha/);
  });
  withPin('main\n', (f) => assert.match(readAstralPin(f).problem, /not a 40-character sha/));
  withPin('zzz614a053c2714cfa8d780f96c86e32c959901f\n', (f) => assert.match(readAstralPin(f).problem, /not a 40-character sha/));
  withPin(null, (f) => assert.match(readAstralPin(f).problem, /no pin file at/));
});

test('t-2111: the shapes a human actually commits are accepted — CRLF, trailing space, uppercase', () => {
  withPin(`# win editor\r\n${PINNED}   \r\n`, (f) => assert.equal(readAstralPin(f).sha, PINNED));
  withPin(`${PINNED.toUpperCase()}\n`, (f) => assert.equal(readAstralPin(f).sha, PINNED, 'normalised, not refused'));
  withPin(`${PINNED}`, (f) => assert.equal(readAstralPin(f).sha, PINNED, 'no trailing newline'));
  withPin(`${PINNED} # the 677 set\n`, (f) => assert.equal(readAstralPin(f).sha, PINNED, 'a trailing comment on the value line'));
});

// ------------------------------------------------------------------ the gate

test('t-2111: a release build REFUSES a vendor that does not match the pin', () => {
  const pin = { sha: PINNED, problem: null };
  const r = checkAstralPin({ pin, vendoredSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', releaseBuild: true });
  assert.equal(r.ok, false);
  assert.match(r.reason, /pins ASTRAL 522614a053c2714cfa8d780f96c86e32c959901f but the checkout is at deadbeef/);
  assert.match(r.reason, /Bump the pin in the same commit as the vendor/, 'it says how to fix it, not just that it is wrong');
});

test('t-2111: outside a release build the same mismatch WARNS and proceeds (dev vendoring survives)', () => {
  const pin = { sha: PINNED, problem: null };
  const r = checkAstralPin({ pin, vendoredSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', releaseBuild: false });
  assert.equal(r.ok, true, 'vendoring an unmerged branch for dev is what this script already allows');
  assert.match(r.reason, /does NOT match the pin/, 'but it is never silent about it');
});

test('t-2111: "cannot prove it" never passes a release check — unreadable pin, unreadable checkout', () => {
  const broken = { sha: null, problem: 'no pin file at /nope/astral-scm.pin' };
  assert.equal(checkAstralPin({ pin: broken, vendoredSha: PINNED, releaseBuild: true }).ok, false);
  assert.match(checkAstralPin({ pin: broken, vendoredSha: PINNED, releaseBuild: true }).reason, /reproducible from main alone/);
  assert.equal(checkAstralPin({ pin: broken, vendoredSha: PINNED, releaseBuild: false }).ok, true, 'a dev build still runs');
  const pin = { sha: PINNED, problem: null };
  assert.equal(checkAstralPin({ pin, vendoredSha: null, releaseBuild: true }).ok, false, 'no sha to compare');
  assert.match(checkAstralPin({ pin, vendoredSha: null, releaseBuild: true }).reason, /could not be read/);
});

test('t-2111: a match is silent and ok, and case never decides it', () => {
  const pin = { sha: PINNED, problem: null };
  assert.deepEqual(checkAstralPin({ pin, vendoredSha: PINNED, releaseBuild: true }), { ok: true, reason: null });
  assert.deepEqual(checkAstralPin({ pin, vendoredSha: PINNED.toUpperCase(), releaseBuild: true }), { ok: true, reason: null });
});

// ------------------------------------------------------------------ the wiring (SOURCE CHECKS)

test('t-2111 [source check]: main() consults the pin beside the other provenance gates', () => {
  // Executing main() needs an ASTRAL checkout, npm, tsc and a tarball — the vendor step itself.
  // The decision it makes is tested for real above; this pins that main() asks.
  const t = src('tools/sync-astral-scm.cjs');
  assert.match(t, /const pin = readAstralPin\(\);\n\s+const pinCheck = checkAstralPin\(\{ pin, vendoredSha: astralSha, releaseBuild: RELEASE_BUILD \}\);\n\s+if \(!pinCheck\.ok\) throw new Error/);
  const a = t.indexOf('const { astralSha, dirty } = astralGitState(SRC);');
  assert.ok(a !== -1 && a < t.indexOf('const pin = readAstralPin();'), 'after the sha is known');
  assert.ok(t.indexOf('const pin = readAstralPin();') < t.indexOf('const dest = checkDest('), 'before anything is written');
});

test('t-2111 [source check]: the pin cannot move under the build, and VENDORED.json records it', () => {
  const t = src('tools/sync-astral-scm.cjs');
  assert.match(t, /const pinAfter = readAstralPin\(\);\n\s+if \(pinAfter\.sha !== pin\.sha \|\| pinAfter\.problem !== pin\.problem\) \{/);
  assert.match(t, /pinned: pin\.sha, builtAt/);
});
