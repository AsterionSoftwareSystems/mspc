'use strict';

/**
 * t-916 TIP 2 — the decisions a plain cross-team message needs.
 *
 * Measured in t-912 on the shipped 0.4.658: the only thing that could cross the wire was a
 * fully-formed `task_request`, so a message a person typed fell through to the core's
 * unknown-recipient path and the operator was told the peer did not exist — about a peer that was
 * paired, consenting and seen minutes before. Ten days of one machine's log held zero envelopes and
 * zero `michael@` recipients: not one send had ever been able to leave.
 *
 * These cases pin the two pure decisions (address, payload) plus the two limits (body size, rate),
 * so the transport can be wired without any of them being argued.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  parseTeamAddress, buildMessagePayload, messageRefusalKey, MessageRate,
  MAX_MESSAGE_BODY_BYTES, MESSAGE_RATE_PER_PEER, MESSAGE_RATE_WINDOW_MS
} = loadTs('src/main/teamlink/messageWire.ts');
const { MAX_STRING_BYTES, ENVELOPE_TYPES } = loadTs('src/main/teamlink/envelope.ts');

const SELF = 'team-self';
const PEER = 'team-peer';

test('t916b (1) a well-formed address splits into agent and team', () => {
  assert.deepEqual(parseTeamAddress('michael@team-peer'), { ok: true, agent: 'michael', team: 'team-peer' });
});

test('t916b (2) a plain local id is NOT a team address — and that is not an error', () => {
  // The core routes local ids by themselves; saying "malformed" about `kelly` would be wrong.
  assert.deepEqual(parseTeamAddress('kelly'), { ok: false, reason: 'not-a-team-address' });
});

test('t916b (3) the two typo shapes are named APART, because they want different sentences', () => {
  // Written first with both collapsing to `not-a-team-address`, which passed — and that exposed
  // that `agent-empty`/`team-empty` were unreachable: the address regex required both halves to be
  // non-empty, so the two named reasons were dead code. A refusal nobody can reach is worse than no
  // refusal at all, because it reads like a feature.
  assert.deepEqual(parseTeamAddress('@team-peer'), { ok: false, reason: 'agent-empty' });
  assert.deepEqual(parseTeamAddress('michael@'), { ok: false, reason: 'team-empty' });
});

test('t916b (3b) ...and a bare `@` names the missing agent first, deterministically', () => {
  assert.deepEqual(parseTeamAddress('@'), { ok: false, reason: 'agent-empty' });
});

test('t916b (4) surrounding whitespace is forgiven — people paste addresses', () => {
  assert.deepEqual(parseTeamAddress('  michael@team-peer \n'), { ok: true, agent: 'michael', team: 'team-peer' });
});

test('t916b (5) a second @ is refused rather than guessed at', () => {
  assert.deepEqual(parseTeamAddress('a@b@c'), { ok: false, reason: 'not-a-team-address' });
});

test('t916b (6) the payload stamps OUR team on `from`, so provenance is not taken from the body', () => {
  const built = buildMessagePayload({ fromAgent: 'oscar', selfTeam: SELF, to: `michael@${PEER}`, body: 'hola' });
  assert.equal(built.ok, true);
  assert.equal(built.payload.from, `oscar@${SELF}`);
  assert.equal(built.payload.to, `michael@${PEER}`);
});

test('t916b (7) a missing subject is allowed; a missing conversation defaults to a thread', () => {
  const built = buildMessagePayload({ fromAgent: 'oscar', selfTeam: SELF, to: `michael@${PEER}`, body: 'hola' });
  assert.equal(built.payload.subject, '', 'people send bodies without subjects');
  assert.equal(built.payload.conversation, 'teams');
});

test('t916b (8) a supplied conversation is carried through, so a reply threads where expected', () => {
  const built = buildMessagePayload({ fromAgent: 'oscar', selfTeam: SELF, to: `michael@${PEER}`,
    body: 'hola', conversation: '  deploy-659 ' });
  assert.equal(built.payload.conversation, 'deploy-659');
});

test('t916b (9) a bad address refuses BEFORE anything is built', () => {
  assert.deepEqual(buildMessagePayload({ fromAgent: 'oscar', selfTeam: SELF, to: 'kelly', body: 'x' }),
    { ok: false, reason: 'not-a-team-address' });
});

test('t916b (10) an oversized body is refused here, not after signing', () => {
  // Refusing at the boundary matters: a body rejected after signEnvelope has already consumed a
  // sequence number and a queue slot.
  const body = 'x'.repeat(MAX_MESSAGE_BODY_BYTES + 1);
  assert.deepEqual(buildMessagePayload({ fromAgent: 'oscar', selfTeam: SELF, to: `michael@${PEER}`, body }),
    { ok: false, reason: 'body-too-large' });
});

test('t916b (11) a body exactly at the limit is allowed — the boundary is inclusive', () => {
  const body = 'x'.repeat(MAX_MESSAGE_BODY_BYTES);
  assert.equal(buildMessagePayload({ fromAgent: 'oscar', selfTeam: SELF, to: `michael@${PEER}`, body }).ok, true);
});

test('t916b (12) the size limit is measured in BYTES, not characters', () => {
  // 'é' is two bytes in UTF-8. A character count would let a body through that the envelope rejects.
  const body = 'é'.repeat(MAX_MESSAGE_BODY_BYTES / 2 + 1);
  assert.equal(body.length < MAX_MESSAGE_BODY_BYTES, true, 'fewer CHARACTERS than the limit...');
  assert.deepEqual(buildMessagePayload({ fromAgent: 'oscar', selfTeam: SELF, to: `michael@${PEER}`, body }),
    { ok: false, reason: 'body-too-large' }, '...and still refused, because bytes are what travel');
});

test('t916b (13) the local body ceiling matches the envelope its payload has to fit in', () => {
  assert.equal(MAX_MESSAGE_BODY_BYTES, MAX_STRING_BYTES,
    'duplicated across the boundary on purpose — pinned so a drift is loud rather than silent');
});

test('t916b (14) `message` is a real envelope type, not a string the wire will reject', () => {
  assert.ok(ENVELOPE_TYPES.includes('message'));
});

test('t916b (15) the rate limit allows a normal burst and then refuses', () => {
  const rate = new MessageRate();
  for (let i = 0; i < MESSAGE_RATE_PER_PEER; i += 1) {
    assert.equal(rate.take(PEER, 1_000), true, `message ${i + 1} within the limit`);
  }
  assert.equal(rate.take(PEER, 1_000), false, 'one past the limit is refused');
});

test('t916b (16) the window reopens, so a rate limit is never permanent', () => {
  const rate = new MessageRate();
  for (let i = 0; i < MESSAGE_RATE_PER_PEER; i += 1) rate.take(PEER, 1_000);
  assert.equal(rate.take(PEER, 1_000 + MESSAGE_RATE_WINDOW_MS - 1), false, 'still inside the window');
  assert.equal(rate.take(PEER, 1_000 + MESSAGE_RATE_WINDOW_MS), true, 'and open again on the boundary');
});

test('t916b (17) the limit is PER PEER — one noisy peer cannot mute another', () => {
  const rate = new MessageRate();
  for (let i = 0; i < MESSAGE_RATE_PER_PEER; i += 1) rate.take(PEER, 1_000);
  assert.equal(rate.take(PEER, 1_000), false);
  assert.equal(rate.take('other-team', 1_000), true, 'a different peer has its own budget');
});

test('t916b (18) unpairing forgets the counter, so a new pairing starts clean', () => {
  const rate = new MessageRate();
  for (let i = 0; i < MESSAGE_RATE_PER_PEER; i += 1) rate.take(PEER, 1_000);
  assert.equal(rate.take(PEER, 1_000), false);
  rate.forget(PEER);
  assert.equal(rate.take(PEER, 1_000), true);
});

test('t916b (19) every refusal has its OWN sentence — none share, none are missing', () => {
  const reasons = ['not-a-team-address', 'agent-empty', 'team-empty', 'unknown-team', 'no-consent',
    'comm-off', 'emergency-stop', 'body-too-large', 'rate-limited'];
  const keys = reasons.map(messageRefusalKey);
  assert.equal(new Set(keys).size, reasons.length, 'a shared sentence would hide which one happened');
  for (const k of keys) assert.match(k, /^teams\.send/);
});

/**
 * t-916 2g (Kelly's reading note) — the dedupe memory is bounded FOR REAL.
 *
 * The first version was a plain Set with a comment claiming it was "bounded by the rate ceiling".
 * The ceiling bounds the RATE, not the total: at 30/min/peer that is ~43k keys per peer per day,
 * growing for the life of the layer. A comment asserting a bound that does not exist is worse than
 * no comment, because it stops the next reader from checking. These cases make the claim checkable.
 */
