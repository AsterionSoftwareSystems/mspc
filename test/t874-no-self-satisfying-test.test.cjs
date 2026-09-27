'use strict';

/**
 * t-874: a test that reads its OWN source can be satisfied by itself.
 *
 * Born from four tolls of one class in a single day (t-851's synchronous fake, t-863's control that
 * mutated an in-memory copy, and t-864 TWICE). The t-864 pair is the shape this file guards:
 *
 *   const self = read('test/this-very-file.cjs');
 *   assert.match(self, /counts as a transformation/);   // <- satisfied by its OWN regex literal
 *
 * Gutting the real message left that GREEN. The evidence and the witness were the same file. Kelly
 * found the identical shape one assertion lower in the same test, where the "executable fact" called
 * a local re-implementation instead of the real extractor.
 *
 * Only the FIRST half of that class is machine-detectable, and this file does exactly that half:
 *  1. find every test that reads its own source;
 *  2. require each to be declared here with a reason, so a NEW one cannot appear unnoticed;
 *  3. require that none of them asserts against the whole-self variable — assertions must go through
 *     a narrowed slice, which is what makes the file's own text unable to satisfy them.
 *
 * DECLARED LIMITS, so nobody reads this file as cover for more than it checks:
 *  - aliasing deeper than ONE hop (`const a = __filename; const b = a; read(b)`) is not tracked. One
 *    hop covers the idiom and the honest mistake; two hops is someone working around the guard, and a
 *    tripwire is not an adversary.
 *  - `self.slice(...)` inside an assert is deliberately NOT flagged: that is the remedy, not the
 *    defect.
 *
 * The second half — a control that asserts about an object which did not come from running the code
 * under test — is not machine-detectable and lives in the review guide, not here. A reader must not
 * mistake this file for cover against the whole class.
 *
 * There is deliberately NO test asserting that this paragraph exists. The first draft had one: it
 * read this file and matched a phrase which also appeared inside its own assertion, so a mutant that
 * gutted the paragraph moved both copies at once and the check stayed green. A file cannot
 * mechanically verify its own prose — the attempt reproduces the very defect. So this file reads no
 * source of its own, claims no exemption from its own rule, and leaves the paragraph to a reader.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const TEST_DIR = __dirname;
const SELF = path.basename(__filename);

/** Files that read their own source, each with the reason it is allowed to.
 *
 *  This IS a hand-maintained list, which is a shape I have argued against elsewhere today — so the
 *  distinction matters: a list that DUPLICATES a fact living in the code goes stale silently (that is
 *  why t-387 should carry a `reportsContext` field instead of a copied table). This list records a
 *  REVIEW DECISION — "this self-read was inspected and its assertions are scoped" — which exists
 *  nowhere else and cannot be derived from anything. An entry is a claim a person made, so it is the
 *  right thing to store by hand, and test (c) below still checks the claim mechanically. */
/* A constraint this file accepts on itself: no line here may LOOK like a self-read, because the
 * detector runs over this file too — there is deliberately no self-exemption (the first version had
 * one, and that exemption is exactly where a self-satisfying test appeared). The reason strings below
 * therefore describe the pattern without writing a read call and `__filename` on one line: the first
 * draft of the t775 entry did, and this guard correctly flagged ITSELF for it. Carving an exception
 * would have been the easy fix and the wrong one. */
const ALLOWED = new Map([
  ['t773p4-mirror-write-intersection.test.cjs',
    'Reads itself to assert that the INVARIANT MESSAGE explains the cast false positive. Every ' +
    'assertion goes through `message`, a slice of the message block, never the whole file — the ' +
    'first version asserted against the whole source and its own regex literal satisfied it.'],
  ['t775-shared-process-isolation.test.cjs',
    'Reads itself through __filename to assert that the test ABOVE it really runs both ' +
    'orders, instead of trusting that it does. Inspected: it slices from the other test\'s name and ' +
    'asserts against that slice, never the whole source — the correctly scoped shape. Found by this ' +
    'guard once the detector learned about __filename (Angela R1); it predates the guard.']
]);

/** A line both READS and identifies THIS file. Two forms count:
 *   - the basename on the read line — what separates a real self-read from the dozen tests that
 *     merely print `Run: node test/x.cjs` in a comment, or list their own name in a Set to exclude
 *     themselves from a sweep (t814);
 *   - `__filename` on the read line, which is the IDIOMATIC way to read yourself.
 *
 *  R1 (Angela) and she proved it live rather than arguing it: the first version required the
 *  basename, so `readFileSync(__filename, 'utf8')` was invisible. She added exactly that to a
 *  DECLARED reader plus a self-satisfiable `assert.ok(self.includes(...))` and this file stayed 4/4
 *  GREEN — it never even reached (b). A tripwire that catches the form I happened to write and
 *  misses the form most people would write is worse than none: it reports the class as covered. */
