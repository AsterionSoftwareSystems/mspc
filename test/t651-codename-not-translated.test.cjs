// Addendum §6 (naming decision): "the codename string itself never passes through t() —
// asserted by a unit test that the component renders the stored/derived string verbatim."
// Structural proof, Kelly's t-629c R1-verification style (grep for the emitting text, not trust
// the description): every component that renders a codename must (a) actually render it via a
// plain JSX expression somewhere (positive control — this test isn't vacuous), and (b) never
// hand that same value to t(...) anywhere in the file (negative control).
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
    const violations = [...src.matchAll(/\bt\(\s*[^)]*\b(codename|\.display)\b[^)]*\)/g)];
    assert.deepEqual(violations.map((m) => m[0]), [], `${f}: a codename/display value must never be passed to t()`);
  }
});
