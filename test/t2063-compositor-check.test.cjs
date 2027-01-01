'use strict';

/**
 * t-2063 (god's exact instruction): prove the compositor-socket detector
 * itself works — on REAL sockets, in the REAL cross-process shape a real
 * compositor connection has — before trusting it to gate any real Electron
 * launch.
 *
 * Kelly's round-1 review (G1): the first version's "positive" tests planted
 * symlinks pointing at literal path strings, a shape the kernel never
 * produces for a real socket fd. Fixed to resolve via /proc/<pid>/net/unix.
 *
 * Kelly's round-2 review (G1', blocking): that fix's own tests still put
 * the server and the client in the SAME process, so a connecting client's
 * own (pathless) socket entry was never exercised — the exact shape a real
 * Electron (client) -> Xorg/Wayland (server, a DIFFERENT process) connection
 * has. Every "real socket" test below now puts the server in THIS process
 * and the client in a spawned CHILD process, and runs the detector on the
 * CHILD's pid — matching her probe (kp/sockfd2.cjs / sockfd3.cjs) exactly.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { compositorSocketOf, COMPOSITOR_SOCKET, openSocketInodes, parseSsUnix, resolvedPathOf } = require('./fixtures/t2063-compositor-check.cjs');

/** Listens in THIS process at `sockPath` (or, with `abstract: true`, at the Linux abstract name `sockPath`), then
 *  spawns a CHILD node process that connects to it and prints "up" once connected — the real cross-process shape
 *  a compositor connection has (Electron is the client, Xorg/Wayland is a DIFFERENT process). Resolves once the
 *  child reports it is connected, with the child's pid for the caller to run the detector on. */
function realCrossProcessSocket(sockPath, { abstract = false } = {}) {
  const addr = abstract ? `\0${sockPath}` : sockPath;
  if (!abstract) { try { fs.unlinkSync(sockPath); } catch { /* not there */ } }
  return new Promise((resolve, reject) => {
    const srv = net.createServer(() => {});
    srv.on('error', reject);
    srv.listen(addr, () => {
      const child = spawn(process.execPath, ['-e', `require('net').connect(${JSON.stringify(addr)}, () => console.log('up')); setTimeout(() => {}, 15000);`], { stdio: ['ignore', 'pipe', 'inherit'] });
      child.once('error', reject);
      child.stdout.once('data', () => resolve({ srv, child }));
    });
  });
}

function closeCrossProcess({ srv, child }) {
  try { child.kill('SIGKILL'); } catch { /* gone */ }
  srv.close();
}

const WIN32_NO_UNIX_SOCKETS = process.platform === 'win32'
  ? 'real X11/Wayland unix-domain sockets do not exist on Windows (t-2154)'
  : false;

test('t-2063: a real, harmless background process has no compositor socket (negative, real pid)',
  { skip: WIN32_NO_UNIX_SOCKETS }, async () => {
  const child = spawn('sleep', ['5']);
  await new Promise((r) => child.once('spawn', r));
  try {
    assert.equal(compositorSocketOf(child.pid), false);
  } finally {
    child.kill();
  }
});

