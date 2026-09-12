'use strict';

/**
 * t-515 — Pro dark goes from neutral grey to the COLD ramp measured in 0.5.2's
 * key-004 (t-504 jim §A.6; spec = item 2 of t512-backlog-jim.md): app ground +
 * titlebar/header #131016, content #1A171D, composer #1B181E(→#221F25).
 * Tokens only, and only the three measured backgrounds of the professional-DARK
 * block. Borders and shadows were NOT visible in the one dark frame, so they stay
 * exactly as they are — above all --cth-shadow-overlay: 0 0 0 transparent (the
 * B1/B2 trap, pinned in t505-b1-prodark-overlay-fix.test.cjs; re-pinned here so
 * this change cannot drag it along). Office (base + dark) and Pro (shared +
 * light) must show ZERO diffs: pinned per block, t-505 stage 1 style.
 *
 * Block-extraction pattern reused verbatim from t505-stage1-soft-card-tokens.test.cjs.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function read(rel) {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

const css = read('src/renderer/src/design/tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');

function block(selector) {
  const m = css.match(new RegExp(selector.replace(/[[\]'().*+?^$|\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
  assert.ok(m, `block ${selector} must exist`);
  const out = {};
  for (const [, k, v] of m[1].matchAll(/(--cth-[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[k] = v.trim();
  return out;
}

const OFFICE = block(':root');
const OFFICE_DARK = block(":root[data-cth-theme='dark']");
const PRO = block(":root[data-cth-skin='professional']");
const PRO_LIGHT = block(":root[data-cth-skin='professional']:not([data-cth-theme='dark'])");
const PRO_DARK = block(":root[data-cth-skin='professional'][data-cth-theme='dark']");

const COLD = {
  '--cth-cream-50': '#131016',   // app ground + titlebar/header
  '--cth-cream-100': '#1A171D',  // content
  '--cth-paper-100': '#1B181E'   // cards/inputs/terminals; Pro's composer card (surface-card aliases it in dark)
};

test('Pro dark carries the three cold backgrounds measured in key-004 (t-504 §A.6)', () => {
  for (const [k, v] of Object.entries(COLD)) assert.equal(PRO_DARK[k], v, `${k} must be the key-004 value`);
});

test('the rest of Pro dark is untouched — unmeasured ramp steps, borders and the transparent overlay shadow (B1/B2)', () => {
  const KEPT = {
    '--cth-cream-200': '#232326',
    '--cth-cream-300': '#2A2A2E',
    '--cth-paper-200': '#202023',
    '--cth-ink-900': '#ECEAE3',
    '--cth-ink-700': '#C9C6BE',
    '--cth-ink-500': '#8E8B83',
    '--cth-ink-300': '#2E2E32',
    '--cth-ink-100': '#26262A',
    '--cth-shadow-overlay': '0 0 0 transparent'
  };
  for (const [k, v] of Object.entries(KEPT)) assert.equal(PRO_DARK[k], v, `${k} is not part of t-515 and must keep its value`);
});

test('ZERO diffs in Office (base + dark) and Pro (shared + light): every background keeps its own value, per block', () => {
  const PINS = [
    ['Office', OFFICE, { '--cth-cream-50': '#FFFDF5', '--cth-cream-100': '#FFF8E7', '--cth-cream-200': '#F4E9C7', '--cth-paper-100': '#FCFAF0', '--cth-paper-200': '#F0EAD2' }],
    ['Office dark', OFFICE_DARK, { '--cth-cream-50': '#17171B', '--cth-cream-100': '#1D1D22', '--cth-cream-200': '#26262C', '--cth-paper-100': '#1A1A1F', '--cth-paper-200': '#222229' }],
    ['Pro light', PRO_LIGHT, { '--cth-cream-50': '#F5F4EF', '--cth-cream-100': '#FFFFFF', '--cth-cream-200': '#ECEAE3', '--cth-paper-100': '#FFFFFF', '--cth-paper-200': '#F7F6F1', '--cth-paper': '#F3F1EB' }]
  ];
  for (const [name, blk, pins] of PINS) {
    for (const [k, v] of Object.entries(pins)) assert.equal(blk[k], v, `${name} ${k} must not move with t-515`);
  }
  for (const k of Object.keys(COLD)) assert.equal(PRO[k], undefined, `${k} must stay out of the mode-independent professional block`);
});

test('the cold values live ONLY in the Pro-dark block (no leak into Office or Pro light)', () => {
  for (const v of Object.values(COLD)) {
    const hits = css.match(new RegExp(v, 'gi')) || [];
    assert.equal(hits.length, 1, `${v} must appear exactly once in tokens.css`);
    for (const [name, blk] of [['Office', OFFICE], ['Office dark', OFFICE_DARK], ['Pro', PRO], ['Pro light', PRO_LIGHT]]) {
      assert.ok(!Object.values(blk).some(x => x.toUpperCase() === v), `${v} must not appear in ${name}`);
    }
  }
});