const READS = /read(?:FileSync|File)?\s*\(/;
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SELF_REF = (name) => new RegExp(`${esc(name)}|__filename`);

/** Names that HOLD this file's path, one hop out. Kelly's gate: the detector required the read and the
 *  self-reference on ONE line, so the split form went undetected —
 *      const me = __filename;            // or path.join(__dirname, 'this.test.cjs')
 *      fs.readFileSync(me, 'utf8');
 *  and that is not evasion, it is the IDIOM: a SELF/FILE constant at the top, read further down. Same
 *  shape as her earlier R1 about `__filename`: a guard that misses the form people actually write
 *  reports the class as covered. One hop is enough for the honest mistake; deeper aliasing is declared
 *  below as a limit rather than pretended away. */
function selfAliases(src, name) {
  const ref = SELF_REF(name);
  const out = new Set();
  for (const line of src.split('\n')) {
    if (/^\s*(?:\*|\/\/|\/\*)/.test(line)) continue;
    // Anchored to the START of the line. Unanchored, a declaration appearing INSIDE A STRING is read
    // as code: this file's own Q-shape fixtures are literals like "const s = read('…')", and that
    // invented an alias `s` — a one-letter alias then matches nearly every read line and the guard
    // flagged ITSELF, a fourth time. Stripping string literals instead is not an option: a genuine
    // basename self-read lives inside one (`read('test/x.test.cjs')`), so stripping would blind the
    // detector to the very form it must catch.
    const m = /^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=([^;]*)/.exec(line);
    if (m && ref.test(m[2])) out.add(m[1]);
  }
  return out;
}

/** The detector over ONE source text. Split out so the premise can run THIS EXACT FUNCTION over
 *  synthetic sources instead of re-implementing it — an assertion about a copy of the detector is not
 *  an assertion about the detector (Kelly's gate on t-864, one card over, same day).
 *  Comment lines are skipped here: without that the guard flags PROSE that merely quotes a self-read,
 *  which is the guard firing on correct content — how a guard gets silenced. */
function selfReadHits(src, name) {
  const aliases = selfAliases(src, name);
  const ref = aliases.size
    ? new RegExp(`${SELF_REF(name).source}|\\b(?:${[...aliases].map(esc).join('|')})\\b`)
    : SELF_REF(name);
  return src.split('\n')
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => !/^\s*(?:\*|\/\/|\/\*)/.test(line))
    .filter(({ line }) => READS.test(line) && ref.test(line));
}

/** Memoised: four tests below ask for this, and each call used to re-read all of test/ — 518 files and
 *  4.8 MB, measured at ~200 ms for the first scan. Four scans is avoidable work in every suite run, and
 *  the deploy is currently held for a perf audit, so adding needless I/O now would be poor timing.
 *  Safe to cache: nothing in this process writes to test/, so the directory is static for the run. If a
 *  future test ever needs to see a file created mid-run, it must not use this. */
let _cache = null;
function selfReaders() {
  if (_cache) return _cache;
  const out = new Map();
  for (const name of fs.readdirSync(TEST_DIR).filter((f) => f.endsWith('.cjs')).sort()) {
    // No exemption for this file. The first version skipped itself "because it names them all on
    // purpose", and that exemption is exactly where a self-satisfying test appeared: a check that
    // read this file and asserted a phrase which also lived in its own regex literal, so a mutation
    // moved both in lockstep and it could never fail. The rule applies to the guard too; this file
    // therefore does not read its own source at all, and `SELF` is kept only to say so.
    void SELF;
    const src = fs.readFileSync(path.join(TEST_DIR, name), 'utf8');
    const hits = selfReadHits(src, name);
    if (hits.length) out.set(name, { src, hits });
  }
  _cache = out;
  return out;
}

test('(premise/control) the detector really detects — proven on a known positive and known negatives', () => {
  // Without this, a detector broken into always returning nothing would make every test below pass
  // vacuously, which is the exact failure mode this file exists to prevent. So the detector is held
  // to a case known to self-read and to cases known only to MENTION themselves.
  const found = selfReaders();
  assert.ok(
    found.has('t773p4-mirror-write-intersection.test.cjs'),
    'the detector no longer finds the one test known to read itself — it is broken, and every assertion below is now vacuous'
  );
  for (const negative of ['agent-provider.test.cjs', 'breaker.test.cjs', 'voice-messages.test.cjs']) {
    assert.equal(
      found.has(negative),
      false,
      `${negative} only MENTIONS its own name in a comment; flagging it would make this guard fire on correct ` +
        'content, and a guard that fires on correct content gets silenced — taking the real cases with it'
    );
  }
  // And t814 lists its own basename in a Set to exclude itself from a coverage sweep: named, not read.
  assert.equal(found.has('t814-fullscreen-stub-coverage.test.cjs'), false,
    'naming your own file in a data structure is not reading it');

  // Kelly's gate: the SHAPES, run through the real detector. They live in a JSON fixture, not in this
  // file, and that is not tidiness: an EXAMPLE of a self-read is itself a line that reads and names
  // itself, so inlining them made this guard flag ITSELF a fourth time. Stripping string literals
  // before scanning is not an option either — a genuine basename self-read lives inside one. Fixtures
  // are data; a .json file is invisible to a detector that scans test/*.cjs.
  const fx = JSON.parse(fs.readFileSync(path.join(TEST_DIR, 'fixtures', 't874-self-read-shapes.json'), 'utf8'));
  assert.ok(fx.shapes.some((x) => x.detected) && fx.shapes.some((x) => !x.detected),
    'the fixture must carry BOTH positives and negatives, or this loop proves only one direction');
  for (const { label, src, detected } of fx.shapes) {
    assert.equal(
      selfReadHits(src, fx.name).length > 0,
      detected,
      `${label}: the detector must ${detected ? 'FIND' : 'IGNORE'} this shape. A detector that misses the ` +
        'idiomatic form reports the class as covered while leaving the likely case open (Kelly, t-874 gate).'
    );
  }
});

