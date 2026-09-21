'use strict';

/**
 * t-774 (1), (2) and (5) — the decisions that stand between a failed call and the user's
 * own words disappearing.
 *
 * All three sites shared one defect and it was not "no try/catch". It was that the IPC
 * they call RESOLVES `{ ok: false }` instead of throwing, so every `try`/`catch` around
 * them was guarding the one failure shape that does not happen. The line after the await
 * ran on a refusal exactly as it ran on a success — and that line cleared a draft, or
 * declared an answer delivered, or left a shelf empty.
 *
 * So each test below feeds a REFUSAL THAT RESOLVES, which is the shape the bug lives in,
 * alongside the rejecting shape and a positive control. `{ ok: false }` and a lost call
 * have to reach the same visible outcome, because to the person at the screen they are
 * the same event.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { replyOutcome, clearSubmitted } = loadTs('src/renderer/src/components/threadsReply.ts');
const { answerOutcome } = loadTs('src/renderer/src/components/askMeFlow.ts');
const { curatedShelfState, shelfVisible } = loadTs('src/renderer/src/components/curatedShelf.ts');

const FALLBACK = 'The reply was not sent. It is still here — try again.';

/* ──────────────────────────── (1) the thread reply ──────────────────────────── */

test('t774-1: a REFUSAL THAT RESOLVES is not a send — the shape the bug lived in', () => {
  // `hiveSend` answers { ok: false }; it does not throw. The old code awaited it and
  // cleared the draft on the next line, so the reply was gone AND never sent.
  const out = replyOutcome({ ok: false, error: 'inbox is read-only' }, FALLBACK);
  assert.equal(out.sent, false, 'nothing may be cleared on the strength of this');
  assert.equal(out.note, 'inbox is read-only', 'and the reason is the one main gave');
});

test('t774-1: a lost call is the same event, with copy to show', () => {
  const out = replyOutcome(null, FALLBACK);
  assert.equal(out.sent, false);
  assert.equal(out.note, FALLBACK, 'a failure with no reason still says something');
});

test('t774-1 (positive control): a confirmed send reports itself as one', () => {
  const out = replyOutcome({ ok: true }, FALLBACK);
  assert.equal(out.sent, true);
  assert.equal(out.note, '');
});

test("t774-1 RYAN H1: the clear is an UPDATER, so it cannot undo edits made while sending", () => {
  // The regression Ryan reproduced: my first version took the drafts map as an argument
  // — captured BEFORE the await — and handed a new one back for the caller to store.
  // A send that took two seconds and then failed put every draft back to what it had
  // been two seconds earlier, in this conversation and in every other one.
  //
  // This is the shape that makes that unavailable: the updater runs against whatever
  // state exists at the moment it is applied.
  const atSubmit = { 'conv-7': 'original', 'conv-9': 'other' };
  const whileInFlight = { 'conv-7': 'original, now with more', 'conv-9': 'other, edited too' };

  const apply = clearSubmitted('conv-7', atSubmit['conv-7']);
  assert.deepEqual(apply(whileInFlight), whileInFlight,
    'the draft changed under the send, so the success does not touch it');
  assert.equal(apply(whileInFlight)['conv-9'], 'other, edited too',
    'and an unrelated conversation is never in scope to begin with');
});

test('t774-1 RYAN H1: a confirmed send clears ONLY that conversation, and only if unchanged', () => {
  const drafts = { 'conv-7': 'sent for real', 'conv-9': 'untouched' };
  const after = clearSubmitted('conv-7', 'sent for real')(drafts);

  assert.equal(after['conv-7'], '');
  assert.equal(after['conv-9'], 'untouched');
  assert.notEqual(after, drafts, 'a real clear returns a new map');
});

test('t774-1 RYAN H1: an absent draft is not clobbered into existence', () => {
  const apply = clearSubmitted('conv-7', 'something');
  assert.deepEqual(apply({}), {}, 'nothing matched, so nothing is written');
});

/* ─────────────────── (2) the human answer to a blocked card ─────────────────── */

test('t774-2: THE CASE — the answer is SAVED and the god is not told', () => {
  // The exact sequence from Jim's census: hivePatchTask says ok, hiveSend resolves
  // { ok: false } without throwing, the old catch never fires, the draft is cleared and
  // the screen shows the answer accepted. The answer sits on the card and the task is
  // blocked forever, with nothing anywhere to say so.
  const out = answerOutcome({ ok: true }, { ok: false, error: 'god inbox is full' });

  assert.equal(out.saved, true, 'the answer really is on the card');
  assert.equal(out.notified, false, 'and nobody was told');
  assert.equal(out.kind, 'savedNotNotified');
  assert.equal(out.keepOnBoard, true, 'so it must stay visible somewhere');
  assert.equal(out.retryNotifyOnly, true, 'and a retry re-sends the notice, never the answer');
  assert.equal(out.reason, 'god inbox is full');
});

