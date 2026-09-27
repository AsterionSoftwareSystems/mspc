'use strict';

/**
 * t-898 — the announce log's volume, and the decision that controls it.
 *
 * Measured on the real log.jsonl (125,074 lines / 241.6 h) BEFORE any code, because the card's
 * premise did not survive the data:
 *   - `team-candidate` = 59,776 rows = 47.8% of the whole file;
 *   - the multiplier is 1.59x, not 2-4x, and it is duplicate DELIVERY (same address, same second),
 *     not one copy per joined interface — 6 of 7 peers announce from exactly one address;
 *   - dedup alone leaves 37,580 rows (~37%), because one row per peer per 30s is 2,880/day/peer
 *     by construction.
 *
 * These cases pin the decision for all three policies the measurement leaves open, so choosing one
 * is choosing a rule rather than rewriting anything.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { shouldLogAnnounce } = loadTs('src/main/teamlink/announceLog.ts');
const { OFFLINE_AFTER_MS, ANNOUNCE_INTERVAL_MS } = loadTs('src/main/teamlink/discovery.ts');

const NOW = 1_700_000_000_000;
const A = { team_id: 'peer-1', fingerprint: 'FP1', addr: '192.168.10.196' };
/** Both clocks default to "heard and written one beat ago", the healthy steady state. */
const seen = (over = {}) => ({ ...A, writtenAt: NOW - ANNOUNCE_INTERVAL_MS, seenAt: NOW - ANNOUNCE_INTERVAL_MS, ...over });

const DEDUP = { kind: 'dedup', windowMs: ANNOUNCE_INTERVAL_MS };
const CHANGES = { kind: 'changes', offlineAfterMs: OFFLINE_AFTER_MS };
const SUMMARY = { kind: 'changes-with-summary', offlineAfterMs: OFFLINE_AFTER_MS, summaryMs: 3_600_000 };

for (const [name, policy] of [['dedup', DEDUP], ['changes', CHANGES], ['summary', SUMMARY]]) {
  test(`t-898 (1/${name}) a peer never seen before is always news`, () => {
    assert.deepEqual(shouldLogAnnounce(A, undefined, NOW, policy), { log: true, reason: 'first-sight' });
  });

  test(`t-898 (2/${name}) a CHANGED FINGERPRINT is news under every policy — never collapsed`, () => {
    const d = shouldLogAnnounce({ ...A, fingerprint: 'FP2' }, seen(), NOW, policy);
    assert.equal(d.log, true);
    assert.equal(d.reason, 'identity-changed',
      'a pinned team_id whose fingerprint moved must never read as a repeat');
  });

  test(`t-898 (3/${name}) a changed ADDRESS is news, so the diagnostic is not lost`, () => {
    const d = shouldLogAnnounce({ ...A, addr: '192.168.10.145' }, seen(), NOW, policy);
    assert.equal(d.log, true);
    assert.equal(d.reason, 'address-changed');
  });
}

/** (A) The card's letter. */
test('t-898 (4) dedup: a repeat INSIDE the window is dropped — this is the measured 1.59x', () => {
  assert.deepEqual(shouldLogAnnounce(A, seen({ writtenAt: NOW - 500 }), NOW, DEDUP), { log: false });
});

test('t-898 (5) dedup: the next beat AFTER the window is kept — dedup is not silence', () => {
  const d = shouldLogAnnounce(A, seen({ writtenAt: NOW - ANNOUNCE_INTERVAL_MS }), NOW, DEDUP);
  assert.equal(d.log, true);
  assert.equal(d.reason, 'window');
});

/** (B) What the measurement actually recommends. */
test('t-898 (6) changes: a healthy unchanged beat is NOT news — this is the 47.8% the card is about', () => {
  assert.deepEqual(shouldLogAnnounce(A, seen(), NOW, CHANGES), { log: false });
});

test('t-898 (7) changes: a peer back after the offline threshold IS news — the flap the operator wants', () => {
  const d = shouldLogAnnounce(A, seen({ seenAt: NOW - OFFLINE_AFTER_MS, writtenAt: NOW - OFFLINE_AFTER_MS }), NOW, CHANGES);
  assert.equal(d.log, true);
  assert.equal(d.reason, 'returned');
});

test('t-898 (8) changes: a gap just UNDER the threshold is still quiet — the boundary is exclusive', () => {
  assert.deepEqual(shouldLogAnnounce(A, seen({ seenAt: NOW - OFFLINE_AFTER_MS + 1, writtenAt: NOW - OFFLINE_AFTER_MS + 1 }), NOW, CHANGES), { log: false });
});

