'use strict';

/**
 * t-479 — a regression of t-470's fixed-height wizard frame, found while checking
 * the Edit dialog's footer overlap (same root cause). In a fixed-height flex
 * column, a child that is a scroll container (automatic minimum height 0) or has
 * an explicit size can shrink below its natural size instead of the column
 * scrolling. Measured on a replica in headless Chrome (hive agents/dwight-mthhirih/
 * t479/overlap/RESULTS.md): the repos list was squashed to 134px of its 200 at a
 * 640px window, and the 1px divider thinned to 0.4–0.75px at every height. With
 * flexShrink 0 both keep their size and the column scrolls.
 *
 * Source pin for the two direct children of the step column that can shrink
 * (every other direct child is content-sized, which never shrinks below content).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/OnboardingWizard.tsx'), 'utf8');

function styleAround(src, marker) {
  const at = src.indexOf(marker);
  assert.ok(at > 0, `${marker} moved — this test's anchor is stale`);
  return src.slice(src.lastIndexOf('<div style={{', at), src.indexOf('}}', at) + 2);
}

test('the repos list (a scroll container) keeps its height in the fixed frame', () => {
  const s = styleAround(SRC, 'maxHeight: 200, overflowY: \'auto\'');
  assert.match(s, /flexShrink:\s*0/);
});

test('the permissions divider keeps its 1px in the fixed frame', () => {
  const s = styleAround(SRC, "height: 1, background: 'var(--cth-ink-300)'");
  assert.match(s, /flexShrink:\s*0/);
});

test('control: the pre-fix shapes fail the pins', () => {
  const old = "<div style={{\n  display: 'flex', flexDirection: 'column', gap: 6,\n  maxHeight: 200, overflowY: 'auto'\n}}>\n<div style={{ height: 1, background: 'var(--cth-ink-300)', margin: '2px 0' }} />";
  assert.doesNotMatch(styleAround(old, "maxHeight: 200, overflowY: 'auto'"), /flexShrink/);
  assert.doesNotMatch(styleAround(old, "height: 1, background: 'var(--cth-ink-300)'"), /flexShrink/);
});
