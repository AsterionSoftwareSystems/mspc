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
const fs = require('node:fs');
const path = require('node:path');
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
  // S6 (Kelly's gate): mutating the sanitizer's `>= 0` to `> 0` survived, silently DROPPING every
  // 0 ms sample. That biases the distribution UPWARD — the direction that makes 1000 ms look
  // insufficient — and nothing was red. An instant echo is a real, meaningful measurement.
  assert.equal(SV.sanitizeDeliveryLog({ ...base, echoMs: 0, echoTimedOut: false }, 'queue').echoMs, 0,
    'a 0 ms echo must be RECORDED, not dropped: it is the fastest real sample, and losing it skews what t-866 reads');
  // S7 (her minor): the boundary itself. 60_000 is IN, 60_001 is OUT — an off-by-one here would
  // silently drop the slowest samples, which are the ones a decision about raising the cap needs most.
  assert.equal(SV.sanitizeDeliveryLog({ ...base, echoMs: 60_000 }, 'queue').echoMs, 60_000,
    'the cap is inclusive: 60_000 must be recorded, or the slowest echoes vanish from the distribution');
  for (const bad of [-1, 1.5, '1000', null, 60_001, NaN]) {
    assert.equal(SV.sanitizeDeliveryLog({ ...base, echoMs: bad }, 'queue').echoMs, undefined,
      `echoMs ${JSON.stringify(bad)} must be dropped, not stored`);
  }
  assert.equal(SV.sanitizeDeliveryLog({ ...base, echoTimedOut: 'yes' }, 'queue').echoTimedOut, undefined);
});


test('(g) withEcho: the observation becomes fields, and the timed-out POLARITY is pinned', () => {
  // U2 (Kelly's gate): inverting echoTimedOut survived the whole suite, 92/92. It is the one field
  // that says whether the wait ran out, so with it inverted t-866 would decide whether 1000 ms is
  // enough from data meaning the opposite of what it says. `!echo.echoed` now lives in ONE place a
  // test can reach, and both polarities are asserted so an inversion cannot pass.
  const base = { outcome: 'submitted', enters: 1 };
  assert.deepEqual(SV.withEcho(base, undefined), base, 'no observation must leave the result untouched');
  assert.deepEqual(
    SV.withEcho(base, { ms: 250, echoed: true }),
    { outcome: 'submitted', enters: 1, echoMs: 250, echoTimedOut: false },
    'an echo that ARRIVED is not timed out'
  );
  assert.deepEqual(
    SV.withEcho(base, { ms: 1000, echoed: false }),
    { outcome: 'submitted', enters: 1, echoMs: 1000, echoTimedOut: true },
    'an echo that did NOT arrive is timed out — invert this and the whole measurement lies'
  );
  // U7 (Kelly's re-gate): `if (!echo || !echo.ms) return result` SURVIVED, because this test only
  // used 250 and 1000. A 0 ms echo would then be dropped one step BEFORE echoLogFields, which (h)
  // already pins — the same bias as S6, losing exactly the instant echoes. The rule has to be pinned
  // at every step that can discard a sample, not only at the last one.
  assert.deepEqual(
    SV.withEcho(base, { ms: 0, echoed: true }),
    { outcome: 'submitted', enters: 1, echoMs: 0, echoTimedOut: false },
    'a 0 ms echo is a SAMPLE: an instant draw is the fastest real measurement, and dropping it skews the distribution UP'
  );
  // U6 (her minor): the fields must OVERRIDE what the result already carries, i.e. the spread comes
  // first. Reversed, a stale echo from an earlier attempt would win over the one just observed.
  assert.deepEqual(
    SV.withEcho({ outcome: 'submitted', enters: 1, echoMs: 999, echoTimedOut: true }, { ms: 10, echoed: true }),
    { outcome: 'submitted', enters: 1, echoMs: 10, echoTimedOut: false },
    'the observation just made must win over any echo already on the result — put the spread first'
  );
  // And the original is not mutated: the caller keeps a clean result if it needs one.
  assert.deepEqual(base, { outcome: 'submitted', enters: 1 }, 'withEcho must not mutate its input');
});

test('(h) echoLogFields: absent when there was no wait, and 0 ms is NOT absent', () => {
  // U3 (Kelly's gate): logDelivery discarding the fields survived. This is the conversion, testable.
  assert.deepEqual(SV.echoLogFields(undefined), {}, 'no result, no fields');
  assert.deepEqual(SV.echoLogFields({ outcome: 'submitted', enters: 1 }), {}, 'no wait ran, so no sample');
  assert.deepEqual(
    SV.echoLogFields({ outcome: 'submitted', enters: 1, echoMs: 0, echoTimedOut: false }),
    { echoMs: 0, echoTimedOut: false },
    'a 0 ms echo is a SAMPLE, not an absence — this is the distinction the whole measurement rests on'
  );
  assert.deepEqual(
    SV.echoLogFields({ outcome: 'unverified', enters: 1, echoMs: 1000, echoTimedOut: true }),
    { echoMs: 1000, echoTimedOut: true },
    "the card's own case must reach the log"
  );
});

test('(i) submitToPty actually WIRES the observer and the helpers — pinned inside its own body', () => {
  // U1/U4 (Kelly's gate): the caller discarding `echo`, or never passing onEcho at all, survived —
  // submitToPty is not exported, so this is a source pin. Scoped to that function's BODY by brace
  // counting, never the whole file: an unscoped search is how a pin ends up matching text that has
  // nothing to do with the call it names (t-864, twice).
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'src', 'hooks', 'useHive.ts'), 'utf8');
  const at = src.indexOf('function submitToPty(');
  assert.ok(at > 0, 'submitToPty is gone — re-check where the echo observation is wired');
  let depth = 0;
  let i = src.indexOf('{', at);
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) break;
  }
  const body = src.slice(at, i);
  assert.match(body, /onEcho: \(info\) => \{ echo = info; \}/, 'submitToPty no longer passes onEcho — nothing would be measured at all');
  assert.match(body, /return withEcho\(result, echo\)/, 'submitToPty no longer attaches the observation to the result');
  assert.doesNotMatch(body, /echoTimedOut/, 'the polarity must be computed in withEcho, where (g) can reach it — not restated here');

  // And the log line consumes it through the helper, so U3 cannot pass either.
  const logAt = src.indexOf("kind: 'deliver', agentId: target.id, messageId: next.id, nudge,");
  assert.ok(logAt > 0, 'the deliver log call moved — re-check that it still carries the echo fields');
  const logBlock = src.slice(logAt, src.indexOf('});', logAt));
  assert.match(logBlock, /\.\.\.echoLogFields\(result\)/, 'the delivery log no longer carries the echo fields — the measurement would never be written');
});
