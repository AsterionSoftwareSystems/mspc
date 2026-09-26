'use strict';

/**
 * t-566 S4c (god 050449, deciding Kelly's two notes on S4; 0.5.2 consistency, and no view loses an action):
 *  (a) List rows get the same dismiss ✕ as the Board's and Cards' cards: visible on hover or keyboard
 *      focus, its own button (it never opens the task), the same dismissTask.
 *  (b) Cards shows each card's status, the same dot + label List uses. The Board's cards do not:
 *      their column says it.
 * Controls (mut492): List without the ✕ → red; Cards without the dot → red.
 *
 * NOT PROVEN here: hover in a real window. The ✕ is pinned hidden by default and wired to focus/blur.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const KANBAN = read('src/renderer/src/components/TasksKanban.tsx');
const T = { useTranslation: () => ({ t: (k, o) => (o ? `${k}${JSON.stringify(o)}` : k) }) };
const STATE = { agents: [{ id: 'jim-1', name: 'Jim', character: 'jim' }], restorableAgents: [], officeTheme: 'office' };

// useState is stubbed so the components can also be CALLED outside a render (to reach the ✕'s onClick).
// t-782 added useMemo to TasksListPro, and a real hook thrown outside a renderer takes the direct
// call above down with it — so it is stubbed here for the same reason and in the same spirit as
// useState. Recomputing every time is the correct stub for these cases: they render once, and a
// stub that CACHED could hide a dependency bug rather than expose one. What the memo is for is
// pinned by behaviour in t782-list-hover-rescan, not here.
const B = (() => {
  const stubs = {
    react: { ...React, useState: (v) => [typeof v === 'function' ? v() : v, () => {}], useMemo: (fn) => fn() },
    'react-i18next': T, '@/store/store': { useStore: (sel) => sel(STATE) },
    './SpritePortrait': { SpritePortrait: (p) => React.createElement('i', { 'data-portrait': p.character }) },
    '@/scene/office/pickableCast': { drawnCharacterFor: (_t, a) => a.character }
  };
  const out = ts.transpileModule(read('src/renderer/src/components/TasksBoardPro.tsx'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => stubs[r] ?? require(r));
  return mod.exports;
})();

/** Expand function components into host elements, then collect the nodes matching `pred`. */
function expand(n) {
  if (Array.isArray(n)) return n.map(expand);
  if (!n || typeof n !== 'object') return n;
  if (typeof n.type === 'function') return expand(n.type(n.props));
  return n.props && 'children' in n.props ? { ...n, props: { ...n.props, children: expand(n.props.children) } } : n;
}
function find(n, pred, out = []) {
  if (Array.isArray(n)) { n.forEach((c) => find(c, pred, out)); return out; }
  if (!n || typeof n !== 'object') return out;
  if (pred(n)) out.push(n);
  if (n.props) find(n.props.children, pred, out);
  return out;
}

const COLUMNS = [
  { key: 'todo', labelKey: 'kanban.colTodo', accent: 'blue' }, { key: 'doing', labelKey: 'kanban.colDoing', accent: 'green' },
  { key: 'blocked', labelKey: 'kanban.colBlocked', accent: 'pink' }, { key: 'done', labelKey: 'kanban.colDone', accent: 'grey' }
];
const TASKS = [
  { id: 't-done', title: 'finished', status: 'done', priority: 2 },
  { id: 't-todo', title: 'first', status: 'todo', assignee: 'jim-1', priority: 4 },
  { id: 't-doing', title: 'middle', status: 'doing', priority: 3 }
];
const count = (s, needle) => s.split(needle).length - 1;
const X = 'aria-label="kanban.dismissAria"';

