'use strict';

/**
 * t-550b (Kelly's note on 7e7ecdb): Recover's "restart and continue" rebuilds the command
 * from the CURRENT settings, but its success patch did not save it on the agent (the
 * monitor's button does). After a settings change the roster kept the old command, and
 * the next Forced restart or restore relaunched it. Now a successful continue saves the
 * command it ran, in both branches (an agent on the floor, and one being put back on it);
 * the other options still keep the saved command untouched.
 *
 * NOT PROVEN: a real settings change followed by a real restart in a window.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

function respawnBody() {
  const rm = code('src/renderer/src/components/RecoverAgentModal.tsx');
  const at = rm.indexOf('respawn: async ({ cwd, resume, continue: cont })');
  assert.ok(at > 0, 'the respawn');
  return rm.slice(at, rm.indexOf('return { ok: res.ok', at));
}

test('a successful continue saves the command it ran on the agent on the floor (updateAgent)', () => {
  const rs = respawnBody();
  const upd = rs.slice(rs.indexOf('} else updateAgent(agent.id, {'));
  assert.match(upd, /terminalGeneration: \(agent\.terminalGeneration \?\? 0\) \+ 1,\s*\.\.\.\(cont \? \{ command: command\.trim\(\) \} : \{\}\)\s*\}\);/);
});

test('...and on an agent put back on the floor (addAgent, the archived restore)', () => {
  const rs = respawnBody();
  const add = rs.slice(rs.indexOf('useStore.getState().addAgent({'), rs.indexOf('} else updateAgent(agent.id, {'));
  assert.match(add, /recentTextTs: Date\.now\(\),\s*\.\.\.\(cont \? \{ command: command\.trim\(\) \} : \{\}\)\s*\}\);/);
});

test('only a continue saves it: the command saved is the one it spawned, and the other options keep theirs', () => {
  const rs = respawnBody();
  assert.equal(rs.split('...(cont ? { command: command.trim() } : {})').length - 1, 2, 'both branches, continue only');
  assert.match(rs, /const command = cont && cfg\s*\? buildSpawnCommand\(cfg, agent\.model, provider\)/, 'the rebuilt command is the one saved');
  assert.match(rs, /const \[exe, \.\.\.args\] = tokenizeCommand\(command\);/, 'and the one spawned');
});
