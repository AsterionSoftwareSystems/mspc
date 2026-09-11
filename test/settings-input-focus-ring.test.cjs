'use strict';

/**
 * t-470 (Jim's t-468 audit, item #2) — Settings fields showed no focus when
 * tabbing. `slackInputStyle` set `outline: 'none'` (killing the global
 * :focus-visible ring) and an inline `boxShadow`, and `cth-input` — the class
 * whose :focus-visible draws the design system's replacement ring — appeared
 * 0 times in SettingsModal. Even adding the class would not have been enough:
 * an inline boxShadow outranks the stylesheet, so the focus rule never wins.
 *
 * Fix pinned here: the resting border moved out of the inline object into the
 * class (same value, so no change at rest) and every field that spreads
 * `slackInputStyle` carries `className="cth-input"`.
 *
 * WHAT THIS DOES NOT PROVE: the ring's pixels on screen. What is pinned is
 * the precondition the CSS cascade needs for it to draw at all.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const MODAL = fs.readFileSync(path.join(root, 'src/renderer/src/components/SettingsModal.tsx'), 'utf8');
const CSS = fs.readFileSync(path.join(root, 'src/renderer/src/design/global.css'), 'utf8');

function styleObject(src) {
  const at = src.indexOf('const slackInputStyle');
  assert.ok(at >= 0, 'slackInputStyle is gone — this test\'s anchor is stale');
  return src.slice(at, src.indexOf('};', at));
}

/** Every JSX element whose style uses slackInputStyle, from its tag opener to the style use. */
function callSites(src) {
  const def = src.indexOf('const slackInputStyle');
  const sites = [];
  // Start past the declaration's own name, or the census counts the definition as a call site.
  let at = src.indexOf('slackInputStyle', def + 'const slackInputStyle'.length);
  while (at >= 0) {
    const open = Math.max(src.lastIndexOf('<input', at), src.lastIndexOf('<select', at), src.lastIndexOf('<textarea', at));
    const close = src.indexOf('>', src.indexOf('}}', at) + 2);
    sites.push(src.slice(open, close));
    at = src.indexOf('slackInputStyle', at + 1);
  }
  return sites;
}

test('the inline style no longer sets boxShadow — it would outrank .cth-input:focus-visible', () => {
  assert.doesNotMatch(styleObject(MODAL), /boxShadow/);
});

test('every field that uses slackInputStyle carries className="cth-input"', () => {
  const sites = callSites(MODAL);
  assert.ok(sites.length >= 20, `expected the ~21 Settings fields, found ${sites.length} — the census is broken`);
  const missing = sites.filter((s) => !/className="cth-input"/.test(s));
  assert.deepEqual(missing, [], 'these fields would show no focus when tabbed to');
});

test('no change at rest: the class draws the exact border the inline style used to', () => {
  // Pins the rule's box-shadow, not the whole line: other properties may join the rule.
  assert.match(CSS, /\.cth-input \{[^}]*box-shadow: inset 0 0 0 1px var\(--cth-ink-100\);/);
});

test('the class really defines a focus-visible state', () => {
  assert.match(CSS, /\.cth-input:focus-visible \{ box-shadow: inset 0 0 0 2px var\(--cth-ink-700\); \}/);
});

test('control: the pre-fix object and a class-less field fail these pins', () => {
  const old = "const slackInputStyle: CSSProperties = {\n  border: 'none',\n  boxShadow: 'inset 0 0 0 1px var(--cth-ink-100)',\n  outline: 'none'\n};";
  assert.match(styleObject(old), /boxShadow/, 'sanity: the OLD object must fail the boxShadow pin');
  const bare = old + "\n<input\n  value={x}\n  style={{ ...slackInputStyle, width: 120 }}\n/>";
  assert.equal(callSites(bare).filter((s) => !/className="cth-input"/.test(s)).length, 1,
    'sanity: a field without the class must be caught by the census');
});
