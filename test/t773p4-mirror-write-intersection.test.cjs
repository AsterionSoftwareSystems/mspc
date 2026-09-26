'use strict';

/**
 * t-773 phase 4 (god's decision A): the invariant that makes the field mirror honest, pinned.
 *
 * `mirrorProviderSetting` reports the SUCCESS of a save as `{ state: 'mirrored', persisted:
 * next[field] }` — the value we SENT, never read back. The failure path is stricter than the
 * success path: `refused` measures disk (`persistedIn(await deps.read(...))`). So on success the
 * screen is told what it asked for, not what landed.
 *
 * Measured (2026-09-26) before deciding anything: that gap is LATENT, not live. The mirror is used
 * for exactly two config keys, `writeConfig` transforms a different set entirely, and the
 * intersection is EMPTY — so today screen and disk agree and there is no bug to fix. god chose (A)
 * over making success read back (one extra IPC per field save) precisely because the defect is not
 * live: (A) costs nothing at runtime and turns the measurement into something that cannot quietly
 * stop being true.
 *
 * So this test is the owner of that invariant. The day someone sanitises a mirrored key — or mirrors
 * a key that is already sanitised — it fails and says what to do. Without it, that change ships
 * silently and the screen starts lying about what is on disk.
 *
 * Bounded residuals, declared rather than discovered: a helper that mutates `next` without an
 * assignment, `Object.assign`, and `next['x']` in brackets are outside what the parse sees; and a
 * CAST (`patch.x as Foo`) counts as a transformation although it changes nothing (t-864). All of
 * them fail toward the safe side — a missed skip, never a missed violation.
 *
 * It asserts its OWN PREMISES first, because both sets are extracted from source: a rename of
 * `configKey:` or of the `next.x =` shape would otherwise leave the test finding nothing and
 * passing vacuously, which is the failure mode this whole card is about.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const MIRROR_CALLER = 'src/renderer/src/components/AiEnginesSettings.tsx';
const CONFIG = 'src/main/config.ts';

/** Every config key handed to the field mirror, read off its call sites. */
function mirroredKeys() {
  const src = read(MIRROR_CALLER);
  return new Set([...src.matchAll(/configKey:\s*'([A-Za-z0-9_]+)'/g)].map((m) => m[1]));
}

/** Every key `writeConfig` writes as something OTHER than a plain copy of the patch: a sanitiser, a
 *  clamp, a merge, a computed value. A plain `next.x = patch.x` is not a transform and is excluded,
 *  because it cannot make disk differ from what was sent. */
function transformedKeys() {
  return transformedKeysIn(read(CONFIG), CONFIG);
}

/** The extractor, over ANY source text. Split out for t-864 (Kelly's gate): the cast false positive
 *  has to be asserted THROUGH this function, against a synthetic writeConfig, or the assertion is
 *  about a copy of the comparison rather than the comparison itself — and a copy stays green when
 *  the real parser is narrowed, which is exactly the mutant that survived. */
function transformedKeysIn(src, label) {
  const start = src.indexOf('export function writeConfig');
  // `>= 0`, not `> 0`: a source whose FIRST characters are the declaration is at index 0, and the old
  // `> 0` rejected it as "not found". The real config.ts never starts with it, so the off-by-one sat
  // here harmlessly until t-864 ran this extractor over a synthetic source — which is itself the
  // argument for running the real code on new input instead of re-implementing it for the test.
  assert.ok(start >= 0, `PREMISE: writeConfig not found in ${label} — this test cannot measure anything`);
  // Balance braces from the function's opening brace: a body is COUNTED, not matched.
  const open = src.indexOf('{', start);
  let depth = 0, end = -1;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
  }
  assert.ok(end > open, `PREMISE: writeConfig in ${label} must be brace-balanced for this measurement to mean anything`);
  const body = src.slice(open, end);
  const out = new Set();
  // R1 (Angela): the RHS runs to the SEMICOLON, not to the end of the line, and whitespace is
  // normalised before the plain-copy comparison. Stopping at the newline made a MULTI-LINE chain read
  // as a plain copy, and that is not hypothetical — writeConfig really contains
  //     next.registeredRepos = patch.registeredRepos
  //       .map((r) => expandTilde(r))
  //       .filter(...)
  // whose first line is textually `patch.registeredRepos` while the statement expands `~` and dedupes.
  // So `registeredRepos` was MISSING from this set, and her mutant showed the cost: the same violation
  // written as a multi-line chain (`next.providerBaseUrls = patch.providerBaseUrls\n  .filter(...)`)
  // left this test 3/3 GREEN. Mirror registeredRepos tomorrow and the invariant would pass while the
  // screen lied — the test asserting about the future exactly what the code asserted about the disk.
  for (const m of body.matchAll(/next\.([A-Za-z0-9_]+)\s*=\s*([^;]+)/g)) {
    const [, key, rhs] = m;
    // KNOWN, DELIBERATE false positive (Kelly, t-773 N10): a cast — `patch.x as Foo` — is not
    // textually `patch.x`, so it counts as a transformation although it changes nothing. Left as is
    // on purpose: it fails toward the SAFE side at runtime, and widening this comparison is a change
    // to the parser, which is exactly where the first version of this extractor got it wrong (the
    // line-based capture above). The cost is paid in the failure message instead, which names the
    // cast so a reader is not left choosing blindly between "fix the code" and "delete the test".
    if (rhs.replace(/\s+/g, ' ').trim() === `patch.${key}`) continue;   // a plain copy cannot change the value
    out.add(key);
  }
  return out;
}

