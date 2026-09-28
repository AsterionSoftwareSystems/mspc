'use strict';

/**
 * t-898 — the announce-log policy AS WIRED, driven twice with a moving clock.
 *
 * WHY THIS FILE EXISTS, and Jim's diagnosis was exact. `t898-announce-log` pins the rule and
 * `t898-announce-log-reduction` replays the real log through it, but both exercise
 * `shouldLogAnnounce` directly. The wiring harness next door builds a FRESH state and a FIXED
 * `now` per case and never calls one handler twice while asserting on what was logged — so three
 * mutants survived 106 cases:
 *
 *   `if (decision.log)` -> `if (true)`     every announce logged again (the 14,390 rows/day)
 *   `teamAnnounceLog?.set(...)` removed     every announce is first-sight, so: the same
 *   `writtenAt` never advanced              the summary fires on every announce after the hour
 *
 * All three are about STATE CARRIED BETWEEN ANNOUNCES, which a single call with a frozen clock
 * cannot see. So this harness gives the handler one state and a clock the test moves, and asserts
 * on the rows. That is the whole difference.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createIndexContext } = require('./indexTeamModuleVars.cjs');
const loadTs = require('./load-ts.cjs');

const ROOT = path.resolve(__dirname, '..');
const PEER = 'peer-1';
const T0 = 1_700_000_000_000;

const { TEAM_ANNOUNCE_LOG_POLICY, shouldLogAnnounce } = loadTs('src/main/teamlink/announceLog.ts');
const { OFFLINE_AFTER_MS, ANNOUNCE_INTERVAL_MS } = loadTs('src/main/teamlink/discovery.ts');

/** The `onCandidate` arrow out of index.ts — the real one, not a copy of its logic. */
function arrowSource() {
  const source = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  let found = null;
  const visit = (node) => {
    if (found) return;
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'onCandidate'
        && ts.isArrowFunction(node.initializer) && node.initializer.parameters.length === 2) {
      found = node.initializer.getText(sf);
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  assert.ok(found, 'onCandidate must still be an arrow property on the Discovery options');
  return found;
}
const ARROW = arrowSource();

const peerRecord = (over = {}) => ({ team_id: PEER, codename: 'Graceful Chili', host_name: 'winbox',
  os: 'win', fingerprint: 'FP1', role: 'normal', pubkey: 'PK', pairedAt: 1, last_seen: 1,
  addresses: [{ host: '192.168.10.196', port: 53318, learned: 'discovery', ts: 1 }],
  orchestrationConsent: true, ...over });

/**
 * ONE handler with ONE state and a clock the caller moves. The difference from the sibling harness
 * is exactly this: state survives across calls, and `now` is read per call rather than captured.
 */
function liveHandler({ peers = { [PEER]: peerRecord() } } = {}) {
  const logged = [];
  let clock = T0;
  const context = createIndexContext({
    teamPeerSeen: new Map(),
    teamAnnounceLog: new Map(),          // ONE map, kept across every call below
    layerIsCurrent: () => true,
    pinnedIdentityConflict: () => null,
    shouldLogAnnounce,
    TEAM_ANNOUNCE_LOG_POLICY,
    broadcastTeamsChanged: () => {},
    hive: { appendLog: (row) => logged.push(row) },
    pairing: { onAnnounce: () => {} },
    link: { listPeers: () => peers, markPeerAddress: () => false },
    Date: { now: () => clock }          // read per call, so the test can move time
  });
  vm.runInContext(`globalThis.__on = ${ts.transpileModule(ARROW, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS
  }}).outputText.replace(/;\s*$/, '')};`, context);
  const fn = vm.runInContext('globalThis.__on', context);
  return {
    logged,
    advance: (ms) => { clock += ms; },
    at: () => clock,
    announce: (over = {}) => fn({ v: 1, app: 'mspc-teams', team_id: PEER, codename: 'Graceful Chili',
      os: 'win', fingerprint: 'FP1', port: 53318, team_protocol: 1, ...over }, '192.168.10.196')
  };
}

const candidateRows = (h) => h.logged.filter((r) => r.kind === 'team-candidate');

/** (a) Jim's first assert: kills the "log everything" and "never remember" mutants. */
test('t898-w (1) two identical announces to the SAME handler write ONE row', () => {
  const h = liveHandler();
  h.announce();
  h.advance(ANNOUNCE_INTERVAL_MS);
  h.announce();
  assert.equal(candidateRows(h).length, 1,
    'the second beat is not news — this is the 14,390 rows/day the card removes');
  assert.equal(candidateRows(h)[0].reason, 'first-sight');
});

test('t898-w (2) a long run of healthy beats stays at ONE row', () => {
  const h = liveHandler();
  for (let i = 0; i < 20; i += 1) { h.announce(); h.advance(ANNOUNCE_INTERVAL_MS); }
  assert.equal(candidateRows(h).length, 1, '20 beats, one row: the whole point of the card');
});

/** (b) Jim's second assert: kills the "writtenAt never advances" mutant. */
test('t898-w (3) past the summary interval a SECOND row appears, and only one', () => {
  const h = liveHandler();
  h.announce();                                     // first-sight
  // Beat steadily for just over the summary window, so `seenAt` never goes stale: a "returned"
  // row would prove nothing about the summary.
  for (let i = 0; i < 125; i += 1) { h.advance(ANNOUNCE_INTERVAL_MS); h.announce(); }
  const rows = candidateRows(h);
  assert.equal(rows.length, 2, `expected first-sight + one summary, got ${rows.map((r) => r.reason)}`);
  assert.equal(rows[1].reason, 'summary');
});

test('t898-w (4) ...and the next beat after the summary does NOT add a third', () => {
  const h = liveHandler();
  h.announce();
  for (let i = 0; i < 125; i += 1) { h.advance(ANNOUNCE_INTERVAL_MS); h.announce(); }
  assert.equal(candidateRows(h).length, 2);
  h.advance(ANNOUNCE_INTERVAL_MS);
  h.announce();
  assert.equal(candidateRows(h).length, 2,
    'if writtenAt did not advance, every beat past the hour would write a summary');
});

/** (c) Jim's optional third: the return, with what the previous row knew. */
test('t898-w (5) a peer that goes quiet past the offline window logs `returned`', () => {
  const h = liveHandler();
  h.announce();
  h.advance(OFFLINE_AFTER_MS + 1);
  h.announce();
  const rows = candidateRows(h);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].reason, 'returned');
});

test('t898-w (6) the `returned` row carries the suppressed beat count and the previous sighting', () => {
  const h = liveHandler();
  h.announce();                                     // first-sight, heartbeats reset to 0
  h.advance(ANNOUNCE_INTERVAL_MS); h.announce();    // suppressed beat 1
  h.advance(ANNOUNCE_INTERVAL_MS); h.announce();    // suppressed beat 2
  const lastSeenBefore = h.at();
  h.advance(OFFLINE_AFTER_MS + 1);
  h.announce();
  const returned = candidateRows(h).at(-1);
  assert.equal(returned.reason, 'returned');
  assert.equal(returned.heartbeats, 2, 'how many beats were swallowed while it was quiet');
  assert.equal(returned.lastSeen, lastSeenBefore, 'and when we last actually heard it');
});

test('t898-w (7) a changed fingerprint is news immediately, mid-run', () => {
  const h = liveHandler();
  h.announce();
  h.advance(ANNOUNCE_INTERVAL_MS);
  h.announce({ fingerprint: 'FP2' });
  const rows = candidateRows(h);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].reason, 'identity-changed',
    'a pinned team_id whose fingerprint moved must never wait for a summary');
});
