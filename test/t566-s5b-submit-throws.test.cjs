'use strict';

/**
 * t-566 S5b (Kelly's S5 review, non-blocking): main's hive.send and hive.addTask write to disk and can
 * THROW, and a throw rejects the IPC instead of returning {ok:false}.
 *  - submitNewTask treats a throw like a failure: a card write that throws sends nothing.
 *  - The form's Send comes back (busy is reset in a finally), and the failure note shows.
 * Controls (mut492): no finally → red; a card write that throws treated as success → red.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const N = loadTs('src/renderer/src/components/newTask.ts');
const flush = () => new Promise((r) => setImmediate(r));

function deps({ addThrows = false, sendThrows = false } = {}) {
  const calls = { send: [], add: [] };
  return {
    calls,
    d: {
      send: async (m) => { calls.send.push(m); if (sendThrows) throw new Error('disk full'); return { ok: true }; },
      addTask: async (c) => { calls.add.push(c); if (addThrows) throw new Error('disk full'); return { ok: true }; },
      now: () => new Date('2026-09-13T08:00:00.000Z'),
      newId: () => 't-new1',
      subject: 'Task from the human',
      agentBody: (id, title) => `New card ${id} is assigned to you: ${title}`
    }
  };
}

test('newTask: a card write that THROWS is a failure, and nothing is sent (control: throw treated as success → red)', async () => {
  const x = deps({ addThrows: true });
  const r = await N.submitNewTask({ title: 'Ship it', detail: '', forAgent: 'jim-1' }, x.d);
  assert.equal(r.ok, false);
  assert.match(r.error, /disk full/);
  assert.deepEqual(x.calls.send, [], 'no message without a card');
});

test('newTask: a send that THROWS is reported on both paths, never a rejection', async () => {
  const god = deps({ sendThrows: true });
  const g = await N.submitNewTask({ title: 'a', detail: '', forAgent: null }, god.d);
  assert.equal(g.ok, false); assert.equal(g.to, 'god'); assert.match(g.error, /disk full/);
  const agent = deps({ sendThrows: true });
  const a = await N.submitNewTask({ title: 'a', detail: '', forAgent: 'jim-1' }, agent.d);
  assert.equal(a.ok, false); assert.equal(a.taskId, 't-new1', 'the card exists; the failure names it'); assert.match(a.error, /disk full/);
});

// The form, called outside a render: useState records every setter call, and submitNewTask rejects.
function formWith(submitNewTask) {
  const calls = [];
  const stubs = {
    react: { ...React, useState: (v) => [typeof v === 'function' ? v() : v, (x) => calls.push(x)] },
    'react-i18next': { useTranslation: () => ({ t: (k, o) => (o ? `${k}${JSON.stringify(o)}` : k) }) },
    './ProPageHeader': require('./proPageHeaderReal.cjs'),
    './newTask': { submitNewTask, newTaskId: () => 't-x' }
  };
  const out = ts.transpileModule(fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/TasksHeaderRow.tsx'), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => stubs[r] ?? require(r));
  return { calls, NewTaskButton: mod.exports.NewTaskButton };
}
function find(n, pred, out = []) {
  if (Array.isArray(n)) { n.forEach((c) => find(c, pred, out)); return out; }
  if (!n || typeof n !== 'object') return out;
  if (pred(n)) out.push(n);
  if (n.props) find(n.props.children, pred, out);
  return out;
}

test('the form: a submit that THROWS re-enables Send and shows the failure (control: no finally → red)', async () => {
  const { calls, NewTaskButton } = formWith(async () => { throw new Error('disk full'); });
  const tree = NewTaskButton({ agents: [{ id: 'jim-1', name: 'Jim' }], defaultOpen: true });
  const [sendBtn] = find(tree, (n) => n.type === 'button' && n.props['data-new-task-send']);
  assert.ok(sendBtn, 'the Send button');
  sendBtn.props.onClick();
  await flush(); await flush();
  assert.equal(calls[0], true, 'busy while sending');
  assert.ok(calls.some((c) => typeof c === 'string' && c.startsWith('kanban.newTaskFailed') && c.includes('disk full')), 'the failure note');
  assert.equal(calls.at(-1), false, 'Send is enabled again');
});
