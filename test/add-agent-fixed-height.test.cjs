'use strict';

/**
 * t-470 (Jim's t-468 audit, item #1) — AddAgentModal resized as you moved
 * between its 4 sidebar sections (Identity / Workspace / Engine / Briefing).
 * Same class as t-462 in Settings: the section column had only a
 * `maxHeight: '86vh'` cap, and a flex column with no height sizes to its
 * content, so a short section shrank the dialog and a tall one grew it back.
 *
 * Source pin, same house pattern as settings-modal-fixed-height.test.cjs:
 * the modal has a wide import graph, so the file is read, not mounted.
 *
 * WHAT THIS DOES NOT PROVE: that the dialog looks right on screen, or that
 * 720px is the right size — that needs the app and a pair of eyes. What is
 * pinned is that the frame's height no longer comes from its content.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const MODAL = fs.readFileSync(
  path.join(__dirname, '..', 'src/renderer/src/components/AddAgentModal.tsx'), 'utf8');

function columnLine() {
  const i = MODAL.indexOf('Sectioned config with a left sidebar index');
  assert.ok(i > 0, 'the sectioned-config comment moved or is gone — this test\'s anchor is stale');
  const at = MODAL.indexOf("<div style={{ display: 'flex', flexDirection: 'column'", i);
  assert.ok(at > i, 'could not find the section column div after the sectioned-config comment');
  return MODAL.slice(at, MODAL.indexOf('\n', at));
}

test('the section column sets a fixed, viewport-capped height instead of a maxHeight cap', () => {
  const line = columnLine();
  const m = line.match(/height:\s*'min\(([^)]+)\)'/);
  assert.ok(m, 'the column must set an explicit min(...) height');
  assert.match(m[1], /\d+px,\s*\d+vh/, 'min(<px>, <vh>) — a vh term so a short window shrinks it instead of clipping');
  assert.doesNotMatch(line, /maxHeight/, 'a maxHeight cap with no height is exactly the shape that resized the dialog');
});

test('a section taller than the frame still scrolls inside it', () => {
  assert.match(columnLine(), /overflowY:\s*'auto'/);
});

test('the footer sits at the bottom of the fixed frame, not mid-panel on a short section', () => {
  const at = MODAL.indexOf('onClick={importHire}');
  assert.ok(at > 0, 'the footer anchor (Import hire button) moved');
  const footerOpen = MODAL.lastIndexOf('<div style={{', at);
  const footer = MODAL.slice(footerOpen, MODAL.indexOf('\n', footerOpen));
  assert.match(footer, /marginTop:\s*'auto'/);
});

test('the dialog width is unaffected — t-470 was scoped to height', () => {
  assert.match(MODAL, /width: 940, maxWidth: '95vw'/);
});

test('control: the pre-fix column shape fails the height assertion', () => {
  const old = "<div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 16, maxHeight: '86vh', overflowY: 'auto' }}>";
  assert.doesNotMatch(old, /height:\s*'min\(/, 'sanity: the OLD line must not satisfy the pin, or the pin is vacuous');
  assert.match(old, /maxHeight/);
});
