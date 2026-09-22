'use strict';

/**
 * t-792 (B) — the second wake reason: a worker that holds an open card and went quiet.
 *
 * The starvation Jim measured (t-791): the hive wakes a worker for exactly ONE reason,
 * unread mail, and never re-enters it at Stop. Claude workers hid that gap because Claude
 * Code's own prompt forbids ending a turn with work still owed; Codex's built-in prompt
 * says the opposite — stop the turn and ask for direction. So a Codex turn that ends at a
 * checkpoint sits forever, because `decide` skips any worker whose inbox is empty and an
 * idle worker's inbox is exactly what is empty.
 *
 * The fix is provider-agnostic on purpose: the plumbing was never the difference, and any
 * provider can end a turn early.
 *
 * These tests drive the real `WorkerWakeWatchdog`. The safety guards are NOT re-asserted
 * here one by one — `worker-wake.test.cjs` owns those for the mail path and this reason
 * reuses the same private `screenReady`. What IS asserted here is that the reuse actually
 * happened: a few representative guards are checked through the NEW entry point, because a
 * second wake reason that quietly skipped them would be a watchdog that types into a
 * mid-turn terminal or over a permission prompt.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  WorkerWakeWatchdog,
  WORKER_WAKE_ASSIGNED_NUDGE,
  WORKER_WAKE_IDLE_MS,
  WORKER_WAKE_BOOT_GRACE_MS,
  WORKER_WAKE_COOLDOWN_MS,
  WORKER_WAKE_ASSIGNED_COOLDOWN_MS,
  WORKER_WAKE_HITL_REARM_MS
} = loadTs('src/main/workerWake.ts');

/** An idle worker with an EMPTY inbox that holds a card — the starved shape. */
function starved(overrides = {}) {
  return {
    agentId: 'toby',
    ptyId: 'pty-toby',
    lastOutputAt: 100_000,
    inboxCount: 0,
    assignedDoing: true,
    autoDeliveryPaused: false,
    paused: false,
    halted: false,
    ...overrides
  };
}

const IDLE_NOW = 200_000;
const idleAt = (now, over = {}) => starved({ lastOutputAt: now - WORKER_WAKE_IDLE_MS - 1, ...over });

/** A watchdog past its boot grace, ready to nudge. */
function ready() {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-toby', 0);
  return w;
}

/* ───────────────────────────── the case itself ───────────────────────────── */

test('t792-B: THE CASE — an idle worker holding a card in doing is woken, with an EMPTY inbox', () => {
  // This is the exact state Toby sat in: alive, turning, hooks firing, inbox empty,
  // card open. `decide` skips him forever because inboxCount <= 0.
  const w = ready();
  assert.deepEqual(w.decide([idleAt(IDLE_NOW)], IDLE_NOW), [],
    'the mail path cannot see him — that is the starvation');
  assert.deepEqual(w.decideAssigned([idleAt(IDLE_NOW)], IDLE_NOW), ['toby'],
    'and this is the reason that can');
});

test('t792-B (positive control): an idle worker with NO card is left alone', () => {
  // Without this, a watchdog that woke everybody would pass the test above.
  const w = ready();
  assert.deepEqual(w.decideAssigned([idleAt(IDLE_NOW, { assignedDoing: false })], IDLE_NOW), [],
    'idle is not by itself a reason to type at someone');
  assert.deepEqual(w.decideAssigned([idleAt(IDLE_NOW, { assignedDoing: undefined })], IDLE_NOW), [],
    'and an absent fact is not a truthy one');
});

test('t792-B: the two reasons are DISJOINT — mail wins, and never both in one beat', () => {
  // Precedence lives in the decision, not in the caller, so a test can hold it. Mail is
  // the more specific signal: it has a payload to act on.
  const w = ready();
  const withMail = idleAt(IDLE_NOW, { inboxCount: 2 });

  assert.deepEqual(w.decideAssigned([withMail], IDLE_NOW), [],
    'a worker with mail is the mail pass’s business');
  assert.deepEqual(w.decide([withMail], IDLE_NOW), ['toby'],
    'and the mail pass still has him');
});

/* ─────────────────── the cooldown, and why it is its own ─────────────────── */

test('t792-B: a second card nudge waits the full 15 minutes', () => {
  const w = ready();
  assert.deepEqual(w.decideAssigned([idleAt(IDLE_NOW)], IDLE_NOW), ['toby']);

  const almost = IDLE_NOW + WORKER_WAKE_ASSIGNED_COOLDOWN_MS - 1;
  assert.deepEqual(w.decideAssigned([idleAt(almost)], almost), [],
    'a standing condition must not be re-typed at the mail cadence');

  const after = IDLE_NOW + WORKER_WAKE_ASSIGNED_COOLDOWN_MS + 1;
  assert.deepEqual(w.decideAssigned([idleAt(after)], after), ['toby'],
    'but it does come back — an open card is still open');
});

