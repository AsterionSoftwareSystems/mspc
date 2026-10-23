'use strict';

/**
 * t-2063 (god's exact instruction): prove the compositor-socket detector
 * itself works — on REAL sockets, not planted symlinks — before trusting it
 * to gate any real Electron launch.
 *
 * Kelly's review (G1, blocking): the first version's "positive" tests
 * planted symlinks pointing at literal path strings, a shape the kernel
 * never produces for a real socket fd (`readlink` on one is always
 * `socket:[<inode>]`). That let a completely inert detector pass its own
 * tests. Every positive test here now connects a REAL unix domain socket
 * and checks the running process's own, real `/proc`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { compositorSocketOf, COMPOSITOR_SOCKET, openSocketInodes } = require('./fixtures/t2063-compositor-check.cjs');

/** Listens and connects a REAL unix domain socket at `sockPath` (or, with `abstract: true`, at the Linux abstract
 *  name `sockPath` with no filesystem entry), both ends in THIS process, and resolves once connected. The caller
 *  gets both ends back so it can close them; the connecting end's fd is what every test here inspects via
 *  `process.pid` — exactly what a real compositor connection looks like from the inside. */
function realUnixSocket(sockPath, { abstract = false } = {}) {
  const addr = abstract ? `\0${sockPath}` : sockPath;
  if (!abstract) { try { fs.unlinkSync(sockPath); } catch { /* not there */ } }
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen({ path: addr }, () => {
      const client = net.createConnection({ path: addr }, () => resolve({ srv, client }));
      client.on('error', reject);
    });
  });
}

function closeSocket({ srv, client }) {
  client.destroy();
  srv.close();
}

test('t-2063: a real, harmless background process has no compositor socket (negative, real pid)', async () => {
  const child = spawn('sleep', ['5']);
  await new Promise((r) => child.once('spawn', r));
  try {
    assert.equal(compositorSocketOf(child.pid), false);
  } finally {
    child.kill();
  }
});

test('t-2063 G1: a REAL connected socket at a .X11-unix/X<n>-shaped path is detected', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-realsock-'));
  const sockPath = path.join(dir, '.X11-unix', 'X9');
  fs.mkdirSync(path.dirname(sockPath), { recursive: true });
  const pair = await realUnixSocket(sockPath);
  try {
    const found = compositorSocketOf(process.pid, '/proc');
    assert.equal(found, sockPath, 'the detector must resolve the client fd through /proc/<pid>/net/unix, not readlink');
  } finally {
    closeSocket(pair);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('t-2063 G1: a REAL connected ABSTRACT socket named like a wayland display is detected', async () => {
  const name = `t2063-abstract-${process.pid}/wayland-3`;
  const pair = await realUnixSocket(name, { abstract: true });
  try {
    const found = compositorSocketOf(process.pid, '/proc');
    assert.ok(found, 'an abstract wayland-shaped socket must be found');
    assert.match(found, /wayland-3$/, `found ${JSON.stringify(found)} — the kernel's trailing @-padding on abstract names must be stripped first`);
  } finally {
    closeSocket(pair);
  }
});

test('t-2063 G1 mutant: reverting to readlink-only (the original bug) must miss the same real socket', async () => {
  // The exact shape of the bug this fixed: matching readlink's OWN output against the regex, which for a real
  // socket fd is always `socket:[<inode>]` and can never match `.X11-unix/X\d+$`.
  function buggyReadlinkOnly(pid, procDir) {
    const fds = fs.readdirSync(path.join(procDir, String(pid), 'fd'));
    for (const fd of fds) {
      let target;
      try { target = fs.readlinkSync(path.join(procDir, String(pid), 'fd', fd)); } catch { continue; }
      if (COMPOSITOR_SOCKET.test(target)) return target;
    }
    return false;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-realsock-'));
  const sockPath = path.join(dir, '.X11-unix', 'X9');
  fs.mkdirSync(path.dirname(sockPath), { recursive: true });
  const pair = await realUnixSocket(sockPath);
  try {
    assert.equal(buggyReadlinkOnly(process.pid, '/proc'), false, 'the bug: readlink-only can never see a real socket path');
    assert.equal(compositorSocketOf(process.pid, '/proc'), sockPath, 'the fix: the same real socket, found');
  } finally {
    closeSocket(pair);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('t-2063: an unreadable/gone pid returns null, NEVER false — "cannot prove" must not read as "safe"', () => {
  assert.equal(compositorSocketOf('999999999'), null);
});

test('t-2063 control: a REAL connected socket at an unrelated path (not X11/Wayland-shaped) is NOT flagged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-realsock-'));
  const sockPath = path.join(dir, 'some-other.sock');
  const pair = await realUnixSocket(sockPath);
  try {
    assert.equal(compositorSocketOf(process.pid, '/proc'), false);
  } finally {
    closeSocket(pair);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('t-2063: COMPOSITOR_SOCKET regex itself — X11 and wayland shapes match, an unrelated one does not', () => {
  assert.ok(COMPOSITOR_SOCKET.test('/tmp/.X11-unix/X1'));
  assert.ok(COMPOSITOR_SOCKET.test('@/tmp/.X11-unix/X1'), 'a leading @ (abstract) must not block the suffix match');
  assert.ok(COMPOSITOR_SOCKET.test('/run/user/1000/wayland-0'));
  assert.ok(!COMPOSITOR_SOCKET.test('/run/user/1000/some-other.sock'));
});

test('t-2063: openSocketInodes only collects socket: fds, by inode, never a path-shaped target', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-realsock-'));
  const sockPath = path.join(dir, 'plain.sock');
  const pair = await realUnixSocket(sockPath);
  try {
    const inodes = openSocketInodes('/proc', process.pid);
    assert.ok(inodes.size > 0, 'this process has at least one open socket fd right now');
    for (const i of inodes) assert.match(i, /^\d+$/, 'every collected id must be a bare inode number');
  } finally {
    closeSocket(pair);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
