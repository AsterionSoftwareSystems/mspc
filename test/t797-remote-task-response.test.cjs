'use strict';

/**
 * t-797 — the return leg, which did not exist.
 *
 * Measured at the end of t-776: the ONLY envelope constructed anywhere in src/main is the
 * task_request in taskWire.ts. `task_response` appears only on receiving sides. So a worker could
 * be authorized, have the card (t-776) and do the work, with no way to say so — and the
 * requester's reservation could never be released.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { buildRemoteTaskResponse, spendBetween } = loadTs('src/main/teamlink/remoteTaskResponse.ts');

const ORIGIN = { correlationId: 'corr-1', originTeam: 'team-alpha', workflowId: 'wf-1',
  projectId: 'f'.repeat(40), baseCommit: 'a'.repeat(40) };
const card = (over = {}) => ({ id: 'remote-corr-1', title: 'Port the parser', teamTask: ORIGIN, ...over });
const MEASURED = { spend: { tokens: 1200, usd: 0.42, wall_ms: 60_000 }, basis: 'measured-window' };

/* ───────────────────────────── the spend basis ───────────────────────────── */

test('t797: a measured window reports the delta and says it is a window delta', () => {
  const s = spendBetween({ tokens: 100, usd: 1 }, { tokens: 1_300, usd: 1.42 }, 60_000);
  assert.deepEqual(s, { spend: { tokens: 1200, usd: 0.42, wall_ms: 60_000 }, basis: 'measured-window' });
});

test('t797: THE CASE — no usage sample is UNMEASURED, and its zeros are not a measurement', () => {
  // t-792's lesson, applied one layer up and before it could bite. A zero that means "we did not
  // look" is indistinguishable from a zero that means "this was free", and the second is a claim
  // the requester would settle against.
  const s = spendBetween(null, { tokens: 5, usd: 1 }, 1000);
  assert.equal(s.basis, 'unmeasured');
  assert.deepEqual(s.spend, { tokens: 0, usd: 0, wall_ms: 1000 });
  assert.equal(spendBetween({ tokens: 1, usd: 0 }, null, 1000).basis, 'unmeasured');
});

test('t797: a counter that went BACKWARDS is clamped, never negative', () => {
  // A respawn or a counter reset mid-card. We know the difference is unusable; a negative spend
  // would corrupt the requester's ledger arithmetic rather than merely being wrong.
  const s = spendBetween({ tokens: 900, usd: 5 }, { tokens: 100, usd: 1 }, 10);
  assert.equal(s.spend.tokens, 0);
  assert.equal(s.spend.usd, 0);
});

test('t797: a nonsensical wall time becomes 0 rather than travelling as junk', () => {
  assert.equal(spendBetween({ tokens: 0, usd: 0 }, { tokens: 0, usd: 0 }, -5).spend.wall_ms, 0);
  assert.equal(spendBetween({ tokens: 0, usd: 0 }, { tokens: 0, usd: 0 }, NaN).spend.wall_ms, 0);
});

/* ─────────────────────────────── the payload ─────────────────────────────── */

test('t797: a finished remote card becomes a response the wire will accept', () => {
  const out = buildRemoteTaskResponse(card({ result: 'Ported it; suite green.' }), MEASURED);
  assert.equal(out.correlation_id, 'corr-1', 'correlation is the identity that settles the reservation');
  assert.equal(out.summary, 'Ported it; suite green.');
  assert.equal(out.status, 'done');
  assert.deepEqual(out.actual_remote_spend, MEASURED.spend);
  assert.deepEqual(out.artifacts, []);
});

test('t797: the spend BASIS travels with the numbers, in a field and in words', () => {
  const measured = buildRemoteTaskResponse(card({ result: 'x' }), MEASURED);
  assert.equal(measured.verification.spend_basis, 'measured-window');
  assert.match(measured.verification.spend_note, /window delta/);

  const blind = buildRemoteTaskResponse(card({ result: 'x' }),
    { spend: { tokens: 0, usd: 0, wall_ms: 9 }, basis: 'unmeasured' });
  assert.equal(blind.verification.spend_basis, 'unmeasured');
  assert.match(blind.verification.spend_note, /NOT a measurement/i,
    'a reader in a log must not have to know what the numbers imply');
});

