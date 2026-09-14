'use strict';

/**
 * t-562r part 2 (Kelly's guard, god's decision on t-562q): when the main loop ends
 * with no before-quit — Chromium's Wayland fatal went straight to 'exit' and 'quit'
 * after KWin dropped the client — teardownAndQuit never ran. So the exit is named
 * 'platform', and the agent PTYs are killed synchronously BEFORE owner.lock is
 * freed: a lock freed while those sessions still live would let a fast relaunch
 * resume the same sessionIds (two writers on one session).
 *
 * exitLog.ts is tested for real with fake emitters; pty.ts (node-pty is native)
 * and index.ts are pinned against their source.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const loadTs = require('./load-ts.cjs');

const { createExitLog, installExitLog, platformExitHardPath } = loadTs('src/main/exitLog.ts');
const src = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

function setup({ hook } = {}) {
  const log = [];
  let t = 1000;
  const x = createExitLog({ writeStdout: () => {}, appendLog: (e) => log.push(e), ptyCount: () => 9, now: () => t++ });
  const app = new EventEmitter();
  const proc = new EventEmitter();
  const calls = [];
  installExitLog({ app, proc, log: x, onPlatformExit: hook ?? (() => calls.push('hook')) });
  return { x, log, app, proc, calls };
}

test("t562r: the main loop ending with NO before-quit and no recorded cause is a 'platform' exit — named on every phase, and the hard path runs ONCE", () => {
  const s = setup();
  s.proc.emit('exit', 0); // 19:03:51: 'exit' first,
  s.app.emit('quit', {}, 0); // then 'quit'
  s.proc.emit('exit', 0);
  assert.deepEqual(s.calls, ['hook'], 'once, however many exit/quit events arrive');
  assert.deepEqual(s.log.map((e) => [e.phase, e.initiator, e.detail]), [
    ['exit', 'platform', 'main loop ended without before-quit'],
    ['quit', 'platform', 'main loop ended without before-quit']
  ]);
});

test('t562r: a normal quit (before-quit seen) is untouched — the hook never runs, the initiator stays app-quit', () => {
  const s = setup();
  s.app.emit('before-quit', {});
  s.app.emit('will-quit', {});
  s.app.emit('quit', {}, 0);
  s.proc.emit('exit', 0);
  assert.deepEqual(s.calls, []);
  assert.ok(s.log.length === 4 && s.log.every((e) => e.initiator === 'app-quit'), JSON.stringify(s.log));
});

test('t562r: an exit whose cause is already recorded is untouched — app.exit() after a relaunch or teardown skips before-quit too', () => {
  for (const [who, detail] of [['relaunch', 'changeHome'], ['teardownAndQuit', undefined], ['signal', 'SIGTERM'], ['closing-time', undefined]]) {
    const s = setup();
    s.x.setInitiator(who, detail);
    s.proc.emit('exit', 0);
    s.app.emit('quit', {}, 0);
    assert.deepEqual(s.calls, [], who);
    assert.equal(s.log[0].initiator, who);
  }
});

test('t562r: a hook that throws never breaks the exit log', () => {
  const s = setup({ hook: () => { throw new Error('boom'); } });
  assert.doesNotThrow(() => s.proc.emit('exit', 1));
  assert.equal(s.log[0].initiator, 'platform');
  assert.equal(s.log[0].exitCode, 1);
});

test("t562r (Kelly's guard): the hard path kills the PTYs BEFORE it frees owner.lock; with no PTY manager yet the lock is still freed; nothing throws", () => {
  const order = [];
  platformExitHardPath({ killPtys: () => order.push('kill'), releaseLock: () => order.push('release') })();
  assert.deepEqual(order, ['kill', 'release']);
  const order2 = [];
  platformExitHardPath({
    killPtys: () => { throw new ReferenceError('ptyManager used before its declaration'); },
    releaseLock: () => order2.push('release')
  })();
  assert.deepEqual(order2, ['release'], 'no PTY manager = no PTYs to protect');
  assert.doesNotThrow(() => platformExitHardPath({ killPtys: () => {}, releaseLock: () => { throw new Error('hive gone'); } })());
});

test('t562r: killAllSync SIGKILLs every PTY process group synchronously (hardKillTree) — nothing graceful or deferred — and clears the sessions', () => {
  const pty = src('src/main/pty.ts');
  const a = pty.indexOf('  killAllSync(): number {');
  assert.ok(a !== -1, 'killAllSync exists');
  const body = pty.slice(a, pty.indexOf('\n  }\n', a));
  assert.match(body, /this\.exitHandler = null;/);
  assert.match(body, /hardKillTree\(s\.proc\.pid\)/);
  assert.match(body, /this\.sessions\.clear\(\);/);
  assert.doesNotMatch(body, /s\.proc\.kill\(|ensureKilled\(|setTimeout/, 'no SIGHUP-and-wait on the exit path');
  assert.match(src('src/main/procKill.ts'), /try \{ process\.kill\(-pid, 'SIGKILL'\); \}/, 'hardKillTree is a synchronous process-group SIGKILL on POSIX');
});

test('t562r: index.ts wires the hard path into the exit log (kill the PTYs, then release the lock), and releaseLock is idempotent', () => {
  const idx = src('src/main/index.ts');
  assert.match(idx, /onPlatformExit: platformExitHardPath\(\{\n\s+killPtys: \(\) => ptyManager\.killAllSync\(\),\n\s+releaseLock: \(\) => hive\.releaseLock\(\)\n\s+\}\)/);
  assert.match(src('src/main/hive.ts'), /releaseLock\(\): void \{\n[^\n]*\n\s+if \(this\._lockHeldPid === null\) return;/, 'a second release is a no-op');
});
