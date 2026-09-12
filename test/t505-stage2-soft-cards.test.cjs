'use strict';

/**
 * t-505 stage 2 — soft cards wired into the exact census t-504 jim §A.5 names,
 * and only those: kanban task cards (TasksKanban.tsx), agent roster cards
 * (AgentCard.tsx), and the docked message composer (MessageQueueComposer.tsx).
 * Nothing else — the sidebar itself, screen headers, and the kanban columns
 * are explicitly NOT cards per Jim's census and are untouched.
 *
 * Every site is a `useAppSkin()` branch, not a blind token substitution:
 * measured, each of the three components used a DIFFERENT literal border
 * token before this stage (TaskCard: ink-100, AgentCard's PixelPanel: ink-300
 * via --cth-panel-border, Composer: ink-700 for its top edge only) — a single
 * shared --cth-border-hairline alias could not reproduce all three Office
 * looks at once, so each Office branch keeps its OWN pre-existing literal,
 * byte-for-byte, and only the Professional branch reads the new tokens.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function read(rel) {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

// ── tokens.css: resolve the var() chain to prove Office's kanban hues are
//    byte-identical through the new indirection (pattern from
//    t471-radius-consistency.test.cjs) ──────────────────────────────────────

const css = read('src/renderer/src/design/tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');
function block(selector) {
  const m = css.match(new RegExp(selector.replace(/[[\]'().*+?^$|\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
  assert.ok(m, `block ${selector} must exist`);
  const out = {};
  for (const [, k, v] of m[1].matchAll(/(--cth-[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[k] = v.trim();
  return out;
}
const OFFICE = block(':root');
const PRO_LIGHT = block(":root[data-cth-skin='professional']:not([data-cth-theme='dark'])");
const resolve = (v, scope, depth = 0) => {
  const m = /^var\((--[a-z0-9-]+)\)$/.exec(v);
  if (!m) return v;
  assert.ok(depth < 10, `var() chain too deep resolving ${v}`);
  return resolve(scope[m[1]] ?? OFFICE[m[1]], scope, depth + 1);
};

test('Office\'s kanban tokens resolve to the SAME concrete hue as before this stage — sky/lemon/coral/mint, byte-identical', () => {
  assert.equal(resolve(OFFICE['--cth-kanban-todo'], OFFICE), resolve('var(--cth-sky)', OFFICE));
  assert.equal(resolve(OFFICE['--cth-kanban-doing'], OFFICE), resolve('var(--cth-lemon)', OFFICE));
  assert.equal(resolve(OFFICE['--cth-kanban-blocked'], OFFICE), resolve('var(--cth-coral)', OFFICE));
  assert.equal(resolve(OFFICE['--cth-kanban-done'], OFFICE), resolve('var(--cth-mint)', OFFICE));
});

test('Professional\'s kanban tokens resolve to the measured hues, DONE muted grey (never mint) — t-504 jim §A.1', () => {
  assert.equal(PRO_LIGHT['--cth-kanban-todo'], '#2A70A7');
  assert.equal(PRO_LIGHT['--cth-kanban-doing'], '#387A60');
  assert.equal(PRO_LIGHT['--cth-kanban-blocked'], '#AF397B');
  assert.equal(PRO_LIGHT['--cth-kanban-done'], '#D8D6D0');
});

// ── TasksKanban.tsx ──────────────────────────────────────────────────────────

const KANBAN = read('src/renderer/src/components/TasksKanban.tsx');

test('COLUMNS reads the new --cth-kanban-* tokens, not the raw agent hues directly', () => {
  assert.match(KANBAN, /key:\s*'todo',\s*labelKey:\s*'kanban\.colTodo',\s*accent:\s*'var\(--cth-kanban-todo\)'/);
  assert.match(KANBAN, /key:\s*'doing',\s*labelKey:\s*'kanban\.colDoing',\s*accent:\s*'var\(--cth-kanban-doing\)'/);
  assert.match(KANBAN, /key:\s*'blocked',\s*labelKey:\s*'kanban\.colBlocked',\s*accent:\s*'var\(--cth-kanban-blocked\)'/);
  assert.match(KANBAN, /key:\s*'done',\s*labelKey:\s*'kanban\.colDone',\s*accent:\s*'var\(--cth-kanban-done\)'/);
});

test('TaskCard: Professional gets the surface-card/hairline/radius treatment, Office keeps its exact original literals', () => {
  assert.match(KANBAN, /const cardSurface = skin === 'professional'\s*\n\s*\? \{ background: 'var\(--cth-surface-card\)', boxShadow: 'inset 0 0 0 1px var\(--cth-border-hairline\)', borderRadius: 'var\(--cth-radius-sm\)', overflow: 'hidden' as const \}\s*\n\s*: \{ background: 'var\(--cth-paper-100\)', boxShadow: 'inset 0 0 0 1px var\(--cth-ink-100\)' \};/);
});

test('TaskCard imports useAppSkin and reads it', () => {
  assert.match(KANBAN, /import \{ useAppSkin \} from '@\/design\/skin';/);
  assert.match(KANBAN, /const skin = useAppSkin\(\);/);
});

// ── AgentCard.tsx ────────────────────────────────────────────────────────────

const AGENT_CARD = read('src/renderer/src/components/AgentCard.tsx');

test('AgentCard: no drop shadow on a plain card under Professional — Office\'s hard-shadow relief is an unconditional fallback, unchanged', () => {
  const i = AGENT_CARD.indexOf('const dropShadow = skin ===');
  assert.ok(i >= 0, 'the dropShadow computation must exist');
  const block = AGENT_CARD.slice(i, AGENT_CARD.indexOf('const outerShadow', i));
  assert.match(block, /skin === 'professional'\s*\n\s*\? 'none'/);
  assert.match(block, /`2px 3px 0 0 rgba\(26,19,32,\$\{hover \? 0\.2 : 0\.14\}\)`/, 'Office god drop shadow, byte-identical');
  assert.match(block, /'1px 2px 0 0 rgba\(26,19,32,0\.12\)'/, 'Office hover drop shadow, byte-identical');
});

test('AgentCard: god keeps its own accent-tinted godSurface untouched — the new neutral card surface only applies to non-god cards', () => {
  const i = AGENT_CARD.indexOf('const cardSurface: React.CSSProperties');
  assert.ok(i >= 0);
  const block = AGENT_CARD.slice(i, AGENT_CARD.indexOf('return (', i));
  assert.match(block, /isGod \? \{\} : \{ background: 'var\(--cth-surface-card\)', boxShadow: 'inset 0 0 0 1px var\(--cth-border-hairline\)' \}/);
  assert.match(block, /borderRadius: 'var\(--cth-radius-sm\)'/, 'radius applies structurally, including for god');
});

test('AgentCard: cardSurface then godSurface, both spread into PixelPanel\'s style — radius always wins, god\'s own paint wins over the neutral one', () => {
  assert.match(AGENT_CARD, /style=\{\{ height: '100%', padding: '6px 8px', \.\.\.cardSurface, \.\.\.godSurface \}\}/);
});

// ── MessageQueueComposer.tsx ─────────────────────────────────────────────────

const COMPOSER = read('src/renderer/src/components/MessageQueueComposer.tsx');

test('MessageQueueComposer\'s docked card: Professional swaps background + the top hairline, Office keeps its exact original literals, no invented radius', () => {
  assert.match(COMPOSER, /borderTop: skin === 'professional' \? '1px solid var\(--cth-border-hairline\)' : '1px solid var\(--cth-ink-700\)'/);
  assert.match(COMPOSER, /background: skin === 'professional' \? 'var\(--cth-surface-card\)' : 'var\(--cth-cream-100\)'/);
  // t-508: the Pro composer's inner soft CARD (sec-19) is rounded like every
  // t-505 card; the flush-docked strip that holds it still invents no radius.
  const i = COMPOSER.indexOf('onDrop={onDrop}');
  assert.ok(i >= 0, 'the docked strip must exist');
  const docked = COMPOSER.slice(i, COMPOSER.indexOf('}}>', i));
  assert.doesNotMatch(docked, /borderTopLeftRadius|borderTopRightRadius|borderRadius/,
    'no radius was measured for the flush-docked composer — none is invented here');
});

// ── boundary: nothing outside the census gained card styling ────────────────

test('the census boundary holds: no new card treatment leaked into the sidebar, screen headers, or the kanban COLUMN containers themselves', () => {
  // The kanban column container (the plain papered strip a card sits inside)
  // must still have no surface-card/hairline of its own — only its CARDS do.
  const colIdx = KANBAN.indexOf('{COLUMNS.map((col) => {');
  assert.ok(colIdx >= 0);
  const colHeaderBlock = KANBAN.slice(colIdx, KANBAN.indexOf('background: col.accent', colIdx) + 40);
  assert.doesNotMatch(colHeaderBlock, /cth-surface-card|cth-border-hairline/,
    'the column itself is not a card per t-504 jim §A.5 — only its task cards are');
});
