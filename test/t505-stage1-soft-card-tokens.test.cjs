'use strict';

/**
 * t-505 stage 1 — 0.5.2 "soft cards" surface tokens (t-504 jim §A/§B/§D row 1).
 * Pure token definition: nothing in the app reads these yet (stage 2 wires
 * cards/roster/panels, stage 4 wires overlay elevation). So this stage's own
 * test only pins that the tokens EXIST, with the exact measured values, and
 * ONLY in the professional-LIGHT block — Office (base :root and its dark
 * block) and Professional-dark must gain nothing, since none of this was
 * measured for dark mode (stage 5, not approved) and Office must be
 * byte-identical by construction.
 *
 * Block-extraction pattern reused verbatim from t471-radius-consistency.test.cjs
 * (strip comments, then match one `{...}` block by selector).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function read(rel) {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

const css = read('src/renderer/src/design/tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');

function block(selector) {
  const m = css.match(new RegExp(selector.replace(/[[\]'().*+?^$|\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
  assert.ok(m, `block ${selector} must exist`);
  const out = {};
  for (const [, k, v] of m[1].matchAll(/(--cth-[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[k] = v.trim();
  return out;
}

const OFFICE = block(':root');
const OFFICE_DARK = block(":root[data-cth-theme='dark']");
const PRO = block(":root[data-cth-skin='professional']");
const PRO_LIGHT = block(":root[data-cth-skin='professional']:not([data-cth-theme='dark'])");
const PRO_DARK = block(":root[data-cth-skin='professional'][data-cth-theme='dark']");

const NEW_TOKENS = {
  '--cth-paper': '#F3F1EB',
  '--cth-surface-card': '#FCFCFC',
  '--cth-border-hairline': '#DCDCD9',
  '--cth-sidebar-row-active': '#ECE5DE',
  '--cth-chip-active': '#F0DCAA',
  '--cth-chip-inactive': '#E2E0DA',
  '--cth-accent-primary': '#FFC249',
  '--cth-kanban-todo': '#2A70A7',
  '--cth-kanban-doing': '#387A60',
  '--cth-kanban-blocked': '#AF397B',
  '--cth-kanban-done': '#D8D6D0'
};

test('every new soft-card surface token exists in Professional-light with the exact measured value', () => {
  for (const [k, v] of Object.entries(NEW_TOKENS)) {
    assert.equal(PRO_LIGHT[k], v, `${k} must be the value measured in t-504 jim §A.1`);
  }
});

test('the veil and overlay shadow tokens exist in Professional-light (not simple color pins — box-shadow/rgba shapes)', () => {
  assert.match(PRO_LIGHT['--cth-veil'], /^rgba\(13,\s*11,\s*5,\s*0\.4[5-9]\)$/,
    'key-002: sidebar white -> #8B8987 measures ~45-50% black veil');
  assert.match(PRO_LIGHT['--cth-shadow-overlay'], /^0 \d+px \d+px rgba\(13,\s*11,\s*5,\s*0\.\d+\)$/,
    'a CSS box-shadow is a necessary approximation of the sampled falloff at key-002 col x=700');
});

test('Office defines the SAME token names with its OWN faithful values, never the Pro measurement (skin-office-default.test.cjs\'s OFFICE IS NOT DEGRADED guard)', () => {
  const OFFICE_ALIASES = {
    '--cth-paper': 'var(--cth-cream-50)',
    '--cth-surface-card': 'var(--cth-paper-100)',
    '--cth-border-hairline': 'var(--cth-ink-300)',
    '--cth-sidebar-row-active': 'var(--cth-cream-200)',
    '--cth-chip-active': 'var(--cth-lemon-light)',
    '--cth-chip-inactive': 'var(--cth-cream-200)',
    '--cth-accent-primary': 'var(--cth-lemon)',
    '--cth-veil': 'rgba(26, 19, 32, 0.7)',
    '--cth-shadow-overlay': 'var(--cth-shadow-hard)',
    '--cth-kanban-todo': 'var(--cth-sky)',
    '--cth-kanban-doing': 'var(--cth-lemon)',
    '--cth-kanban-blocked': 'var(--cth-coral)',
    '--cth-kanban-done': 'var(--cth-mint)'
  };
  for (const [k, v] of Object.entries(OFFICE_ALIASES)) {
    assert.equal(OFFICE[k], v, `${k} must alias Office's own existing token, not the Pro-measured value`);
    assert.notEqual(OFFICE[k], PRO_LIGHT[k], `${k} must not silently become the Pro value in Office`);
  }
  assert.equal(OFFICE_DARK['--cth-paper'], undefined, 'Office dark inherits the base :root value — no separate override needed here');
});

test('Office kanban aliases match TasksKanban.tsx\'s own hardcoded COLUMNS hues exactly, todo/doing/blocked/done', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/TasksKanban.tsx'), 'utf8');
  assert.match(src, /key:\s*'todo',\s*labelKey:\s*'kanban\.colTodo',\s*accent:\s*'var\(--cth-sky\)'/);
  assert.match(src, /key:\s*'doing',\s*labelKey:\s*'kanban\.colDoing',\s*accent:\s*'var\(--cth-lemon\)'/);
  assert.match(src, /key:\s*'blocked',\s*labelKey:\s*'kanban\.colBlocked',\s*accent:\s*'var\(--cth-coral\)'/);
  assert.match(src, /key:\s*'done',\s*labelKey:\s*'kanban\.colDone',\s*accent:\s*'var\(--cth-mint\)'/);
});

test('none of the new tokens leak into Professional-dark or the mode-independent Professional block — light-only, as measured (dark is stage 5, not approved)', () => {
  for (const k of Object.keys(NEW_TOKENS)) {
    assert.equal(PRO[k], undefined, `${k} must not sit in the mode-independent professional block`);
    assert.equal(PRO_DARK[k], undefined, `${k} must not exist in professional-dark yet`);
  }
  assert.equal(PRO['--cth-veil'], undefined);
  assert.equal(PRO_DARK['--cth-veil'], undefined);
});

test('the existing radius scale is untouched — stage 1 adds tokens, it does not redefine the ladder (jim: "ya existe")', () => {
  assert.equal(PRO['--cth-radius-sm'], '6px');
  assert.equal(PRO['--cth-radius-lg'], '10px');
  assert.equal(OFFICE['--cth-radius-sm'], '2px');
});
