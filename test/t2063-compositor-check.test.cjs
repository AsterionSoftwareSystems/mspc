'use strict';

/**
 * t-2063 (god's exact instruction): prove the compositor-socket detector
 * itself works — a real, harmless process with no compositor fd (negative),
 * and synthetic /proc data for both Wayland and X11 sockets (positive) —
 * before trusting it to gate any real Electron launch.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { compositorSocketOf } = require('./fixtures/t2063-compositor-check.cjs');

test('t-2063: a real, harmless background process has no compositor socket (negative, real pid)', async () => {
  const child = spawn('sleep', ['5']);
  await new Promise((r) => child.once('spawn', r));
  try {
    assert.equal(compositorSocketOf(child.pid), false);
  } finally {
    child.kill();
  }
});

test('t-2063: a Wayland socket fd is detected (positive, synthetic /proc)', () => {
  const fakeProc = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-fakeproc-'));
  try {
    const fdDir = path.join(fakeProc, '12345', 'fd');
    fs.mkdirSync(fdDir, { recursive: true });
    fs.symlinkSync('/run/user/1000/wayland-0', path.join(fdDir, '3'));
    fs.symlinkSync('/dev/null', path.join(fdDir, '4'));
    assert.equal(compositorSocketOf('12345', fakeProc), '/run/user/1000/wayland-0');
  } finally {
    fs.rmSync(fakeProc, { recursive: true, force: true });
  }
});

test('t-2063: an X11 socket fd is detected (positive, synthetic /proc)', () => {
  const fakeProc = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-fakeproc-'));
  try {
    fs.mkdirSync(path.join(fakeProc, '12345', 'fd'), { recursive: true });
    fs.symlinkSync('/tmp/.X11-unix/X1', path.join(fakeProc, '12345', 'fd', '3'));
    assert.equal(compositorSocketOf('12345', fakeProc), '/tmp/.X11-unix/X1');
  } finally {
    fs.rmSync(fakeProc, { recursive: true, force: true });
  }
});

test('t-2063: an unreadable/gone pid returns null, NEVER false — "cannot prove" must not read as "safe"', () => {
  assert.equal(compositorSocketOf('999999999'), null);
});

test('t-2063 control: an unrelated socket path (not X11/Wayland-shaped) is NOT flagged', () => {
  const fakeProc = fs.mkdtempSync(path.join(os.tmpdir(), 't2063-fakeproc-'));
  try {
    fs.mkdirSync(path.join(fakeProc, '12345', 'fd'), { recursive: true });
    fs.symlinkSync('/tmp/some-other-socket', path.join(fakeProc, '12345', 'fd', '3'));
    assert.equal(compositorSocketOf('12345', fakeProc), false);
  } finally {
    fs.rmSync(fakeProc, { recursive: true, force: true });
  }
});
