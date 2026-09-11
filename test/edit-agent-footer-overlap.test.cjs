'use strict';

/**
 * t-479 — Nicolás's 0.4.6 screenshot: EDIT AGENT's "cancel" drawn over the engine
 * restart note. Measured on a replica of the dialog's box structure in headless
 * Chrome (hive agents/dwight-mthhirih/t479/overlap/RESULTS.md): the two-column grid
 * sits in a fixed-height flex column and carries an explicit `minHeight: 260`, which
 * replaces a flex item's automatic "no smaller than its content" minimum — so when
 * the fields outgrow the frame the grid shrinks, its content spills, and the footer
 * overlaps it (at window heights 1080 / 900 / 640). With `flexShrink: 0` the grid
 * keeps its height and the column scrolls instead — clear at all three.
 *
 * Source pin. WHAT THIS DOES NOT PROVE: the real dialog's pixels; the replica does.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/EditAgentModal.tsx'), 'utf8');

function gridStyle(src) {
  const at = src.indexOf("display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))'");
  assert.ok(at > 0, 'the two-column grid moved — this test\'s anchor is stale');
  return src.slice(src.lastIndexOf('<div style={{', at), src.indexOf('}}>', at));
}

test('the grid inside the fixed-height column cannot shrink below its content', () => {
  assert.match(gridStyle(SRC), /flexShrink:\s*0/);
});

test('the column still scrolls, and the footer still sits at the bottom', () => {
  assert.match(SRC, /height: 'min\(720px, 80vh\)', overflowY: 'auto'/);
  assert.match(SRC, /justifyContent: 'flex-end', marginTop: 'auto'/);
});

test('control: the pre-fix grid fails the pin', () => {
  const old = "<div style={{\n  display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',\n  gap: 16, alignItems: 'start', minHeight: 260\n}}>";
  assert.doesNotMatch(gridStyle(old), /flexShrink/);
});
