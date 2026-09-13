'use strict';

/**
 * t-570: the main process says why it exits. The dev fork died twice with its
 * PTYs going first and the main ~0.4 s later, leaving no reason anywhere (t-569).
 *
 * src/main/exitLog.ts is tested for real here with fake sinks and fake emitters;
 * how index.ts and pty.ts wire it is pinned against the source. What this does
 * NOT prove: which of these events a real death produces — that is exactly what
 * the instrumentation is for.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const loadTs = require('./load-ts.cjs');

const { createExitLog, installExitLog } = loadTs('src/main/exitLog.ts');
const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

function harness({ ptys = 0 } = {}) {
  const out = [];
  const log = [];
  let n = ptys;
  let t = 1000;
  const x = createExitLog({
    writeStdout: (l) => out.push(l),
    appendLog: (e) => log.push(e),
    ptyCount: () => n,
    now: () => t++
  });
  return { x, out, log, setPtys: (v) => { n = v; } };
}

test('t570: every quit phase goes to stdout AND log.jsonl, with the initiator, the exit code and the live PTY count', () => {
  const h = harness({ ptys: 2 });
  h.x.setInitiator('signal', 'SIGTERM');
  h.x.phase('before-quit');
  h.x.phase('will-quit');
  h.x.phase('quit', 0);
  h.x.phase('exit', 0);
  assert.deepEqual(h.log.map((e) => e.phase), ['before-quit', 'will-quit', 'quit', 'exit']);
  for (const e of h.log) {
    assert.equal(e.kind, 'main-exit');
    assert.equal(e.initiator, 'signal');
    assert.equal(e.detail, 'SIGTERM');
    assert.equal(e.ptys, 2);
  }
  assert.equal(h.log[3].exitCode, 0);
  assert.equal(h.out.length, 4, 'one stdout line per phase');
  assert.match(h.out[0], /^\[exit\] before-quit initiator=signal\(SIGTERM\) ptys=2$/);
  assert.match(h.out[3], /^\[exit\] exit initiator=signal\(SIGTERM\) exitCode=0 ptys=2$/);
});

test('t570: the FIRST cause wins — a signal that runs teardownAndQuit and closes the windows stays a signal', () => {
  const h = harness();
  h.x.setInitiator('signal', 'SIGTERM');
  h.x.setInitiator('teardownAndQuit');
  h.x.setInitiator('window-all-closed');
  assert.deepEqual(h.x.initiator(), { who: 'signal', detail: 'SIGTERM' });
});

test('t570: a before-quit with no recorded cause is a menu / Cmd-Q / OS quit; an exit with none at all is "unknown"', () => {
  const a = harness();
  a.x.phase('before-quit');
  assert.equal(a.log[0].initiator, 'app-quit');
  const b = harness();
  b.x.phase('exit', 7);
  assert.equal(b.log[0].initiator, 'unknown');
  assert.equal(b.log[0].exitCode, 7);
});

test('t570: quit and exit are logged once even when they fire twice', () => {
  const h = harness();
  h.x.phase('quit', 0);
  h.x.phase('quit', 0);
  h.x.phase('exit', 0);
  h.x.phase('exit', 0);
  assert.deepEqual(h.log.map((e) => e.phase), ['quit', 'exit']);
});

test('t570: when the LAST PTY dies, one all-ptys-dead record lists every exit code and signal since none were alive', () => {
  const h = harness();
  h.x.ptyExit('jim', undefined, 15, 1); // one still alive: nothing yet
  assert.equal(h.log.length, 0);
  h.x.ptyExit('god', 1, undefined, 0);
  assert.equal(h.log.length, 1);
  const e = h.log[0];
  assert.equal(e.kind, 'all-ptys-dead');
  assert.equal(e.count, 2);
  assert.deepEqual(e.ptys.map(({ id, exitCode, signal }) => ({ id, exitCode, signal })), [
    { id: 'jim', exitCode: null, signal: 15 },
    { id: 'god', exitCode: 1, signal: null }
  ]);
  assert.equal(e.initiator, 'none', 'no quit in progress — the fork-death signature');
  assert.match(h.out[0], /all PTYs dead \(2\): jim code=null sig=15, god code=1 sig=null initiator=none/);
  // the next cycle starts empty
  h.x.ptyExit('kevin', 0, undefined, 0);
  assert.equal(h.log[1].count, 1);
  assert.equal(h.log[1].ptys[0].id, 'kevin');
});

test('t570: PTYs dying during a quit name the quit\'s cause', () => {
  const h = harness();
  h.x.setInitiator('teardownAndQuit');
  h.x.ptyExit('god', undefined, 1, 0);
  assert.equal(h.log[0].initiator, 'teardownAndQuit');
});

test('t570: process-gone details are copied from an allowlist only — no URL, nothing else', () => {
  const h = harness();
  h.x.processGone('child-process-gone', {
    type: 'GPU', reason: 'crashed', exitCode: 139, serviceName: 'gpu', name: 'GPU',
    url: 'file:///home/someone/secret-project', extra: { a: 1 }
  });
  assert.deepEqual(h.log[0], {
    kind: 'child-process-gone', reason: 'crashed', exitCode: 139, type: 'GPU', name: 'GPU', serviceName: 'gpu'
  });
  assert.doesNotMatch(h.out[0], /secret-project/);
  h.x.processGone('render-process-gone', { reason: 'oom', exitCode: 9 });
  assert.deepEqual(h.log[1], { kind: 'render-process-gone', reason: 'oom', exitCode: 9 });
  h.x.processGone('render-process-gone', null); // a missing details object is not a crash
  assert.deepEqual(h.log[2], { kind: 'render-process-gone' });
});

test('t570: fatal throws are logged (the app still stays alive), bounded, and redacted — and ride on the next exit record', () => {
  const h = harness();
  const secrets = ['abcdefghijklmnop', 'eyJhbGciOiJIUzI1NiJ9', 'hunter2hunter2', 'ABCDEFGHIJKLMNOP', '12345678-abcdef'];
  const err = new Error(
    'boom sk-ant-abcdefghijklmnop Bearer eyJhbGciOiJIUzI1NiJ9.x token=hunter2hunter2 ghp_ABCDEFGHIJKLMNOP xoxb-12345678-abcdef'
  );
  // NEGATIVE CONTROL: the raw error really carries them, so their absence below is the redaction.
  for (const s of secrets) assert.ok(err.message.includes(s));
  h.x.fatal('uncaughtException', err);
  const e = h.log[0];
  assert.equal(e.kind, 'main-fatal');
  assert.equal(e.which, 'uncaughtException');
  assert.equal(e.name, 'Error');
  const written = JSON.stringify(e) + h.out.join('\n');
  for (const s of secrets) assert.ok(!written.includes(s), `redacted: ${s}`);
  assert.ok(e.message.length <= 301, 'message is bounded');
  assert.ok(e.stack.split('\n').length <= 8, 'stack is bounded');

  h.x.fatal('unhandledRejection', 'a plain string reason');
  assert.equal(h.log[1].which, 'unhandledRejection');
  assert.equal(h.log[1].message, 'a plain string reason');

  h.x.phase('exit', 1);
  assert.equal(h.log[2].lastFatal.kind, 'unhandledRejection');
});

test('t570: a sink that throws never throws out — the exit path cannot crash on its own logging', () => {
  const x = createExitLog({
    writeStdout: () => { throw new Error('stdout closed'); },
    appendLog: () => { throw new Error('disk full'); },
    ptyCount: () => { throw new Error('manager gone'); }
  });
  assert.doesNotThrow(() => {
    x.phase('before-quit');
    x.phase('exit', 0);
    x.fatal('uncaughtException', new Error('x'));
    x.processGone('child-process-gone', { reason: 'crashed' });
    x.ptyExit('god', 0, undefined, 0);
  });
});

test('t570: installExitLog starts a LOCAL-only crash reporter in a folder inside userData and wires every phase and gone event', () => {
  const h = harness({ ptys: 1 });
  const app = new EventEmitter();
  const proc = new EventEmitter();
  let started = null;
  let setTo = null;
  const r = installExitLog({
    app, proc,
    crashReporter: { start: (o) => { started = o; } },
    crashDumpsDir: () => '/ud/crash-dumps',
    setCrashDumpsPath: (d) => { setTo = d; },
    log: h.x
  });
  assert.deepEqual(started, { uploadToServer: false, compress: true });
  assert.ok(!('submitURL' in started), 'there is nowhere to send a dump');
  assert.equal(setTo, '/ud/crash-dumps');
  assert.equal(r.crashDumpsDir, '/ud/crash-dumps');

  app.emit('before-quit', {});
  app.emit('will-quit', {});
  app.emit('quit', {}, 0);
  proc.emit('exit', 0);
  app.emit('render-process-gone', {}, {}, { reason: 'crashed', exitCode: 11 });
  app.emit('child-process-gone', {}, { type: 'Utility', reason: 'killed', exitCode: 9 });
  assert.deepEqual(h.log.map((e) => e.kind + (e.phase ? `:${e.phase}` : '')), [
    'main-exit:before-quit', 'main-exit:will-quit', 'main-exit:quit', 'main-exit:exit',
    'render-process-gone', 'child-process-gone'
  ]);
  assert.equal(h.log[2].exitCode, 0);
});

test('t570: a crash reporter that fails to start leaves the event logging installed', () => {
  const h = harness();
  const app = new EventEmitter();
  const proc = new EventEmitter();
  const r = installExitLog({
    app, proc,
    crashReporter: { start: () => { throw new Error('no crashpad'); } },
    crashDumpsDir: () => '/ud/crash-dumps',
    setCrashDumpsPath: () => {},
    log: h.x
  });
  assert.equal(r.crashDumpsDir, null);
  proc.emit('exit', 3);
  assert.equal(h.log[0].exitCode, 3);
});

test('t570: the module never uploads: uploadToServer is false and there is no submitURL', () => {
  const mod = src('src/main/exitLog.ts');
  assert.match(mod, /uploadToServer: false/);
  assert.doesNotMatch(mod, /uploadToServer: true/);
  assert.doesNotMatch(mod, /submitURL\s*:/);
});

// ── how index.ts / pty.ts wire it ────────────────────────────────────────────

const idx = src('src/main/index.ts');
const between = (from, to) => {
  const a = idx.indexOf(from);
  assert.notEqual(a, -1, `missing: ${from}`);
  const rest = idx.slice(a);
  return rest.slice(0, rest.indexOf(to) + to.length);
};

test('t570: index.ts installs the exit log after the identity block and before the fatal handlers', () => {
  const identity = idx.indexOf('const appIdentity = resolveAppIdentity(app.isPackaged, process.env);');
  const install = idx.indexOf('installExitLog({');
  const uncaught = idx.indexOf("process.on('uncaughtException'");
  assert.ok(identity !== -1 && install !== -1 && uncaught !== -1);
  assert.ok(identity < install, 'the crash-dump folder follows userData, so it comes after the identity block');
  assert.ok(install < uncaught, 'the log exists before the fatal handlers use it');
  assert.match(idx, /crashDumpsDir: \(\) => join\(app\.getPath\('userData'\), 'crash-dumps'\)/);
  assert.match(idx, /setCrashDumpsPath: \(dir\) => app\.setPath\('crashDumps', dir\)/);
  // the stdout sink is a synchronous write, so a dying process has already flushed it
  assert.match(idx, /writeStdout: \(line\) => \{ try \{ writeSync\(1, line \+ '\\n'\); \}/);
});

test('t570: the fatal handlers still keep the app alive, and now log', () => {
  for (const kind of ['uncaughtException', 'unhandledRejection']) {
    const body = between(`process.on('${kind}'`, '});');
    assert.match(body, /\(kept alive\)/);
    assert.match(body, new RegExp(`exitLog\\.fatal\\('${kind}', `));
    assert.doesNotMatch(body, /process\.exit|app\.exit|app\.quit/, 'logging must not turn a kept-alive throw into an exit');
  }
});

test('t570: every quit cause is recorded before it quits', () => {
  assert.match(idx, /onQuit: \(sig\) => \{[\s\S]*?exitLog\.setInitiator\('signal', sig\);\s*\n\s*teardownAndQuit\(\);/);
  assert.match(idx, /quitGuard\.markClosing\(\);[^\n]*\n\s*exitLog\.setInitiator\('teardownAndQuit'\);/);
  assert.match(between("app.on('window-all-closed'", '\n});'), /exitLog\.setInitiator\('window-all-closed'\);\s*\n\s*teardownAndQuit\(\);/);
  assert.match(between("ipcMain.handle('app:confirmClose'", '});'), /exitLog\.setInitiator\('user', 'confirmClose'\);\s*\n\s*teardownAndQuit\(\);/);
  assert.match(idx, /exitLog\.setInitiator\('closing-time'\); teardownAndQuit\(\);/);
  assert.match(idx, /exitLog\.setInitiator\('relaunch', 'changeHome'\);\s*\n\s*app\.relaunch\(\);/);
  assert.match(idx, /exitLog\.setInitiator\('relaunch', 'resetAll'\);\s*\n\s*app\.relaunch\(\);/);
});

test('t570: every PTY exit reaches the exit log with its signal and the number still alive', () => {
  assert.match(src('src/main/pty.ts'), /this\.exitHandler\?\.\(opts\.id, exitCode, oom, signal\)/);
  assert.match(idx, /ptyManager\.setExitHandler\(\(id, exitCode, oom, signal\) => \{\s*\n\s*exitLog\.ptyExit\(id, exitCode, signal, ptyManager\.list\(\)\.length\);/);
});
