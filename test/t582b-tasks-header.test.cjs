'use strict';

/**
 * t-582b (Nicolás "quiero que sean cohesivas entre todas"): under Pro the Tareas header is the shared
 * ProPageHeader — the same header the eight pages + Automatizaciones got in t-582 — instead of its own
 * t-566 row. Its bold title carries the "N tasks" count as a hover tooltip (it lived on the old title too);
 * the subtitle sits beside it; and every t-566 control (chips → search → view switcher → "+ New task") is a
 * child, in that order. The panel's frame line goes too (CommandCenterPanel's pageFlows gains `tasks`).
 * Office never renders TasksHeaderRow (Pro only), so Office byte-identity is the panel's job (t582 test).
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
const T = { useTranslation: () => ({ t: (k, o) => (o ? `${k}${JSON.stringify(o)}` : k) }) };

function loadModule(src, stubs) {
  const out = ts.transpileModule(src, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', 'setInterval', 'clearInterval', out.outputText)(
    mod, mod.exports, (r) => stubs[r] ?? require(r), () => 0, () => {});
  return mod.exports;
}
// The REAL ProPageHeader (its only import is a type, erased on transpile), so TasksHeaderRow renders through it.
const PPH = loadModule(read('src/renderer/src/components/ProPageHeader.tsx'), {});
const ROW_STUBS = { 'react-i18next': T, './ProPageHeader': PPH, './newTask': { submitNewTask: async () => ({ ok: true, to: 'god' }), newTaskId: () => 't-x' } };
const { TasksHeaderRow } = loadModule(read('src/renderer/src/components/TasksHeaderRow.tsx'), ROW_STUBS);

const CHIP = React.createElement('button', null, 'CHIP');
const AGENTS = [{ id: 'jim-1', name: 'Jim' }];
const renderRow = (extra = {}) => renderToStaticMarkup(React.createElement(TasksHeaderRow, {
  doing: 2, blocked: 1, total: 7, hint: 'HINT', chips: CHIP, ...extra
}));

test('t-582b: the Tareas header IS the shared ProPageHeader — one div carries both data-pro-page-header and data-tasks-header', () => {
  const h = renderRow();
  assert.match(h, /<div data-pro-page-header="true" data-tasks-header="true"/, 'the shared header, tagged as the tasks header');
});

// The header must carry the SAME page padding the eight pages get (`pad`), not fall back to the
// bare marginBottom — otherwise Tareas' header would sit flush to the panel edge, unlike the rest.
// (Kelly's t-582b review: without this a `pad`-dropped mutant survived; t-582c only pads the eight.)
const taskHeaderStyle = (h) => (h.match(/<div data-pro-page-header="true" data-tasks-header="true"[^>]*style="([^"]*)"/) || [])[1] || '';

test('t-582b: the Tareas header carries the page padding (pad), like the other pages', () => {
  assert.match(taskHeaderStyle(renderRow()), /padding:10px 10px 8px/, 'the padded shared header');
});

test('CONTROL: drop `pad` from the Tareas ProPageHeader → the header loses the page padding', () => {
  const mutated = read('src/renderer/src/components/TasksHeaderRow.tsx').replace('\n      pad\n', '\n');
  assert.ok(!mutated.includes('\n      pad\n'), 'the mutation actually removed the pad prop');
  const { TasksHeaderRow: Row } = loadModule(mutated, ROW_STUBS);
  const h = renderToStaticMarkup(React.createElement(Row, { doing: 2, blocked: 1, total: 7, hint: 'HINT', chips: CHIP }));
  assert.doesNotMatch(taskHeaderStyle(h), /padding:10px 10px 8px/, 'without pad the header would fall back to marginBottom — the assert above would fail');
});

test('t-582b: the bold shared title (15/600) shows commandCenter.tabs.tasks, with the "N tasks" count still on it as a tooltip', () => {
  const h = renderRow();
  // ProPageHeader's bold title (t-582): the UI font, 15px, weight 600 — no longer the old display 14px.
  assert.match(h, /<span data-pro-page-title="true" title="kanban\.count\{&quot;count&quot;:7\}" style="font-family:var\(--cth-font-ui\);font-size:15px;font-weight:600;line-height:20px/);
  assert.match(h, />commandCenter\.tabs\.tasks</);
  assert.doesNotMatch(h, /font-family:var\(--cth-font-display\);font-size:14px/, 'the old display-font title is gone');
});

test('t-582b: the subtitle sits beside the title', () => {
  assert.match(renderRow(), /data-pro-page-subtitle="true"[^>]*>commandCenter\.screenSubtitle\.tasks\{&quot;doing&quot;:2,&quot;blocked&quot;:1\}</);
});

test('t-582b: every t-566 control is a child, in order — chips → search → view switcher → "+ New task"', () => {
  const h = renderRow({ query: '', onQuery: () => {}, view: 'board', onView: () => {}, agents: AGENTS });
  const order = [
    'aria-label="kanban.filterGroupAria"',   // chips group
    'aria-label="kanban.search"',            // search input
    'aria-label="kanban.viewGroupAria"',     // Board/List/Cards
    'data-new-task'                          // + New task
  ].map((s) => h.indexOf(s));
  assert.ok(order.every((i) => i > 0), 'every control is present');
  assert.ok(order.every((i, k) => k === 0 || i > order[k - 1]), 'chips, search, view, new task — in that order');
});

test('t-582b: with no view/query handlers and no agents, the hint replaces the "+ New task" button (nothing lost)', () => {
  const h = renderRow();
  assert.match(h, />HINT</);
  assert.doesNotMatch(h, /data-new-task/);
});

// ── The pageFlows half of t-582b, checked at the source (its behaviour is in t582-pro-page-header.test.cjs) ──
const CC = read('src/renderer/src/components/CommandCenterPanel.tsx');

test('t-582b: CommandCenterPanel adds tasks to the flowing (frameless) pageFlows set', () => {
  assert.match(CC, /const pageFlows = skin === 'professional' && \(tab === 'triggers' \|\| tab === 'tasks' \|\| NON_AGENT_TABS\.includes\(tab\)\);/);
});

// ── NEGATIVE CONTROLS ──
test('CONTROL: TasksHeaderRow back on its own plain wrapper → the shared-header test goes red', () => {
  const mutated = read('src/renderer/src/components/TasksHeaderRow.tsx')
    .replace(/<ProPageHeader\b/, '<div').replace('</ProPageHeader>', '</div>');
  const { TasksHeaderRow: Row } = loadModule(mutated, ROW_STUBS);
  const h = renderToStaticMarkup(React.createElement(Row, { doing: 2, blocked: 1, total: 7, hint: 'HINT', chips: CHIP }));
  assert.doesNotMatch(h, /data-pro-page-header/, 'without ProPageHeader the shared header is gone — the header test would fail');
});

test('CONTROL: pageFlows without tasks → the source no longer lists tasks as frameless', () => {
  const mutated = CC.replace("(tab === 'triggers' || tab === 'tasks' || NON_AGENT_TABS.includes(tab))", "(tab === 'triggers' || NON_AGENT_TABS.includes(tab))");
  assert.doesNotMatch(mutated, /tab === 'tasks' \|\| NON_AGENT_TABS/, 'the mutant removes tasks — the pageFlows source test would fail');
});