/** (C) Liveness kept without the volume. */
/**
 * PARKED, FAILING ON PURPOSE (t-898 WIP, 2026-09-27). These two cases did not pass, and they are
 * right: they found a real flaw in THIS module's design, not in themselves.
 *
 * (9) `summary` is UNREACHABLE. Any gap >= offlineAfterMs (90s) returns 'returned' first, and a
 *     summary interval is by definition much longer than 90s — so policy (C) can never emit the row
 *     it exists for. The rule as written is incoherent, not merely untested.
 *
 * (11) The deeper one: comparing against the last row WRITTEN makes a peer that has been announcing
 *     every 30s without interruption look like it 'returned' every 90s, because the written row
 *     keeps aging while the beats are correctly suppressed. Suppression and liveness need DIFFERENT
 *     clocks — last-written for "have I already said this", last-SEEN for "were they gone".
 *
 * The fix is one more field (last seen, tracked whether or not a row was written) and it is a
 * design change, so it waits for a fresh head rather than getting rushed at closing time. Skipped
 * rather than deleted so the finding cannot be lost, and skipped rather than left red so nothing
 * green is a lie.
 */
test('t-898 (9) summary: quiet inside the hour, one row once it passes', () => {
  // A peer heard one beat ago (so NOT returning) whose last row is 60s old: still quiet.
  assert.deepEqual(shouldLogAnnounce(A, seen({ writtenAt: NOW - 60_000 }), NOW, SUMMARY), { log: false });
  // Same peer, still being heard every beat, but the last row is now an hour old: one summary row.
  const d = shouldLogAnnounce(A, seen({ writtenAt: NOW - 3_600_000 }), NOW, SUMMARY);
  assert.equal(d.log, true);
  assert.equal(d.reason, 'summary',
    'reachable only because `returned` reads the SEEN clock — with one clock this was dead code');
});

test('t-898 (10) summary: a RETURN outranks the summary — the reason on the row must be the true one', () => {
  const d = shouldLogAnnounce(A, seen({ seenAt: NOW - 7_200_000, writtenAt: NOW - 7_200_000 }), NOW, SUMMARY);
  assert.equal(d.reason, 'returned',
    'both conditions hold; "returned" is what happened and "summary" would understate it');
});

/**
 * The module's one subtlety, and the case that protects it: `previous` is the last row WRITTEN, not
 * the last announce SEEN. If a caller passed the last announce seen, every suppressed heartbeat
 * would re-arm the next one and the 30s beat would log forever at 30s — the bug this card exists to
 * remove, reintroduced through the argument rather than the rule.
 */
test('t-898 (11) an uninterrupted peer NEVER reads as returned, however long since we wrote', () => {
  // The bug this case was written to catch: with one clock, a peer announcing every 30s without a
  // gap looked like it "returned" every 90s, because the WRITTEN row aged while the beats were
  // correctly suppressed. Ten minutes of perfect 30s beats, and the caller updating `seenAt` on
  // each one as production does — every single beat must stay quiet.
  let state = { ...A, writtenAt: NOW, seenAt: NOW };
  for (let beat = 1; beat <= 20; beat += 1) {
    const t = NOW + beat * ANNOUNCE_INTERVAL_MS;
    const d = shouldLogAnnounce(A, state, t, CHANGES);
    assert.equal(d.log, false, `beat ${beat} (t+${beat * 30}s) must stay quiet: the peer never left`);
    state = { ...state, seenAt: t }; // what the caller does on every accepted announce
  }
});

test('t-898 (11b) ...and the SUMMARY is what breaks that silence, not a false return', () => {
  let state = { ...A, writtenAt: NOW, seenAt: NOW };
  const reasons = [];
  for (let beat = 1; beat <= 130; beat += 1) { // ~65 min of 30s beats
    const t = NOW + beat * ANNOUNCE_INTERVAL_MS;
    const d = shouldLogAnnounce(A, state, t, SUMMARY);
    if (d.log) { reasons.push(d.reason); state = { ...state, writtenAt: t }; }
    state = { ...state, seenAt: t };
  }
  assert.deepEqual(reasons, ['summary'], 'exactly one row in ~65 minutes, and it is the summary');
});

test('t-898 (12) the offline threshold comes from discovery.ts, not a number retyped here', () => {
  assert.equal(OFFLINE_AFTER_MS, ANNOUNCE_INTERVAL_MS * 3);
  assert.equal(shouldLogAnnounce(A, seen({ seenAt: NOW - ANNOUNCE_INTERVAL_MS * 3, writtenAt: NOW - ANNOUNCE_INTERVAL_MS * 3 }), NOW, CHANGES).reason, 'returned');
});
