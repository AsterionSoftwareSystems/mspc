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
 * t-531b: the agent scope runs with OOMPolicy=continue, so an OOM kill of a
 * process the agent launched no longer ends the agent. Detection moved from the
 * scope's Result, which never fails under `continue`, to its memory.events
 * `oom_kill` counter.
 *
 * Hermetic: systemd is never called. The runner and the memory.events io are
 * fakes, and the one real process is a synthetic `sleep` child whose OOM score is
 * raised.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const O = loadTs('src/main/oomScope.ts');
const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const APP_CG = '/user.slice/user-1000.slice/user@1000.service/app.slice/app-munder\\x2ddifflin\\x2dkimi-ca42.scope';
const APP_CGROUP = `0::${APP_CG}\n`;
const APP_UNIT = 'app-munder\\x2ddifflin\\x2dkimi-ca42.scope';

function scopes({ platform = 'linux', cgroup = APP_CGROUP, busctl = '/usr/bin/busctl', status = 0, clock } = {}) {
  const calls = [];
  const runner = (cmd, args) => { calls.push([cmd, args]); return { status: typeof status === 'function' ? status() : status, stdout: '' }; };
  return { s: new O.AgentScopes(runner, platform, () => cgroup, () => busctl, clock ?? (() => 0)), calls };
}

test('the app unit and cgroup come from the cgroup v2 line, and only a scope or a service counts', () => {
  assert.equal(O.unitFromCgroup(APP_CGROUP), APP_UNIT);
  assert.equal(O.cgroupPath(APP_CGROUP), APP_CG);
  assert.equal(O.unitFromCgroup('0::/user.slice/user-1000.slice/session-2.scope'), 'session-2.scope');
  assert.equal(O.unitFromCgroup('0::/\n'), null);
  assert.equal(O.unitFromCgroup('12:memory:/foo\n'), null, 'cgroup v1 lines are not read');
});

test('an agent unit name is unit-safe and unique per spawn', () => {
  const a = O.agentScopeName('god-1/π x', 1000);
  assert.match(a, /^mspc-agent-[A-Za-z0-9_.-]+\.scope$/);
  assert.notEqual(a, O.agentScopeName('god-1/π x', 2000), 'a failed unit from an earlier run must not block a respawn');
});

