'use strict';

/**
 * Dispatches, board notes and Slack all refer to a task by its id. Until this
 * fork added it, the id was only visible after opening the detail view — on a
 * floor whose own cards are named t-361, t-364, t-367, that is the one field you
 * retype most and the one you could not see.
 *
 * TaskDetail is rendered for real (react-dom's server renderer) with the child
 * components stubbed to trivial passthroughs: the claim under test is that the id
 * reaches the markup, not how a PixelBadge looks.
 *
 * ⚠️ HALF OF THIS FEATURE IS NOT COVERED HERE, AND THE REASON IS MEASURED, NOT
 * ASSUMED. The id also went onto the kanban CARD. `TaskCard` is module-private,
 * so the only path to it is rendering `TasksKanban` — and that component starts
 * with `tasks = []` and fills it from `window.cth.hiveTasks()` inside a
 * useEffect. `renderToStaticMarkup` never runs effects, so a static render of the
 * board produces zero cards no matter what the store says. Covering the card half
 * needs a real DOM (jsdom is not a dependency here and adding one was out of
 * scope) or the running app. Named, not forced.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

/** A component that surfaces whatever text it is given and nothing of its own.
 *  `label` as well as `children`: PixelBadge takes its text as a prop, and a stub
 *  that only forwarded children would silently drop it — which it did, once. */
const passthrough = (tag) => (props) => React.createElement(tag, null, props.children ?? props.label ?? null);

const STUBS = {
  'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
  '@/i18n/useDirection': { useRtl: () => false },
  '@/store/store': { useStore: (selector) => selector({ agents: [], restorableAgents: [], openTaskDetail: () => {} }) },
  '@/markdown/MarkdownPreview': { MarkdownPreview: passthrough('div') },
  './PixelPanel': { PixelPanel: passthrough('div') },
  './PixelButton': { PixelButton: passthrough('button') },
  './PixelBadge': { PixelBadge: passthrough('span') },
  './Icon': { Icon: () => null },
  // t-505 stage 2: TaskCard (not TaskDetail, the only thing rendered here)
  // reads this hook, but the transpiled module still `require`s it eagerly
  // at load time — 'office' matches this whole file's Office-rendered premise.
  '@/design/skin': { useAppSkin: () => 'office' },
  './TasksHeaderRow': { TasksHeaderRow: () => null }, // t-566 S1: TasksKanban's new local import
  './TasksBoardPro': { TasksBoardPro: () => null }, // t-566 S2: TasksKanban's new local import
  './tasksView': { readTasksView: () => 'board', writeTasksView: () => {}, browserStorage: () => null }, // t-566 S4: TasksKanban's new local import
  '@/hooks/whenVisible': { whenVisible: (f) => f } // t-516 C2
};

function loadTsx(relativePath) {
  const file = path.resolve(__dirname, '..', relativePath);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true
    },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (request) => {
    if (STUBS[request]) return STUBS[request];
    if (request.startsWith('@shared/')) return loadTs(`src/shared/${request.slice('@shared/'.length)}.ts`);
    return require(request);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}

const { TaskDetail, parseTasks } = loadTsx('src/renderer/src/components/TasksKanban.tsx');

const TASK = {
  id: 't-408', title: 'Third batch of fork tests', status: 'doing',
  assignee: 'stanley-mthkru0l', createdAt: new Date('2026-09-11T00:00:00.000Z').toISOString(), priority: 2
};

/** parseTasks reads the on-disk ledger shape, `{ tasks: [...] }` — feeding it a
 *  bare array yields nothing, which is worth knowing before writing a test. */
const one = (row) => parseTasks({ tasks: [row] })[0];

const detail = (task, all = []) => renderToStaticMarkup(React.createElement(TaskDetail, {
  task, all, assigneeName: 'Stanley',
  onMove: () => {}, onAssign: () => {}, onClose: () => {}
}));

test('the detail header carries the task id', () => {
  const html = detail(one(TASK));
  assert.match(html, />t-408</, 'the id must reach the markup as its own text node');
});

test('the id is rendered as an identifier, in mono — it is a thing you retype', () => {
  const html = detail(one(TASK));
  const span = html.match(/<span style="[^"]*">t-408<\/span>/);
  assert.ok(span, `expected a styled span carrying the id, got: ${html.slice(0, 200)}`);
  assert.match(span[0], /font-family:var\(--cth-font-mono\)/, 'mono, because it is an identifier');
});

test('the id leads the FACT ROW, ahead of the status chip and the assignee', () => {
  // Not ahead of the title: the title is the heading above. Within the row of
  // facts, the id is first because it is the handle every dispatch uses.
  const html = detail(one(TASK));
  const idAt = html.indexOf('t-408');
  const statusAt = html.indexOf('kanban.');
  const assigneeAt = html.indexOf('Stanley');
  assert.ok(idAt > -1 && statusAt > -1 && assigneeAt > -1, 'all three must render');
  assert.ok(idAt < statusAt, 'the id precedes the status chip');
  assert.ok(idAt < assigneeAt, 'and the assignee');
});

test('an id is shown whatever it looks like — synthetic ids included', () => {
  // The god writes real ids (bmt-12); parseTasks mints a synthetic one when a
  // hand-written ledger row has none. Both are handles a person types back.
  for (const id of ['bmt-12', 't-1', 'a-very-long-task-identifier-0001']) {
    assert.match(detail(one({ ...TASK, id })), new RegExp(`>${id}<`), `${id} must render`);
  }
});

test('a task whose ledger row had no id still gets one on screen', () => {
  const [task] = parseTasks({ tasks: [{ title: 'no id in the file', status: 'todo' }] });
  assert.ok(task.id, 'parseTasks mints a stable id');
  assert.match(detail(task), new RegExp(`>${task.id}<`), 'and the detail row shows it');
});
