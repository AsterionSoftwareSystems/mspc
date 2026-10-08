'use strict';

/**
 * t-566 S3 (like 0.5.2 key-001, "Search tasks"): under Pro, a search box in the Tasks header row
 * narrows the board to the cards whose id, title or description contains the text
 * (case-insensitive), AFTER the chip filter. When a search finds nothing, the board says
 * "Nothing matches". Office has no search box, so its board is unchanged.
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
const { filterTasksBySearch } = load('src/renderer/src/components/TasksKanban.tsx', {
  'react-i18next': T, './PixelPanel': {}, './PixelButton': {}, './PixelBadge': {}, './Icon': {},
  '@/store/store': { useStore: () => [] }, '@/markdown/MarkdownPreview': {},
  '@/i18n/useDirection': { useRtl: () => false }, '@/design/skin': { useAppSkin: () => 'office' },
  '@/hooks/whenVisible': { whenVisible: (fn) => fn },
  './TasksHeaderRow': { TasksHeaderRow: () => null }, './TasksBoardPro': { TasksBoardPro: () => null },
  './tasksView': { readTasksView: () => 'board', writeTasksView: () => {}, browserStorage: () => null }
});
const { TasksHeaderRow } = load('src/renderer/src/components/TasksHeaderRow.tsx', {
  'react-i18next': T, './ProPageHeader': require('./proPageHeaderReal.cjs'), './newTask': { submitNewTask: async () => ({ ok: true, to: 'god' }), newTaskId: () => 't-x' } // t-566 S5, t-582b ProPageHeader
});
const { TasksBoardPro } = load('src/renderer/src/components/TasksBoardPro.tsx', {
  'react-i18next': T, '@/store/store': { useStore: (sel) => sel({ agents: [], restorableAgents: [], officeTheme: 'office' }) },
  './SpritePortrait': { SpritePortrait: () => null }, '@/scene/office/pickableCast': { drawnCharacterFor: (_t, a) => a.character }
});

const TASKS = [
  { id: 'v051-caveats', title: 'Ryan duration caveats', status: 'todo', description: 'reach the dashboard reader' },
  { id: 't-9', title: 'Release panels', status: 'done' },
  { id: 'no-agent-ended', title: 'We cannot say how long', status: 'done', description: 'an agent stopping is not recorded' }
];

test('search matches id, title or description, case-insensitive and trimmed', () => {
  assert.deepEqual(filterTasksBySearch(TASKS, 'V051').map((t) => t.id), ['v051-caveats']);
  assert.deepEqual(filterTasksBySearch(TASKS, '  release ').map((t) => t.id), ['t-9']);
  assert.deepEqual(filterTasksBySearch(TASKS, 'DASHBOARD').map((t) => t.id), ['v051-caveats']);
  assert.deepEqual(filterTasksBySearch(TASKS, 'recorded').map((t) => t.id), ['no-agent-ended']);
  assert.deepEqual(filterTasksBySearch(TASKS, 'nothing like this'), []);
});

test('an empty (or blank) query is the identity: the same array, nothing hidden', () => {
  assert.equal(filterTasksBySearch(TASKS, ''), TASKS);
  assert.equal(filterTasksBySearch(TASKS, '   '), TASKS);
});

test('the header row carries the search box, labelled, with the query as its value', () => {
  const html = renderToStaticMarkup(React.createElement(TasksHeaderRow, {
    doing: 0, blocked: 0, total: 3, hint: 'HINT', chips: null, query: 'cav', onQuery: () => {}
  }));
  assert.match(html, /<input[^>]*type="search"[^>]*>/);
  assert.match(html, /aria-label="kanban\.search"/);
  assert.match(html, /placeholder="kanban\.search"/);
  assert.match(html, /value="cav"/);
  assert.match(read('src/renderer/src/components/TasksHeaderRow.tsx'), /onChange=\{\(e\) => onQuery\(e\.target\.value\)\}/);
});

test('the Pro board says "Nothing matches" only when told to', () => {
  const props = { tasks: [], counts: { todo: 0, doing: 0, blocked: 0, done: 0 }, columns: [], needsYou: () => false, onOpen: () => {}, onDismiss: () => {} };
  assert.match(renderToStaticMarkup(React.createElement(TasksBoardPro, { ...props, nothingMatches: true })), /data-nothing-matches[^>]*>kanban\.nothingMatches</);
  assert.ok(!renderToStaticMarkup(React.createElement(TasksBoardPro, { ...props, nothingMatches: false })).includes('nothingMatches'));
});

test('TasksKanban: the search narrows the chip set, and only the Pro board and header use it', () => {
  assert.match(KANBAN, /const \[query, setQuery\] = useState\(''\);/);
  assert.match(KANBAN, /const shownTasks = filterTasksBySearch\(visibleTasks, query\);/);
  assert.match(KANBAN, /tasks=\{shownTasks\}\n\s+counts=\{taskCounts\(shownTasks\)\}/);
  assert.match(KANBAN, /nothingMatches=\{query\.trim\(\) !== '' && shownTasks\.length === 0\}/);
  assert.match(KANBAN, /query=\{query\}\n\s+onQuery=\{setQuery\}/);
  assert.match(KANBAN, /const counts = taskCounts\(visibleTasks\);/, 'Office columns still count the chip set');
});

test('i18n: the search placeholder and "Nothing matches" in every locale', () => {
  for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const k = JSON.parse(read(`src/renderer/src/i18n/locales/${l}.json`)).kanban;
    assert.ok(k.search && k.nothingMatches, l);
  }
});
