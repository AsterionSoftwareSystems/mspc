'use strict';

/**
 * t-593b (Kelly's BLOCK on d95f14d): god's ONE-SHOT boot prompts must survive a boot
 * that races Claude Code's "Configuration error" dialog.
 *
 * The submit blocker (t-593b) correctly refuses to type onto that dialog — outcome
 * 'blocked', nothing typed — but the boot chain used to `await submitToPty` and ignore
 * the outcome, so /remote-control (every boot) and the orientation (fresh boots) were
 * DROPPED, and pty.ts's restarter brought claude back with none of them. submitBootPrompts
 * re-sends each refused prompt, in order, once it actually lands (after the restarter
 * clears the dialog), each exactly once.
 *
 * The helper is pure, so it loads without React/xterm; the boot chain (useHive.ts) is a
 * hook, checked by a source assert.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const { submitBootPrompts } = loadTs('src/renderer/src/hooks/queueDelivery.ts');

const noSleep = async () => {};
const opts = (over = {}) => ({ attempts: 25, retryMs: 1, sleep: noSleep, cancelled: () => false, ...over });

test('t593b: the dialog on screen at boot -> NOTHING is typed; once it clears, each prompt is typed EXACTLY ONCE, in order', async () => {
  const prompts = [{ text: '/remote-control Michael', settleMs: 1500 }, { text: 'SEED' }, { text: 'ORIENT' }];
  let dialogUp = true;             // Claude Code's "Configuration error" is on screen
  const typed = [];                // what actually reached the pty (a submit that was NOT blocked)
  const submit = async (p) => {
    if (dialogUp) return { outcome: 'blocked', typed: false }; // the blocker refuses it, nothing typed
    typed.push(p.text);
    return { outcome: p.text.startsWith('/') ? 'unverified' : 'submitted' };
  };
  // The restarter clears the dialog after a couple of retry waits.
  let waits = 0;
  const sleep = async () => { if (++waits >= 2) dialogUp = false; };

  await submitBootPrompts(prompts, submit, opts({ sleep }));

  assert.deepEqual(typed, ['/remote-control Michael', 'SEED', 'ORIENT'], 'each prompt typed once, in order, after the dialog cleared');
});

test('t593b: with no dialog, every prompt goes straight in, once, in order (no behaviour change)', async () => {
  const typed = [];
  await submitBootPrompts(
    [{ text: 'A' }, { text: 'B' }],
    async (p) => { typed.push(p.text); return { outcome: 'submitted' }; },
    opts()
  );
  assert.deepEqual(typed, ['A', 'B']);
});

test('t593b: a prompt refused with text ALREADY typed (typed:true) is NOT retried — no duplicate', async () => {
  let calls = 0;
  await submitBootPrompts(
    [{ text: 'A' }],
    async () => { calls++; return { outcome: 'blocked', typed: true }; },
    opts()
  );
  assert.equal(calls, 1, 'blocked-with-typed is left as-is, never re-sent (retyping would duplicate)');
});

test('t593b: any non-blocked outcome (submitted / unverified / unsubmitted) moves on immediately', async () => {
  for (const outcome of ['submitted', 'unverified', 'unsubmitted']) {
    let calls = 0;
    await submitBootPrompts([{ text: 'A' }], async () => { calls++; return { outcome }; }, opts());
    assert.equal(calls, 1, `${outcome}: submitted once, not retried`);
  }
});

test('t593b: it is BOUNDED — a permanently-blocked prompt gives up after `attempts`, does not block the rest, and never spins', async () => {
  const calls = { A: 0, B: 0 };
  await submitBootPrompts(
    [{ text: 'A' }, { text: 'B' }],
    async (p) => { calls[p.text]++; return { outcome: 'blocked', typed: false }; },
    opts({ attempts: 4 })
  );
  assert.equal(calls.A, 4, 'A tried exactly `attempts` times, then given up');
  assert.equal(calls.B, 4, 'B still gets its own bounded run — one stuck prompt does not starve the next');
});

test('t593b: cancelled() (teardown) stops the sequence immediately', async () => {
  let calls = 0;
  await submitBootPrompts(
    [{ text: 'A' }, { text: 'B' }],
    async () => { calls++; return { outcome: 'blocked', typed: false }; },
    opts({ cancelled: () => true })
  );
  assert.equal(calls, 0, 'nothing is submitted once cancelled');
});

test('t593b: a submit that throws (the restarter gave up and the pty died) propagates out, ending the sequence', async () => {
  await assert.rejects(
    submitBootPrompts([{ text: 'A' }, { text: 'B' }], async () => { throw new Error('no pty'); }, opts()),
    /no pty/
  );
});

test('t593b wiring: the god boot chain builds the ordered prompt list and drives it through submitBootPrompts', () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  // /remote-control always; the seed and orientation only on a FRESH (non-resumed) god.
  assert.match(hive, /if \(remoteCommand\) bootPrompts\.push\(\{ text: remoteCommand, settleMs: REMOTE_CONTROL_SETTLE_MS \}\);/);
  assert.match(hive, /if \(!resumedGod\) \{\s*if \(res\.seedPrompt\) bootPrompts\.push\(\{ text: res\.seedPrompt \}\);\s*bootPrompts\.push\(\{ text: INITIAL_GOD_PROMPT \}\);/);
  assert.match(hive, /await submitBootPrompts\(\s*bootPrompts,\s*\(p\) => submitToPty\(GOD_PTY, p\.text, godProvider, p\.settleMs\)/);
  assert.match(hive, /cancelled: \(\) => cancelled/);
  // The old fire-and-forget awaits that ignored the 'blocked' outcome are gone.
  assert.doesNotMatch(hive, /await submitToPty\(GOD_PTY, INITIAL_GOD_PROMPT, godProvider\)/);
});