test('t792-B: the card cooldown is much longer than the mail cooldown', () => {
  // Not a style assertion: at the mail cadence this would type into a worker every
  // minute for as long as the card stays open.
  assert.ok(WORKER_WAKE_ASSIGNED_COOLDOWN_MS > WORKER_WAKE_COOLDOWN_MS * 5,
    `${WORKER_WAKE_ASSIGNED_COOLDOWN_MS} must be far above the mail cooldown ${WORKER_WAKE_COOLDOWN_MS}`);
});

test('t792-B: THE COOLDOWNS ARE SEPARATE — neither reason can silence the other', () => {
  // The design property worth a test of its own. With one shared map, a mail nudge would
  // eat the card nudge's budget and vice versa: a worker being mailed regularly would
  // never be told to continue its card, which is the starvation wearing a hat.
  const w = ready();

  // A mail nudge lands, stamping the MAIL cooldown.
  assert.deepEqual(w.decide([idleAt(IDLE_NOW, { inboxCount: 1 })], IDLE_NOW), ['toby']);

  // Immediately after, with the mail drained, the card nudge is still available.
  assert.deepEqual(w.decideAssigned([idleAt(IDLE_NOW)], IDLE_NOW), ['toby'],
    'the mail nudge did not spend the card budget');

  // And the reverse: the card nudge just fired, mail arrives, the mail nudge still goes.
  const soon = IDLE_NOW + WORKER_WAKE_COOLDOWN_MS + 1;
  assert.deepEqual(w.decide([idleAt(soon, { inboxCount: 1 })], soon), ['toby'],
    'the card nudge did not spend the mail budget');
  assert.deepEqual(w.decideAssigned([idleAt(soon)], soon), [],
    'while the card cooldown itself is still correctly held');
});

/* ───────── the shared guards, checked THROUGH the new entry point ───────── */

test('t792-B: a mid-turn worker is never typed into, card or no card', () => {
  const w = ready();
  const midTurn = starved({ lastOutputAt: IDLE_NOW - 1 });
  assert.deepEqual(w.decideAssigned([midTurn], IDLE_NOW), [],
    'still producing output — typing here corrupts a live turn');
});

test('t792-B: a worker the human is mid-decision on is never typed into', () => {
  // The HITL re-arm. A Codex worker that stopped to ask something is the very shape this
  // reason fires on, so skipping this guard would type over the human's prompt.
  const w = ready();
  w.noteHook('toby', 'Notification', 'Claude needs your permission to run rm', IDLE_NOW - 1000);
  assert.deepEqual(w.decideAssigned([idleAt(IDLE_NOW)], IDLE_NOW), []);

  const after = IDLE_NOW + WORKER_WAKE_HITL_REARM_MS;
  assert.deepEqual(w.decideAssigned([idleAt(after)], after), ['toby'],
    'and it releases once the re-arm expires');
});

test('t792-B: paused / halted / delivery-paused all still stop it', () => {
  const w = ready();
  for (const flag of ['paused', 'halted', 'autoDeliveryPaused']) {
    assert.deepEqual(w.decideAssigned([idleAt(IDLE_NOW, { [flag]: true })], IDLE_NOW), [],
      `${flag} must stop the card nudge exactly as it stops the mail nudge`);
  }
});

test('t792-B: the boot sequence is left alone', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-toby', IDLE_NOW - 1);
  assert.deepEqual(w.decideAssigned([idleAt(IDLE_NOW)], IDLE_NOW), [],
    'a booting agent has not had a turn to leave a card in');

  const after = IDLE_NOW + WORKER_WAKE_BOOT_GRACE_MS;
  assert.deepEqual(w.decideAssigned([idleAt(after)], after), ['toby']);
});

test('t792-B: an unsubmitted nudge still on the prompt is never stacked on', () => {
  // t-591b's rule. 1,277 re-nudges of one message id is the reason it exists.
  const w = ready();
  w.noteUnsubmitted('toby', IDLE_NOW - 1);
  assert.deepEqual(w.decideAssigned([idleAt(IDLE_NOW)], IDLE_NOW), []);
});

test('t792-B: a worker with no terminal, and god, are never candidates', () => {
  const w = ready();
  assert.deepEqual(w.decideAssigned([idleAt(IDLE_NOW, { ptyId: undefined })], IDLE_NOW), []);
  assert.deepEqual(w.decideAssigned([idleAt(IDLE_NOW, { isGod: true })], IDLE_NOW), [],
    'god has its own heartbeat; this watchdog is the worker-side counterpart');
});

test('t792-B: forgetting an agent clears its card cooldown too', () => {
  // A new PTY is a new screen: the old cooldown must not keep the new one silent.
  const w = ready();
  assert.deepEqual(w.decideAssigned([idleAt(IDLE_NOW)], IDLE_NOW), ['toby']);
  assert.deepEqual(w.decideAssigned([idleAt(IDLE_NOW)], IDLE_NOW), [], 'held by the cooldown');

  w.forget('toby');
  w.noteSpawn('pty-toby', 0);
  assert.deepEqual(w.decideAssigned([idleAt(IDLE_NOW)], IDLE_NOW), ['toby'],
    'after forget, the fresh screen can be woken');
});

/* ─────────────────────────────── the wording ─────────────────────────────── */