test('attach moves the pid into its own scope in the app slice, bound to the app unit, with OOMPolicy=continue', () => {
  const { s, calls } = scopes();
  const scope = s.attach('jim-1', 4242);
  assert.match(scope.unit, /^mspc-agent-jim-1-/);
  assert.equal(scope.eventsPath, `/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/${scope.unit}/memory.events`);
  assert.equal(calls.length, 1);
  const [cmd, args] = calls[0];
  assert.equal(cmd, '/usr/bin/busctl');
  assert.deepEqual(args.slice(5, 8), ['StartTransientUnit', 'ssa(sv)a(sa(sv))', scope.unit]);
  assert.deepEqual(args.slice(9), [
    '5', 'PIDs', 'au', '1', '4242',
    'BindsTo', 'as', '1', APP_UNIT, 'After', 'as', '1', APP_UNIT,
    'OOMPolicy', 's', 'continue',
    'Slice', 's', 'app.slice', '0'
  ], "OOMPolicy=continue keeps the agent alive when a process it launched is OOM-killed; BindsTo keeps today's rule that agents stop with the app");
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

test('a hung user bus costs one spawn its timeout, not every spawn, and attach resumes after the cool-down', () => {
  let t = 0;
  let status = null; // spawnSync's status on a timeout
  const { s, calls } = scopes({ status: () => status, clock: () => t });
  assert.equal(s.attach('a', 42), null);
  assert.equal(s.attach('b', 43), null);
  assert.equal(calls.length, 1, 'the second spawn skips busctl while the bus is marked down');
  t = O.BUS_DOWN_MS + 1;
  status = 0;
  assert.ok(s.attach('c', 44), 'tried again after the cool-down');
  assert.equal(calls.length, 2);
});

// ── memory.events ─────────────────────────────────────────────────────────────

function fakeEvents(initial) {
  let text = initial;
  let fire = null;
  let closed = false;
  const io = {
    read: () => { if (text === null) { const e = new Error('gone'); e.code = 'ENOENT'; throw e; } return text; },
    watch: (_p, cb) => { fire = cb; return { close: () => { closed = true; } }; }
  };
  return { io, set: (next) => { text = next; }, fire: () => fire && fire(), closed: () => closed };
}
const EVENTS = (n) => `low 0\nhigh 0\nmax 3\noom 1\noom_kill ${n}\noom_group_kill 0\n`;

test('every OOM kill inside the scope is reported once, by the counter value, not by the number of change events', () => {
  const f = fakeEvents(EVENTS(0));
  let kills = 0;
  let t = 1000;
  const w = new O.OomEventsWatch('/x/memory.events', () => kills++, f.io, () => t);
  assert.equal(w.watching, true);
  f.fire(); // the first event of a kill can still read the old count
  assert.equal(kills, 0);
  f.set(EVENTS(1)); f.fire(); f.fire();
  assert.equal(kills, 1, 'two events, one kill');
  assert.equal(w.lastKillAt, 1000);
  f.set(EVENTS(3)); f.fire();
  assert.equal(kills, 2);
});

test('an exit counts as out of memory only right after a kill, and the watch closes when the scope is gone', () => {
  const f = fakeEvents(EVENTS(0));
  let t = 0;
  const w = new O.OomEventsWatch('/x/memory.events', () => {}, f.io, () => t);
  assert.equal(w.killedRecently(), false);
  t = 5000; f.set(EVENTS(1)); w.check();
  assert.equal(w.killedRecently(), true);
  t = 5000 + O.OOM_EXIT_WINDOW_MS + 1;
  assert.equal(w.killedRecently(), false, 'a build OOM-killed long ago does not make a later stop read as out of memory');
  f.set(null); f.fire();
  assert.equal(f.closed(), true);
  assert.equal(w.watching, false);
  assert.equal(new O.OomEventsWatch('/gone/memory.events', () => {}, fakeEvents(null).io).watching, false, 'no cgroup, nothing to follow');
});

test("t-597 (Kelly's nit): a closed watch never reports again, even if check() is still called", () => {
  const f = fakeEvents(EVENTS(0));
  let kills = 0;
  const w = new O.OomEventsWatch('/x/memory.events', () => kills++, f.io, () => 7000);
  w.close();
  f.set(EVENTS(1)); w.check();
  assert.deepEqual([kills, w.killedRecently()], [0, false], 'check after close is a no-op');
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

test('the spawn and exit paths are wired: watch after attach, the counter decides an OOM exit, a toast for a child kill', () => {
  const pty = src('src/main/pty.ts');
  assert.match(pty, /raiseOomScoreAdj\(proc\.pid\);\s*const scope = this\.scopes\.attach\(opts\.id, proc\.pid\);/);
  assert.match(pty, /session\.oomWatch = scope \? new OomEventsWatch\(scope\.eventsPath,/);
  assert.match(pty, /const oom = isOomExit\(signal, !!session\.appStopping, session\.oomWatch\);/);
  assert.doesNotMatch(pty, /systemctl|wasOomKilled/, 'no systemd call on the exit path');
  assert.match(pty, /oom \? \{ exitCode, signal, oom \} : \{ exitCode, signal \}/);
  // t-570 adds node-pty's signal as a 4th argument (the exit log); oom must still be forwarded.
  assert.match(pty, /this\.exitHandler\?\.\(opts\.id, exitCode, oom(?:, signal)?\)/);
  assert.match(src('src/preload/index.ts'), /oom\?: boolean;/);
  // t-590: the line goes through i18n; en.json keeps the wording.
  assert.match(src('src/renderer/src/components/terminalPool.ts'), /─ \$\{i18n\.t\('terminal\.killedOom', \{ code: exitCode, signal: sig \}\)\} ─/);
  assert.match(require('../src/renderer/src/i18n/locales/en.json').terminal.killedOom, /^killed: out of memory \(/);
  const index = src('src/main/index.ts');
  assert.match(index, /hive\.appendLog\(\{ kind: 'agent-oom', ptyId: id \}\)/);
  assert.match(index, /ptyManager\.setOomChildHandler\(\(id\) => \{[\s\S]*?kind: 'agent-oom-child'[\s\S]*?breakerToast\(/);
});

// ── t-531c (Stanley's review of 4767682) ─────────────────────────────────────

test("an exit is out of memory only by SIGKILL/SIGTERM right after an OOM kill, and never when the app itself was stopping the agent", () => {
  const recent = { killedRecently: () => true };
  const stale = { killedRecently: () => false };
  assert.equal(O.isOomExit(9, false, recent), true);
  assert.equal(O.isOomExit(15, false, recent), true);
  assert.equal(O.isOomExit(9, true, recent), false, "a forced stop inside a child's OOM window is the app's own stop, not an OOM");
  assert.equal(O.isOomExit(1, false, recent), false, 'SIGHUP is how the app itself stops a pty');
  assert.equal(O.isOomExit(9, false, stale), false);
  assert.equal(O.isOomExit(9, false, null), false, 'no scope, no claim');
});

test('every app-initiated stop marks the session first: markStopping, kill and killByOwner', () => {
  const pty = src('src/main/pty.ts');
  assert.match(pty, /markStopping\(id: string\): void \{\s*const s = this\.sessions\.get\(id\);\s*if \(s\) s\.appStopping = true;/);
  assert.match(pty, /if \(s\.owner === wc\) \{\s*s\.appStopping = true;/, 'killByOwner');
  assert.match(pty, /try \{\s*s\.appStopping = true; \/\/ t-531c\s*(?:s\.restarter\?\.dispose\(\); \/\/ t-593\s*)?const pid = s\.proc\.pid;\s*s\.proc\.kill\(\);/, 'kill');
});

test("the child-kill notice only ever speaks for the live session, and every end of a session closes its watch (Stanley's Y7, Y8)", () => {
  const pty = src('src/main/pty.ts');
  assert.match(pty, /new OomEventsWatch\(scope\.eventsPath, \(\) => \{\s*if \(this\.sessions\.get\(opts\.id\) === session\) this\.oomChildHandler\?\.\(opts\.id\);/, 'Y7: a respawn under the same id never gets the old scope\'s notice');
  assert.match(pty, /const oom = isOomExit\([^)]*\);\s*session\.oomWatch\?\.close\(\);/, 'Y8: on exit');
  assert.match(pty, /release\(id: string\): void \{\s*if \(!this\.sessions\.has\(id\)\) return;\s*this\.sessions\.get\(id\)\?\.oomWatch\?\.close\(\);/, 'Y8: on release');
  assert.match(pty, /this\.sessions\.delete\(id\);\s*s\.oomWatch\?\.close\(\); \/\/ t-531b/, 'Y8: on kill');
});

test("t-524's forced stop marks the session as the app's own stop BEFORE it reads the scope or sends any signal", () => {
  const index = src('src/main/index.ts');
  // t-624b: the stop moved verbatim into forceStopPty (god's UNSTICK restart calls it too); the IPC handler is a wrapper after it.
  const handler = index.slice(index.indexOf('async function forceStopPty('));
  assert.match(handler, /if \(pid\) ptyManager\.markStopping\(id\);\s*const scopeDir = pid \? scopeCgroupDir\(/);
  assert.ok(handler.indexOf('markStopping(id)') < handler.indexOf('killTreeVerified('), 'marked before the first signal');
});
