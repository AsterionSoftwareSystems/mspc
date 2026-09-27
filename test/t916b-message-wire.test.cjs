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
