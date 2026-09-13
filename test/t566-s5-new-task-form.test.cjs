'use strict';

/**
 * t-566 S5: the "+ New task" button and its form in the Pro Tasks header (the submit paths are
 * proven in t566-s5-new-task.test.cjs).
 *  - Under Pro the button replaces the new-work hint.
 *  - The form's "For" field lists Michael first (the default), then the agents.
 *  - A line under the form says what will happen on the chosen path.
 *
 * NOT PROVEN here: a real submit in the running app (the IPC is mocked in the unit test).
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
const HR_SRC = read('src/renderer/src/components/TasksHeaderRow.tsx');
const KANBAN = read('src/renderer/src/components/TasksKanban.tsx');
const T = { useTranslation: () => ({ t: (k, o) => (o ? `${k}${JSON.stringify(o)}` : k) }) };

function load() {
  const out = ts.transpileModule(HR_SRC, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const stubs = { 'react-i18next': T, './ProPageHeader': require('./proPageHeaderReal.cjs'), './newTask': { submitNewTask: async () => ({ ok: true, to: 'god' }), newTaskId: () => 't-x' } };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => stubs[r] ?? require(r));
  return mod.exports;
}
const { TasksHeaderRow, NewTaskButton } = load();
const AGENTS = [{ id: 'jim-1', name: 'Jim' }, { id: 'kelly-1', name: 'Kelly' }];

test('under Pro (agents given) the header shows "+ New task" instead of the hint', () => {
  const html = renderToStaticMarkup(React.createElement(TasksHeaderRow, {
    doing: 0, blocked: 0, total: 0, hint: 'HINT', chips: null, agents: AGENTS
  }));
  assert.match(html, /data-new-task[^>]*aria-expanded="false"[^>]*>\+ kanban\.newTask</);
  assert.ok(!html.includes('>HINT<'), 'the hint is replaced');
});

test('without agents (the old call) the hint stays', () => {
  const html = renderToStaticMarkup(React.createElement(TasksHeaderRow, { doing: 0, blocked: 0, total: 0, hint: 'HINT', chips: null }));
  assert.match(html, />HINT</);
  assert.ok(!html.includes('data-new-task'));
});

test('the form: title, detail, "For" with Michael first then the agents, the god-path note by default, Send disabled until a title', () => {
  const html = renderToStaticMarkup(React.createElement(NewTaskButton, { agents: AGENTS, defaultOpen: true }));
  assert.match(html, /role="dialog" aria-label="kanban\.newTask"/);
  assert.match(html, /aria-label="kanban\.newTaskTitle"/);
  assert.match(html, /<textarea[^>]*aria-label="kanban\.newTaskDetail"/);
  const opts = [...html.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(opts, [['', 'kanban.newTaskForGod'], ['jim-1', 'Jim'], ['kelly-1', 'Kelly']]);
  assert.match(html, /data-new-task-effect[^>]*>kanban\.newTaskEffectGod</);
  assert.match(html, /data-new-task-send[^>]*disabled=""/);
});

test('the effect note follows the "For" choice, and the submit goes through newTask.ts with the real IPC', () => {
  assert.match(HR_SRC, /\{forAgent \? t\('kanban\.newTaskEffectAgent', \{ name: who\?\.name \?\? forAgent \}\) : t\('kanban\.newTaskEffectGod'\)\}/);
  assert.match(HR_SRC, /submitNewTask\(\{ title, detail, forAgent: forAgent \|\| null \}/);
  assert.match(HR_SRC, /send: \(m\) => window\.cth\.hiveSend\(m, 'human'\)/);
  assert.match(HR_SRC, /addTask: \(c\) => window\.cth\.hiveAddTask\(c\)/);
  assert.match(HR_SRC, /subject: t\('commandCenter\.taskFromHuman'\)/);
});

test('TasksKanban: the Pro header gets the agents (god excluded: he is the default)', () => {
  assert.match(KANBAN, /agents=\{agents\.filter\(\(a\) => !a\.isGod\)\.map\(\(a\) => \(\{ id: a\.id, name: a\.name \}\)\)\}/);
});

test('i18n: the form strings in every locale; the god strings name {{godName}}', () => {
  for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const k = JSON.parse(read(`src/renderer/src/i18n/locales/${l}.json`)).kanban;
    for (const key of ['newTask', 'newTaskFor', 'newTaskForGod', 'newTaskEffectGod', 'newTaskEffectAgent', 'newTaskAgentBody']) assert.ok(k[key], `${l}: ${key}`);
    assert.ok(k.newTaskForGod.includes('{{godName}}') && k.newTaskEffectGod.includes('{{godName}}'), l);
  }
});
