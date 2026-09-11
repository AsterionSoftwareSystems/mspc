'use strict';

/**
 * t-493 stage A (focus-mode retarget): the roster gets zone A's own header —
 * a brand line with a collapse chevron beside it (0.5.2 key-003) — instead of
 * relying solely on the title bar's toggle. Professional skin only, and
 * ADDITIVE: nothing is removed. God was explicit after Nicolás's correction
 * ("no quitar nada", 0.5.2 itself keeps a collapse control) — do NOT force
 * rosterCollapsed=false or hide the existing toggle. This only adds a SECOND,
 * in-place way to collapse while the roster is expanded; the title bar's own
 * toggle stays exactly as it is, in both skins.
 *
 * Source-regex: FullscreenTerminal pulls in the pixi/office sprite graph and
 * ERR_REQUIRE_ESMs under plain `node --test` (t493-stage1/2 precedent).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const FS_TERM = 'src/renderer/src/components/FullscreenTerminal.tsx';

test('the title-bar collapse toggle is UNTOUCHED — same handler, same aria, no skin gate on IT', () => {
  const src = read(FS_TERM);
  const i = src.indexOf('onClick={toggleRoster}');
  assert.ok(i >= 0);
  const j = src.indexOf('onClick={toggleRoster}', i + 1);
  assert.ok(j > i, 'there must be a SECOND toggleRoster call site (the new chevron) alongside the original');
  // the ORIGINAL title-bar button's aria-pressed is still there, ungated by skin
  assert.match(src, /aria-pressed=\{rosterCollapsed\}/);
});

test('the new brand+chevron header is Professional-only and sits INSIDE the expanded aside', () => {
  const src = read(FS_TERM);
  const asideIdx = src.indexOf('{!rosterCollapsed && (\n        <aside');
  assert.ok(asideIdx >= 0, 'the aside must still be gated on !rosterCollapsed — unchanged collapse behavior');
  const brandIdx = src.indexOf("skin === 'professional' && (\n            <div style={{\n              display: 'flex', alignItems: 'center', gap: 6,\n              padding: '8px 10px'", asideIdx);
  assert.ok(brandIdx > asideIdx, 'the brand+chevron block must be gated on Pro AND live inside the aside');
  assert.match(src.slice(brandIdx, brandIdx + 1200), /\{FORK_NAME\}/, 'the brand must be OUR name, never the upstream literal');
  assert.doesNotMatch(src.slice(brandIdx, brandIdx + 1200), /Munder Difflin/, 'no literal upstream brand text');
});

test('the new chevron calls the SAME toggleRoster — no parallel collapse mechanism invented', () => {
  const src = read(FS_TERM);
  const brandIdx = src.indexOf("Pro only (t-493 stage A)");
  assert.ok(brandIdx >= 0);
  const endIdx = src.indexOf('\n          )}', brandIdx);
  assert.ok(endIdx > brandIdx, 'the Pro-only block must close');
  const block = src.slice(brandIdx, endIdx);
  assert.match(block, /onClick=\{toggleRoster\}/);
  assert.match(block, />‹<\/button>/, 'a collapse chevron, not an expand one — expanding is the title bar\'s job when collapsed');
});

test('rosterCollapsed is never forced false and the toggle is never disabled/hidden by skin', () => {
  const src = read(FS_TERM);
  assert.doesNotMatch(src, /setRosterCollapsed\(false\)/, 'must not force the roster open — that would remove the collapse function');
  assert.doesNotMatch(src, /disabled=\{skin/, 'the toggle must not be disabled based on skin');
});