test('t797: verification is REPORTED, never asserted', () => {
  // This machine cannot certify the requester's acceptance criteria. It can pass on what the
  // worker wrote and say that is what it is — the difference between evidence and a claim.
  const withResult = buildRemoteTaskResponse(card({ result: 'suite green' }), MEASURED);
  assert.equal(withResult.verification.self_reported, true);

  const without = buildRemoteTaskResponse(card(), MEASURED);
  assert.equal(without.verification.self_reported, false,
    'and a card with no result does not get to claim it reported one');
});

test('t797: a card with no result still carries a sentence, not a bare "done"', () => {
  const out = buildRemoteTaskResponse(card(), MEASURED);
  assert.match(out.summary, /Port the parser/, 'the title is the fallback');
  assert.ok(out.summary.length > 0);
});

test('t797: a card that is not from a remote request produces NO response', () => {
  // The poller sees every finished card on the floor. Only the ones carrying the origin marker
  // are anybody else's business.
  assert.equal(buildRemoteTaskResponse({ id: 'local-1', title: 'local work' }, MEASURED), null);
  assert.equal(buildRemoteTaskResponse(card({ teamTask: { ...ORIGIN, correlationId: '' } }), MEASURED), null);
});

test('t797: an enormous result is truncated rather than sent whole', () => {
  const out = buildRemoteTaskResponse(card({ result: 'x'.repeat(50_000) }), MEASURED);
  assert.ok(out.summary.length <= 4000, 'a response is a report, not a transfer channel');
});

/* ──────────── the seam t-798 consumes: what can this machine account for ──────────── */

const { measurableFrom } = loadTs('src/main/teamlink/remoteTaskResponse.ts');

test('t797: THE CODEX CASE — tokens but no cost basis is NOT usd-measurable', () => {
  // Found by asking what t-798 needs from this module, before it could bite. My own t-792
  // codexFallback reports `usd: 0` because nothing in the app knows that provider's price. A zero
  // there means UNKNOWN, not free — and `outboundTaskAllowed` requires both tokens AND usd, so
  // reading it as a real cost would open outbound on a machine that cannot account for money.
  assert.deepEqual(measurableFrom({ tokens: 14971, usd: null }), { tokens: true, usd: false });
});

test('t797: a machine that can account for both reports both', () => {
  assert.deepEqual(measurableFrom({ tokens: 100, usd: 0.5 }), { tokens: true, usd: true });
  assert.deepEqual(measurableFrom({ tokens: 0, usd: 0 }), { tokens: true, usd: true },
    'a genuine zero is a reading — it is the ABSENCE of one that is null');
});

test('t797: no sample at all can account for nothing', () => {
  assert.deepEqual(measurableFrom(null), { tokens: false, usd: false });
  assert.deepEqual(measurableFrom({ tokens: null, usd: null }), { tokens: false, usd: false });
  assert.deepEqual(measurableFrom({ tokens: NaN, usd: 1 }), { tokens: false, usd: true },
    'NaN is not a reading either');
});

test('t797: a HALF-measurable machine yields an unmeasured spend, not half a number', () => {
  // Half a spend reported as a whole one is the number the requester settles against.
  const s = spendBetween({ tokens: 100, usd: null }, { tokens: 900, usd: null }, 5_000);
  assert.equal(s.basis, 'unmeasured');
  assert.deepEqual(s.spend, { tokens: 0, usd: 0, wall_ms: 5_000 },
    'the token delta is real but is NOT reported, because the cost half is unknown');
});

/* ─────────────────── the gate, and the envelope it produces ─────────────────── */

