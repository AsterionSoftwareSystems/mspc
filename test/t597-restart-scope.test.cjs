'use strict';

/**
 * t-597: a claude that configErrorRestart (t-593b) kills and starts again gets the
 * same t-531 launch context as a first spawn: a higher OOM score, a systemd scope of
 * its own (in the app's slice, via AgentScopes), and an OOM watch on THAT scope.
 * Before, only the score was raised: the restarted claude stayed in the app's own
 * unit, its OOM kills went unreported, and scopeOf() still named the killed claude's
 * empty scope, which is the unit t-524's forced stop reads.
 *
 * This runs the real PtyManager.spawn() and the real restarter. node-pty is stubbed:
 * each spawn hands out a fake process whose pid is above the kernel's pid_max, so no
 * signal can ever reach a real process. AgentScopes is replaced by a recorder
 * (busctl is never called); the OOM watches follow real memory.events files in a
 * temp dir. NOT PROVEN here: that systemd accepts the second StartTransientUnit on a
 * live bus (t531-oom-scope covers the call's arguments).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const FAKE_PID_BASE = 4_300_000; // > /proc/sys/kernel/pid_max (4194304 here): never a real process
const spawned = [];
require.cache[require.resolve('node-pty')] = { id: 'node-pty', filename: require.resolve('node-pty'), loaded: true,
  exports: { spawn(file, args, opts) {
    const f = { file, args, opts, pid: FAKE_PID_BASE + spawned.length, killed: 0, dataCb: null, exitCb: null, cols: 100, rows: 30 };
    f.onData = (cb) => { f.dataCb = cb; }; f.onExit = (cb) => { f.exitCb = cb; };
    f.write = () => {}; f.resize = () => {}; f.kill = () => { f.killed++; };
    spawned.push(f); return f;
  } } };

const O = loadTs('src/main/oomScope.ts');
const raised = [];
const realRaise = O.raiseOomScoreAdj;
O.raiseOomScoreAdj = (pid, ...rest) => { raised.push(pid); return realRaise(pid, ...rest); };
const { PtyManager } = loadTs('src/main/pty.ts');

// Oscar's real "Configuration error" screen (t-593), as claude prints it.
const SCREEN = '\x1b[31mClaude configuration file at ~/.claude/.config.json is corrupted: JSON Parse error: Unexpected EOF\x1b[0m\r\n\r\n'
  + '\x1b[1mConfiguration\x1b[1Cerror\x1b[22m\r\n❯ 1. Exit and fix manually (default)\r\n  2. Reset with default configuration\r\n';

function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't597-'));
  const attaches = [];
  const scopes = {
    attach(ptyId, pid) {
      const unit = `cth-agent-${ptyId}-${attaches.length + 1}.scope`;
      const eventsPath = path.join(dir, unit, 'memory.events');
      fs.mkdirSync(path.dirname(eventsPath), { recursive: true });
      fs.writeFileSync(eventsPath, 'oom 0\noom_kill 0\n');
      attaches.push({ ptyId, pid, unit, eventsPath });
      return { unit, eventsPath };
    }
  };
  const mgr = new PtyManager();
  mgr['scopes'] = scopes;
  const oomChild = [];
  mgr.setOomChildHandler((id) => oomChild.push(id));
  const configPath = path.join(dir, '.config.json');
  fs.writeFileSync(configPath, ''); // the sandbox's 0-byte placeholder
  return { dir, mgr, attaches, oomChild, configPath };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('t597: a claude restarted at its config-error screen gets the same t-531 scope treatment as its first spawn', { skip: process.platform !== 'linux' }, async () => {
  spawned.length = 0; raised.length = 0;
  const { dir, mgr, attaches, oomChild, configPath } = world();
  // Always end the session: an open memory.events watch would keep this file's process alive.
  try { await restartCase({ dir, mgr, attaches, oomChild, configPath }); }
  finally { try { mgr.kill('claude-a'); } catch { /* not spawned */ } fs.rmSync(dir, { recursive: true, force: true }); }
});

