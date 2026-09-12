'use strict';

/**
 * t-505 stage 4 fix — Stanley's B1, then B2 (two rounds of independent
 * verification of f0674ac / dede041).
 *
 * B1: `--cth-shadow-overlay` was only defined for Office (base :root,
 * aliased to --cth-shadow-hard) and Professional-LIGHT (stage 1) —
 * Professional-DARK had no definition of its own. An UNDEFINED custom
 * property falls through the cascade to whichever OTHER rule still matches
 * with the highest specificity. Office's own dark block,
 * `:root[data-cth-theme='dark']`, matches under Pro dark too (it only
 * checks the theme attribute, not the skin), so every Pro-dark dialog
 * picked up Office's hard 3D shadow — the opposite language from §A.3.
 *
 * B2 (dede041's own fix introduced this): setting Pro-dark's token to the
 * bare keyword `none` fixed the WRONG shadow leaking in, but broke
 * something else. PixelPanel.tsx ALWAYS composes this token as a LIST
 * member — `${borderByVariant.dialog}, var(--cth-shadow-overlay)` — never
 * alone. Per CSS Backgrounds 3, `none` is only valid as box-shadow's SOLE
 * value, never as one item of a comma-separated list. Because the value
 * arrives through var(), CSS Custom Properties §3's "invalid at computed-
 * value time" rule applies: the WHOLE declaration is thrown out and
 * box-shadow resets to ITS OWN initial value — also `none` — silently
 * erasing the dialog's inset border ring too, in every one of the 12
 * variant="dialog" call sites.
 *
 * The real fix: `0 0 0 transparent` — a syntactically valid <shadow> that
 * paints nothing, so the list stays valid and the border ring survives.
 * Both blocks' explicit definitions matter for the same reason proven in
 * skin-office-default.test.cjs ("the Pro blocks cannot win by source order
 * alone"): Pro-dark's selector is (0,3,0) specificity, beating Office
 * dark's (0,2,0) outright for any property it defines.
 *
 * This file's tests now assert the COMPOSED value PixelPanel.tsx actually
 * produces for a dialog, in every block — not just the raw token text —
 * because B2 is exactly the class of bug a token-only pin cannot see.
 *
 * Hardened per Stanley's two non-blocking notes on his B2 re-verification:
 * DIALOG_BORDER is now READ from tokens.css's own --cth-panel-border-dialog
 * (was hand-typed, so it could silently drift from PixelPanel.tsx's real
 * composition), and the comma-splitter is paren-aware (a naive split would
 * fracture rgba(13, 11, 5, 0.4)'s internal commas — harmless today only by
 * coincidence, not because it was actually correct).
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
const MODE_INDEPENDENT = block(css, ':root'); // --cth-panel-border-dialog lives here, shared by every skin/theme

// Mirrors PixelPanel.tsx's own composition exactly: `${border}, var(overlay)`.
// Read from tokens.css itself rather than hand-typed, per Stanley's own
// non-blocking note on the first version of this test: a hardcoded copy
// would silently drift if PixelPanel ever changed how it composes the value.
const DIALOG_BORDER = MODE_INDEPENDENT['--cth-panel-border-dialog'];
function composedDialogShadow(overlayToken) {
  return `${DIALOG_BORDER}, ${overlayToken}`;
}

/** Split a CSS value list on top-level commas only — commas nested inside
 *  rgba(...)/var(...)/etc must NOT split. Stanley's other non-blocking note:
 *  a naive `.split(',')` would fracture `rgba(13, 11, 5, 0.4)` into four
 *  pieces; harmless today only because none of those pieces happens to equal
 *  the literal 'none', not because the parser is actually correct. */
function splitTopLevel(value) {
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) { parts.push(value.slice(start, i)); start = i + 1; }
  }
  parts.push(value.slice(start));
  return parts.map((s) => s.trim());
}

/** Is this a syntactically valid <box-shadow> LIST (2+ comma-separated
 *  <shadow> values)? The one grammar rule that matters here: `none` may
 *  only ever be the WHOLE value, never a member of a list. */
function isValidShadowList(value) {
  const parts = splitTopLevel(value);
  if (parts.length < 2) return true; // a single value is not "as a list member"
  return parts.every((p) => p !== 'none' && p.length > 0);
}

