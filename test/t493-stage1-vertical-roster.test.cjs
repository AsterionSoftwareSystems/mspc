'use strict';

/**
 * t-493 stage 1 (the Pro "cousin" layout, lowest-risk step first): the agent
 * roster moves from Office's bottom horizontal strip to a fixed-width LEFT
 * column, Professional skin only. Office is untouched — same <AgentStrip>,
 * same <AgentCard>, same handlers; only the container's flex axis and the
 * render SITE change, gated on `useAppSkin()`.
 *
 * Source-regex, not a mount: AgentStrip pulls in AgentCard → SpritePortrait →
 * the pixi/office sprite graph, which ERR_REQUIRE_ESMs under plain
 * `node --test` (established precedent, t481-claude-accounts-ui.test.cjs and
 * others). Reading the .tsx as text and asserting on it is the house pattern
 * for exactly this shape of file.
 *
 * WHAT THIS GUARANTEES: Office's rendered values (flexDirection, padding,
 * overflow, borders, height, width, alignItems) are the EXACT literals that
 * existed before this prop was added — pinned so a future edit to the
 * VERTICAL branch cannot silently drift Office's branch. WHAT IT DOES NOT
 * PROVE: that the vertical column actually looks right on screen — that is a
 * build-and-look claim, made separately in the stage report, not here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const STRIP = 'src/renderer/src/components/AgentStrip.tsx';
const APP = 'src/renderer/src/App.tsx';

test('AgentStrip: orientation defaults to horizontal — every existing call site (Office, any other) is unaffected', () => {
  const src = read(STRIP);
  assert.match(src, /orientation\?: 'horizontal' \| 'vertical';/);
  assert.match(src, /orientation = 'horizontal'/, 'the default must be horizontal, not vertical');
  assert.match(src, /const vertical = orientation === 'vertical';/);
});

test('AgentStrip: the HORIZONTAL branch of every ternary is the exact pre-t-493 literal', () => {
  const src = read(STRIP);
  // Each pair is [vertical-value, office-value] in that literal order in the source.
  const pins = [
    /flexDirection: vertical \? 'column' : 'row',/,
    /overflowX: vertical \? 'hidden' : 'auto',/,
    /overflowY: vertical \? 'auto' : 'hidden',/,
    /borderTop: vertical \? 'none' : '1px solid var\(--cth-ink-300\)',/,
    /height: vertical \? '100%' : 112,/,
    /minHeight: vertical \? 0 : 112,/,
    /alignItems: vertical \? 'stretch' : 'center'/
  ];
  for (const re of pins) {
    assert.match(src, re, `Office's own value drifted or the ternary shape changed: ${re}`);
  }
  // width and borderRight are NEW axes — Office must get undefined/none (no-op),
  // never a real value that would change its rendered box.
  assert.match(src, /width: vertical \? 244 : undefined,/, 'Office must get no width override at all');
  assert.match(src, /borderRight: vertical \? '1px solid var\(--cth-ink-300\)' : 'none',/);
});

test('AgentStrip: the restore button pin is horizontal-only in Office (marginLeft auto), never affecting the vertical branch\'s own axis', () => {
  const src = read(STRIP);
  assert.match(src, /marginLeft: vertical \? 0 : 'auto', marginTop: vertical \? 'auto' : 0/);
});

test('App.tsx: the vertical roster column is gated on the Professional skin, not shown in Office', () => {
  const src = read(APP);
  assert.match(src, /import \{ syncSkinWithConfig, useAppSkin \} from '@\/design\/skin';/);
  assert.match(src, /const skin = useAppSkin\(\);/);
  const i = src.indexOf("skin === 'professional' && (");
  assert.ok(i >= 0, 'the vertical-roster block must exist');
  const block = src.slice(i, src.indexOf('\n        )}', i));
  assert.match(block, /<AgentStrip config=\{config\} orientation="vertical" \/>/);
});

test('App.tsx: Office\'s bottom-strip render site is gated OFF for Professional and carries no orientation prop', () => {
  const src = read(APP);
  // t-498: the site is also on in Chill mode whatever the skin (the skin follows the view one frame late).
  assert.match(src, /\{\(skin !== 'professional' \|\| !prefersFocusMode\) && <AgentStrip config=\{config\} \/>\}/,
    'Office\'s call site must be the exact old <AgentStrip config={config} /> — no orientation override');
  // Exactly two <AgentStrip mounts total: the new vertical one and this one.
  const mounts = src.match(/<AgentStrip /g) ?? [];
  assert.equal(mounts.length, 2, 'a third mount site would mean an untested render path');
});

test('the vertical column sits BEFORE the office/detail row in source order, so it renders as the left-most flex child', () => {
  const src = read(APP);
  const verticalIdx = src.indexOf("orientation=\"vertical\"");
  const officeFloorIdx = src.indexOf('<OfficeFloor />');
  assert.ok(verticalIdx > 0 && officeFloorIdx > 0 && verticalIdx < officeFloorIdx,
    'the roster column must be the FIRST child of the flex row for zone A to read as a left sidebar');
});