test('(a) every test that reads its own source is declared here, with a reason', () => {
  const found = selfReaders();
  const undeclared = [...found.keys()].filter((f) => !ALLOWED.has(f));
  assert.deepEqual(
    undeclared,
    [],
    undeclared.length === 0 ? '' :
      `These tests read their OWN source and are not declared in ALLOWED:\n  ${undeclared.join('\n  ')}\n\n` +
      'A test that reads its own file can be satisfied by its own assertion text: `assert.match(self, /phrase/)`\n' +
      'passes because `/phrase/` is IN the file being read, so gutting the thing it checks leaves it GREEN.\n' +
      'That is not hypothetical — it shipped twice in t-864 and a mutant had to find it.\n\n' +
      'Two ways out:\n' +
      '  1. Do not read your own file. Assert against the SOURCE UNDER TEST instead; that is almost always\n' +
      '     what was meant, and it cannot be satisfied by the test.\n' +
      '  2. If reading yourself is genuinely right (checking your own failure message, say), narrow the\n' +
      '     read to the block you are checking and add an entry here saying so.\n' +
      'Do not just add the filename to ALLOWED to go green: the entry is a claim that a person looked.'
  );
});

test('(b) a declared self-reader must not assert against the WHOLE self — only a narrowed slice', () => {
  // The mechanical half of the review decision. t-864's first version failed exactly here.
  for (const [name, { src, hits }] of selfReaders()) {
    if (!ALLOWED.has(name)) continue;                       // (a) already reports those
    // The variables assigned from reading this file, e.g. `const self = read('…this file…');`
    const vars = hits
      .map(({ line }) => /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(line))
      .filter(Boolean)
      .map((m) => m[1]);
    assert.ok(vars.length, `${name}: reads itself but not into a named variable — cannot check how it is used`);
    for (const v of vars) {
      // What makes an assertion self-satisfiable is asking whether the WHOLE source CONTAINS
      // something — the thing asked about is then in the file doing the asking. Three forms:
      //   assert.X(self, ...)              the whole source as the subject
      //   assert.X(self.includes|match|test(...))
      //   assert.X(/re/.test(self))        Kelly's gate: this one escaped the argument-position regex
      // A NARROWING use is the opposite and must NOT be flagged: `assert.ok(self.slice(a,b)...)`
      // asserts about a slice, which is exactly the fix this test asks for. Flagging it would make
      // the guard fire on the remedy — Kelly marked that as a false positive and she is right.
      const patterns = [
        new RegExp(`assert\\.[A-Za-z]+\\(\\s*${v}\\s*[,)]`, 'g'),
        new RegExp(`assert\\.[A-Za-z]+\\(\\s*${v}\\.(?:includes|match|test|search|indexOf)\\s*\\(`, 'g'),
        new RegExp(`assert\\.[A-Za-z]+\\([^)]*\\.test\\(\\s*${v}\\s*\\)`, 'g')
      ];
      const found = patterns.flatMap((re) => src.match(re) || []);
      assert.deepEqual(
        found,
        [],
        `${name}: asserts directly against \`${v}\`, the variable holding its OWN full source ` +
          `(${found.length} time(s)). The file's own assertion text can satisfy such an assertion. ` +
          'Narrow it first — slice out the block being checked — and assert against that.'
      );
    }
  }
});

test('(c) an ALLOWED entry is a sentence, not a filename — and only for a file that still exists', () => {
  // An allowlist rots in two directions: an entry for a file that no longer reads itself (dead
  // permission that would silently cover a future self-read), and an entry whose "reason" is a word.
  const found = selfReaders();
  for (const [name, reason] of ALLOWED) {
    assert.ok(found.has(name),
      `ALLOWED lists ${name}, but it no longer reads its own source. Remove the entry: a stale permission ` +
      'would silently cover a self-read added later.');
    assert.ok(reason.length > 60 && /\s/.test(reason),
      `the ALLOWED reason for ${name} must say WHY and how it is scoped — an entry nobody can evaluate is not a review`);
  }
});