const { taskResponseAllowed, unsignedTaskResponse } = loadTs('src/main/teamlink/remoteTaskResponse.ts');

const OPEN = { layerCurrent: true, emergencyStop: false, peerComm: true, acceptedThisCorrelation: true };

test('t797: THE GATE DECISION — a response is NOT gated on remoteTaskOut', () => {
  // remoteTaskOut is consent to SEND WORK — to spend someone else's time and budget. A response is
  // not work; it is the answer to work this machine already accepted under remoteTaskIn. If the
  // reply needed the outbound-offload switch, an operator who turned on "I will do work for my
  // peers" and left "I may send work" off would accept tasks, run them, and never answer — the
  // requester's reservation stranded forever with every switch exactly as they intended.
  //
  // The predicate takes no remoteTaskOut fact at all, which is the strongest way to say it: it
  // cannot be gated on something it cannot see.
  assert.equal(taskResponseAllowed(OPEN), true);
  assert.equal('remoteTaskOut' in OPEN, false);
});

test('t797: the emergency stop and peer-comm still close it', () => {
  assert.equal(taskResponseAllowed({ ...OPEN, emergencyStop: true }), false);
  assert.equal(taskResponseAllowed({ ...OPEN, peerComm: false }), false);
  assert.equal(taskResponseAllowed({ ...OPEN, layerCurrent: false }), false,
    'a torn-down layer must not still be answering');
});

test('t797: we may only answer a correlation we actually ACCEPTED', () => {
  // Without this the response path is a channel for sending unsolicited envelopes to any paired
  // peer, which is a larger capability than "may reply".
  assert.equal(taskResponseAllowed({ ...OPEN, acceptedThisCorrelation: false }), false);
});

test('t797: the envelope addresses the requester and carries the settling identity', () => {
  const payload = buildRemoteTaskResponse(card({ result: 'done it' }), MEASURED);
  const env = unsignedTaskResponse({
    origin: ORIGIN, selfTeamId: 'team-beta', payload,
    messageId: 'm-1', seq: 7, now: 1_700_000_000_000, features: ['envelope-v1']
  });

  assert.equal(env.type, 'task_response');
  assert.equal(env.origin_team, 'team-beta', 'we are the sender now — the roles are reversed');
  assert.equal(env.destination_team, 'team-alpha', 'and it goes back to whoever asked');
  assert.equal(env.correlation_id, 'corr-1', 'the identity the reservation settles against');
  assert.equal(env.provenance.workflow_id, 'wf-1');
  assert.equal(env.project, ORIGIN.projectId);
  assert.equal(env.parent_task_id, null);
  assert.equal(env.team_protocol, 1);
});

test('t797: provenance.budget reports what was SPENT, not a fresh ceiling', () => {
  // On the request leg that field is the ceiling being reserved. On the return leg the honest
  // analogue is the amount being accounted for — a ceiling there would be a second claim on money
  // that has already been spent.
  const payload = buildRemoteTaskResponse(card({ result: 'x' }), MEASURED);
  const env = unsignedTaskResponse({ origin: ORIGIN, selfTeamId: 'team-beta', payload,
    messageId: 'm-1', seq: 1, now: 1, features: [] });

  assert.equal(env.provenance.budget.tokens, MEASURED.spend.tokens);
  assert.equal(env.provenance.budget.usd, MEASURED.spend.usd);
  assert.ok(env.provenance.budget.bytes > 0, 'and bytes is the real payload size');
});

test('t797: an unmeasured spend travels as zeros WITH its basis, never as a silent zero', () => {
  const payload = buildRemoteTaskResponse(card({ result: 'x' }),
    { spend: { tokens: 0, usd: 0, wall_ms: 10 }, basis: 'unmeasured' });
  const env = unsignedTaskResponse({ origin: ORIGIN, selfTeamId: 'team-beta', payload,
    messageId: 'm-1', seq: 1, now: 1, features: [] });

  assert.equal(env.provenance.budget.tokens, 0);
  assert.equal(env.payload.verification.spend_basis, 'unmeasured',
    'the receiver can tell this zero from an accounted one');
});

