'use strict';

/**
 * t-468 #9 — AddAgentModal and EditAgentModal are "the two halves of one job"
 * (EditAgentModal's own comment) and promise the same box, yet had drifted:
 * gap 14 vs 12, and after t-470 gave Add a fixed height, Edit still had the old
 * 86vh cap. This pins Edit's column to Add's by READING Add's values, so the
 * twins cannot drift again without this going red.
 *
 * NOT covered here: Edit's hard-coded "EDIT AGENT" title. Translating it needs a
 * new locale key in four languages — copy work routed back to god, not done.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'src/renderer/src/components');
const ADD = fs.readFileSync(path.join(dir, 'AddAgentModal.tsx'), 'utf8');
const EDIT = fs.readFileSync(path.join(dir, 'EditAgentModal.tsx'), 'utf8');

function addColumn() {
  const i = ADD.indexOf('Sectioned config with a left sidebar index');
  assert.ok(i > 0, 'AddAgentModal anchor moved');
  const at = ADD.indexOf("<div style={{ display: 'flex', flexDirection: 'column'", i);
  return ADD.slice(at, ADD.indexOf('\n', at));
}

function editColumn(src) {
  const i = src.indexOf('<PixelPanel variant="dialog"');
  assert.ok(i >= 0, 'EditAgentModal anchor moved');
  const at = src.indexOf('<div style={{', i);
  return src.slice(at, src.indexOf('}}>', at));
}

const prop = (s, re) => (s.match(re) || [])[1];
const GAP = /gap:\s*(\d+)/;
const HEIGHT = /[^x]height:\s*('min\([^)]+\)')/;

test('Edit\'s column gap matches Add\'s', () => {
  assert.ok(prop(addColumn(), GAP), 'no gap on Add\'s column');
  assert.equal(prop(editColumn(EDIT), GAP), prop(addColumn(), GAP));
});

test('Edit\'s column height is the same fixed, viewport-capped height as Add\'s', () => {
  assert.ok(prop(addColumn(), HEIGHT), 'no min(...) height on Add\'s column');
  assert.equal(prop(editColumn(EDIT), HEIGHT), prop(addColumn(), HEIGHT));
  assert.doesNotMatch(editColumn(EDIT), /maxHeight/);
});

test('both twins keep the same outer box width', () => {
  for (const s of [ADD, EDIT]) assert.match(s, /width: 940, maxWidth: '95vw'/);
});

test('control: the pre-fix Edit column fails the pins', () => {
  const old = '<PixelPanel variant="dialog" title="EDIT AGENT">\n<div style={{\n  display: \'flex\', flexDirection: \'column\', gap: 14,\n  padding: 16, maxHeight: \'86vh\', overflowY: \'auto\'\n}}>';
  assert.notEqual(prop(editColumn(old), GAP), prop(addColumn(), GAP));
  assert.equal(prop(editColumn(old), HEIGHT), undefined);
});
