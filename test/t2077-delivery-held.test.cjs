'use strict';

/**
 * t-2077 (Wise Tissue report, eb2d12; triage research/munder-difflin/t-2076-78-triage-jim.md;
 * P1 -- god itself went deaf ~4h today on 0.4.676, inbox 24): an unsubmitted nudge, or a
 * retryUnsubmittedEnter (t-2021) that never finds an Enter that lands, holds the agent's whole
 * delivery queue -- and until now, NO stuck signal existed for it. UNSTICK's resend answered
 * "no stuck signal" every single time (3,369 retries on god alone across the measured window),
 * and because a noop resend never calls `ran()`, the restart rung (which only runs after a
 * successful resend) was unreachable too. God could not escalate at all.
 *
 * Fix: a new `deliveryHeld` stuck signal, fed by workerWake's existing `unsubmittedAt` hold
 * (the same state t-2021's retry loop already tracks) once it has been open longer than
 * DELIVERY_HELD_STUCK_MS -- well past retryUnsubmittedEnter's own first backoff cycle
 * (10s/30s/1m/2m), so this never fires on a hold that is still inside its own normal early
 * retries, only one that has settled into the long tail with nothing resolving it. This is
 * god-initiated only (per the human's t-2021 call: no automatic card, no automatic
 * intervention) -- it just makes UNSTICK's resend (and, after that, restart) actionable
 * instead of a permanent noop.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const S = loadTs('src/main/stuckAgent.ts');
const { WorkerWakeWatchdog } = loadTs('src/main/workerWake.ts');

const NOW = 1_800_000_000_000;
const base = (o = {}) => ({
  agentId: 'god', now: NOW, halted: false, haltedAt: null, haltEnforced: false, lastOutputAt: NOW - 1000,
  cwdExists: true, terminalBlocked: null, unsubmittedSince: 0,
  closingActive: false, steers: [], inboxSubjects: [], marker: null, ...o
});

// --------------------------------------------------------------------- stuckSignals (pure)

test('a healthy agent (no hold) is not flagged deliveryHeld', () => {
  assert.deepEqual(S.stuckSignals(base()), []);
});

test('a hold younger than DELIVERY_HELD_STUCK_MS is not flagged -- still inside normal early retries', () => {
  assert.deepEqual(S.stuckSignals(base({ unsubmittedSince: NOW - S.DELIVERY_HELD_STUCK_MS + 1 })), []);
});

test('a hold older than DELIVERY_HELD_STUCK_MS IS flagged deliveryHeld', () => {
  assert.deepEqual(S.stuckSignals(base({ unsubmittedSince: NOW - S.DELIVERY_HELD_STUCK_MS - 1 })), ['deliveryHeld']);
});

test('deliveryHeld combines with another real signal (both are real, both are reported)', () => {
  assert.deepEqual(
    S.stuckSignals(base({ unsubmittedSince: NOW - S.DELIVERY_HELD_STUCK_MS - 1, cwdExists: false })).sort(),
    ['cwdMissing', 'deliveryHeld']
  );
});

// ------------------------------------------------------------- stuckFactsFor wiring (deps)

test('stuckFactsFor reads unsubmittedSince from its own dep, same shape as terminalBlocked', () => {
  const deps = {
    now: () => NOW, registeredCwd: () => undefined, expand: (p) => p, exists: () => true,
    halted: () => false, haltInfo: () => ({ haltedAt: null, enforced: false }), lastOutputAt: () => NOW,
    closingActive: () => false, steers: () => [], inboxSubjects: () => [], marker: () => null,
    terminalBlocked: () => null,
    unsubmittedSince: (id) => (id === 'god' ? NOW - S.DELIVERY_HELD_STUCK_MS - 1 : 0)
  };
  assert.deepEqual(S.stuckSignals(S.stuckFactsFor('god', deps)), ['deliveryHeld']);
  assert.deepEqual(S.stuckSignals(S.stuckFactsFor('pam', deps)), []);
});

// ---------------------------------------------------------- workerWake.unsubmittedSince (real)

test('unsubmittedSince: 0 before any hold, set by noteUnsubmitted, cleared by settleUnverifiedHold', () => {
  const w = new WorkerWakeWatchdog();
  assert.equal(w.unsubmittedSince('god'), 0);
  w.noteUnsubmitted('god', 500_000);
  assert.equal(w.unsubmittedSince('god'), 500_000);
  w.settleUnverifiedHold('god');
  assert.equal(w.unsubmittedSince('god'), 0);
});

test("Kelly's K1 (a real bug in the first cut): unsubmittedSince survives an UNRELATED hook mid-retry -- unlike unsubmittedAt, which noteHook clears unconditionally on ANY submit-evidence event", () => {
  // Kelly's exact probe: noteUnsubmitted; beginUnsubmittedRetry; noteHook('Stop') (the agent
  // doing something else entirely, not our nudge's own submit) -- the retry hold (`retrying`)
  // already survives this by design (workerWake.ts's own doc comment on `retrying`); before
  // this fix, deliveryHeldSince was backed directly by unsubmittedAt, so the SAME hook wiped
  // its start time back to 0 -- meaning deliveryHeld could accumulate past
  // DELIVERY_HELD_STUCK_MS almost never in the real, hours-long incident it exists to catch,
  // since an agent that is stuck typically keeps doing SOMETHING (just never submitting OUR
  // nudge), generating exactly these unrelated hook events the whole time.
  const w = new WorkerWakeWatchdog();
  w.noteUnsubmitted('god', 500_000);
  w.beginUnsubmittedRetry('god');
  w.noteHook('god', 'Stop', 'unrelated', 600_000);
  assert.equal(w.isRetryingUnsubmitted('god'), true, 'sanity: the retry hold itself already survives this (pre-existing)');
  assert.equal(w.unsubmittedSince('god'), 500_000, 'deliveryHeld\'s OWN clock must survive it too -- this is the fix');
});

test("Kelly's K2 (a real bug in the K1 fix itself): a hold with NO retry running (index.ts's nudgeWorker 'blocked'&&typed path -- noteUnsubmitted with no beginUnsubmittedRetry at all) IS cleared by the agent's own genuine submit, same as before K1", () => {
  // Kelly's exact probe shape: noteUnsubmitted(t0); noteHook('UserPromptSubmit', t0+10s) -- with
  // NO beginUnsubmittedRetry call at all, since that path never runs one. Before this fix (K1
  // alone): isRetryingUnsubmitted stayed false (correctly -- there never was a retry) but
  // unsubmittedSince stayed at t0 forever, since nothing but noteHook could have released a
  // hold with no retry and no settle/endUnsubmittedRetry call -- a perfectly healthy agent
  // would show deliveryHeld 5 minutes after its ONE blocked-but-typed delivery, with nothing
  // ever clearing it (the human's own banner, then UNSTICK, then restart, on a fine agent).
  const w = new WorkerWakeWatchdog();
  w.noteUnsubmitted('pam', 500_000);
  assert.equal(w.isRetryingUnsubmitted('pam'), false, 'sanity: this path never starts a retry');
  w.noteHook('pam', 'UserPromptSubmit', 'whatever', 510_000);
  assert.equal(w.unsubmittedSince('pam'), 0, "the agent's own genuine submit must end the hold when no retry is running -- otherwise K1's fix for god breaks every other agent");
});

test("K2 does not reopen K1: the SAME hook, while a retry genuinely IS running, still does not clear the hold", () => {
  const w = new WorkerWakeWatchdog();
  w.noteUnsubmitted('god', 500_000);
  w.beginUnsubmittedRetry('god');
  w.noteHook('god', 'UserPromptSubmit', 'unrelated', 510_000);
  assert.equal(w.unsubmittedSince('god'), 500_000, 'with a retry running, the same event is NOT trusted as "the hold truly ended" -- K1 stays fixed');
});

test("K2 fix for god: index.ts's hive:deliveryLog handler re-arms the hold on every 'deliver-enter-retry' round, so a hook that wrongly cleared it (god's renderer-side retry is invisible to main's `retrying` map) is corrected by the next round", () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.match(
    src,
    /else if \(ev\.kind === 'deliver-enter-retry'\) workerWake\.noteUnsubmitted\(ev\.agentId\);/,
    "the renderer's own retry rounds must re-arm workerWake's hold on every round -- main's `retrying` map has no entry for a renderer-side (god's) retry at all, so noteHook's new K2 guard would otherwise wrongly clear it on any unrelated hook"
  );
});

test('unsubmittedSince still ends when the retry concludes (endUnsubmittedRetry), even with no settle call', () => {
  const w = new WorkerWakeWatchdog();
  w.noteUnsubmitted('god', 500_000);
  const gen = w.beginUnsubmittedRetry('god');
  w.noteHook('god', 'Stop', 'unrelated', 600_000);
  w.endUnsubmittedRetry('god', gen);
  assert.equal(w.unsubmittedSince('god'), 0, 'the retry concluding ends this episode of the hold');
});

test("endUnsubmittedRetry with a STALE generation (angela N1: a respawn already started a NEWER retry) must not clobber the new episode's clock", () => {
  const w = new WorkerWakeWatchdog();
  w.noteUnsubmitted('god', 500_000);
  const staleGen = w.beginUnsubmittedRetry('god');
  w.endUnsubmittedRetry('god', staleGen); // round 1 ends normally, clock clears
  w.noteUnsubmitted('god', 700_000); // round 2: a fresh episode begins
  w.beginUnsubmittedRetry('god');
  w.endUnsubmittedRetry('god', staleGen); // a STALE completion for round 1 arrives late
  assert.equal(w.unsubmittedSince('god'), 700_000, "round 2's clock must survive round 1's stale completion");
});

test('a repeat noteUnsubmitted for the SAME ongoing hold does not restart its clock', () => {
  const w = new WorkerWakeWatchdog();
  w.noteUnsubmitted('god', 500_000);
  w.noteUnsubmitted('god', 900_000); // another message also comes back unsubmitted while this one is still held
  assert.equal(w.unsubmittedSince('god'), 500_000, 'the FIRST hold in this episode is what deliveryHeld measures against');
});

test('unsubmittedSince does not leak between agents, and forget() clears it', () => {
  const w = new WorkerWakeWatchdog();
  w.noteUnsubmitted('god', 500_000);
  w.noteUnsubmitted('pam', 500_000);
  assert.equal(w.unsubmittedSince('god'), 500_000);
  w.forget('god');
  assert.equal(w.unsubmittedSince('god'), 0, 'forget() clears this agent only');
  assert.equal(w.unsubmittedSince('pam'), 500_000, 'an unrelated agent is untouched');
});

// ------------------------------------------------------------------- wiring pins (index.ts)

test('index.ts wires workerWake.unsubmittedSince into the same agentStuckSignals deps object terminalBlocked uses (and UNSTICK reads both)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.match(
    src,
    /terminalBlocked: \(id\) => workerWake\.blockedState\(id\), \/\/ t-653: UNSTICK reads the wedge too\s*\n\s*unsubmittedSince: \(id\) => workerWake\.unsubmittedSince\(id\), \/\/ t-2077: UNSTICK reads the hold too/,
    'unsubmittedSince must be wired into the SAME deps object agentStuckSignals passes to stuckFactsFor -- a separate, parallel computation could drift from what UNSTICK actually reads'
  );
});
