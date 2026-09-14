'use strict';

/**
 * t-471 #4 — Radios post-t-451: unify the last three holdouts in Professional
 * without moving a single pixel in Office. (jim's audit, t468-ui-audit-jim.md)
 *
 * Three groups of consumers never read --cth-radius-control (t-451's token):
 *   - the ~12 header/toolbar buttons, which read --cth-radius-sm instead
 *     (2px Office / 6px Pro — a THIRD radius alongside PixelButton's 8px Pro)
 *   - .cth-input / slackInputStyle, which declared no radius at all (0 in both)
 *   - the two circular "i" help-toggle buttons, hardcoded 'borderRadius: 50%'
 *
 * The header buttons are the tricky one: they can't just switch to reading
 * --cth-radius-control directly, because that token is 0 in Office while the
 * buttons currently render at 2px there (via --cth-radius-sm) — switching
 * would have shaved Office's corners, which the boundary on this card
 * forbids ("the pixel-art skin must look exactly as it does today"). So a new
 * indirection token, --cth-radius-header-btn, holds 2px in Office (unchanged)
 * and aliases --cth-radius-control in Professional only.
 *
 * The two "i" buttons are NOT the "colour dots" jim's audit assumed (no such
 * grid exists in this file, see the report) — they're small circular icon
 * buttons, so they route through --cth-radius-pill (999px in both skins,
 * indistinguishable from 50% on a 16x16 element) rather than
 * --cth-radius-control (which would square them off at 8px in Pro).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function read(rel) {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

// ── tokens.css: the new indirection token ──────────────────────────────────

const css = read('src/renderer/src/design/tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');
function block(selector) {
  const m = css.match(new RegExp(selector.replace(/[[\]'().*+?^$|\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
  assert.ok(m, `block ${selector} must exist`);
  const out = {};
  for (const [, k, v] of m[1].matchAll(/(--cth-[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[k] = v.trim();
  return out;
}
const OFFICE = block(':root');
const PRO = block(":root[data-cth-skin='professional']");
const resolve = (v, scope, depth = 0) => {
  const m = /^var\((--[a-z0-9-]+)\)$/.exec(v);
  if (!m) return v;
  assert.ok(depth < 10, `var() chain too deep resolving ${v} — likely a cycle`);
  return resolve(scope[m[1]] ?? OFFICE[m[1]], scope, depth + 1);
};

test('Office header-button radius is untouched: still 2px, byte-for-byte', () => {
  assert.equal(OFFICE['--cth-radius-header-btn'], '2px',
    'switching these buttons to --cth-radius-control directly would have made this 0 — the boundary forbids moving Office pixels');
});

test('Professional header-button radius now equals the control radius (8px), matching PixelButton', () => {
  assert.equal(resolve(PRO['--cth-radius-header-btn'], PRO), '8px');
});

// ── call sites: --cth-radius-sm replaced with --cth-radius-header-btn ──────

const SITES = [
  'src/renderer/src/App.tsx',
  'src/renderer/src/components/FullscreenTerminal.tsx',
  'src/renderer/src/ide/IdePanel.tsx'
];

test('the header-button call sites read the new token, not --cth-radius-sm', () => {
  for (const rel of SITES) {
    const src = read(rel);
    assert.doesNotMatch(src, /borderRadius: 'var\(--cth-radius-sm/,
      `${rel} must no longer reference --cth-radius-sm for its buttons`);
    assert.match(src, /borderRadius: 'var\(--cth-radius-header-btn, 2px\)'/,
      `${rel} must read --cth-radius-header-btn with the same 2px fallback as before`);
  }
});

test('control — App.tsx really did use --cth-radius-sm before this pass (site exists)', () => {
  // Proves the assertion above is non-vacuous: the OLD reference really
  // existed in this codebase, not just in the audit's memory of it.
  const before = read('src/renderer/src/App.tsx').replace(/--cth-radius-header-btn/g, '--cth-radius-sm');
  assert.match(before, /borderRadius: 'var\(--cth-radius-sm, 2px\)'/);
});

test('App.tsx has exactly 3 header buttons on the new token (the audit\'s count)', () => {
  const matches = read('src/renderer/src/App.tsx').match(/var\(--cth-radius-header-btn, 2px\)/g) ?? [];
  assert.equal(matches.length, 3);
});

test('FullscreenTerminal.tsx has exactly 7 header buttons on the new token', () => {
  // +1: t-493 stage A's Pro-only roster collapse chevron.
  // +1: t-528's roster-toggle copy in the non-god Header() (point D).
  // +1: t-596's nav-section fold toggle (the ▾/▸ chevron pinned to the right of the
  //     terminal rail item) — a small header-style icon button, so it reads the same token.
  const matches = read('src/renderer/src/components/FullscreenTerminal.tsx').match(/var\(--cth-radius-header-btn, 2px\)/g) ?? [];
  assert.equal(matches.length, 7);
});

// ── inputs: .cth-input and slackInputStyle now read --cth-radius-control ───

test('.cth-input carries the control radius (0 in Office, 8px in Pro)', () => {
  const gcss = read('src/renderer/src/design/global.css');
  assert.match(gcss, /\.cth-input\s*\{[^}]*border-radius:\s*var\(--cth-radius-control\)/,
    'the rule must exist and declare the radius inside the SAME .cth-input block');
});

test('slackInputStyle carries the control radius', () => {
  const src = read('src/renderer/src/components/SettingsModal.tsx');
  const i = src.indexOf('const slackInputStyle');
  assert.ok(i >= 0, 'slackInputStyle must still exist');
  const block2 = src.slice(i, src.indexOf('};', i));
  assert.match(block2, /borderRadius: 'var\(--cth-radius-control\)'/);
});

// ── the two "i" help-toggle buttons: pill, not control, not literal 50% ────

test('no hardcoded 50% border-radius remains in SettingsModal.tsx', () => {
  const src = read('src/renderer/src/components/SettingsModal.tsx');
  assert.doesNotMatch(src, /borderRadius: '50%'/);
});

test('both "i" help-toggle buttons now read the pill radius', () => {
  const src = read('src/renderer/src/components/SettingsModal.tsx');
  const matches = src.match(/border: 'none', borderRadius: 'var\(--cth-radius-pill\)',/g) ?? [];
  assert.equal(matches.length, 2, 'Slack section + Webhooks section, the two near-duplicate "i" buttons');
});

test('pill radius is 999px in BOTH skins — visually identical to 50% on a small square element', () => {
  assert.equal(OFFICE['--cth-radius-pill'], '999px');
  assert.equal(resolve(PRO['--cth-radius-pill'], PRO), '999px');
});