test('t916b (20) the recent-envelope memory never grows past its cap', () => {
  const { RecentEnvelopes } = loadTs('src/main/teamlink/messageWire.ts');
  const seen = new RecentEnvelopes(4);
  for (let i = 0; i < 100; i += 1) seen.add(`k${i}`);
  assert.equal(seen.size, 4, 'the bound is enforced, not described');
});

test('t916b (21) it still remembers the RECENT ones — which is what a retry is', () => {
  const { RecentEnvelopes } = loadTs('src/main/teamlink/messageWire.ts');
  const seen = new RecentEnvelopes(3);
  seen.add('a'); seen.add('b'); seen.add('c');
  assert.equal(seen.has('c'), true);
  assert.equal(seen.has('a'), true, 'still inside the window');
  seen.add('d');
  assert.equal(seen.has('a'), false, 'the OLDEST is the one evicted');
  assert.equal(seen.has('d'), true);
});

test('t916b (22) re-adding a known key does not consume a slot', () => {
  const { RecentEnvelopes } = loadTs('src/main/teamlink/messageWire.ts');
  const seen = new RecentEnvelopes(2);
  seen.add('a'); seen.add('a'); seen.add('b');
  assert.equal(seen.has('a'), true, 'a repeated retry must not evict its own original');
  assert.equal(seen.size, 2);
});

