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
const { decoyHome } = require('./helpers/decoy-home.cjs');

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

/* ═══════════ t-792 (D): telemetry — why god cannot see a Codex worker ═══════════ */

/**
 * Jim's second half: every usage/activity source the fleet snapshot reads is
 * Claude-Code-only (OTel export, `~/.claude/projects` transcripts, statusLine ticks), while
 * `registry.lastSeen` is a lifecycle stamp that is equally stale for every provider. So a
 * Codex worker mid-turn reads as zero tokens and no activity, and god cannot tell it apart
 * from a starved one — which is what made the starvation in (B) invisible for days.
 */

const { activitySecAgo } = loadTs('src/main/hooks.ts');
const { parseCodexUsage, readCodexUsage } = loadTs('src/main/codexUsage.ts');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/* ── D1: the provider-agnostic activity fallback ── */

test('t792-D1: THE CASE — no usage sample, but a hook arrived, so the agent is not "unknown"', () => {
  // The Codex row. `u` is undefined because both usage sources are Claude-only; the hook
  // bridge fired 40s ago and that is real evidence of life.
  assert.equal(activitySecAgo(undefined, 1_000_000 - 40_000, 1_000_000), 40);
});

test('t792-D1: a real usage sample still wins — the hook stamp is only a fallback', () => {
  // The hook is the weaker claim (alive), the sample is accounting. Preferring the hook
  // would make a Claude row jitter between two different notions of "active".
  assert.equal(activitySecAgo(1_000_000 - 5_000, 1_000_000 - 90_000, 1_000_000), 5,
    'the usage timestamp, not the older hook');
});

test('t792-D1: neither source = null, NOT zero', () => {
  // "I cannot tell" must stay distinguishable from "active 0 seconds ago". A 0 here is a
  // green light on a worker nobody has heard from.
  assert.equal(activitySecAgo(undefined, 0, 1_000_000), null);
});

test('t792-D1: a hook stamp is recorded for every provider that has a bridge', async (t) => {
  // Drives the REAL HookServer against a REAL HiveManager, the way the existing hook tests
  // do. A hand-rolled hive stub passed here at first and then threw inside noteUnknown —
  // the t546 lesson: a stub I wrote only proves my idea of the collaborator, and it drifts
  // silently. The subject is whether the PRODUCTION handler writes the stamp, so the
  // collaborator has to be the production one.
  const { HookServer } = loadTs('src/main/hooks.ts');
  const { HiveManager } = loadTs('src/main/hive.ts');

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't792-hive-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  decoyHome(t, 't792-home-'); // t-2112: the codex spawn below writes under homedir()/.codex
  const hive = new HiveManager(() => home);
  // A CODEX worker on purpose: this whole fallback exists because Codex has no usage source.
  await hive.ensureAgent({ id: 'toby', name: 'Toby', provider: 'codex', cwd: home });
  const server = new HookServer(hive, () => ({ send: () => {} }), () => ({}));

  assert.equal(server.lastHook('toby'), 0, 'nothing heard yet');
  server.handle({ agent_id: 'toby', hook_event_name: 'PreToolUse' });
  assert.ok(server.lastHook('toby') > 0, 'a hook event marks the agent alive');
  assert.equal(server.lastHook('someone-else'), 0, 'and only that agent');
});

/* ── D2: reading a Codex worker's own rollout ── */

/** A rollout line in the shape Codex actually writes (verified against a live rollout). */
const usageLine = (total, stamp, ordinal = 1) => JSON.stringify({
  timestamp: stamp,
  ordinal,
  type: 'token_usage_record',
  payload: {
    thread_id: '01a0b041-d9ff-7843-afac-75a47642bd72',
    usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 },
    thread_token_usage: {
      input_tokens: total - 1, cached_input_tokens: 0, cache_write_input_tokens: 0,
      output_tokens: 1, reasoning_output_tokens: 0, total_tokens: total
    }
  }
});

test('t792-D2: THE CASE — a real-shaped rollout yields the cumulative total and its stamp', () => {
  const out = parseCodexUsage(usageLine(14971, '2026-09-17T16:45:16.974Z'));
  assert.equal(out.tokens, 14971);
  assert.equal(out.ts, Date.parse('2026-09-17T16:45:16.974Z'));
});

test('t792-D2: the LAST record wins — thread_token_usage is cumulative', () => {
  // Taking the first would freeze the gauge at the session's opening turn.
  const chunk = [
    usageLine(100, '2026-09-17T16:00:00.000Z', 1),
    '{"type":"response_item","payload":{}}',
    usageLine(9000, '2026-09-17T16:45:00.000Z', 2)
  ].join('\n');
  assert.equal(parseCodexUsage(chunk).tokens, 9000);
});

test('t792-D2: the THREAD total is preferred over the per-response one', () => {
  // `usage` is this response alone; preferring it would make the number fall after a
  // small turn, which reads as tokens being given back.
  const line = JSON.stringify({
    timestamp: '2026-09-17T16:45:00.000Z', type: 'token_usage_record',
    payload: { usage: { total_tokens: 11 }, thread_token_usage: { total_tokens: 9000 } }
  });
  assert.equal(parseCodexUsage(line).tokens, 9000);
});