test('PREMISE: both sets are actually found — a vacuous pass is the failure mode of this whole card', () => {
  const mirrored = mirroredKeys();
  const transformed = transformedKeys();
  assert.ok(mirrored.size >= 2,
    `expected at least the two known mirrored keys, found ${[...mirrored].join(', ') || 'NONE'} — did \`configKey:\` get renamed?`);
  assert.ok(mirrored.has('providerBaseUrls') && mirrored.has('providerDefaultModels'),
    `the two measured mirror keys must still be there; found: ${[...mirrored].join(', ')}`);
  assert.ok(transformed.size >= 1,
    `writeConfig transforms nothing at all? found ${[...transformed].join(', ') || 'NONE'} — the \`next.x =\` shape probably changed`);
  assert.ok(transformed.has('providerPlans'),
    `providerPlans is sanitised by sanitizeProviderPlans and must be detected; found: ${[...transformed].join(', ')}`);
  // R1 (Angela): registeredRepos is the MULTI-LINE form — `= patch.registeredRepos` on the first line,
  // then `.map(expandTilde).filter(...)`. It is the only transform in the file whose first line looks
  // like a plain copy, so it is the one that proves the extractor spans statements rather than lines.
  // Without this the fix could regress to a line-based capture and nothing would notice.
  assert.ok(transformed.has('registeredRepos'),
    `the multi-line transform must be detected or this test is blind to the shape it exists for; found: ${[...transformed].join(', ')}`);
});

test('THE INVARIANT: no key that the mirror reports as saved is transformed on the way to disk', () => {
  const mirrored = mirroredKeys();
  const transformed = transformedKeys();
  const both = [...mirrored].filter((k) => transformed.has(k));
  assert.deepEqual(both, [],
    both.length === 0 ? '' : [
      `Keys that are BOTH mirrored and transformed on write: ${both.join(', ')}.`,
      '',
      'Why this matters: mirrorProviderSetting reports a successful save as',
      "  { state: 'mirrored', persisted: next[field] }   // the value we SENT, not read back",
      'so for these keys the screen would now show what it asked for while disk holds something',
      'else, and nothing would report the difference. The failure path already reads disk; the',
      'success path does not.',
      '',
      'FIRST, check whether the overlap is REAL. This set is extracted from source, and a CAST',
      'counts as a transformation: `next.x = patch.x as Foo` does not compare equal to `patch.x`,',
      'so it lands in the transformed set while changing no value (Kelly, t-773 N10). If the key',
      'named above is only cast, the invariant is firing on a benign line: narrow the plain-copy',
      'comparison below to ignore a trailing `as <Type>`, and update this message with it.',
      'Either way, do NOT delete the assertion. A false positive in a guard is safe at RUNTIME and',
      'dangerous at MAINTENANCE time: whoever relaxes it later cannot tell the benign cast from the',
      'real violation the guard exists to catch, which is how the guard goes away for a good reason',
      'and the defect it prevented comes back for none.',
      '',
      'Two ways out for a REAL overlap, and they are not equivalent:',
      '  1. Do not transform a mirrored key (keep the intersection empty) — free.',
      '  2. Make the success path MEASURE: read back after write, as the refused path does.',
      '     That closes the invariant properly and costs one extra IPC per field save.',
      'Do not simply update this test to accept the overlap: the test is the only owner of this',
      'invariant (t-773 phase 4, god decision A), so weakening it is how the screen starts lying.'
    ].join('\n'));
});

