'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { writeScreenCapture } = loadTs('src/main/screenCapture.ts');

function tmpAgentDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 't2160-screen-'));
}

test('writeScreenCapture: writes a headed, classified, sanitized screen.txt', () => {
  const dir = tmpAgentDir();
  const raw = "You've hit your usage limit. Upgrade to Pro or try again at Oct 9th, 2026 7:43 PM.\nsk-ant-abcdefghijklmnopqrstuvwxyz\n";
  const now = Date.UTC(2026, 9, 5, 10, 0, 0);
  const result = writeScreenCapture(dir, 'breaker', raw, now);

  assert.equal(result.reason, 'usage-limit');
  assert.equal(result.trigger, 'breaker');
  assert.equal(result.capturedAt, now);
  assert.equal(result.resetAt, new Date(2026, 9, 9, 19, 43).getTime());

  const written = fs.readFileSync(path.join(dir, 'screen.txt'), 'utf8');
  assert.match(written, /^# screen-capture 2026-10-05T10:00:00\.000Z trigger=breaker reason=usage-limit\n\n/);
  assert.match(written, /You've hit your usage limit/);
  assert.doesNotMatch(written, /sk-ant-abcdefghijklmnopqrstuvwxyz/, 'a real-shaped API key must never survive into the on-disk capture');
  assert.match(written, /\[redacted\]/);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('writeScreenCapture: creates the agent dir if it does not exist yet', () => {
  const parent = tmpAgentDir();
  const dir = path.join(parent, 'nested', 'agent-dir');
  writeScreenCapture(dir, 'worker-exit', 'plain output, nothing special', Date.now());
  assert.equal(fs.existsSync(path.join(dir, 'screen.txt')), true);
  fs.rmSync(parent, { recursive: true, force: true });
});

test('writeScreenCapture: strips ANSI before classifying and writing (screenText)', () => {
  const dir = tmpAgentDir();
  // ESC[31m.. is a real ANSI color sequence; the literal phrase must still classify
  // correctly and land in the file with the escape codes gone.
  const raw = '\x1b[31mNot logged in \xb7 Please run /login\x1b[0m';
  const result = writeScreenCapture(dir, 'on-demand', raw, Date.now());
  assert.equal(result.reason, 'login-required');
  const written = fs.readFileSync(path.join(dir, 'screen.txt'), 'utf8');
  assert.equal(written.includes('\x1b['), false, 'ANSI escapes must not survive into screen.txt');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('writeScreenCapture: overwrites the previous screen.txt atomically (no half-written leftovers)', () => {
  const dir = tmpAgentDir();
  writeScreenCapture(dir, 'breaker', 'first capture: usage limit reached', Date.now());
  writeScreenCapture(dir, 'wedged', 'second capture: Not logged in, Please run /login', Date.now());
  const written = fs.readFileSync(path.join(dir, 'screen.txt'), 'utf8');
  assert.match(written, /trigger=wedged/);
  assert.equal(written.includes('first capture'), false);
  fs.rmSync(dir, { recursive: true, force: true });
});