test('t-2063 G1’: a REAL cross-process client connected to a .X11-unix/X<n>-shaped server is detected (the real shape: Electron is the client, Xorg is a different process)',
  { skip: WIN32_NO_UNIX_SOCKETS }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-realsock-'));
  const sockPath = path.join(dir, '.X11-unix', 'X9');
  fs.mkdirSync(path.dirname(sockPath), { recursive: true });
  const pair = await realCrossProcessSocket(sockPath);
  try {
    const found = compositorSocketOf(pair.child.pid, '/proc');
    assert.equal(found, sockPath, 'the detector must resolve the CLIENT’s socket through its PEER (the server’s bound path), not its own (pathless) line');
  } finally {
    closeCrossProcess(pair);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('t-2063 G1’: a REAL cross-process client connected to an abstract wayland-shaped server is detected',
  { skip: WIN32_NO_UNIX_SOCKETS }, async () => {
  const name = `t2063-abstract-${process.pid}/wayland-3`;
  const pair = await realCrossProcessSocket(name, { abstract: true });
  try {
    const found = compositorSocketOf(pair.child.pid, '/proc');
    assert.ok(found, 'an abstract wayland-shaped socket, reached as a client, must be found');
    assert.match(found, /wayland-3$/, `found ${JSON.stringify(found)}`);
  } finally {
    closeCrossProcess(pair);
  }
});

test('t-2063 G1’ mutant: dropping the peer-resolution step misses the exact cross-process case the fix exists for',
  { skip: WIN32_NO_UNIX_SOCKETS }, async () => {
  // The precise shape of the G1' bug: checking only a socket's OWN line (ss's local-address column), never its
  // peer's -- which is exactly what the client's own line can never show (it has no bound path of its own).
  function buggyOwnLineOnly(byInode, inode) {
    const self = byInode.get(inode);
    return self && self.localAddr !== '*' ? self.localAddr : undefined;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-realsock-'));
  const sockPath = path.join(dir, '.X11-unix', 'X9');
  fs.mkdirSync(path.dirname(sockPath), { recursive: true });
  const pair = await realCrossProcessSocket(sockPath);
  try {
    const { execFileSync } = require('node:child_process');
    const inodes = openSocketInodes('/proc', pair.child.pid);
    const byInode = parseSsUnix(execFileSync('ss', ['-xpn'], { encoding: 'utf8' }));
    const buggyFound = [...inodes].map((i) => buggyOwnLineOnly(byInode, i)).find(Boolean);
    assert.equal(buggyFound, undefined, 'the bug: checking only the client’s own line can never find a path');
    const fixedFound = compositorSocketOf(pair.child.pid, '/proc');
    assert.equal(fixedFound, sockPath, 'the fix: resolved through the peer');
  } finally {
    closeCrossProcess(pair);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('t-2063 G1’: ss missing or failing is "cannot prove" (null), never "safe"', () => {
  const throwingRunSs = () => { throw new Error('ENOENT: ss not found (simulated)'); };
  // A real pid (this process) with sockets open, but `ss` itself unavailable.
  assert.equal(compositorSocketOf(process.pid, '/proc', throwingRunSs), null);
});

test('t-2063: an unreadable/gone pid returns null, NEVER false — "cannot prove" must not read as "safe"', () => {
  assert.equal(compositorSocketOf('999999999'), null);
});

test('t-2063 control: a REAL cross-process connection to an unrelated path (not X11/Wayland-shaped) is NOT flagged',
  { skip: WIN32_NO_UNIX_SOCKETS }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-realsock-'));
  const sockPath = path.join(dir, 'some-other.sock');
  const pair = await realCrossProcessSocket(sockPath);
  try {
    assert.equal(compositorSocketOf(pair.child.pid, '/proc'), false);
  } finally {
    closeCrossProcess(pair);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('t-2063: COMPOSITOR_SOCKET regex itself — X11 and wayland shapes match, an unrelated one does not', () => {
  assert.ok(COMPOSITOR_SOCKET.test('/tmp/.X11-unix/X1'));
  assert.ok(COMPOSITOR_SOCKET.test('@/tmp/.X11-unix/X1'), 'a leading @ (abstract) must not block the suffix match');
  assert.ok(COMPOSITOR_SOCKET.test('/run/user/1000/wayland-0'));
  assert.ok(!COMPOSITOR_SOCKET.test('/run/user/1000/some-other.sock'));
});

test('t-2063: parseSsUnix + resolvedPathOf resolve a synthetic peer pair correctly, including the unresolved shapes', () => {
  const ss = [
    'Netid State      Recv-Q Send-Q   Local Address:Port                   Peer Address:Port   Process',
    'u_str ESTAB      0      0        /tmp/.X11-unix/X9      100                  * 101        users:(("Xorg",pid=1,fd=5))',
    'u_str ESTAB      0      0        *                      101                  * 100        users:(("electron",pid=2,fd=7))',
    'u_str ESTAB      0      0        *                      200                  * 201        users:(("something",pid=3,fd=9))',
  ].join('\n');
  const byInode = parseSsUnix(ss);
  assert.equal(resolvedPathOf(byInode, '100'), '/tmp/.X11-unix/X9', 'the server’s own inode resolves directly');
  assert.equal(resolvedPathOf(byInode, '101'), '/tmp/.X11-unix/X9', 'the client’s inode resolves through its peer');
  assert.equal(resolvedPathOf(byInode, '200'), undefined, 'both ends pathless (peer 201 unknown to this output) resolves to nothing');
  assert.equal(resolvedPathOf(byInode, '999999'), undefined, 'an unknown inode resolves to nothing');
});