test('List: every row has the dismiss ✕, hidden until hover or keyboard focus (control: List without the ✕ → red)', () => {
  const html = renderToStaticMarkup(React.createElement(B.TasksListPro, {
    tasks: TASKS, columns: COLUMNS, needsYou: () => false, onOpen: () => {}, onDismiss: () => {}
  }));
  assert.equal(count(html, 'data-list-row='), 3);
  assert.equal(count(html, X), 3, 'one ✕ per row');
  for (const row of html.split('<tr data-list-row=').slice(1)) {
    const x = row.slice(0, row.indexOf('</tr>')).match(/<button[^>]*aria-label="kanban\.dismissAria"[^>]*>/);
    assert.ok(x, 'the ✕ is inside its row');
    assert.match(x[0], /title="kanban\.dismissTitle"/);
    assert.match(x[0], /opacity:0/, 'hidden until hover or focus');
  }
});

test('List ✕: it dismisses THAT task, never opens it, and is reachable by keyboard focus (control M2: always the first row → red)', () => {
  const opened = []; const dismissed = []; let stopped = 0;
  const tree = expand(B.TasksListPro({
    tasks: TASKS, columns: COLUMNS, needsYou: () => false, onOpen: (id) => opened.push(id), onDismiss: (id) => dismissed.push(id)
  }));
  const xs = find(tree, (n) => n.type === 'button' && n.props['aria-label'] === 'kanban.dismissAria');
  assert.equal(xs.length, 3);
  // Rows are in board order: t-todo, t-doing, t-done. Click the LAST row's ✕, then the middle one's: a first-row
  // click cannot tell "this row" from "always the first row" (Kelly's M2 on S4c).
  xs[2].props.onClick({ stopPropagation: () => { stopped += 1; } });
  assert.deepEqual(dismissed, ['t-done']);
  xs[1].props.onClick({ stopPropagation: () => { stopped += 1; } });
  assert.deepEqual(dismissed, ['t-done', 't-doing']);
  assert.deepEqual(opened, [], 'the ✕ never opens the task');
  assert.equal(stopped, 2, 'each click stops before the row');
  assert.equal(typeof xs[0].props.onFocus, 'function');
  assert.equal(typeof xs[0].props.onBlur, 'function');
});

test('TasksKanban: List gets the same dismiss as the Board and Cards (dismissTask, no other path)', () => {
  assert.equal(count(KANBAN, 'onDismiss={(id) => { void dismissTask(id); }}'), 3);
  assert.match(KANBAN, /<TasksListPro\n(?:\s+\w+=\{[^\n]*\}\n)*?\s+onDismiss=\{\(id\) => \{ void dismissTask\(id\); \}\}/);
});

test('Cards: each card shows its status, the column dot + label List uses (control: Cards without the dot → red)', () => {
  const html = renderToStaticMarkup(React.createElement(B.TasksCardsPro, {
    tasks: TASKS, columns: COLUMNS, needsYou: () => false, onOpen: () => {}, onDismiss: () => {}
  }));
  assert.equal(count(html, 'data-status-dot'), 3);
  for (const [label, accent] of [['kanban.colTodo', 'blue'], ['kanban.colDoing', 'green'], ['kanban.colDone', 'grey']]) {
    assert.match(html, new RegExp(`data-status-dot[^>]*>(?:<span[^>]*background:${accent}[^>]*></span>)${label}<`), label);
  }
  assert.equal(count(html, X), 3, 'the cards keep their ✕');
});

test('the same status mark in List; none on the Board, where the column says it', () => {
  const list = renderToStaticMarkup(React.createElement(B.TasksListPro, {
    tasks: TASKS, columns: COLUMNS, needsYou: () => false, onOpen: () => {}, onDismiss: () => {}
  }));
  assert.equal(count(list, 'data-status-dot'), 3);
  const board = renderToStaticMarkup(React.createElement(B.TasksBoardPro, {
    tasks: TASKS, counts: { todo: 1, doing: 1, blocked: 0, done: 1 }, columns: COLUMNS, needsYou: () => false, onOpen: () => {}, onDismiss: () => {}
  }));
  assert.equal(count(board, 'data-status-dot'), 0);
});

test('TasksKanban: Cards gets the columns', () => {
  assert.match(KANBAN, /<TasksCardsPro\n\s+tasks=\{shownTasks\}\n\s+columns=\{COLUMNS\}\n/);
});
