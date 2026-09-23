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
  assert.match(blind.verification.spend_note, /placeholders, not a measurement/,
    'a reader in a log must not have to know what the zeros imply');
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
