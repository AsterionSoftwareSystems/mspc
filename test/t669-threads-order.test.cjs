'use strict';

/*
 * t-669 fix (2): an agent's own ThreadsPanel polls every 3s and re-grouped +
 * re-sorted conversations by most-recent-activity EVERY poll. If the human
 * is reading a conversation that isn't the most recently active one, and a
 * DIFFERENT conversation on the same agent gets a new message, the one being
 * read gets pushed down under the reader with no warning. stableThreadOrder()
 * freezes the position of any conversation already rendered; only a
 * brand-new conversation is free to take a position.
 *
 * Run: node --test test/t669-threads-order.test.cjs
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { groupThreads, orderOf, stableThreadOrder } = loadTs('src/renderer/src/components/threadsOrder.ts');

const mk = (over) => ({
  id: 'm1', conversation: 'c1', in_reply_to: null, from: 'kevin', to: 'god',
  act: 'inform', subject: 'status', body: 'x', hops: 0,
  requires_reply: false, needs_human: false, created_at: '2026-06-27T09:00:00.000Z',
  ...over
});

// Three conversations, B the most recently active. A human reading A (the
// MIDDLE one by activity) opens the panel here.
const POLL_1 = [
  mk({ id: 'a1', conversation: 'convA', subject: 'about A', created_at: '2026-06-27T09:00:00.000Z' }),
  mk({ id: 'b1', conversation: 'convB', subject: 'about B', created_at: '2026-06-27T10:00:00.000Z' }),
  mk({ id: 'c1', conversation: 'convC', subject: 'about C', created_at: '2026-06-27T08:00:00.000Z' })
];

test('groupThreads alone: most-recent-activity first (this is the correct FIRST render — no bug yet)', () => {
  const threads = groupThreads(POLL_1, 'no subject');
  assert.deepEqual(threads.map((t) => t.conversation), ['convB', 'convA', 'convC']);
});

// Now convC (the one NOT being read, currently last) gets a brand new
// message and becomes the most recently active. Nothing about convA (what
// the human is reading) changed at all.
const POLL_2 = [
  ...POLL_1,
  mk({ id: 'c2', conversation: 'convC', subject: 'about C', created_at: '2026-06-27T11:00:00.000Z' })
];

test('THE BUG, demonstrated: groupThreads alone reorders convA (the one being read) even though nothing in it changed', () => {
  const before = groupThreads(POLL_1, 'no subject').map((t) => t.conversation);
  const after = groupThreads(POLL_2, 'no subject').map((t) => t.conversation);
  assert.notDeepEqual(before, after, 'convC jumping to the top moves everything below it, including convA');
  assert.equal(after.indexOf('convA'), before.indexOf('convA') + 1, 'convA visibly moved down one slot with zero warning');
});

test('THE FIX: stableThreadOrder keeps convA (and convB) exactly where they were; only convC (now with new activity) is free to move', () => {
  const firstRender = groupThreads(POLL_1, 'no subject');
  const previousOrder = orderOf(firstRender); // ['convB', 'convA', 'convC']

  const freshSecondPoll = groupThreads(POLL_2, 'no subject');
  const stabilized = stableThreadOrder(freshSecondPoll, previousOrder);

  // convC already existed in previousOrder, so its SLOT is frozen too —
  // "already seen" means "don't move it", full stop, not "move it unless
  // it's the one that changed". Only a conversation absent from
  // previousOrder is free to place itself.
  assert.deepEqual(
    stabilized.map((t) => t.conversation),
    ['convB', 'convA', 'convC'],
    'every previously-seen conversation keeps its exact rendered position'
  );
});

test('a genuinely BRAND NEW conversation is free to take a position (nothing to preserve for it)', () => {
  const firstRender = groupThreads(POLL_1, 'no subject');
  const previousOrder = orderOf(firstRender); // ['convB', 'convA', 'convC']

  const withNewConvD = [
    ...POLL_2,
    mk({ id: 'd1', conversation: 'convD', subject: 'about D', created_at: '2026-06-27T12:00:00.000Z' })
  ];
  const freshPoll = groupThreads(withNewConvD, 'no subject');
  const stabilized = stableThreadOrder(freshPoll, previousOrder);

  assert.deepEqual(
    stabilized.map((t) => t.conversation),
    ['convD', 'convB', 'convA', 'convC'],
    'the brand-new conversation surfaces; the three already-seen ones keep their frozen relative order'
  );
});

test('first render ever (no previousOrder): stableThreadOrder is a no-op, natural activity order stands', () => {
  const fresh = groupThreads(POLL_1, 'no subject');
  assert.deepEqual(stableThreadOrder(fresh, []), fresh);
});

test('orderOf: extracts conversation ids in rendered order, for feeding back in as previousOrder next poll', () => {
  const threads = groupThreads(POLL_1, 'no subject');
  assert.deepEqual(orderOf(threads), ['convB', 'convA', 'convC']);
});