test('the mirror still reports the SENT value on success — the reason the invariant is needed', () => {
  // If this ever stops being true (i.e. the success path starts reading disk back), the invariant
  // above is no longer load-bearing and this card's phase 4 can be closed for real. Pinning it
  // keeps the two facts from drifting apart silently.
  const mirror = read('src/renderer/src/design/providerSettingMirror.ts');
  assert.match(mirror, /await deps\.write\(next\);\s*\n\s*return \{ state: 'mirrored', persisted: next\[deps\.field\] \};/,
    'success still returns the value we sent; if this changed, revisit t-773 phase 4');
  assert.match(mirror, /persistedIn\(await deps\.read\(\)/,
    'and the refused path still MEASURES disk — the asymmetry this test exists to bound');
});

test('t-864: the cast false positive is named where it will be read, and cannot drift from the code', () => {
  // Kelly measured this in the t-773 phase-4 gate (N10) and called it non-blocking, correctly: it
  // fails toward the safe side. god chose option (ii) — pay for it in the failure message rather
  // than widen the parser, because the parser is where the first version of the extractor got it
  // wrong. The danger option (ii) carries is that the message and the code drift apart, so this
  // test ties them: BOTH the comparison that causes the false positive AND the sentence explaining
  // it must be present, or this fails and says which half went missing.
  const self = read('test/t773p4-mirror-write-intersection.test.cjs');

  // Scope the search to the MESSAGE BLOCK, not the whole file. Reading the file this test lives in
  // means the test's own assertion regexes are part of what it reads: the first version of this test
  // asserted /counts as a transformation/ against `self`, and the phrase inside its own regex literal
  // satisfied it — so gutting the real message left it GREEN. Measured, not guessed: that mutant
  // survived. A test that reads its own file can be satisfied by itself, which is the same root as a
  // fixture that encodes the absence of the condition under test.
  const from = self.indexOf("both.length === 0 ? '' : [");
  assert.ok(from > 0, 'the invariant message block moved — this test can no longer find what it checks');
  const to = self.indexOf('].join(', from);
  assert.ok(to > from, 'could not find the end of the invariant message block');
  const message = self.slice(from, to);

  // The documentation, in the place a person actually reads: the assertion message they just hit.
  assert.match(message, /counts as a transformation/, 'the failure message no longer explains the cast case');
  assert.match(message, /patch\.x as Foo/, 'the failure message no longer shows the cast shape a reader would be looking at');
  assert.match(
    message,
    /safe at RUNTIME and/,
    'the failure message no longer says WHY a false positive must not be silenced — that is the half that keeps the guard alive'
  );

  // THE BEHAVIOUR, asserted through the REAL extractor (Kelly's gate on t-864). The previous version
  // did two things that could not fail: it matched the comparison's TEXT against the whole file —
  // where this test's own regex literal satisfied it — and then re-implemented the comparison as a
  // local `isPlainCopy` and asserted about THAT. Both stayed green when the real parser was narrowed
  // to tolerate `as T`, which is the one change this test exists to notice. Same root as the message
  // half, one assertion lower: an assertion about a copy of the code is not an assertion about the
  // code.
  const synthetic = [
    'export function writeConfig(patch: Partial<Config>): Config {',
    '  const next = { ...readConfig() };',
    '  next.plainCopy = patch.plainCopy;',
    '  next.castOnly = patch.castOnly as ProviderPlans;',
    '  next.realTransform = sanitizeProviderPlans(patch.realTransform);',
    '  return next;',
    '}'
  ].join('\n');
  const keys = transformedKeysIn(synthetic, '<synthetic writeConfig>');
  assert.equal(keys.has('plainCopy'), false, 'a bare copy must be excluded — it cannot change the value');
  assert.equal(keys.has('realTransform'), true, 'a real sanitiser must be detected, or the extractor sees nothing');
  assert.equal(
    keys.has('castOnly'),
    true,
    'THIS is the N10 false positive, measured through the real extractor: a cast counts as a transformation. ' +
      'If this is ever false, the parser was narrowed to tolerate `as T` — which is fine, but then the failure ' +
      'message above still promises the old behaviour and must be updated in the same commit.'
  );
});
