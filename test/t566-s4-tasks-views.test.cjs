'use strict';

/**
 * t-566 S4 (0.5.2 key-001's Board / List / Cards): under Pro, the Tasks header row gets a
 * three-way view switcher. Board is 0.5.2's board (S2). List is one row per task: id · title ·
 * status · assignee · priority, sorted by status (Q2). Cards is a grid of the same compact cards
 * without columns (Q2). The choice is remembered per viewer (localStorage `cth.tasksView`), and
 * any storage failure falls back to Board. Office is unchanged.
 *
 * NOT PROVEN here: the look of List and Cards in a real window. No 0.5.2 frame shows them (Q2);
 * the markup and wiring are proven.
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
const loadTs = require('./load-ts.cjs');

function load(file, stubs) {
  const out = ts.transpileModule(read(file), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => stubs[r] ?? require(r));
  return mod.exports;
}
const V = loadTs('src/renderer/src/components/tasksView.ts');
const STATE = { agents: [{ id: 'jim-1', name: 'Jim', character: 'jim' }], restorableAgents: [], officeTheme: 'office' };
const B = load('src/renderer/src/components/TasksBoardPro.tsx', {
  'react-i18next': T, '@/store/store': { useStore: (sel) => sel(STATE) },
  './SpritePortrait': { SpritePortrait: (p) => React.createElement('i', { 'data-portrait': p.character }) },
  '@/scene/office/pickableCast': { drawnCharacterFor: (_t, a) => a.character }
});
const { TasksHeaderRow } = load('src/renderer/src/components/TasksHeaderRow.tsx', {
  'react-i18next': T, './ProPageHeader': require('./proPageHeaderReal.cjs'), './newTask': { submitNewTask: async () => ({ ok: true, to: 'god' }), newTaskId: () => 't-x' } // t-566 S5, t-582b ProPageHeader
});

const COLUMNS = [
  { key: 'todo', labelKey: 'kanban.colTodo', accent: 'b' }, { key: 'doing', labelKey: 'kanban.colDoing', accent: 'g' },
  { key: 'blocked', labelKey: 'kanban.colBlocked', accent: 'p' }, { key: 'done', labelKey: 'kanban.colDone', accent: 'x' }
];
const TASKS = [
  { id: 't-done', title: 'finished', status: 'done', priority: 2 },
  { id: 't-todo', title: 'first', status: 'todo', assignee: 'jim-1', priority: 4 },
  { id: 't-doing', title: 'middle', status: 'doing', priority: 3 }
];

test('the remembered view: Board by default, a stored valid view comes back, anything else is Board', () => {
  const mem = (v) => ({ getItem: () => v, setItem() {} });
  assert.equal(V.readTasksView(null), 'board');
  assert.equal(V.readTasksView(mem(null)), 'board');
  assert.equal(V.readTasksView(mem('list')), 'list');
  assert.equal(V.readTasksView(mem('cards')), 'cards');
  assert.equal(V.readTasksView(mem('grid')), 'board');
  assert.equal(V.TASKS_VIEW_KEY, 'cth.tasksView');
});

test('storage that throws never breaks the switch: read gives Board, write is swallowed', () => {
  const bad = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.equal(V.readTasksView(bad), 'board');
  assert.doesNotThrow(() => V.writeTasksView(bad, 'list'));
  const box = {}; V.writeTasksView({ getItem: () => null, setItem: (k, v) => { box[k] = v; } }, 'cards');
  assert.deepEqual(box, { 'cth.tasksView': 'cards' });
});

test('the header row: a labelled Board / List / Cards group, the active one pressed', () => {
  const html = renderToStaticMarkup(React.createElement(TasksHeaderRow, {
    doing: 0, blocked: 0, total: 0, hint: '', chips: null, view: 'list', onView: () => {}
  }));
  assert.match(html, /role="group" aria-label="kanban\.viewGroupAria"/);
  assert.match(html, /aria-pressed="false"[^>]*>kanban\.viewBoard</);
  assert.match(html, /aria-pressed="true"[^>]*>kanban\.viewList</);
  assert.match(html, /aria-pressed="false"[^>]*>kanban\.viewCards</);
});

test('List: one row per task, sorted by status (to do → doing → blocked → done), with every column', () => {
  const html = renderToStaticMarkup(React.createElement(B.TasksListPro, {
    tasks: TASKS, columns: COLUMNS, needsYou: () => false, onOpen: () => {}
  }));
  for (const k of ['listId', 'listTitle', 'listStatus', 'listAssignee', 'listPriority']) assert.ok(html.includes(`kanban.${k}`), k);
  const order = ['t-todo', 't-doing', 't-done'].map((id) => html.indexOf(`>${id}<`));
  assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], 'status order');
  assert.match(html, /kanban\.colTodo/);
  assert.match(html, />Jim</);
  assert.match(html, /data-priority="4"/);
});

test('List and Cards: "Nothing here" when empty, "Nothing matches" after a search that found nothing', () => {
  const list = (p) => renderToStaticMarkup(React.createElement(B.TasksListPro, { tasks: [], columns: COLUMNS, needsYou: () => false, onOpen: () => {}, ...p }));
  const cards = (p) => renderToStaticMarkup(React.createElement(B.TasksCardsPro, { tasks: [], needsYou: () => false, onOpen: () => {}, onDismiss: () => {}, ...p }));
  assert.match(list({}), /kanban\.nothingHere/);
  assert.match(cards({}), /kanban\.nothingHere/);
  assert.match(list({ nothingMatches: true }), /data-nothing-matches/);
  assert.match(cards({ nothingMatches: true }), /data-nothing-matches/);
});

test('Cards: a grid with one compact card per task (the same card as the board)', () => {
  const html = renderToStaticMarkup(React.createElement(B.TasksCardsPro, {
    tasks: TASKS, needsYou: () => false, onOpen: () => {}, onDismiss: () => {}
  }));
  assert.match(html, /data-tasks-cards-pro[^>]*grid-template-columns:repeat\(auto-fill, ?minmax\(220px, ?1fr\)\)/);
  assert.equal(html.split('data-pro-card').length - 1, 3);
});

test('TasksKanban: the view starts from the remembered one', () => {
  assert.match(KANBAN, /import \{ readTasksView, writeTasksView, browserStorage, type TasksView \} from '\.\/tasksView';/);
  assert.match(KANBAN, /useState<TasksView>\(\(\) => readTasksView\(browserStorage\(\)\)\)/);
});

test('TasksKanban: every switch is remembered (control t566s4NotRemembered → red)', () => {
  assert.match(KANBAN, /const setView = \(v: TasksView\) => \{ setViewState\(v\); writeTasksView\(browserStorage\(\), v\); \};/);
});

test('TasksKanban: Pro wires the switcher and picks the view (control t566s4ListIgnored → red)', () => {
  assert.match(KANBAN, /view=\{view\}\n\s+onView=\{setView\}/);
  assert.match(KANBAN, /view === 'list' \? \(\n\s+<TasksListPro/);
  assert.match(KANBAN, /\) : view === 'cards' \? \(\n\s+<TasksCardsPro/);
});

test('i18n: the three views, the group label and the five list headers in every locale', () => {
  for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const k = JSON.parse(read(`src/renderer/src/i18n/locales/${l}.json`)).kanban;
    for (const key of ['viewGroupAria', 'viewBoard', 'viewList', 'viewCards', 'listId', 'listTitle', 'listStatus', 'listAssignee', 'listPriority']) {
      assert.ok(k[key], `${l}: kanban.${key}`);
    }
  }
});
