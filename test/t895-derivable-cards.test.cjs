'use strict';

/**
 * t-895 — which cards the peer card is allowed to offer, and the one exclusion it makes.
 *
 * The decision that could be silently wrong here is not markup: it is WHICH cards appear. Two
 * ways to get it wrong, in opposite directions — offering finished work (a mistake with no
 * sentence attached), or hiding a card the operator could still send (the discoverability bug
 * this whole card exists to fix, rebuilt one screen further in).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { derivableCards } = loadTs('src/renderer/src/teams/derivableCards.ts');
const ledger = (...tasks) => ({ tasks });
const ids = (raw) => derivableCards(raw).map((c) => c.id);

test('t895 (C1) open cards are offered and a finished one is not', () => {
  const cards = derivableCards(ledger(
    { id: 'TP-1', title: 'todo one', status: 'todo' },
    { id: 'TP-2', title: 'in flight', status: 'doing' },
    { id: 'TP-3', title: 'blocked one', status: 'blocked' },
    { id: 'TP-4', title: 'shipped', status: 'done' }
  ));
  assert.deepEqual(cards.map((c) => c.id), ['TP-1', 'TP-2', 'TP-3']);
  assert.equal(cards[0].title, 'todo one');
});

test('t895 (C2) a card waiting on a HUMAN answer is still offered — on purpose', () => {
  // `describeOffload` refuses it under `human-qa` and the dialog prints "This card is waiting on
  // an answer from you. Answer it first." That is a sentence naming a fix the operator can carry
  // out from here, which is exactly what `offerablePeers` cannot say about a machine that has not
  // consented — hence the different treatment. Dropping the card would hide a refusal that helps.
  assert.deepEqual(ids(ledger({ id: 'TP-9', title: 'needs you', status: 'todo',
    humanQA: [{ q: '?' }] })), ['TP-9']);
});

test('t895 (C3) a card with no id is dropped: a proposal is built FROM the id', () => {
  assert.deepEqual(ids(ledger({ title: 'nameless', status: 'todo' }, { id: '   ', status: 'todo' },
    { id: 'TP-7', status: 'todo' })), ['TP-7']);
});

test('t895 (C4) an untitled card shows its id rather than an empty line', () => {
  assert.deepEqual(derivableCards(ledger({ id: 'TP-8', status: 'todo' })),
    [{ id: 'TP-8', title: 'TP-8', status: 'todo' }]);
  assert.equal(derivableCards(ledger({ id: 'TP-8', title: '   ', status: 'todo' }))[0].title, 'TP-8');
});

test('t895 (C5) a status the ledger never wrote is treated as open, not as done', () => {
  // The ledger is hand-written. A card with a typo in `status` is still work somebody may want to
  // send; silently swallowing it would be the hiding failure again.
  assert.deepEqual(ids(ledger({ id: 'TP-6', title: 'x' }, { id: 'TP-5', title: 'y', status: 'nonsense' })),
    ['TP-6', 'TP-5']);
});

test('t895 (C6) anything that is not a ledger yields nothing, and never throws', () => {
  for (const raw of [null, undefined, 'tasks', 42, {}, { tasks: null }, { tasks: {} }, ledger(null, 7, 'x')]) {
    assert.deepEqual(derivableCards(raw), [], `${JSON.stringify(raw)} must be empty, not an error`);
  }
});