test('t916b (23) the default cap is a real number, not Infinity', () => {
  const { SEEN_ENVELOPE_CAP, RecentEnvelopes } = loadTs('src/main/teamlink/messageWire.ts');
  assert.ok(Number.isInteger(SEEN_ENVELOPE_CAP) && SEEN_ENVELOPE_CAP > 0);
  const seen = new RecentEnvelopes();
  for (let i = 0; i < SEEN_ENVELOPE_CAP + 50; i += 1) seen.add(`k${i}`);
  assert.equal(seen.size, SEEN_ENVELOPE_CAP);
});

/**
 * t-916 2i (Ryan's R3, first half) — the memory has to survive a layer restart.
 *
 * He measured it: the ids lived only in memory, so restarting the layer and letting the peer retry
 * wrote a SECOND file for an envelope already delivered. A dedupe that forgets does not hold the
 * only promise it makes.
 */
test('t916b (24) a seeded set remembers what the previous layer delivered', () => {
  const { RecentEnvelopes } = loadTs('src/main/teamlink/messageWire.ts');
  const seen = new RecentEnvelopes(8, ['team-a:msg-1', 'team-a:msg-2']);
  assert.equal(seen.has('team-a:msg-1'), true, 'a restart must not re-deliver this');
  assert.equal(seen.has('team-a:msg-9'), false);
});

test('t916b (25) what it lists round-trips back through a seed', () => {
  const { RecentEnvelopes } = loadTs('src/main/teamlink/messageWire.ts');
  const first = new RecentEnvelopes(8);
  first.add('a'); first.add('b'); first.add('c');
  const restarted = new RecentEnvelopes(8, first.list());
  for (const k of ['a', 'b', 'c']) assert.equal(restarted.has(k), true, k);
});

test('t916b (26) an unreadable or hand-edited file degrades to "remember nothing", never throws', () => {
  // Forgetting risks ONE duplicate. Throwing on a delivery path loses the message.
  const { parseSeenEnvelopes } = loadTs('src/main/teamlink/messageWire.ts');
  for (const junk of [null, undefined, 42, 'text', [], { ids: 'nope' }, { ids: [1, 2] }, {}]) {
    assert.deepEqual(parseSeenEnvelopes(junk), [], `${JSON.stringify(junk)} must be survivable`);
  }
});

test('t916b (27) a file that grew past the cap is pruned to the NEWEST ids', () => {
  const { parseSeenEnvelopes, serializeSeenEnvelopes } = loadTs('src/main/teamlink/messageWire.ts');
  const many = Array.from({ length: 50 }, (_v, i) => `k${i}`);
  assert.deepEqual(parseSeenEnvelopes({ ids: many }, 3), ['k47', 'k48', 'k49'],
    'the recent ones are the ones a retry could be about');
  assert.deepEqual(serializeSeenEnvelopes(many, 2), { ids: ['k48', 'k49'] });
});

test('t916b (28) the file carries ONLY ids — no body, subject or address can leak through it', () => {
  const { serializeSeenEnvelopes } = loadTs('src/main/teamlink/messageWire.ts');
  const out = serializeSeenEnvelopes(['team-a:msg-1']);
  assert.deepEqual(Object.keys(out), ['ids']);
  assert.equal(JSON.stringify(out).includes('body'), false);
});

test('t916b (29) absurdly long entries are dropped rather than persisted', () => {
  const { parseSeenEnvelopes } = loadTs('src/main/teamlink/messageWire.ts');
  assert.deepEqual(parseSeenEnvelopes({ ids: ['ok', 'x'.repeat(500)] }), ['ok']);
});