test('t792-D2: a TRUNCATED leading line is skipped, not fatal', () => {
  // We read a tail, so the first line is usually half a record. A parser that threw on it
  // would report "no usage" for every busy agent — the failure would look like the bug.
  //
  // The half-line here deliberately CONTAINS "token_usage_record". The first version of
  // this test used a fragment that did not, so the cheap substring filter above JSON.parse
  // skipped it and the try/catch was never reached: removing the catch left this test
  // green. A mutant caught that. The dangerous truncation is precisely the one that gets
  // past the filter — the tail cut mid-record, AFTER the marker.
  const halfRecord = '{"timestamp":"2026-09-17T16:44:00.000Z","type":"token_usage_record","payl';
  const chunk = halfRecord + '\n' + usageLine(4242, '2026-09-17T16:45:00.000Z');
  assert.equal(parseCodexUsage(chunk).tokens, 4242,
    'the good record below it is still found');

  assert.equal(parseCodexUsage(halfRecord + '\n'), null,
    'and a tail holding ONLY a half record reports nothing, rather than throwing');
});

test('t792-D2: a rollout with no usage records reports nothing rather than zero', () => {
  assert.equal(parseCodexUsage('{"type":"response_item","payload":{}}\n'), null);
  assert.equal(parseCodexUsage(''), null);
});

test('t792-D2: a record missing its total or its timestamp is not half-trusted', () => {
  const noTotal = JSON.stringify({ timestamp: '2026-09-17T16:45:00.000Z', type: 'token_usage_record', payload: {} });
  assert.equal(parseCodexUsage(noTotal), null);
  const noStamp = JSON.stringify({ type: 'token_usage_record', payload: { thread_token_usage: { total_tokens: 5 } } });
  assert.equal(parseCodexUsage(noStamp), null, 'a sample with no time is not an activity signal');
});

test('t792-D2: readCodexUsage finds the newest rollout in the y/m/d tree', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't792-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const deep = path.join(dir, '2026', '09', '17');
  fs.mkdirSync(deep, { recursive: true });

  fs.writeFileSync(path.join(deep, 'rollout-2026-09-17T13-45-00-old.jsonl'),
    usageLine(100, '2026-09-17T13:45:00.000Z') + '\n');
  const newer = path.join(deep, 'rollout-2026-09-17T16-45-00-new.jsonl');
  fs.writeFileSync(newer, usageLine(14971, '2026-09-17T16:45:16.974Z') + '\n');
  // Make the intended winner unambiguously newest, whatever the filesystem's write order.
  const future = Date.now() + 60_000;
  fs.utimesSync(newer, future / 1000, future / 1000);

  assert.equal(readCodexUsage(dir).tokens, 14971);
});

test('t792-D2: a missing sessions tree is "no sample", never zero tokens', () => {
  assert.equal(readCodexUsage('/nonexistent/t792/sessions'), null);
});

test('t792-D2: a rollout that EXISTS but cannot be read is also "no sample", never zero', (t) => {
  // The path above returns early because no rollout was found — it never reaches the read,
  // so it left the failure handling unmeasured and a mutant returning {tokens:0} survived
  // it. This produces the real failure instead: a rollout the process may not open.
  // Reporting 0 here would recreate the exact blindness this fixes, in a shape that looks
  // like data — a worker that has genuinely spent nothing is indistinguishable from one
  // whose rollout we failed to read.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't792-perm-'));
  t.after(() => { try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ } fs.rmSync(dir, { recursive: true, force: true }); });
  const roll = path.join(dir, 'rollout-2026-09-17T16-45-00-x.jsonl');
  fs.writeFileSync(roll, usageLine(14971, '2026-09-17T16:45:16.974Z') + '\n');
  fs.chmodSync(roll, 0o000);

  // Skipped rather than faked where the sandbox/root can read it anyway: "I could not
  // reproduce the failure" is a finding, not a pass.
  try { fs.readFileSync(roll); return t.skip('this filesystem let the unreadable read through'); }
  catch { /* good: the read really does fail */ }

  assert.equal(readCodexUsage(dir), null);
});

test('t792-D2: a Codex rollout reporting ZERO tokens is not a usage sample', (t) => {
  // Kelly's gate found this hole, and it is worth naming precisely because the guard was
  // already right — what was missing was anything that would notice if it stopped being.
  //
  // parseCodexUsage rejects a total that is not a finite number, but 0 IS a finite number,
  // so a zero-token rollout flows all the way to codexFallback. The ONLY thing standing
  // between it and a reported usage sample is `sample.tokens <= 0` there. With no test on
  // it, deleting that clause would have published a sample of 0 tokens with a real
  // timestamp — which reads as "this agent is active and has spent nothing", the most
  // confident possible way of being wrong about a worker.
  //
  // Driven through the REAL TelemetryCollector rather than by calling the private method,
  // so it holds the behaviour a caller actually sees.
  const { TelemetryCollector } = loadTs('src/main/telemetry.ts');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't792-zero-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'rollout-2026-09-17T16-45-00-zero.jsonl'),
    usageLine(0, '2026-09-17T16:45:16.974Z') + '\n');

  // The reader itself is honest about what it saw: a real record whose total is 0.
  assert.deepEqual(readCodexUsage(dir), { tokens: 0, ts: Date.parse('2026-09-17T16:45:16.974Z') },
    'the rollout genuinely says zero — the reader does not invent a refusal');

  const collector = new TelemetryCollector({
    resolveProvider: () => 'codex',
    resolveCodexSessions: () => dir
  });
  assert.equal(collector.getAgentUsage('toby'), null,
    'but zero tokens is NOT a usage sample, and must never be published as one');

  // The positive control, so a collector that returned null for everything would not pass.
  fs.writeFileSync(path.join(dir, 'rollout-2026-09-17T16-46-00-real.jsonl'),
    usageLine(14971, '2026-09-17T16:46:00.000Z') + '\n');
  const real = collector.getAgentUsage('toby');
  assert.equal(real?.input, 14971, 'a real total still comes through');
});