test('t774-2: a lost notify call is the same event as a refused one', () => {
  const out = answerOutcome({ ok: true }, null);
  assert.equal(out.saved, true);
  assert.equal(out.notified, false);
  assert.equal(out.kind, 'savedNotNotified');
  assert.equal(out.retryNotifyOnly, true);
});

test('t774-2: when the SAVE fails, the draft is what must survive', () => {
  // Different failure, different answer: nothing was recorded, so the only copy of the
  // answer is the one in the box. Clearing it here would be the ThreadsPanel bug again.
  const out = answerOutcome({ ok: false, error: 'task changed underneath' }, undefined);

  assert.equal(out.saved, false);
  assert.equal(out.clearDraft, false, 'the text stays where the user can see it');
  assert.equal(out.kind, 'notSaved');
  assert.equal(out.keepOnBoard, true);
  assert.equal(out.retryNotifyOnly, false, 'there is nothing saved to merely re-announce');
});

test('t774-2: a lost SAVE call is not a save', () => {
  const out = answerOutcome(null, undefined);
  assert.equal(out.saved, false);
  assert.equal(out.clearDraft, false);
  assert.equal(out.kind, 'notSaved');
});

test('t774-2 (positive control): both steps landing clears the draft and shows nothing', () => {
  const out = answerOutcome({ ok: true }, { ok: true });
  assert.equal(out.saved, true);
  assert.equal(out.notified, true);
  assert.equal(out.clearDraft, true);
  assert.equal(out.kind, 'none');
  assert.equal(out.keepOnBoard, false, 'the card is genuinely done with this board');
});

test('t774-2: the two failures are told apart — they are not one "it failed" state', () => {
  // The distinction is the whole fix: one keeps the draft, the other keeps the card
  // visible and offers a notify-only retry. Collapsing them would either lose the answer
  // or double it.
  const saveFailed = answerOutcome({ ok: false }, undefined);
  const notifyFailed = answerOutcome({ ok: true }, { ok: false });
  assert.notEqual(saveFailed.clearDraft, notifyFailed.clearDraft);
  assert.notEqual(saveFailed.retryNotifyOnly, notifyFailed.retryNotifyOnly);
});

/* ─────────────────────── (5) the curated shelf, on READ ─────────────────────── */

const VIEW = { id: 'x', title: 'X', oneLiner: '', license: 'MIT', enabled: false, files: 1, bytes: 10, origin: '' };

test('t774-5: a refused catalog is a FAILURE, not an empty shelf', () => {
  // `{ ok: false }` is what main returns for a catalog that will not validate. The old
  // read ignored it, so the shelf silently ceased to exist.
  const state = curatedShelfState({ ok: false, error: 'the shipped catalog was refused' }, []);

  assert.equal(state.failed, true);
  assert.deepEqual(state.skills, []);
  assert.equal(state.reason, 'the shipped catalog was refused');
  assert.equal(shelfVisible(state), true,
    'and with zero rows it must STILL be drawn — otherwise the message has nowhere to go');
});

test('t774-5: a lost call is a failure too', () => {
  const state = curatedShelfState(null, []);
  assert.equal(state.failed, true);
  assert.equal(shelfVisible(state), true);
});

test('t774-5: a refused REFRESH does not wipe a shelf that is already correct', () => {
  // The listWebhooks rule from triggers/api: null on failure, never []. Adopting an
  // empty list over one dropped IPC would delete rows that are perfectly good.
  const state = curatedShelfState({ ok: false }, [VIEW]);
  assert.deepEqual(state.skills, [VIEW], 'the rows on screen stand');
  assert.equal(state.failed, true, 'and the failure is still reported');
});

test('t774-5 (positive control): a healthy read shows the rows and no error', () => {
  const state = curatedShelfState({ ok: true, skills: [VIEW] }, []);
  assert.equal(state.failed, false);
  assert.deepEqual(state.skills, [VIEW]);
  assert.equal(shelfVisible(state), true);
});

test('t774-5: a build that genuinely ships no curated skills draws no shelf', () => {
  // The distinction the old code could not make, and the reason `failed` exists as a
  // separate flag rather than being inferred from an empty list.
  const state = curatedShelfState({ ok: true, skills: [] }, []);
  assert.equal(state.failed, false);
  assert.equal(shelfVisible(state), false, 'nothing to show AND nothing to say');
});
