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
  const src = read(CONFIG);
  const start = src.indexOf('export function writeConfig');
  assert.ok(start > 0, `PREMISE: writeConfig not found in ${CONFIG} — this test cannot measure anything`);
  // Balance braces from the function's opening brace: a body is COUNTED, not matched.
  const open = src.indexOf('{', start);
  let depth = 0, end = -1;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
  }
  assert.ok(end > open, 'PREMISE: writeConfig must be brace-balanced for this measurement to mean anything');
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
      'Two ways out, and they are not equivalent:',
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
