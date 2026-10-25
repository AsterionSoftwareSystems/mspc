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

test('unsubmittedSince is cleared by a submit-evidence hook, same as the existing unsubmittedAt lifecycle', () => {
  const w = new WorkerWakeWatchdog();
  w.noteUnsubmitted('god', 500_000);
  w.noteHook('god', 'UserPromptSubmit', 'whatever', 600_000);
  assert.equal(w.unsubmittedSince('god'), 0, 'UserPromptSubmit is in SUBMIT_EVIDENCE_EVENTS -- a real submit lifts the hold');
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
