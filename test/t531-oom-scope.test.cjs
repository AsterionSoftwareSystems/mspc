'use strict';

/**
 * t-531: an OOM kill of one agent's process tree must lose only that agent, never
 * the app or the other agents (Linux).
 *
 * Measured 2026-09-12 (hive/research/munder-difflin/t531-stage0-oom-isolation-kelly.md):
 * the app and every agent shared ONE systemd unit with OOMPolicy=stop, so the
 * kernel killing one agent's 2.1 GB build made systemd stop everything. Agents also
 * ran at the app's own oom_score_adj.
 *
 * Hermetic: systemd is never called. The runner is a fake, and the one real
 * process is a synthetic `sleep` child whose OOM score is raised.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const O = loadTs('src/main/oomScope.ts');
const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const APP_CGROUP = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-munder\\x2ddifflin\\x2dkimi-ca42.scope\n';
const APP_UNIT = 'app-munder\\x2ddifflin\\x2dkimi-ca42.scope';

function scopes({ platform = 'linux', cgroup = APP_CGROUP, busctl = '/usr/bin/busctl', status = 0, results = {} } = {}) {
  const calls = [];
  const runner = (cmd, args) => {
    calls.push([cmd, args]);
    if (args[1] === 'show') return { status: 0, stdout: `${results[args[2]] ?? 'success'}\n` };
    return { status, stdout: '' };
  };
  return { s: new O.AgentScopes(runner, platform, () => cgroup, () => busctl), calls };
}

test('the app unit comes from the cgroup v2 line, and only a scope or a service counts', () => {
  assert.equal(O.unitFromCgroup(APP_CGROUP), APP_UNIT);
  assert.equal(O.unitFromCgroup('0::/user.slice/user-1000.slice/session-2.scope'), 'session-2.scope');
  assert.equal(O.unitFromCgroup('0::/\n'), null);
  assert.equal(O.unitFromCgroup('12:memory:/foo\n'), null, 'cgroup v1 lines are not read');
});

test('an agent unit name is unit-safe and unique per spawn', () => {
  const a = O.agentScopeName('god-1/π x', 1000);
  assert.match(a, /^mspc-agent-[A-Za-z0-9_.-]+\.scope$/);
  assert.notEqual(a, O.agentScopeName('god-1/π x', 2000), 'a failed unit from an earlier run must not block a respawn');
});

test('attach moves the agent pid into its own scope, bound to the app unit by its literal name', () => {
  const { s, calls } = scopes();
  const unit = s.attach('jim-1', 4242);
  assert.match(unit, /^mspc-agent-jim-1-/);
  assert.equal(calls.length, 1);
  const [cmd, args] = calls[0];
  assert.equal(cmd, '/usr/bin/busctl');
  assert.deepEqual(args.slice(5, 8), ['StartTransientUnit', 'ssa(sv)a(sa(sv))', unit]);
  assert.deepEqual(args.slice(9), ['3', 'PIDs', 'au', '1', '4242', 'BindsTo', 'as', '1', APP_UNIT, 'After', 'as', '1', APP_UNIT, '0'],
    'BindsTo keeps today\'s rule that agents stop with the app');
});

test('no scope and no call at all off Linux, without busctl or a systemd unit; a failed call leaves the agent where it was', () => {
  for (const platform of ['darwin', 'win32']) {
    const { s, calls } = scopes({ platform });
    assert.equal(s.attach('a', 42), null);
    assert.deepEqual(calls, [], `${platform} is unchanged`);
  }
  assert.deepEqual(scopes({ busctl: null }).calls, []);
  const noUnit = scopes({ cgroup: '0::/\n' });
  assert.equal(noUnit.s.attach('a', 42), null);
  assert.deepEqual(noUnit.calls, []);
  assert.equal(scopes({ status: 1 }).s.attach('a', 42), null);
});

test('only the OOM killer reads as out of memory, and a unit that failed is cleared once read', () => {
  const { s, calls } = scopes({ results: { 'u-oom': 'oom-kill', 'u-ok': 'success', 'u-sig': 'signal' } });
  assert.equal(s.wasOomKilled('u-oom'), true);
  assert.equal(s.wasOomKilled('u-ok'), false);
  assert.equal(s.wasOomKilled('u-sig'), false, 'a kill that was not the OOM killer must not say out of memory');
  const resets = calls.filter(([, a]) => a[1] === 'reset-failed').map(([, a]) => a[2]);
  assert.deepEqual(resets, ['u-oom', 'u-sig']);
});

test('a score already at or above the target is never lowered (the guard, not the kernel, decides)', () => {
  const writes = [];
  const io = (current) => ({ read: () => `${current}\n`, write: (p, v) => writes.push([p, v]) });
  assert.equal(O.raiseOomScoreAdj(7, 500, 'linux', io(600)), false);
  assert.equal(O.raiseOomScoreAdj(7, 500, 'linux', io(500)), false);
  assert.deepEqual(writes, [], 'a higher score, e.g. one a user set on purpose, is left alone');
  assert.equal(O.raiseOomScoreAdj(7, 500, 'linux', io(200)), true);
  assert.deepEqual(writes, [['/proc/7/oom_score_adj', '500']]);
});

test('a synthetic agent process gets a higher OOM score, and it is never lowered', { skip: process.platform !== 'linux' }, (t) => {
  const child = spawn('sleep', ['30']);
  t.after(() => child.kill('SIGKILL'));
  const adj = () => Number(fs.readFileSync(`/proc/${child.pid}/oom_score_adj`, 'utf8'));
  const before = adj();
  const target = Math.min(1000, Math.max(before + 1, O.AGENT_OOM_SCORE_ADJ));
  assert.equal(O.raiseOomScoreAdj(child.pid, target), true);
  assert.equal(adj(), target);
  assert.equal(O.raiseOomScoreAdj(child.pid, 0), false, 'never lowered');
  assert.equal(adj(), target);
  assert.equal(O.raiseOomScoreAdj(child.pid, 1000, 'darwin'), false, 'Linux only');
});

test('the spawn path wires it: raise + attach on Linux, the Result on a SIGKILL/SIGTERM exit, and a visible oom', () => {
  const pty = src('src/main/pty.ts');
  assert.match(pty, /if \(process\.platform === 'linux'\) \{\s*raiseOomScoreAdj\(proc\.pid\);\s*session\.scopeUnit = this\.scopes\.attach\(opts\.id, proc\.pid\);/);
  assert.match(pty, /!!session\.scopeUnit && \(signal === 9 \|\| signal === 15\) && this\.scopes\.wasOomKilled\(session\.scopeUnit\)/);
  assert.match(pty, /oom \? \{ exitCode, signal, oom \} : \{ exitCode, signal \}/);
  assert.match(pty, /this\.exitHandler\?\.\(opts\.id, exitCode, oom\)/);
  assert.match(src('src/preload/index.ts'), /oom\?: boolean;/);
  assert.match(src('src/renderer/src/components/terminalPool.ts'), /─ killed: out of memory \(/);
  assert.match(src('src/main/index.ts'), /hive\.appendLog\(\{ kind: 'agent-oom', ptyId: id \}\)/);
});
