'use strict';

/**
 * t-556a fix (Kelly's block on 3f772df):
 *   B1: the suppressed count was written only when a LATER line opened a new window, so a
 *       renderer that flooded errors and then went quiet (the stalled boot this is for)
 *       never said how much it hid. Now the count is flushed at the window's end.
 *   B2: the voice actions log their raw args and spoken text on purpose
 *       (realtime/actions.ts '[realtime-action]' lines), which can carry a dictated
 *       message. Those lines stay in devtools and never reach the run log.
 *
 * NOT PROVEN: a real flood in a real window.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const R = loadTs('src/main/rendererConsole.ts');

function forwarder() {
  const lines = [];
  const timers = [];
  let t = 1000;
  const fwd = R.createConsoleForwarder((l) => lines.push(l), () => t, (fn, ms) => timers.push({ fn, ms }));
  return { fwd, lines, timers, advance: (ms) => { t += ms; }, fire: () => timers.splice(0).forEach((x) => x.fn()) };
}

test('B1: a flood that then stops still reports what it hid, at the window end', () => {
  const f = forwarder();
  for (let i = 0; i < R.MAX_LINES + 5; i++) f.fwd('error', `e${i}`);
  assert.equal(f.lines.length, R.MAX_LINES);
  assert.equal(f.timers.length, 1, 'one flush scheduled, at the first suppressed line');
  assert.ok(f.timers[0].ms > 0 && f.timers[0].ms <= R.WINDOW_MS);
  // silence: no further line ever arrives
  f.advance(R.WINDOW_MS);
  f.fire();
  assert.equal(f.lines.at(-1), '[renderer] 5 more console lines suppressed');
  // a later line opens a new window and does not report the same lines twice
  f.fwd('error', 'later');
  assert.equal(f.lines.filter((l) => l.includes('suppressed')).length, 1);
  assert.equal(f.lines.at(-1), '[renderer:error] later');
});

test('B2: the voice actions\' lines never reach the run log; other lines still do', () => {
  const f = forwarder();
  f.fwd('warning', '[realtime-action] verb=send_message rejected: Tell Pam the numbers [object Object]');
  f.fwd('error', '[realtime-action] confirm threw: Error: nope [object Object]');
  f.fwd('error', 'a normal renderer error');
  assert.deepEqual(f.lines, ['[renderer:error] a normal renderer error']);
});

test('the flush timer never keeps a quitting app alive (pin)', () => {
  assert.match(code('src/main/rendererConsole.ts'), /setTimeout\(fn, ms\)\.unref\?\.\(\)/);
});
