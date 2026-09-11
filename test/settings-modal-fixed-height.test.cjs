'use strict';

/**
 * t-462 — Nicolás, textual: "la pantalla de ajustes se achica de acuerdo al
 * contenido, deberia ser de un tamaño mas o menos fijo". Switching between
 * NAV_SECTIONS tabs resized the whole dialog: the two-pane row (left nav +
 * right content) had `flex: 1` but its parent (the dialog wrap, and
 * PixelPanel inside it) never had an explicit height — only a `maxHeight`
 * cap. A flex column with no height sizes to its children's natural height,
 * so a short section (e.g. About) shrank the row and a tall one (e.g.
 * Engine) grew it back on every click — the frame visibly jumped.
 *
 * SettingsModal is a 2000+ line TSX with a wide import graph. The house
 * pattern here (see settings-one-save.test.cjs) is to read the source and
 * assert on it rather than mount the component.
 *
 * WHAT THIS DOES NOT PROVE: that the dialog looks right on screen, or the
 * exact pixel value feels right — that needs the app and a pair of eyes
 * (Nicolás verifies on the next restart, per god's boundary on this card).
 * What is pinned is that the row's size no longer comes from its content.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const MODAL = read('src/renderer/src/components/SettingsModal.tsx');

function findRowLine() {
  const i = MODAL.indexOf('Main two-pane settings layout');
  assert.ok(i > 0, 'the main settings layout comment moved or is gone — this test\'s anchor is stale');
  const rowStart = MODAL.indexOf("<div style={{ display: 'flex'", i);
  assert.ok(rowStart > i, 'could not find the two-pane row div after the main-layout comment');
  return MODAL.slice(rowStart, MODAL.indexOf('\n', rowStart));
}

test('the two-pane row sets its own fixed height, not flex:1 inside an unsized parent', () => {
  const rowLine = findRowLine();
  assert.match(rowLine, /height:\s*'min\(/, 'the row must set an explicit, viewport-capped height');
  assert.doesNotMatch(rowLine, /flex:\s*1,/, 'flex: 1 with no height is exactly the shape that caused the resize bug');
});

test('the fixed height is viewport-relative, not a bare pixel value (a small window must still fit)', () => {
  const rowLine = findRowLine();
  const m = rowLine.match(/height:\s*'min\(([^)]+)\)'/);
  assert.ok(m, 'no min(...) height expression found on the row');
  assert.match(m[1], /vh/, 'the height must include a vh term so a short window shrinks it instead of overflowing offscreen');
});

test('both panes still scroll their own content instead of resizing the row', () => {
  const i = MODAL.indexOf('Main two-pane settings layout');
  const footerIdx = MODAL.indexOf('{/* Footer */}', i);
  const section = MODAL.slice(i, footerIdx);
  const scrollers = section.match(/overflowY:\s*'auto'/g) ?? [];
  assert.ok(scrollers.length >= 1,
    'the content pane lost its internal scroll — without it, a tall section would grow the row again');
});

test('the dialog width is unaffected — t-462 was scoped to height, width was already stable', () => {
  assert.match(MODAL, /width: 840, maxWidth: '92vw'/, 'the dialog wrap\'s width declaration changed unexpectedly');
});

test('control: the pre-fix row shape fails the exact assertion this file pins today', () => {
  // Byte-for-byte what the row's opening tag looked like before this fix —
  // not a hypothetical shape, the actual one this diff replaced.
  const oldRowLine = "<div style={{ display: 'flex', flex: 1, overflow: 'hidden', minHeight: 0 }}>";
  assert.throws(
    () => assert.match(oldRowLine, /height:\s*'min\(/),
    /AssertionError/,
    'sanity: the OLD row shape must fail the height assertion above, or this test is vacuous'
  );
});

test('t-462 boundary: the toggle and radio call sites this card was told not to touch are unchanged', () => {
  assert.match(MODAL, /stage\(\{ strongKeepalive:/, 'a toggle site moved or changed — t-462 was scoped to sizing only');
});
