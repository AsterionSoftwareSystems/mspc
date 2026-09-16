'use strict';

/**
 * t-468 #11 — AgentStrip's restorable-agent chip cut the description with
 * `slice(0, 24)`: mid-word, no "…", and the rest was gone — while the name
 * beside it already used CSS ellipsis. Now CSS truncates and the full text is
 * in a title tooltip. Source pin (the strip is read, not mounted).
 * WHAT THIS DOES NOT PROVE: how many characters fit on screen.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/AgentStrip.tsx'), 'utf8');

/** The whole <span>…</span> that renders the description (its title attr comes first). */
function descriptionSpan(src) {
  // t-634: anchor on the render (`a.description ? …`), not the bare id — the
  // AgentCard prop pass `description={a.description}` now appears earlier in
  // the file and would hijack a plain `indexOf('a.description')`.
  const at = src.indexOf('a.description ?');
  assert.ok(at >= 0, 'the description render moved — this test\'s anchor is stale');
  const open = src.lastIndexOf('<span', at);
  return src.slice(open, src.indexOf('</span>', open));
}

test('the description is not hard-sliced', () => {
  assert.doesNotMatch(SRC, /description\.slice\(/);
});

test('CSS truncates it with an ellipsis, bounded by a maxWidth', () => {
  const span = descriptionSpan(SRC);
  assert.match(span, /textOverflow:\s*'ellipsis'/);
  assert.match(span, /overflow:\s*'hidden'/);
  assert.match(span, /maxWidth:/);
});

test('the full description is in the tooltip, so nothing is lost', () => {
  assert.match(descriptionSpan(SRC), /title=\{a\.description/);
});

test('control: the pre-fix span fails the pins', () => {
  const old = "<span style={{ fontSize: 11, color: 'var(--cth-ink-500)', whiteSpace: 'nowrap' }}>\n  {a.description ? a.description.slice(0, 24) : ''}\n</span>";
  assert.match(old, /description\.slice\(/);
  assert.doesNotMatch(descriptionSpan(old), /textOverflow/);
});