async function restartCase({ dir, mgr, attaches, oomChild, configPath }) {
  const r = mgr.spawn({ id: 'claude-a', command: '/bin/sh', args: [], cwd: dir, watchConfigError: true, configPath });
  assert.deepEqual(r, { ok: true });
  const [first] = spawned;
  assert.deepEqual(attaches.map((a) => [a.ptyId, a.pid]), [['claude-a', first.pid]], 'the first spawn: its own scope');
  assert.equal(mgr.scopeOf('claude-a'), attaches[0].unit);
  const firstWatch = mgr['sessions'].get('claude-a').oomWatch;
  assert.equal(firstWatch.watching, true);

  first.dataCb(SCREEN);                // claude stops at the dialog → killed, never answered
  assert.ok(first.killed >= 1, 'the claude on the dialog was killed');
  fs.rmSync(configPath);               // the sandboxed command finished: placeholder gone
  const end = Date.now() + 8000;
  while (spawned.length < 2 && Date.now() < end) await sleep(100); // the 3 s re-check
  assert.equal(spawned.length, 2, 'the restarter started claude again');
  const second = spawned[1];
  assert.deepEqual([second.file, second.args, second.opts.cwd], [first.file, first.args, first.opts.cwd], 'the same command line');

  // The restarted claude: the same launch context as the first spawn, for ITS pid.
  assert.deepEqual(attaches.map((a) => [a.ptyId, a.pid]), [['claude-a', first.pid], ['claude-a', second.pid]], 'a scope of its own, attached like the first');
  assert.deepEqual(raised, [first.pid, second.pid], 'the higher OOM score, like the first');
  assert.equal(mgr.scopeOf('claude-a'), attaches[1].unit, 'scopeOf (t-524\'s forced stop) names the live claude\'s scope, not the killed one\'s');
  assert.notEqual(attaches[1].unit, attaches[0].unit);
  const session = mgr['sessions'].get('claude-a');
  assert.equal(session.proc, second);
  assert.equal(firstWatch.watching, false, 'the killed claude\'s scope is no longer followed');
  assert.equal(session.oomWatch.watching, true);

  // Through the REAL memory.events watches (fs.watch): an OOM kill in the killed claude's
  // old scope is no longer followed; one in the restarted claude's scope is reported.
  fs.writeFileSync(attaches[0].eventsPath, 'oom 1\noom_kill 1\n');
  await sleep(400);
  assert.deepEqual(oomChild, [], 'the old scope is silent');
  fs.writeFileSync(attaches[1].eventsPath, 'oom 1\noom_kill 1\n');
  const until = Date.now() + 3000;
  while (oomChild.length === 0 && Date.now() < until) await sleep(50);
  assert.deepEqual(oomChild, ['claude-a'], 'the new scope speaks for the agent');

  mgr.kill('claude-a');
  assert.equal(session.oomWatch.watching, false, 'and its watch ends with the session');
}

test("t597 (Kelly's P6): a FAILED re-attach (busctl down) leaves the restarted claude with NO scope — scopeOf() null, no watch — never the killed claude's dead unit", { skip: process.platform !== 'linux' }, async () => {
  spawned.length = 0; raised.length = 0;
  const w = world();
  const realAttach = w.mgr['scopes'].attach.bind(w.mgr['scopes']);
  let asked = 0;
  w.mgr['scopes'] = { attach: (id, pid) => (++asked === 1 ? realAttach(id, pid) : null) };
  try {
    const r = w.mgr.spawn({ id: 'claude-b', command: '/bin/sh', args: [], cwd: w.dir, watchConfigError: true, configPath: w.configPath });
    assert.deepEqual(r, { ok: true });
    assert.ok(w.mgr.scopeOf('claude-b'), 'sanity: the first spawn got its scope');
    const firstWatch = w.mgr['sessions'].get('claude-b').oomWatch;
    spawned[0].dataCb(SCREEN);
    fs.rmSync(w.configPath);
    const end = Date.now() + 8000;
    while (spawned.length < 2 && Date.now() < end) await sleep(100);
    assert.equal(spawned.length, 2, 'the restarter started claude again');
    assert.equal(asked, 2, 'the restart asked for a scope, and got none');
    assert.equal(w.mgr.scopeOf('claude-b'), null, "no scope: t-524's forced stop takes its no-scope path, never the dead unit");
    assert.equal(w.mgr['sessions'].get('claude-b').oomWatch, null, 'no watch on a scope it does not have');
    assert.equal(firstWatch.watching, false, "and the killed claude's scope is not followed any more");
  } finally {
    try { w.mgr.kill('claude-b'); } catch { /* not spawned */ }
    fs.rmSync(w.dir, { recursive: true, force: true });
  }
});

test('t597: the first spawn and the restart go through ONE scope helper — no second copy that can drift', () => {
  const pty = fs.readFileSync(path.join(__dirname, '..', 'src/main/pty.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.equal((pty.match(/this\.attachScope\(session, proc, opts\);/g) || []).length, 2, 'the first spawn and the restart');
  assert.equal((pty.match(/this\.scopes\.attach\(/g) || []).length, 1, 'one call site for AgentScopes.attach');
  assert.equal((pty.match(/raiseOomScoreAdj\(/g) || []).length, 1, 'one call site for the OOM score');
  const restart = pty.slice(pty.indexOf('restart: () => {'), pty.indexOf('clearScreen:'));
  assert.ok(restart.indexOf('session.proc = proc;') < restart.indexOf('this.attachScope(session, proc, opts);'), 'the scope follows the new process');
});
