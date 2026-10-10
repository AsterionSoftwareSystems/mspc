'use strict';

/**
 * t-566 S1 (Nicolás's markup, like 0.5.2 key-001): under Pro the Tasks page drops the agent
 * strip and the panel title row (t-551's own-header set now covers tasks), and the board
 * draws ONE header row instead of its toolbar + chip row: "Tasks · N in progress · N blocked"
 * (counts for the WHOLE board, Q5), the chips (All · agents · Asks me · Unassigned · Archived,
 * Q1), and the new-work hint until S5's "+ New task". Office keeps everything as it was
 * (t517b's reconstruction pins that; t551 pins Office's panel renders).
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

function load(file, stubs) {
  const out = ts.transpileModule(read(file), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', 'setInterval', 'clearInterval', out.outputText)(
  // t-2006: resolve the '@shared/' alias to the REAL module, the way
  // art-credit-invariant.test.cjs and schedules-title-prop.test.cjs already do. The
  // fallback below is plain require(), which knows nothing about the app's path aliases,
  // so the first @shared import inside the component under test broke this whole file
  // at load. Generic on purpose: the next one costs nothing, and it loads the real
  // module rather than a stub, so the test keeps exercising real code.
    mod, mod.exports, (r) => (stubs[r] ?? (r.startsWith('@shared/')
      ? require('./load-ts.cjs')(`src/shared/${r.slice('@shared/'.length)}.ts`)
      : require(r))), () => 0, () => {});
  return mod.exports;
}
const T = { useTranslation: () => ({ t: (k, o) => (o ? `${k}${JSON.stringify(o)}` : k) }) };

const { filterTasksByAgent } = load('src/renderer/src/components/TasksKanban.tsx', {
  'react-i18next': T, './PixelPanel': {}, './PixelButton': {}, './PixelBadge': {}, './Icon': {},
  '@/store/store': { useStore: () => [] }, '@/markdown/MarkdownPreview': {},
  '@/i18n/useDirection': { useRtl: () => false }, '@/design/skin': { useAppSkin: () => 'office' },
  '@/hooks/whenVisible': { whenVisible: (fn) => fn }, './TasksHeaderRow': { TasksHeaderRow: () => null },
  './TasksBoardPro': { TasksBoardPro: () => null },
  './tasksView': { readTasksView: () => 'board', writeTasksView: () => {}, browserStorage: () => null }
});
const { TasksHeaderRow } = load('src/renderer/src/components/TasksHeaderRow.tsx', {
  'react-i18next': T, './ProPageHeader': require('./proPageHeaderReal.cjs'), './newTask': { submitNewTask: async () => ({ ok: true, to: 'god' }), newTaskId: () => 't-x' } // t-566 S5, t-582b ProPageHeader
});

const TASKS = [
  { id: 't-1', title: 'a', status: 'blocked', assignee: 'jim-1', humanQA: [{ q: 'which one?' }] },
  { id: 't-2', title: 'b', status: 'todo' },
  { id: 't-3', title: 'c', status: 'doing', assignee: 'jim-1', humanQA: [{ q: 'done?', a: 'yes' }] }
];

test('the two 0.5.2 filters: "Asks me" = an open question to the human; "Unassigned" = no assignee', () => {
  assert.deepEqual(filterTasksByAgent(TASKS, [{ id: 'jim-1' }], 'asks').map((t) => t.id), ['t-1']);
  assert.deepEqual(filterTasksByAgent(TASKS, [{ id: 'jim-1' }], 'unassigned').map((t) => t.id), ['t-2']);
  assert.equal(filterTasksByAgent(TASKS, [], 'all'), TASKS, "'all' stays the same array");
});

test('the header row: title (with the task count as its tooltip), the counts, the chips as a group, the hint', () => {
  const html = renderToStaticMarkup(React.createElement(TasksHeaderRow, {
    doing: 2, blocked: 1, total: 7, hint: 'HINT', chips: React.createElement('button', null, 'CHIP')
  }));
  assert.match(html, /data-tasks-header/);
  assert.match(html, /title="kanban\.count\{&quot;count&quot;:7\}"/);
  assert.match(html, />commandCenter\.tabs\.tasks</);
  assert.match(html, /commandCenter\.screenSubtitle\.tasks\{&quot;doing&quot;:2,&quot;blocked&quot;:1\}/);
  assert.match(html, /role="group" aria-label="kanban\.filterGroupAria"[^>]*><button>CHIP<\/button><\/div>/);
  assert.match(html, />HINT</);
});

const proRow = KANBAN.slice(KANBAN.indexOf("      {skin === 'professional' && (\n        <TasksHeaderRow"), KANBAN.indexOf('      {/* Columns */}'));

test('Pro: the board draws the header row, with WHOLE-board counts and every chip (Asks me and Unassigned included)', () => {
  assert.ok(proRow.length > 0, 'the Pro header row is drawn');
  assert.match(proRow, /doing=\{taskCounts\(tasks\)\.doing\}/);
  assert.match(proRow, /blocked=\{taskCounts\(tasks\)\.blocked\}/);
  assert.match(proRow, /total=\{tasks\.length\}/);
  for (const chip of ["'all'", "'asks'", "'unassigned'", "'archived'"]) {
    assert.match(proRow, new RegExp(`<FilterChip active=\\{filterAgent === ${chip}\\} onClick=\\{\\(\\) => setFilterAgent\\(${chip}\\)\\}>`), chip);
  }
  assert.match(proRow, /\{agents\.map\(\(a\) => \(/);
  assert.match(proRow, /hint=\{t\('kanban\.newWorkHint'\)\}/);
});

test('Office: the old toolbar + chip row are drawn only outside Pro', () => {
  const open = KANBAN.indexOf("      {skin !== 'professional' && (<>\n      {/* Toolbar");
  const close = KANBAN.indexOf("      </>)}\n", open);
  assert.ok(open !== -1 && close !== -1 && close < KANBAN.indexOf('      {/* Columns */}'), 'toolbar + chip row wrapped for Office');
  assert.ok(KANBAN.slice(open, close).includes("{/* t-517b: agent-filter chips"), 'the chip row is inside the Office wrapper');
});

test("the panel's own-header set (t-551) now covers tasks", () => {
  assert.match(read('src/renderer/src/components/CommandCenterPanel.tsx'),
    /const automationsView = skin === 'professional' && \(tab === 'triggers' \|\| tab === 'tasks' \|\| tab === 'human'\);/);
});

test('i18n: the two new chips in every locale', () => {
  for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const k = JSON.parse(read(`src/renderer/src/i18n/locales/${l}.json`)).kanban;
    assert.ok(k.filterAsks && k.filterUnassigned, l);
  }
});
