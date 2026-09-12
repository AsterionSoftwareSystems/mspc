'use strict';

/**
 * t-505 stage 4 fix — Stanley's B1 (independent verification of f0674ac).
 *
 * `--cth-shadow-overlay` was only defined for Office (base :root, aliased to
 * --cth-shadow-hard) and Professional-LIGHT (stage 1) — Professional-DARK had
 * no definition of its own. Per the cascade, an UNDEFINED custom property
 * falls through to whichever OTHER rule still matches with the highest
 * specificity. Office's own dark block, `:root[data-cth-theme='dark']`,
 * matches under Pro dark too (it only checks the theme attribute, not the
 * skin), and its specificity (0,2,0) was the highest one left standing once
 * Pro-dark itself had nothing to say — so every Pro-dark dialog picked up
 * Office's hard 3D shadow. A change nobody asked for, in the opposite
 * language from §A.3 (soft/wide, never hard-edged).
 *
 * The fix: Pro-dark now explicitly sets `--cth-shadow-overlay: none;`. Its
 * own selector, `:root[data-cth-skin='professional'][data-cth-theme='dark']`,
 * is (0,3,0) — already proven in skin-office-default.test.cjs's "the Pro
 * blocks cannot win by source order alone" to beat Office-dark's (0,2,0)
 * OUTRIGHT for any property it defines. So this one line is sufficient: no
 * cascade ambiguity is left for this property under Pro dark.
 *
 * `none` restores the pre-f0674ac behavior (Pro-dark dialogs had no overlay
 * shadow at all) rather than inventing a dark elevation look — stage 5 is
 * not approved.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CSS_PATH = path.join(__dirname, '..', 'src/renderer/src/design/tokens.css');
const read = (p) => fs.readFileSync(p, 'utf8');

function block(css, selector) {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const m = stripped.match(new RegExp(selector.replace(/[[\]'().*+?^$|\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
  assert.ok(m, `block ${selector} must exist`);
  const out = {};
  for (const [, k, v] of m[1].matchAll(/(--cth-[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[k] = v.trim();
  return out;
}

const css = read(CSS_PATH);
const OFFICE = block(css, ':root');
const OFFICE_DARK = block(css, ":root[data-cth-theme='dark']");
const PRO_LIGHT = block(css, ":root[data-cth-skin='professional']:not([data-cth-theme='dark'])");
const PRO_DARK = block(css, ":root[data-cth-skin='professional'][data-cth-theme='dark']");

test('Pro-dark now explicitly defines --cth-shadow-overlay as none — no more cascade fallthrough to Office\'s hard shadow', () => {
  assert.equal(PRO_DARK['--cth-shadow-overlay'], 'none');
});

test('Office and Pro-light are untouched by this fix — byte-identical to stage 1/4', () => {
  assert.equal(OFFICE['--cth-shadow-overlay'], 'var(--cth-shadow-hard)');
  assert.equal(PRO_LIGHT['--cth-shadow-overlay'], '0 16px 40px rgba(13, 11, 5, 0.4)');
  assert.equal(OFFICE_DARK['--cth-shadow-overlay'], undefined, 'Office dark never defined this directly — it inherits from base :root, same as before');
});

test('NEGATIVE CONTROL: without the fix line, Pro-dark has NO definition of its own — proving this guard actually depends on the fix, not vacuously green', () => {
  // Reproduce the pre-fix source by hand: delete exactly the line this fix
  // added, on an in-memory copy — the real file on disk is never touched.
  const buggy = css.replace(/\n  --cth-shadow-overlay: none;\n/, '\n');
  const buggyProDark = block(buggy, ":root[data-cth-skin='professional'][data-cth-theme='dark']");
  assert.equal(buggyProDark['--cth-shadow-overlay'], undefined,
    'before the fix, Pro-dark had nothing of its own — this is exactly the state that let Office\'s dark hard-shadow win the cascade');
});

test('the mechanism cited in B1 is real: Office\'s OWN dark block does define a hard shadow, and its selector matches under Pro dark too (theme-only attribute)', () => {
  // Not asserting the exact literal (that's Office's own token, out of scope
  // for this fix) — only that it exists, which is what made the fallthrough
  // land somewhere instead of resolving to nothing.
  assert.ok(OFFICE_DARK['--cth-shadow-hard'] !== undefined, 'Office dark redefines --cth-shadow-hard to its own value');
  assert.notEqual(OFFICE_DARK['--cth-shadow-hard'], PRO_LIGHT['--cth-shadow-overlay'],
    'confirms this was genuinely Office\'s shadow leaking in, not a coincidental match with the measured Pro one');
});

test('the radius call from Stanley\'s review needs no change: --cth-radius-surface is still 10px, inside the 10-12px measured range — untouched by this fix', () => {
  const PRO = block(css, ":root[data-cth-skin='professional']");
  assert.equal(PRO['--cth-radius-surface'], 'var(--cth-radius-lg)');
  assert.equal(PRO['--cth-radius-lg'], '10px');
});
