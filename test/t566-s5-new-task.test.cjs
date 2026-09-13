'use strict';

/**
 * t-566 S5 (Nicolás, via god 96386f): "+ New task" in the Pro Tasks header opens a small form whose
 * "For" field decides the path.
 *  - Michael (the default): the same request to god as the Monitor's dispatch box. NO card
 *    (every human dispatch goes through the god).
 *  - One agent: a card assigned to that agent on the board, THEN a message to that agent. If the
 *    card cannot be written, nothing is sent (0.5.2's "New ticket for X").
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const N = loadTs('src/renderer/src/components/newTask.ts');
const NOW = new Date('2026-09-13T08:00:00.000Z');

function deps({ addOk = true, sendOk = true } = {}) {
  const calls = { send: [], add: [] };
  return {
    calls,
    d: {
      send: async (m) => { calls.send.push(m); return sendOk ? { ok: true } : { ok: false, error: 'router down' }; },
      addTask: async (c) => { calls.add.push(c); return addOk ? { ok: true } : { ok: false, error: 'hive disabled' }; },
      now: () => NOW,
      newId: () => 't-new1',
      subject: 'Task from the human',
      agentBody: (id, title) => `New card ${id} is assigned to you: ${title}`
    }
  };
}

test('For = Michael: one request to god, the same shape as the Monitor dispatch, and NO card', async () => {
  const x = deps();
  const r = await N.submitNewTask({ title: ' Fix the export ', detail: 'see the log', forAgent: null }, x.d);
  assert.deepEqual(r, { ok: true, to: 'god' });
  assert.deepEqual(x.calls.add, [], 'no card: god writes it');
  assert.deepEqual(x.calls.send, [{ to: 'god', act: 'request', subject: 'Task from the human', body: 'Fix the export\n\nsee the log' }]);
});

test('For = an agent: the card assigned to that agent is written FIRST, then that agent gets a message naming it', async () => {
  const x = deps();
  const r = await N.submitNewTask({ title: 'Ship it', detail: '', forAgent: 'jim-1' }, x.d);
  assert.deepEqual(r, { ok: true, to: 'agent', taskId: 't-new1' });
  assert.deepEqual(x.calls.add, [{
    id: 't-new1', title: 'Ship it', assignee: 'jim-1', status: 'todo', dependsOn: [], priority: 3, createdAt: '2026-09-13T08:00:00.000Z'
  }]);
  assert.deepEqual(x.calls.send, [{ to: 'jim-1', act: 'request', subject: 'Task from the human', body: 'New card t-new1 is assigned to you: Ship it' }]);
});

test('For = an agent, card write fails: nothing is sent', async () => {
  const x = deps({ addOk: false });
  const r = await N.submitNewTask({ title: 'Ship it', detail: 'x', forAgent: 'jim-1' }, x.d);
  assert.equal(r.ok, false);
  assert.equal(r.error, 'hive disabled');
  assert.deepEqual(x.calls.send, [], 'no message without a card');
});

test('the detail rides along: on the card and in the agent message', async () => {
  const x = deps();
  await N.submitNewTask({ title: 'Ship it', detail: ' before Friday ', forAgent: 'jim-1' }, x.d);
  assert.equal(x.calls.add[0].description, 'before Friday');
  assert.equal(x.calls.send[0].body, 'New card t-new1 is assigned to you: Ship it\n\nbefore Friday');
});

test('an empty title sends and writes nothing; a failed send is reported', async () => {
  const x = deps();
  assert.equal((await N.submitNewTask({ title: '   ', detail: 'x', forAgent: null }, x.d)).ok, false);
  assert.deepEqual([x.calls.add, x.calls.send], [[], []]);
  const y = deps({ sendOk: false });
  assert.deepEqual(await N.submitNewTask({ title: 'a', detail: '', forAgent: null }, y.d), { ok: false, to: 'god', error: 'router down' });
});

test('newTaskId: t- + base-36 time + 2 chars, retypeable', () => {
  assert.match(N.newTaskId(NOW, () => 0.5), /^t-[0-9a-z]+$/);
  assert.equal(N.newTaskId(NOW, () => 0), `t-${NOW.getTime().toString(36)}00`);
});
