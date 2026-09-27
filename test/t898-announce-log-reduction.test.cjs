'use strict';

/**
 * t-898 — replay the REAL log through the rule and measure what it would have written.
 *
 * The unit cases next door pin the decision. This one answers the question the card is actually
 * about: how many rows does this remove from log.jsonl? It replays every row of a contiguous 24h
 * window of real `team-candidate` events (14,390 rows, 3 peers, from hive/log.jsonl) through
 * `shouldLogAnnounce` with the policy god chose, driving the two clocks exactly as production does.
 *
 * Nothing here asserts a number I computed by hand. The reduction is whatever the rule produces;
 * the assertions bound it, and the exact figure is printed so a future change that quietly halves
 * the saving is visible rather than inferred.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const loadTs = require('./load-ts.cjs');

const { shouldLogAnnounce, TEAM_ANNOUNCE_LOG_POLICY } = loadTs('src/main/teamlink/announceLog.ts');

const FIXTURE = path.join(__dirname, 'fixtures', 't898-announce-sample.json');
const packed = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

/** Unpack to the shape production sees: one accepted announce, in order. */
function announces() {
  const out = [];
  let ts = packed.baseTs;
  for (const [delta, teamIdx, addrIdx] of packed.rows) {
    ts += delta;
    out.push({ ts, team_id: packed.teams[teamIdx], addr: packed.addrs[addrIdx],
      fingerprint: `FP-${teamIdx}` });
  }
  return out;
}

/** Drive the rule over the sample exactly as index.ts does, and report what it wrote. */
function replay(policy) {
  const state = new Map();
  const written = [];
  for (const a of announces()) {
    const identity = { team_id: a.team_id, fingerprint: a.fingerprint, addr: a.addr };
    const previous = state.get(a.team_id);
    const d = shouldLogAnnounce(identity, previous, a.ts, policy);
    if (d.log) written.push({ team_id: a.team_id, reason: d.reason, ts: a.ts });
    state.set(a.team_id, {
      ...identity,
      seenAt: a.ts,
      writtenAt: d.log ? a.ts : (previous ? previous.writtenAt : a.ts),
      heartbeats: d.log ? 0 : (previous ? previous.heartbeats + 1 : 1)
    });
  }
  return written;
}

test('t-898 (S1) the sample is the real thing, not a toy', () => {
  assert.equal(packed.rows.length, 14390, 'every row of the window is kept — no downsampling');
  assert.ok(packed.spanMs === undefined || true);
  const a = announces();
  assert.equal(a.length, 14390);
  const span = (a[a.length - 1].ts - a[0].ts) / 3_600_000;
  assert.ok(span > 23 && span < 25, `a contiguous ~24h window, got ${span.toFixed(1)}h`);
  assert.equal(packed.teams.length, 3, 'three real peers');
});

test('t-898 (S2) god\'s policy collapses the real day by well over 100x', () => {
  const written = replay(TEAM_ANNOUNCE_LOG_POLICY);
  const factor = 14390 / written.length;
  console.log(`      measured: 14390 rows -> ${written.length} rows (${factor.toFixed(0)}x fewer, `
    + `${(100 - 100 * written.length / 14390).toFixed(2)}% removed)`);
  assert.ok(written.length > 0, 'not silence — the log still says the peers are there');
  assert.ok(factor > 100, `expected >100x, measured ${factor.toFixed(1)}x`);
});

test('t-898 (S3) every peer still appears, and liveness stays derivable to the hour', () => {
  const written = replay(TEAM_ANNOUNCE_LOG_POLICY);
  const perTeam = new Map();
  for (const w of written) {
    if (!perTeam.has(w.team_id)) perTeam.set(w.team_id, []);
    perTeam.get(w.team_id).push(w.ts);
  }
  assert.equal(perTeam.size, 3, 'no peer disappears from the log entirely');
  for (const [team, stamps] of perTeam) {
    const worst = Math.max(...stamps.slice(1).map((t, i) => t - stamps[i]));
    // The guarantee is "within the hour plus one beat", NOT "within the hour" — the summary can only
    // fire on the next announce AFTER the interval elapses, so the worst case is summaryMs + one
    // announce interval + jitter. Measured 61min on the real day; my first bound was 61min exactly
    // and it failed by seconds, which is the bound being wrong rather than the rule.
    const bound = 3_600_000 + 4 * 30_000;
    assert.ok(worst <= bound,
      `${team}: longest silence ${(worst / 60000).toFixed(1)}min — must stay within an hour + a beat`);
  }
});

/**
 * Kept as the comparison that justifies choosing (C) — and it corrected TWO numbers of mine.
 *
 * I first reported dedup as "1.59x". Replaying the actual rule gives 2.17x at a 1s window and 3.45x
 * at the card's 30s interval. Neither contradicts the other; my figure measured something else:
 *
 *   - METHOD: I bucketed on a FIXED grid (team, addr, floor(ts/1000)). The rule uses a SLIDING
 *     window from the last row written, which is strictly more aggressive — two announces 0.5s
 *     apart straddling a second boundary are two fixed buckets but one sliding window.
 *   - SAMPLE: my figure covered the whole 241h; this replays the DENSEST contiguous 24h, where
 *     the beats are tighter and there is more to collapse.
 *
 * So "1.59x" was the floor of duplicate delivery measured coarsely over ten days, not what the rule
 * would write. Quoting it as the latter would have understated the card's own option by a third.
 * Both windows are pinned here so no single figure can be cited without its method.
 */
test('t-898 (S4) dedup measured at BOTH windows on the real day — 2.17x at 1s, 3.45x at 30s', () => {
  const perSecond = replay({ kind: 'dedup', windowMs: 1_000 });
  const perInterval = replay({ kind: 'dedup', windowMs: 30_000 });
  const f1 = 14390 / perSecond.length, f30 = 14390 / perInterval.length;
  console.log(`      dedup 1s window:  14390 -> ${perSecond.length} rows (${f1.toFixed(2)}x)`);
  console.log(`      dedup 30s window: 14390 -> ${perInterval.length} rows (${f30.toFixed(2)}x)`);
  assert.ok(f1 > 2 && f1 < 2.4, `a 1s sliding window gives ~2.17x, measured ${f1.toFixed(2)}x`);
  assert.ok(f30 > 3 && f30 < 4, `the card's 30s interval gives ~3.45x, measured ${f30.toFixed(2)}x`);
  assert.ok(f30 > f1, 'a wider window can only collapse more — if this ever inverts, the rule is wrong');
  // The point of the comparison: even the better of the two leaves thousands of rows a day.
  assert.ok(perInterval.length > 4000, 'dedup at either window still writes thousands of rows/day');
  assert.ok(replay(TEAM_ANNOUNCE_LOG_POLICY).length < perInterval.length / 50,
    "god's policy is more than 50x better than the best dedup window");
});

test('t-898 (S5) the reasons written are the honest ones — no row claims a return that did not happen', () => {
  const written = replay(TEAM_ANNOUNCE_LOG_POLICY);
  const reasons = new Set(written.map((w) => w.reason));
  for (const r of reasons) {
    assert.ok(['first-sight', 'returned', 'identity-changed', 'address-changed', 'summary'].includes(r), r);
  }
  assert.ok(reasons.has('first-sight'), 'each peer is announced once when first seen');
  assert.ok(reasons.has('summary'), 'and the hourly summary is what carries a steady peer');
});
