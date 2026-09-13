'use strict';

/**
 * t-554b (Jim's regression on b7c196b): after a natural exit with the app alive, quitGuard
 * archived the agent 1.5 s later with no re-check. A respawn of the same agent inside that
 * grace (a fast "restart and continue") was then archived while live: it missed broadcasts
 * and left the routable roster until its next spawn. Before t-554 the respawn always won.
 * Now the timer asks isLive: an agent with a live PTY again is left alone; a real death with
 * no respawn is still archived, and an exit while the app closes is still disconnected.
 *
 * NOT PROVEN: a real respawn racing a real timer.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const Q = loadTs('src/main/quitGuard.ts');

function guard(live = new Set()) {
  const timers = [];
  const g = Q.createQuitGuard((fn) => timers.push(fn));
  const archived = [];
  const disconnected = [];
  const act = { archive: (a) => archived.push(a), disconnect: (a) => disconnected.push(a), isLive: (a) => live.has(a) };
  return { g, act, archived, disconnected, live, fire: () => timers.splice(0).forEach((fn) => fn()) };
}

test('exit, then a respawn within the grace: the live agent is NOT archived', () => {
  const f = guard();
  f.g.onNaturalExit('jim', f.act); // the old PTY exits (app alive)
  f.live.add('jim'); // restart and continue brings it back inside the grace
  f.fire();
  assert.deepEqual(f.archived, []);
  assert.deepEqual(f.disconnected, []);
});

test('a real death with no respawn is still archived', () => {
  const f = guard();
  f.g.onNaturalExit('jim', f.act);
  f.fire();
  assert.deepEqual(f.archived, ['jim']);
});

test('an exit while the app closes is still disconnected (t-554 unchanged)', () => {
  const f = guard();
  f.g.onNaturalExit('god', f.act);
  f.g.markClosing();
  f.fire();
  assert.deepEqual(f.disconnected, ['god']);
  assert.deepEqual(f.archived, []);
});

test('main asks isLive through the PTY map at fire time (pin)', () => {
  const idx = code('src/main/index.ts');
  assert.match(idx, /quitGuard\.onNaturalExit\(agentId, \{\s*isLive: \(a\) => \[\.\.\.ptyToAgent\.values\(\)\]\.includes\(a\),/);
});
