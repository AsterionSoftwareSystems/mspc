'use strict';

/**
 * t-493 stage A (focus-mode retarget): the roster gets zone A's own header —
 * originally a brand line with a collapse chevron beside it (0.5.2 key-003)
 * — instead of relying solely on the title bar's toggle. Professional skin
 * only, and ADDITIVE: nothing is removed. God was explicit after Nicolás's
 * correction ("no quitar nada", 0.5.2 itself keeps a collapse control) — do
 * NOT force rosterCollapsed=false or hide the existing toggle. This only
 * adds a SECOND, in-place way to collapse while the roster is expanded.
 *
 * t-528 (Nicolás's markup) dropped the brand TEXT specifically — it
 * duplicated the title strip's own name, which t-528 moved flush left — but
 * kept the chevron exactly as this stage built it (his own arrow pointed AT
 * it, not through it). The title bar's own toggle is untouched by THIS
 * change (a separate part of t-528 may still move it — tracked elsewhere,
 * not assumed done here); this file only re-verifies the CHEVRON.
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

test('the chevron header is Professional-only and sits INSIDE the expanded aside (t-528: no brand text anymore)', () => {
  const src = read(FS_TERM);
  const asideIdx = src.indexOf('{!rosterCollapsed && (\n        <aside');
  assert.ok(asideIdx >= 0, 'the aside must still be gated on !rosterCollapsed — unchanged collapse behavior');
  const brandIdx = src.indexOf("skin === 'professional' && (\n            <div style={{\n              display: 'flex', alignItems: 'center', justifyContent: 'flex-end',\n              padding: '8px 10px'", asideIdx);
  assert.ok(brandIdx > asideIdx, 'the chevron block must be gated on Pro AND live inside the aside');
  // t-528: the FORK_NAME brand span was dropped here on purpose — it
  // duplicated the title strip's own name. Assert it's REALLY gone, not
  // just moved past this test's old search window.
  const blockEnd = src.indexOf('\n          )}', brandIdx);
  assert.doesNotMatch(src.slice(brandIdx, blockEnd), /\{FORK_NAME\}/,
    't-528 dropped the roster header brand text — it must not reappear here');
});

test('the chevron calls the SAME toggleRoster — no parallel collapse mechanism invented', () => {
  const src = read(FS_TERM);
  const brandIdx = src.indexOf("Pro only (t-493 stage A, brand text dropped in t-528");
  assert.ok(brandIdx >= 0, 'the t-528 marker comment must be present');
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
