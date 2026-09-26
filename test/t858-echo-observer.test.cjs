'use strict';

/**
 * t-858: the echo wait, instrumented so the card's question can be answered with data.
 *
 * The card (Jim's N4 on t-851) asks: when the echo takes longer than ECHO_WAIT_MS, recovery sends a
 * BLIND Enter and marks the delivery `unverified` — is 1 s right, or should the wait be longer or
 * dynamic? Measured before writing anything: THAT BEHAVIOUR HAS NEVER RUN. ECHO_WAIT_MS first
 * appears in cc3942b02 (the t-851 fix), which ships in 0.4.657 and is not in 0.4.656; the running
 * build is 0.4.656 and log.jsonl's app-start events reach only 0.4.654.
 *
 * So the 14259 `unverified` deliveries in log.jsonl (of 18449, 78%, every one at enters:1) come from
 * the PRE-fix blind-Enter path and say nothing about this wait. Reading them as evidence would be
 * the same mistake as a fixture that encodes the absence of the condition under test — here with
 * production data in the fixture's place. A log written by a build that lacks the condition cannot
 * speak about it.
 *
 * Hence: instrumentation now, decision after 0.4.657 has run. `onEcho` is an OBSERVER, and these
 * tests hold it to that. Test (e) is the one that matters: the same fakes, with and without the
 * observer, must produce identical results and identical bytes on the wire.
 *
 * A synchronous fake cannot see any of this — it answers in the same tick, so there is no wait to
 * measure. These use the async TUI (draws N ms after we type), the same shape t-851 needed for C1.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const SV = loadTs('src/shared/submitVerify.ts');
const COMPACT = '/compact Keep the current task and the open questions. Drop resolved tangents.';

/** A TUI that draws what we typed `drawAfterMs` after we type it (virtual clock via sleep). */
function asyncTui({ drawAfterMs = 0, submitOnEnter = true, boxless = false } = {}) {
  const t = { now: 0, writes: [], box: '', sent: [], typedAt: null };
  t.io = {
    write(d) {
      t.writes.push(d);
      if (d !== '\r') { t.typedAt = t.now; return { ok: true }; }
      if (submitOnEnter && t.box) { t.sent.push(t.box); t.box = ''; }
      return { ok: true };
    },
    sleep(ms) {
      t.now += ms;
      if (t.typedAt !== null && t.now >= t.typedAt + drawAfterMs) t.box = t.writes.find((w) => w !== '\r') ?? '';
      return Promise.resolve();
    },
    screen: () => 'a plain input prompt'
  };
  if (!boxless) t.io.promptBlock = () => t.box;
  return t;
}

test('(a) the observer reports the echo it waited for: once, with how long it took', async () => {
  const seen = [];
  const t = asyncTui({ drawAfterMs: 300 });
  const r = await SV.typeAndSubmit(t.io, COMPACT, { onEcho: (i) => seen.push(i) });
  assert.equal(r.outcome, 'submitted');
  assert.equal(seen.length, 1, 'exactly once per delivery — a duplicate would double-count the sample');
  assert.equal(seen[0].echoed, true);
  assert.ok(seen[0].ms >= 300, `the echo took at least the draw delay; reported ${seen[0].ms} ms`);
  assert.ok(seen[0].ms <= SV.ECHO_WAIT_MS, `and never more than the cap; reported ${seen[0].ms} ms`);
});

test('(b) THE CARD\'S CASE: a TUI that never draws in time reports echoed:false at the cap', async () => {
  const seen = [];
  const t = asyncTui({ drawAfterMs: 10_000 });
  const r = await SV.typeAndSubmit(t.io, COMPACT, { onEcho: (i) => seen.push(i) });
  assert.equal(r.outcome, 'unverified', 'no echo means the box is not evidence in either direction');
  assert.deepEqual(t.sent, [], 'and nothing was submitted — the Enter went out blind');
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], { ms: SV.ECHO_WAIT_MS, echoed: false },
    'this pair is the whole measurement: a sample at the cap that did NOT echo is the case t-858 must decide');
});

test('(c) no wait, no sample: a boxless caller is not counted as a fast echo', async () => {
  // Without promptBlock the echo wait never runs, so reporting ms:0/echoed:true here would pollute
  // the distribution with a "0 ms echo" that never happened — and the decision this data feeds is
  // about the SHAPE of that distribution.
  const seen = [];
  const t = asyncTui({ boxless: true });
  await SV.typeAndSubmit(t.io, COMPACT, { onEcho: (i) => seen.push(i) });
  assert.deepEqual(seen, [], 'absent is the honest answer when no wait happened');
});

test('(d) an observer that throws cannot break a delivery', async () => {
  const t = asyncTui({ drawAfterMs: 300 });
  const r = await SV.typeAndSubmit(t.io, COMPACT, { onEcho: () => { throw new Error('bad telemetry'); } });
  assert.equal(r.outcome, 'submitted', 'the delivery is unaffected by a failing observer');
  assert.deepEqual(t.sent, [COMPACT], 'and the command still went in');
});

test('(e) THE INVARIANT: instrumentation changes nothing — same result, same bytes, same timing', async () => {
  // This is what makes it an observer rather than a change. Without it, "no behaviour change" is a
  // claim in a commit message; with it, it is a property of the code.
  for (const drawAfterMs of [0, 300, 10_000]) {
    const plain = asyncTui({ drawAfterMs });
    const observed = asyncTui({ drawAfterMs });
    const a = await SV.typeAndSubmit(plain.io, COMPACT);
    const b = await SV.typeAndSubmit(observed.io, COMPACT, { onEcho: () => {} });
    assert.deepEqual(b, a, `drawAfterMs=${drawAfterMs}: the observer changed the RESULT`);
    assert.deepEqual(observed.writes, plain.writes, `drawAfterMs=${drawAfterMs}: the observer changed what was written`);
    assert.deepEqual(observed.sent, plain.sent, `drawAfterMs=${drawAfterMs}: the observer changed what was submitted`);
    assert.equal(observed.now, plain.now, `drawAfterMs=${drawAfterMs}: the observer changed the timing`);
  }
});

test('(f) the log fields are validated like every other: bounded, typed, and dropped when wrong', () => {
  const base = { kind: 'deliver', agentId: 'stanley-mthkru0l' };
  const ok = SV.sanitizeDeliveryLog({ ...base, echoMs: 1000, echoTimedOut: true }, 'queue');
  assert.equal(ok.echoMs, 1000);
  assert.equal(ok.echoTimedOut, true);
  // The cap is deliberately far above ECHO_WAIT_MS so raising the wait still logs — the very change
  // this card might recommend must not silently stop being measurable.
  assert.equal(SV.sanitizeDeliveryLog({ ...base, echoMs: 5000 }, 'queue').echoMs, 5000,
    'a raised ECHO_WAIT_MS must still be recordable, or the next measurement is blind');
  for (const bad of [-1, 1.5, '1000', null, 60_001, NaN]) {
    assert.equal(SV.sanitizeDeliveryLog({ ...base, echoMs: bad }, 'queue').echoMs, undefined,
      `echoMs ${JSON.stringify(bad)} must be dropped, not stored`);
  }
  assert.equal(SV.sanitizeDeliveryLog({ ...base, echoTimedOut: 'yes' }, 'queue').echoTimedOut, undefined);
});
