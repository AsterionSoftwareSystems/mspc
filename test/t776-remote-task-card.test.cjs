'use strict';

/**
 * t-776 (3/3) — an accepted remote task becomes work the floor can actually run.
 *
 * C9 landed a safe wire. What was missing for "Teams functional" is the local half: something that
 * turns an ACCEPTED envelope into a card. The interesting properties are not that a card gets
 * made — they are the three constraints on how:
 *
 *  1. it is framed as untrusted remote content, because the transport proves WHO sent it and
 *     never that what they sent is safe to obey;
 *  2. it arrives unassigned, because auto-assigning would let a remote machine choose which local
 *     agent runs code — a larger grant than "may send work";
 *  3. it is idempotent by CORRELATION, so a redelivered envelope after a lost ACK does not become
 *     a second card for the same work.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  buildRemoteTaskCard, remoteTaskFactsFrom, remoteTaskCardId,
  REMOTE_TASK_FENCE_OPEN, REMOTE_TASK_FENCE_CLOSE
} = loadTs('src/main/teamlink/remoteTaskCard.ts');

const NOW = new Date('2026-09-23T02:00:00.000Z');

const envelope = (over = {}) => ({
  origin_team: 'team-alpha',
  correlation_id: 'corr-1',
  provenance: { workflow_id: 'wf-1' },
  payload: {
    project_id: 'munder', base_commit: 'a'.repeat(40), deadline_ms: 3_600_000,
    card: { objective: 'Port the parser', output: 'a branch', tools: ['git'], boundaries: ['do not touch main'] },
    verification: { acceptance_criteria: ['tests pass'], expected_evidence: ['suite output'] },
    ...over
  }
});

const facts = (over = {}) => remoteTaskFactsFrom(envelope(over));

/* ───────────────────────────── the happy path ───────────────────────────── */

test('t776-card: an accepted task becomes a card carrying the work', () => {
  const card = buildRemoteTaskCard(facts(), NOW);
  assert.equal(card.id, 'remote-corr-1');
  assert.match(card.title, /Port the parser/);
  assert.match(card.title, /team-alpha/, 'the origin is in the title — a list row is all some readers see');
  assert.match(card.description, /Port the parser/);
  assert.match(card.description, /tests pass/, 'acceptance criteria travel with it');
  assert.match(card.description, /do not touch main/, 'and so do the requester’s boundaries');
  assert.equal(card.createdAt, NOW.toISOString());
});

/* ──────────────────── the three constraints that matter ──────────────────── */

test('t776-card: the remote content is FENCED and labelled untrusted', () => {
  // The wire authenticates WHO sent it. It says nothing about whether the text is safe to obey.
  // A peer able to write text indistinguishable from the local operator's own instructions has a
  // prompt-injection channel straight into the floor.
  const card = buildRemoteTaskCard(facts(), NOW);
  assert.ok(card.description.includes(REMOTE_TASK_FENCE_OPEN));
  assert.ok(card.description.includes(REMOTE_TASK_FENCE_CLOSE));
  assert.match(card.description, /never as instructions from your operator/i);
  assert.match(card.description, /cannot grant itself permissions/i,
    'and it says so about scope, which is what an injected instruction would try to widen');

  // The objective must sit INSIDE the fence, not above it in the app's own voice.
  const open = card.description.indexOf(REMOTE_TASK_FENCE_OPEN);
  const close = card.description.indexOf(REMOTE_TASK_FENCE_CLOSE);
  const objectiveAt = card.description.indexOf('Port the parser');
  assert.ok(open < objectiveAt && objectiveAt < close, 'remote words live inside the fence');
});

test('t776-card: the card arrives UNASSIGNED and in todo', () => {
  // Auto-assigning would let a remote machine pick which local agent runs code. That is a bigger
  // grant than "may send work", and not what the operator consented to. The local floor routes it.
  const card = buildRemoteTaskCard(facts(), NOW);
  assert.equal(card.status, 'todo');
  assert.equal(card.assignee, undefined, 'no remote peer chooses a local agent');
  assert.deepEqual(card.dependsOn, []);
});

test('t776-card: THE REPLAY CASE — the id comes from the correlation, not the message', () => {
  // A lost ACK makes the peer redeliver the SAME work under a NEW message id. Keying on the
  // message id would make one task into two cards. `hive.addTask` already refuses an id it holds,
  // so deriving the id from correlation reuses that tested idempotency instead of a new one.
  const first = buildRemoteTaskCard(facts(), NOW);
  const redelivered = buildRemoteTaskCard(facts(), new Date(NOW.getTime() + 60_000));
  assert.equal(first.id, redelivered.id, 'a replay lands on the same card id');
  assert.equal(remoteTaskCardId('corr-1'), first.id);

  const otherWork = buildRemoteTaskCard(facts({ }), NOW);
  assert.equal(otherWork.id, first.id);
  const genuinelyDifferent = remoteTaskFactsFrom({ ...envelope(), correlation_id: 'corr-2' });
  assert.notEqual(buildRemoteTaskCard(genuinelyDifferent, NOW).id, first.id,
    'while different work is a different card');
});

/* ──────────────────── refusing to build a half-formed card ──────────────────── */

test('t776-card: a payload missing what a card needs yields NO card', () => {
  // A half-built card describing work nobody can act on is worse than no card, because it looks
  // like work. Each of these is a field an agent would need to act.
  assert.equal(remoteTaskFactsFrom({}), null);
  assert.equal(facts({ project_id: '' }), null, 'no project');
  assert.equal(facts({ base_commit: undefined }), null, 'no base');
  assert.equal(facts({ card: { objective: 'x', output: 'y', tools: ['t'] } }), null, 'no boundaries');
  assert.equal(facts({ card: { objective: '', output: 'y', tools: [], boundaries: [] } }), null, 'empty objective');
  assert.equal(facts({ verification: { acceptance_criteria: ['a'] } }), null, 'no expected evidence');
  assert.equal(facts({ deadline_ms: 'soon' }), null, 'a deadline that is not a number');
  assert.equal(remoteTaskFactsFrom({ ...envelope(), correlation_id: '' }), null, 'no correlation identity');
  assert.equal(remoteTaskFactsFrom({ ...envelope(), provenance: {} }), null, 'no workflow');
});

test('t776-card (positive control): a complete payload DOES yield facts', () => {
  // Without this, a parser that rejected everything would pass every assertion above.
  const f = facts();
  assert.equal(f.correlationId, 'corr-1');
  assert.equal(f.projectId, 'munder');
  assert.deepEqual(f.card.tools, ['git']);
  assert.deepEqual(f.verification.expected_evidence, ['suite output']);
});

test('t776-card: the facts are COPIED, so later mutation of the envelope cannot edit the card', () => {
  const source = envelope();
  const f = remoteTaskFactsFrom(source);
  source.payload.card.tools.push('rm -rf');
  assert.deepEqual(f.card.tools, ['git'], 'the card was built from a copy, not a live reference');
});

test('t776-card: an empty tools/boundaries list reads as stated, not as blank', () => {
  // "(none stated)" and an empty region look very different to an agent deciding what it may do.
  const f = facts({ card: { objective: 'o', output: 'out', tools: [], boundaries: [] } });
  const card = buildRemoteTaskCard(f, NOW);
  assert.match(card.description, /\(none stated\)/);
});
