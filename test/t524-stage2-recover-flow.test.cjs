'use strict';

/**
 * t-524 stage 2: the Recover modal's flow (components/recoverAgentFlow.ts),
 * driven with fakes. Three actions: forced restart, change folder and restart,
 * and clean start. Two rules across all of them: the folder is checked BEFORE any
 * stop, and nothing respawns unless the stop is verified.
 *
 * NOT PROVEN here: the modal rendered, the header buttons, and main's
 * agent:forceStop itself (stage 1's own test).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');
const { recoverAgentFlow } = loadTs('src/renderer/src/components/recoverAgentFlow.ts');

const AGENT = { id: 'a1', name: 'Kim', ptyId: 'pty-a1', cwd: '/old/place' };

function world({ folders = ['/old/place', '/new/place'], stop = { ok: true }, spawn = { ok: true, resumed: true } } = {}) {
  const calls = [];
  const deps = {
    folderExists: async (p) => { calls.push(['exists', p]); return folders.includes(p); },
    forceStop: async (id) => { calls.push(['forceStop', id]); return stop; },
    disposeTerminal: (id) => calls.push(['dispose', id]),
    setCwd: (id, p) => calls.push(['setCwd', id, p]),
    clearQueue: (id) => calls.push(['clearQueue', id]),
    respawn: async (o) => { calls.push(['respawn', o.cwd, o.resume]); return spawn; }
  };
  return { deps, calls, names: () => calls.map((c) => c[0]) };
}

test('forced restart: stop the tree, then respawn in the SAME folder, resuming', async () => {
  const w = world();
  const r = await recoverAgentFlow(AGENT, 'restart', {}, w.deps);
  assert.deepEqual(r, { ok: true, resumed: true, cwd: '/old/place' });
  assert.deepEqual(w.names(), ['exists', 'forceStop', 'dispose', 'respawn']);
  assert.deepEqual(w.calls.at(-1), ['respawn', '/old/place', true]);
});

test('a stop with survivors respawns NOTHING and names the pids', async () => {
  const w = world({ stop: { ok: false, error: '1 process(es) of this agent survived SIGKILL', survivors: [4242] } });
  const r = await recoverAgentFlow(AGENT, 'restart', {}, w.deps);
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'kill');
  assert.deepEqual(r.survivors, [4242]);
  assert.ok(!w.names().includes('respawn') && !w.names().includes('dispose'));
});

test('a MISSING folder stops the flow BEFORE anything is killed: the stuck agent stays alive', async () => {
  const w = world({ folders: [] });
  const r = await recoverAgentFlow(AGENT, 'restart', {}, w.deps);
  assert.equal(r.stage, 'folder');
  assert.deepEqual(w.names(), ['exists'], 'no stop, no respawn');
});

test('change folder: the new folder is checked, SAVED before the respawn, and resume is tried', async () => {
  const w = world({ spawn: { ok: true, resumed: false } });
  const r = await recoverAgentFlow(AGENT, 'folder', { newCwd: ' /new/place ' }, w.deps);
  assert.deepEqual(r, { ok: true, resumed: false, cwd: '/new/place' }, 'main started fresh, and the result says so');
  assert.deepEqual(w.names(), ['exists', 'forceStop', 'dispose', 'setCwd', 'respawn']);
  assert.deepEqual(w.calls.find((c) => c[0] === 'setCwd'), ['setCwd', 'a1', '/new/place']);
  assert.deepEqual(w.calls.at(-1), ['respawn', '/new/place', true]);
  const bad = world({ folders: ['/old/place'] });
  assert.equal((await recoverAgentFlow(AGENT, 'folder', { newCwd: '/nowhere' }, bad.deps)).stage, 'folder');
  assert.deepEqual(bad.names(), ['exists'], 'a missing NEW folder kills nothing either');
});

test('clean start: a FRESH session, never a resume; the queue is kept unless the box is ticked; the folder never changes', async () => {
  const w = world({ spawn: { ok: true } });
  const r = await recoverAgentFlow(AGENT, 'clean', {}, w.deps);
  assert.deepEqual(r, { ok: true, resumed: false, cwd: '/old/place' });
  assert.deepEqual(w.calls.at(-1), ['respawn', '/old/place', false]);
  assert.ok(!w.names().includes('clearQueue'), 'queued messages stay by default');
  assert.ok(!w.names().includes('setCwd'));
  const ticked = world({ spawn: { ok: true } });
  await recoverAgentFlow(AGENT, 'clean', { clearQueue: true }, ticked.deps);
  assert.deepEqual(ticked.names(), ['exists', 'forceStop', 'dispose', 'clearQueue', 'respawn'], 'cleared only when asked, after the stop');
});

test('an agent with no live terminal is simply respawned (nothing to stop); a failed spawn is reported', async () => {
  const w = world();
  await recoverAgentFlow({ ...AGENT, ptyId: undefined }, 'restart', {}, w.deps);
  assert.deepEqual(w.names(), ['exists', 'respawn']);
  const f = world({ spawn: { ok: false, error: 'cwd does not exist: /x' } });
  const r = await recoverAgentFlow(AGENT, 'restart', {}, f.deps);
  assert.deepEqual(r, { ok: false, stage: 'spawn', error: 'cwd does not exist: /x' });
});
