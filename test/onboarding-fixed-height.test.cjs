'use strict';

/**
 * t-470 (Jim's t-468 audit, item #6) — the OnboardingWizard frame jumped in
 * size on every "next": its step column had only a `maxHeight: '86vh'` cap,
 * so each of its steps sized the panel to its own content. Same class as
 * t-462 (Settings) and AddAgentModal (add-agent-fixed-height.test.cjs).
 *
 * Source pin; the wizard is read, not mounted. WHAT THIS DOES NOT PROVE: the
 * on-screen result or that 680px is the right size — that needs eyes on the
 * app. What is pinned is that the frame no longer takes its height from the step.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const WIZ = fs.readFileSync(
  path.join(__dirname, '..', 'src/renderer/src/components/OnboardingWizard.tsx'), 'utf8');

function columnLine() {
  const i = WIZ.indexOf("{step === 'persona' && (");
  assert.ok(i > 0, 'the first step branch moved — this test\'s anchor is stale');
  const at = WIZ.lastIndexOf("<div style={{ padding: 20, display: 'flex', flexDirection: 'column'", i);
  assert.ok(at > 0, 'could not find the step column div above the first step branch');
  return WIZ.slice(at, WIZ.indexOf('\n', at));
}

test('the step column sets a fixed, viewport-capped height instead of a maxHeight cap', () => {
  const line = columnLine();
  const m = line.match(/height:\s*'min\(([^)]+)\)'/);
  assert.ok(m, 'the column must set an explicit min(...) height');
  assert.match(m[1], /\d+px,\s*\d+vh/, 'min(<px>, <vh>) — a vh term so a short window shrinks it instead of clipping');
  assert.doesNotMatch(line, /maxHeight/, 'a maxHeight cap with no height is exactly the shape that made the frame jump');
});

test('a step taller than the frame (the engine list) still scrolls inside it', () => {
  assert.match(columnLine(), /overflowY:\s*'auto'/);
});

test('the footer nav sits at the bottom of the fixed frame on a short step', () => {
  const at = WIZ.indexOf('Footer / nav');
  assert.ok(at > 0, 'the footer comment moved');
  const open = WIZ.indexOf('<div style={{', at);
  const footer = WIZ.slice(open, WIZ.indexOf('\n', open));
  assert.match(footer, /marginTop:\s*'auto'/);
});

test('the wizard width is unaffected — t-470 was scoped to height', () => {
  assert.match(WIZ, /width: 640, maxWidth: '94vw', margin: 'auto'/);
});

test('control: the pre-fix column shape fails the height assertion', () => {
  const old = "<div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16, maxHeight: '86vh', overflowY: 'auto' }}>";
  assert.doesNotMatch(old, /height:\s*'min\(/, 'sanity: the OLD line must not satisfy the pin, or the pin is vacuous');
});