/* ═══════════════ R2 (Ryan): settlement, and a counter that went backwards ═══════════════ */

const { settlementSpend } = loadTs('src/main/teamlink/remoteTaskResponse.ts');
const CEILING = { tokens: 5000, usd: 2.5, wall_ms: 600_000 };

test('t797 R2 H4: THE CASE — an UNMEASURED window settles at the CEILING, never at zero', () => {
  // The fourth appearance of this family and the most expensive one. An unmeasured spend of
  // {0, $0} SETTLES the requester's real reservation at zero, handing back every token and dollar
  // of the ceiling as if the work had been free — the budget ceiling stops being a ceiling and the
  // requester can re-spend money that is, as far as anyone knows, already gone.
  const out = settlementSpend({ spend: { tokens: 0, usd: 0, wall_ms: 60_000 }, basis: 'unmeasured' }, CEILING);
  assert.equal(out.spend.tokens, 5000);
  assert.equal(out.spend.usd, 2.5);
  assert.equal(out.spend.wall_ms, 60_000, 'the wall time WAS observed; only the spend was not');
  assert.equal(out.basis, 'unmeasured',
    'and it is still labelled unmeasured — reporting the ceiling is not a claim that it was consumed');
});

test('t797 R2 H4: a MEASURED window is passed through untouched', () => {
  const measured = { spend: { tokens: 12, usd: 0.01, wall_ms: 5 }, basis: 'measured-window' };
  assert.deepEqual(settlementSpend(measured, CEILING), measured,
    'a real measurement is never replaced by the ceiling');
});

test('t797 R2 H4: with no ceiling on record there is nothing to fall back to', () => {
  const blind = { spend: { tokens: 0, usd: 0, wall_ms: 9 }, basis: 'unmeasured' };
  assert.deepEqual(settlementSpend(blind, null), blind);
  assert.equal(settlementSpend(blind, { tokens: -5, usd: NaN, wall_ms: 0 }).spend.tokens, 0,
    'and a junk ceiling does not become a charge');
});

test('t797 R2 M3: a counter that went BACKWARDS is unmeasured, not a measured zero', () => {
  // It used to clamp to 0 and still call itself 'measured-window'. A counter that reset — a
  // respawn, a new session — means the two readings are not two ends of one window, so their
  // difference measures nothing. Clamping made an unknowable quantity look accounted.
  const s = spendBetween({ tokens: 900, usd: 5 }, { tokens: 100, usd: 1 }, 10);
  assert.equal(s.basis, 'unmeasured');
  assert.deepEqual(s.spend, { tokens: 0, usd: 0, wall_ms: 10 });
});

test('t797 R2 M3: a usd that went backwards alone is enough to void the window', () => {
  const s = spendBetween({ tokens: 100, usd: 5 }, { tokens: 900, usd: 1 }, 10);
  assert.equal(s.basis, 'unmeasured', 'half a window is not a window');
});

test('t797 R2 (control): a normal forward window is still measured', () => {
  const s = spendBetween({ tokens: 100, usd: 1 }, { tokens: 900, usd: 1.5 }, 10);
  assert.equal(s.basis, 'measured-window');
  assert.equal(s.spend.tokens, 800);
});

test('t797 R2: the unmeasured note tells the reader the ceiling is NOT a measurement', () => {
  const out = buildRemoteTaskResponse(card({ result: 'x' }),
    settlementSpend({ spend: { tokens: 0, usd: 0, wall_ms: 1 }, basis: 'unmeasured' }, CEILING));
  assert.equal(out.actual_remote_spend.tokens, 5000);
  assert.match(out.verification.spend_note, /not a measurement/i);
  assert.match(out.verification.spend_note, /not released as free/i,
    'and it says WHY the ceiling is there, so a reader does not take it as accounting');
});
