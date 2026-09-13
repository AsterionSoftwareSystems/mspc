'use strict';

/**
 * t-566 S2 (Nicolás's markup, like 0.5.2 key-001): under Pro the Tasks board itself is 0.5.2's.
 *  - Light column headers: a status dot, the name, the count.
 *  - "Nothing here" in an empty column.
 *  - Compact cards: mono id, the title in up to 3 lines, the priority glyph, the assignee's
 *    portrait (live OR restorable roster), MSPC's "?".
 *  - A ✕ only on hover or keyboard focus (Q4).
 * Office keeps TasksKanban's own columns and TaskCard, unchanged (t517b's reconstruction pins that).
 *
 * NOT PROVEN here: the look in a real window (pixels); the markup and wiring are.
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
const BOARD = read('src/renderer/src/components/TasksBoardPro.tsx');

const STATE = {
  agents: [{ id: 'jim-1', name: 'Jim', character: 'jim' }],
  restorableAgents: [{ id: 'old-1', name: 'Dwight', character: 'dwight' }],
  officeTheme: 'office'
};
function loadBoard(source = BOARD) {
  const out = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const stubs = {
    'react-i18next': { useTranslation: () => ({ t: (k, o) => (o ? `${k}${JSON.stringify(o)}` : k) }) },
    '@/store/store': { useStore: (sel) => sel(STATE) },
    './SpritePortrait': { SpritePortrait: (p) => React.createElement('i', { 'data-portrait': p.character }) },
    '@/scene/office/pickableCast': { drawnCharacterFor: (_theme, a) => a.character }
  };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => stubs[r] ?? require(r));
  return mod.exports.TasksBoardPro;
}
const COLUMNS = [
  { key: 'todo', labelKey: 'kanban.colTodo', accent: 'blue' },
  { key: 'doing', labelKey: 'kanban.colDoing', accent: 'green' },
  { key: 'blocked', labelKey: 'kanban.colBlocked', accent: 'pink' },
  { key: 'done', labelKey: 'kanban.colDone', accent: 'grey' }
];
const TASKS = [
  { id: 't-1', title: 'ask', status: 'todo', assignee: 'jim-1', priority: 4, humanQA: [{ q: '?' }] },
  { id: 't-2', title: 'nobody', status: 'doing', priority: 2 },
  { id: 't-3', title: 'finished', status: 'done', assignee: 'old-1', priority: 9 }
];
function render(source) {
  const Board = loadBoard(source);
  return renderToStaticMarkup(React.createElement(Board, {
    tasks: TASKS, counts: { todo: 1, doing: 1, blocked: 0, done: 1 }, columns: COLUMNS,
    needsYou: (t) => t.id === 't-1', onOpen: () => {}, onDismiss: () => {}
  }));
}
const count = (s, needle) => s.split(needle).length - 1;

test('light column headers: a dot, the name and the count per column; no coloured bar', () => {
  const html = render();
  assert.equal(count(html, 'data-col-dot'), 4);
  for (const c of COLUMNS) assert.ok(html.includes(`>${c.labelKey}<`) || html.includes(c.labelKey), c.key);
  assert.ok(!html.includes('inset 0 -1px 0 var(--cth-ink-900)'), 'no old bar header');
});

test('"Nothing here" only in the empty column', () => {
  const html = render();
  assert.equal(count(html, 'data-nothing-here'), 1);
  assert.equal(count(html, '>kanban.nothingHere<'), 1);
});

test('compact card: mono id, title in up to 3 lines, the priority glyph clamped to 1-5, no status stripe', () => {
  const html = render();
  for (const id of ['t-1', 't-2', 't-3']) assert.ok(html.includes(`>${id}<`), id);
  assert.match(html, /-webkit-line-clamp:3/);
  assert.match(html, /data-priority="4"/);
  assert.match(html, /data-priority="5"/, 'priority 9 is clamped to 5');
  assert.ok(!html.includes('width:4px'), 'no 4px stripe');
});

test('the assignee portrait: live and restorable roster; none for an unassigned card', () => {
  const html = render();
  assert.match(html, /data-assignee="jim-1" title="Jim"[^>]*><i data-portrait="jim">/);
  assert.match(html, /data-assignee="old-1" title="Dwight"[^>]*><i data-portrait="dwight">/);
  assert.equal(count(html, 'data-assignee='), 2);
});

test('"?" only on the card waiting on you', () => {
  assert.equal(count(render(), 'data-needs-you'), 1);
});

test('the ✕ is hidden until hover or keyboard focus, and stays a real labelled button', () => {
  const html = render();
  assert.equal(count(html, 'aria-label="kanban.dismissAria"'), 3);
  assert.equal(count(html, 'opacity:0'), 3, 'hidden in a still render');
  assert.match(BOARD, /onFocus=\{\(\) => setFocus\(true\)\}/);
  assert.match(BOARD, /onMouseEnter=\{\(\) => setHover\(true\)\}/);
  assert.match(BOARD, /opacity: hover \|\| focus \? 1 : 0/);
});

test('TasksKanban: Pro renders TasksBoardPro with the filtered tasks; Office keeps its columns', () => {
  assert.match(KANBAN, /\{skin === 'professional' \? \(\n\s+view === 'list'/); // t-566 S4: Pro picks the view; Board is the fallback
  assert.match(KANBAN, /\) : \(\n\s+<TasksBoardPro\n\s+tasks=\{shownTasks\}\n\s+counts=\{taskCounts\(shownTasks\)\}\n\s+columns=\{COLUMNS\}\n\s+needsYou=\{waitsOnHuman\}/);
  assert.match(KANBAN, /\) : \(<>\n {6}\{\/\* Columns \*\/\}/);
  assert.match(KANBAN, / {8}\}\)\}\n {6}<\/div>\n {6}<\/>\)\}\n {4}<\/div>\n {2}\);\n\}\n/);
});

test('i18n: "Nothing here" in every locale', () => {
  for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) {
    assert.ok(JSON.parse(read(`src/renderer/src/i18n/locales/${l}.json`)).kanban.nothingHere, l);
  }
});