test('t792-B: the card nudge does not tell an empty inbox to read itself', () => {
  // A worker woken for this reason has NO mail. Sending it the inbox nudge would walk it
  // to an empty directory and stop it again — the starvation with an extra step.
  assert.ok(!/inbox message/i.test(WORKER_WAKE_ASSIGNED_NUDGE),
    'this is not an inbox nudge and must not read like one');
  assert.match(WORKER_WAKE_ASSIGNED_NUDGE, /doing/,
    'it names the condition that woke the worker');
  assert.match(WORKER_WAKE_ASSIGNED_NUDGE, /blocked/i,
    'and gives a legitimately-blocked worker a way out other than being asked again');
});

/* ═════════════════ t-792 (C): the Codex reasoning-effort seed ═════════════════ */

/**
 * Jim measured Toby's live turns at `reasoning_effort=low` — Codex's default, because the
 * config.toml the hive seeds never set one. Shallower turns end sooner, which feeds the same
 * starvation (B) catches after the fact.
 *
 * Two things make writing this key delicate, and both are invisible from outside the helper,
 * which is exactly why it is a pure exported function rather than three lines inlined in
 * `installCodexHooks` where no test could reach them.
 */

const { seedReasoningEffort, CODEX_REASONING_EFFORT } = loadTs('src/main/hive.ts');

test('t792-C: the effort is a named constant, and it is not Codex’s shallow default', () => {
  assert.equal(CODEX_REASONING_EFFORT, 'high',
    'one place to tune it; `low` is the value Jim caught in the field');
});

test('t792-C: THE POSITIONAL TRAP — the key lands ABOVE the first table, not inside it', () => {
  // TOML is positional: a bare key written after `[[hooks.Stop]]` belongs to THAT TABLE.
  // Appending to the end of the file — which is what the rest of the seeding does, and so
  // the obvious thing to copy — would silently produce `hooks.Stop.model_reasoning_effort`
  // and change nothing about the model. The bug would be invisible: valid TOML, hooks still
  // working, turns still shallow.
  const config = 'model = "gpt-5.6"\n\n[[hooks.Stop]]\ncommand = "x"\n';
  const out = seedReasoningEffort(config, 'high');

  const keyAt = out.indexOf('model_reasoning_effort');
  const firstTableAt = out.indexOf('[[hooks.Stop]]');
  assert.ok(keyAt >= 0, 'the key is present');
  assert.ok(keyAt < firstTableAt,
    'and it precedes every table header, so it is a TOP-LEVEL key');
  assert.ok(out.includes('model = "gpt-5.6"'), 'the user’s own settings survive');
  assert.ok(out.includes('[[hooks.Stop]]'), 'and so does their table');
});

test('t792-C: THE DUPLICATE-KEY TRAP — an existing setting is REPLACED, never accompanied', () => {
  // Codex parses with Rust's `toml`, which rejects a table defining the same key twice. So
  // adding ours next to a user's existing one does not lose a race — it makes the WHOLE
  // config unparseable and takes the hook bridge down with it. That is strictly worse than
  // the shallow turns this is fixing.
  const config = 'model_reasoning_effort = "low"\nmodel = "gpt-5.6"\n';
  const out = seedReasoningEffort(config, 'high');

  assert.equal(out.match(/model_reasoning_effort/g).length, 1, 'exactly one definition');
  assert.match(out, /model_reasoning_effort = "high"/);
  assert.ok(!out.includes('"low"'), 'the old value is gone, not shadowed');
  assert.ok(out.includes('model = "gpt-5.6"'), 'and the neighbouring key is untouched');
});

test('t792-C: a setting inside a PROFILE is that profile’s business, left alone', () => {
  // Only the preamble is ours. Rewriting `[profiles.deep]` would be editing a user's
  // deliberate per-profile choice on the way past.
  const config = 'model = "gpt-5.6"\n\n[profiles.deep]\nmodel_reasoning_effort = "low"\n';
  const out = seedReasoningEffort(config, 'high');

  assert.match(out, /\[profiles\.deep\]\nmodel_reasoning_effort = "low"/,
    'the profile keeps its own value');
  assert.equal(out.match(/model_reasoning_effort/g).length, 2,
    'ours was added at the top rather than replacing theirs');
  assert.ok(out.indexOf('model_reasoning_effort = "high"') < out.indexOf('[profiles.deep]'));
});

test('t792-C: an empty or table-only config still gets a valid top-level key', () => {
  assert.match(seedReasoningEffort('', 'high'), /^model_reasoning_effort = "high"\n$/,
    'a fresh install has no user config at all');

  const tableFirst = seedReasoningEffort('[[hooks.Stop]]\ncommand = "x"\n', 'high');
  assert.ok(tableFirst.indexOf('model_reasoning_effort') < tableFirst.indexOf('[[hooks.Stop]]'),
    'a config that opens with a table still gets the key above it');
});

test('t792-C: a config with no trailing newline does not glue the key onto the last line', () => {
  // `model = "x"model_reasoning_effort = "high"` is not a key, it is a parse error.
  const out = seedReasoningEffort('model = "gpt-5.6"', 'high');
  assert.match(out, /model = "gpt-5\.6"\nmodel_reasoning_effort = "high"/);
});
