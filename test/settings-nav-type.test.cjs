'use strict';

/**
 * t-485 — Nicolás: the Settings left nav (General, Requisitos, Agentes y modelos,
 * Cuentas de Claude…) has very small text. The nav buttons and the section
 * headings hard-coded `fontSize: 8`: the pixel face's native size in Office, but
 * 8px Inter in the Professional skin — the smallest text in the dialog.
 *
 * Now both read a skin-aware token pair: `--cth-text-label` / `--cth-lh-label`
 * (Office 8px/12px, unchanged; Professional 13px/18px = body-sm).
 *
 * Measured with the real fonts in headless Chrome (hive agents/dwight-mthhirih/
 * t485): in a 160px nav no size above 10px keeps "Autonomía y presupuestos" on one
 * line, so at 13px the two longest es-AR labels wrap to a second line — fully
 * visible, never clipped; Office's pixel face already wrapped them at 8px. The
 * nav width (t-462's fixed dialog) is kept. Source pins, not a mount.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const MODAL = read('src/renderer/src/components/SettingsModal.tsx');
const TOKENS = read('src/renderer/src/design/tokens.css');

function navButtonStyle(src) {
  const at = src.indexOf('{/* Left nav */}');
  assert.ok(at >= 0, 'the Left nav comment moved — this test\'s anchor is stale');
  const btn = src.indexOf('<button', at);
  return src.slice(btn, src.indexOf('</button>', btn));
}
function navBox(src) {
  const at = src.indexOf('{/* Left nav */}');
  return src.slice(at, src.indexOf('NAV_SECTIONS.map', at));
}
function block(css, selector) {
  const at = css.indexOf(selector + ' {');
  assert.ok(at >= 0, `${selector} block not found in tokens.css`);
  return css.slice(at, css.indexOf('\n}', at));
}
const px = (b, name) => Number((b.match(new RegExp(`${name}:\\s*(\\d+)px`)) || [])[1]);

test('the nav buttons read the skin-aware label tokens, not a raw 8', () => {
  const s = navButtonStyle(MODAL);
  assert.match(s, /fontSize: 'var\(--cth-text-label\)'/);
  assert.match(s, /lineHeight: 'var\(--cth-lh-label\)'/);
  assert.doesNotMatch(s, /fontSize: 8\b/);
});

test('the section headings read the same tokens', () => {
  const at = MODAL.indexOf('const sectionHead = {');
  assert.ok(at > 0, 'sectionHead moved');
  const head = MODAL.slice(at, MODAL.indexOf('} as const;', at));
  assert.match(head, /fontSize: 'var\(--cth-text-label\)'/);
  assert.match(head, /lineHeight: 'var\(--cth-lh-label\)'/);
});

test('Office keeps the pixel face at its native 8px; Professional reads at body size (13–14px)', () => {
  assert.equal(px(block(TOKENS, ':root'), '--cth-text-label'), 8);
  const pro = px(block(TOKENS, ":root[data-cth-skin='professional']"), '--cth-text-label');
  assert.ok(pro >= 13 && pro <= 14, `Professional label size is ${pro}px`);
});

test('the nav keeps its width, and nothing in it can be clipped (a long label wraps instead)', () => {
  assert.match(navBox(MODAL), /width: 160, flexShrink: 0/);
  const s = navButtonStyle(MODAL);
  assert.doesNotMatch(s, /whiteSpace: 'nowrap'|textOverflow|overflow: 'hidden'/);
});

test('control: the pre-fix nav button fails the pins', () => {
  const old = "{/* Left nav */}\n<button\n  style={{\n    fontFamily: 'var(--cth-font-display)',\n    fontSize: 8,\n    lineHeight: '12px',\n  }}\n></button>";
  assert.doesNotMatch(navButtonStyle(old), /var\(--cth-text-label\)/);
  assert.match(navButtonStyle(old), /fontSize: 8\b/);
});