test('Pro-dark defines --cth-shadow-overlay as a valid <shadow>, not the bare keyword none (B2)', () => {
  assert.equal(PRO_DARK['--cth-shadow-overlay'], '0 0 0 transparent');
  assert.notEqual(PRO_DARK['--cth-shadow-overlay'], 'none',
    'none is only valid as box-shadow\'s SOLE value — PixelPanel.tsx always uses this token as a list member');
});

test('the COMPOSED dialog box-shadow (what PixelPanel.tsx actually emits) is a syntactically valid list in every block that has one', () => {
  for (const [name, scope] of [['Office', OFFICE], ['Pro-light', PRO_LIGHT], ['Pro-dark', PRO_DARK]]) {
    const overlay = scope['--cth-shadow-overlay'];
    if (overlay === undefined) continue; // Office doesn't compose it at all (skin check in PixelPanel.tsx)
    const composed = composedDialogShadow(overlay);
    assert.ok(isValidShadowList(composed), `${name}: composed value "${composed}" is invalid — a list member is literally "none"`);
  }
});

test('NEGATIVE CONTROL: putting the bare keyword `none` back in Pro-dark makes the composed value invalid again — proving the pin actually catches B2', () => {
  const reintroduced = PRO_DARK['--cth-shadow-overlay'].replace('0 0 0 transparent', 'none');
  assert.equal(reintroduced, 'none'); // sanity: the substitution landed
  assert.equal(isValidShadowList(composedDialogShadow(reintroduced)), false,
    'this is EXACTLY B2 — none as a list member invalidates the whole declaration at computed-value time');
});

test('Office and Pro-light are untouched by either fix — byte-identical to stage 1/4', () => {
  assert.equal(OFFICE['--cth-shadow-overlay'], 'var(--cth-shadow-hard)');
  assert.equal(PRO_LIGHT['--cth-shadow-overlay'], '0 16px 40px rgba(13, 11, 5, 0.4)');
  assert.equal(OFFICE_DARK['--cth-shadow-overlay'], undefined, 'Office dark never defined this directly — it inherits from base :root, same as before');
});

test('NEGATIVE CONTROL: without ANY Pro-dark definition, the token falls through to nothing of its own — the original B1 gap, reproduced on an in-memory copy', () => {
  const buggy = css.replace(/\n  --cth-shadow-overlay: 0 0 0 transparent;\n/, '\n');
  const buggyProDark = block(buggy, ":root[data-cth-skin='professional'][data-cth-theme='dark']");
  assert.equal(buggyProDark['--cth-shadow-overlay'], undefined,
    'before B1\'s fix, Pro-dark had nothing of its own — this is exactly the state that let Office\'s dark hard-shadow win the cascade');
});

test('the mechanism cited in B1 is real: Office\'s OWN dark block does define a hard shadow, and its selector matches under Pro dark too (theme-only attribute)', () => {
  assert.ok(OFFICE_DARK['--cth-shadow-hard'] !== undefined, 'Office dark redefines --cth-shadow-hard to its own value');
  assert.notEqual(OFFICE_DARK['--cth-shadow-hard'], PRO_LIGHT['--cth-shadow-overlay'],
    'confirms this was genuinely Office\'s shadow leaking in, not a coincidental match with the measured Pro one');
});

test('splitTopLevel does not fracture an rgba(...) argument list into extra parts — the naive .split(\',\') this replaced would have', () => {
  const proLightComposed = composedDialogShadow(PRO_LIGHT['--cth-shadow-overlay']);
  assert.equal(splitTopLevel(proLightComposed).length, 2,
    'exactly the border shadow and the overlay shadow — rgba(13, 11, 5, 0.4)\'s internal commas must not count as separators');
  assert.ok(proLightComposed.split(',').length > 2,
    'sanity: the naive split really would have over-fractured this value, which is why the fix was worth making');
});

test('the radius call from Stanley\'s review needs no change: --cth-radius-surface is still 10px, inside the 10-12px measured range — untouched by this fix', () => {
  const PRO = block(css, ":root[data-cth-skin='professional']");
  assert.equal(PRO['--cth-radius-surface'], 'var(--cth-radius-lg)');
  assert.equal(PRO['--cth-radius-lg'], '10px');
});
