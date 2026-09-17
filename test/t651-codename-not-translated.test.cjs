// Addendum §6 (naming decision): "the codename string itself never passes through t() —
// asserted by a unit test that the component renders the stored/derived string verbatim."
// Structural proof, Kelly's t-629c R1-verification style (grep for the emitting text, not trust
// the description): every component that renders a codename must (a) actually render it via a
// plain JSX expression somewhere (positive control — this test isn't vacuous), and (b) never
// hand that same value to t(...) anywhere in the file (negative control).
//
// SCOPE — said out loud because this feature carries two rules that look contradictory, and until
// now the difference could only be INFERRED (t-677 R1; Kelly's own reading of this file, and she
// opened it rather than recalling it). This guard pins the CODENAME: the user-chosen value, e.g.
// "Determined Stapler". That never passes through t(). The feature's LABEL is a different thing
// and IS translated on purpose — teams.navTitle is 'Teams' in en, 'Equipos' in es-AR, 'الفرق' in
// ar and '团队' in zh-CN. Translating the label touches nothing here: this file mentions navTitle
// zero times. Do NOT unify the two rules. A name someone chose is data; a label the product chose
// is UI.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FILES = [
  'src/renderer/src/components/TeamsSidebarSection.tsx',
  'src/renderer/src/components/PairingConfirmDialog.tsx',
  'src/renderer/src/components/TeamsSettings.tsx'
];

function read(rel) {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

test('every teams UI file exists and is non-empty (sanity: the source being scanned is real)', () => {
  for (const f of FILES) {
    const src = read(f);
    assert.ok(src.length > 200, `${f} should be a real, non-trivial file`);
  }
});

test('positive control: at least one file actually renders a codename via a plain JSX expression', () => {
  const hasRawCodenameRender = FILES.some((f) => {
    const src = read(f);
    return /\{[^{}]*\bcodename\b[^{}]*\}/.test(src) || /\{[^{}]*\.display\b[^{}]*\}/.test(src);
  });
  assert.ok(hasRawCodenameRender, 'no file renders a codename at all — this test would be vacuous otherwise');
});

test('negative control: no file ever passes a codename-derived value into t(...)', () => {
  for (const f of FILES) {
    const src = read(f);
    // Matches t(<anything containing 'codename' or '.display'>) — covers t(codename),
    // t(`...${codename}...`), t(row.display), etc. `t(\`teams.toggle.${key}\`)` and similar
    // i18n-key template calls elsewhere in these files do NOT contain the word 'codename'.
    //
    // KNOWN BLIND SPOT (angela's t-651 nit 3, same class as the one she flagged in t-471): the
    // `[^)]*` character class stops at the FIRST `)`, so a call with its own nested parens —
    // e.g. `t(\`x ${fn(codename)}\`)` — closes the match early on `fn(codename)`'s own `)` and
    // the outer `t(...)` is never seen as containing 'codename' at all. This scan is a real,
    // mutation-tested proof against the SHAPE of violation actually written today (a bare
    // identifier or a template literal with no nested call), not a guarantee against every
    // syntactically possible way to smuggle the value through a nested expression.
    const violations = [...src.matchAll(/\bt\(\s*[^)]*\b(codename|\.display)\b[^)]*\)/g)];
    assert.deepEqual(violations.map((m) => m[0]), [], `${f}: a codename/display value must never be passed to t()`);
  }
});
