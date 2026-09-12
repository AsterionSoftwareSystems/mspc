'use strict';

/**
 * t-505 stage 4 (LAST stage) — modal elevation (t-504 jim §A.3/§D row 4): the
 * wide shadow is an OVERLAY-only thing. One surgical change in the shared
 * PixelPanel.tsx: only `variant='dialog'` under Professional gets the new
 * --cth-shadow-overlay appended to its existing border boxShadow. Every other
 * variant (default/inset/active/terminal), and dialog under Office, stays
 * byte-identical. This automatically reaches every dialog-variant modal
 * (Settings/Add/Edit/Quit named in jim's doc, plus Delete/others) without
 * touching each modal file individually — the whole point of it being a
 * shared component.
 *
 * The radius needed NO change: --cth-radius-surface is already 10px in
 * Professional, inside the 10-12px jim measured for overlays (t-504 §A.2).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function read(rel) {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

const PP = read('src/renderer/src/components/PixelPanel.tsx');

test('PixelPanel reads useAppSkin', () => {
  assert.match(PP, /import \{ useAppSkin \} from '@\/design\/skin';/);
  assert.match(PP, /const skin = useAppSkin\(\);/);
});

test('only variant=\'dialog\' under Professional appends --cth-shadow-overlay — every other case keeps the plain border shadow', () => {
  assert.match(PP, /const boxShadow = \(skin === 'professional' && variant === 'dialog'\)\s*\n\s*\? `\$\{borderByVariant\[variant\]\}, var\(--cth-shadow-overlay\)`\s*\n\s*: borderByVariant\[variant\];/);
});

test('the radius token is untouched — still --cth-radius-surface, no new overlay-specific radius invented', () => {
  assert.match(PP, /borderRadius: 'var\(--cth-radius-surface\)'/);
  const overlayRadiusTokens = (PP.match(/--cth-radius-(?!surface)[a-z]+/g) ?? []);
  assert.deepEqual(overlayRadiusTokens, [], 'no second radius token was introduced for dialogs');
});

test('the active variant\'s unconditional accent-ring override is unaffected — it still overwrites boxShadow wholesale, no interaction with the new dialog branch', () => {
  const i = PP.indexOf("if (variant === 'active' && accent)");
  assert.ok(i >= 0);
  const block = PP.slice(i, PP.indexOf('}', PP.indexOf('inset 0 0 0 5px', i)) + 1);
  assert.match(block, /inset 0 0 0 1px var\(--cth-ink-100\),/);
  assert.match(block, /inset 0 0 0 3px var\(--cth-\$\{accent\}\),/);
  assert.match(block, /inset 0 0 0 5px var\(--cth-ink-900\)`;/);
});

test('the tokens.css shadow-overlay token itself resolves to something in Professional-light and to Office\'s own --cth-shadow-hard in Office (t-505 stage 1)', () => {
  const css = read('src/renderer/src/design/tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');
  function block(selector) {
    const m = css.match(new RegExp(selector.replace(/[[\]'().*+?^$|\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
    assert.ok(m, `block ${selector} must exist`);
    const out = {};
    for (const [, k, v] of m[1].matchAll(/(--cth-[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[k] = v.trim();
    return out;
  }
  const OFFICE = block(':root');
  const PRO_LIGHT = block(":root[data-cth-skin='professional']:not([data-cth-theme='dark'])");
  assert.equal(OFFICE['--cth-shadow-overlay'], 'var(--cth-shadow-hard)');
  assert.match(PRO_LIGHT['--cth-shadow-overlay'], /^0 \d+px \d+px rgba\(13,\s*11,\s*5,\s*0\.\d+\)$/);
});

// ── the named modals (t-504 jim §D row 4) actually route through the dialog
//    variant, so this one PixelPanel change genuinely reaches all of them ────

for (const [name, rel] of [
  ['SettingsModal', 'src/renderer/src/components/SettingsModal.tsx'],
  ['AddAgentModal', 'src/renderer/src/components/AddAgentModal.tsx'],
  ['EditAgentModal', 'src/renderer/src/components/EditAgentModal.tsx'],
  ['QuitWarningModal', 'src/renderer/src/components/QuitWarningModal.tsx']
]) {
  test(`${name} uses PixelPanel's dialog variant — reached by this stage's single shared-component change`, () => {
    assert.match(read(rel), /variant="dialog"/, `${name} must render its panel as variant="dialog"`);
  });
}
