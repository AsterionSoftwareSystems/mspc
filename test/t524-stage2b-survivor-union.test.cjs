'use strict';

/**
 * t-524 stage 2 (b), god after Kelly's review of 9773fe6: with the agent's own
 * scope, agent:forceStop reported only what cgroup.procs still listed. A tree
 * member OUTSIDE the scope (a child forked before the t-531 attach stays in the
 * app's scope) that resisted SIGKILL went unreported. The survivors are now the
 * scope's leftovers UNION the tree's survivors that are still the same live
 * process (pid + start time).
 *
 * NOT PROVEN: a real process that resists SIGKILL (uninterruptible sleep); the
 * union is driven with a fake process table.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const P = loadTs('src/main/procTree.ts');
const e = (pid, start, state = 'S') => ({ pid, ppid: 1, start, state });
const pids = (r) => r.map((x) => x.pid).sort((a, b) => a - b);

test('with a scope, a tree member OUTSIDE it that resisted SIGKILL is reported too', () => {
  assert.deepEqual(pids(P.mergeSurvivors([e(7, '100')], [], () => [e(7, '100')])), [7]);
});

test('deduplicated by pid: a survivor in both lists is reported once', () => {
  assert.deepEqual(pids(P.mergeSurvivors([e(7, '100')], [7, 9], () => [e(7, '100'), e(9, '5')])), [7, 9]);
});

test('a tree survivor the scope kill took, a zombie, or a reused pid is NOT reported', () => {
  assert.deepEqual(pids(P.mergeSurvivors([e(7, '100')], [], () => [])), [], 'gone');
  assert.deepEqual(pids(P.mergeSurvivors([e(7, '100')], [], () => [e(7, '100', 'Z')])), [], 'zombie');
  assert.deepEqual(pids(P.mergeSurvivors([e(7, '100')], [], () => [e(7, '999')])), [], 'pid reused by another process');
});

test('no scope: the tree survivors as they are, and nothing extra is read', () => {
  let read = 0;
  assert.deepEqual(pids(P.mergeSurvivors([e(7, '100'), e(8, '1')], null, () => { read++; return []; })), [7, 8]);
  assert.equal(read, 0);
});

test('agent:forceStop reports the union', () => {
  const idx = code('src/main/index.ts');
  // t-624b: the stop moved verbatim into forceStopPty (god's UNSTICK restart calls it too); the IPC handler is a wrapper after it.
  const i = idx.indexOf('async function forceStopPty(');
  const body = idx.slice(i, idx.indexOf('function agentStuckSignals(', i));
  assert.match(body, /survivors: mergeSurvivors\(tree\.survivors, scope \? scope\.survivors : null\)/);
  assert.match(body, /const tree: TreeKillResult =/);
});
