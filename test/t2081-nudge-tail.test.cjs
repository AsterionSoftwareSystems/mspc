'use strict';

/**
 * t-2081 — why the Enter after a typed nudge never lands.
 *
 * THE MEASURED CAUSE, and it is a property of the code rather than a reading of one episode:
 * `retryUnsubmittedEnter` decides "is our draft still on the prompt?" with `draftTail`, the last
 * 16 non-whitespace characters of what it typed, looked for anywhere in the last 40 terminal
 * lines. Every inbox nudge ends with the same sentence, so that tail is the CONSTANT
 * `lyneedadecision.` for every nudge, to every agent, forever. The retry therefore cannot tell
 * its own live draft from the transcript ECHO of an earlier nudge that already submitted: it
 * presses Enter on an empty prompt and holds the agent's whole queue until unrelated output
 * finally scrolls the echo away.
 *
 * `isInboxNudge` matches the HEAD of the text precisely BECAUSE "every nudge carries different
 * ids". Two functions in the same system, opposite assumptions about where the variation lives,
 * and the retry picked the end — where there is none.
 *
 * The fix has two halves because the two writers have different evidence available: the renderer
 * can read the input BOX (it already does for the slash path), and main's watchdog cannot —
 * `promptBlockFromRows` needs xterm rows and a cursor row. So the box check goes where a box
 * exists, and a per-delivery marker fixes the tail everywhere else.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const SV = loadTs('src/shared/submitVerify.ts');
const NUDGE = loadTs('src/shared/hiveNudge.ts');

// ── the cause, measured ─────────────────────────────────────────────────────

test('THE CAUSE: every nudge has the SAME draftTail, whatever ids it names', () => {
  const a = NUDGE.inboxNudgeText(['2026-10-25T12-00-00-000Z-aaaaaa']);
  const b = NUDGE.inboxNudgeText(['q-1792929907889-1225', 'q-1792951231893-1253']);
  const c = NUDGE.inboxNudgeText([]);
  assert.notEqual(a, b, 'the texts themselves differ');
  assert.notEqual(b, c);
  assert.equal(SV.draftTail(a), 'lyneedadecision.');
  assert.equal(SV.draftTail(b), 'lyneedadecision.');
  assert.equal(SV.draftTail(c), 'lyneedadecision.');
  // Which is the whole bug in one line: the screen test cannot separate two different nudges.
  assert.equal(SV.draftConsumedByScreen(`transcript echo of: ${a}`, SV.draftTail(b)), false,
    'B’s tail is "still visible" in a screen that only ever held A');
});

test('a marker drawn from the ids DOES separate them', () => {
  const a = NUDGE.inboxNudgeText(['2026-10-25T12-00-00-000Z-aaaaaa']);
  const b = NUDGE.inboxNudgeText(['q-1792929907889-1225']);
  const ma = NUDGE.nudgeMarker(a);
  const mb = NUDGE.nudgeMarker(b);
  assert.notEqual(ma, mb);
  assert.ok(a.includes(ma) && b.includes(mb), 'and each marker is text we really typed');
  assert.equal(NUDGE.nudgeMarker(NUDGE.inboxNudgeText([])), undefined,
    'an id-less nudge has nothing unique in it, and says so rather than inventing one');
});

// ── the retry, driven ───────────────────────────────────────────────────────

/** A fake terminal: a screen, an optional input box, and a record of what was written. */
function term({ screen = '', box = undefined, submitAfter = Infinity } = {}) {
  const t = {
    writes: [], rounds: [], screen, box,
    io: null
  };
  let enters = 0;
  t.io = {
    write: async (d) => { t.writes.push(d); enters++; if (enters >= submitAfter) t.submitted = true; return { ok: true }; },
    sleep: async () => {},
    submitted: () => t.submitted === true,
    screen: () => t.screen,
    onRound: (info) => t.rounds.push(info)
  };
  if (box !== undefined) t.io.promptBlock = () => t.box;
  return t;
}

test('THE BUG, reproduced: an echo of an EARLIER nudge keeps the retry pressing Enter', async () => {
  const earlier = NUDGE.inboxNudgeText(['old-id-1']);
  const ours = NUDGE.inboxNudgeText(['new-id-2']);
  // The prompt is EMPTY — our Enter was absorbed and nothing of ours is on it. The last 40 lines
  // still hold the transcript of the nudge that DID submit a minute ago.
  const t = term({ screen: `${earlier}\n$ `, box: '', submitAfter: 1 }); // a fuse: see below
  const r = await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0] });
  assert.equal(r.outcome, 'empty', 'the box says the prompt is empty, so the hold ends');
  assert.equal(t.writes.length, 0, 'and not one Enter is pressed into an empty prompt');
});

test('without the box, the marker alone still ends it — main’s watchdog has no box', async () => {
  const earlier = NUDGE.inboxNudgeText(['old-id-1']);
  const ours = NUDGE.inboxNudgeText(['new-id-2']);
  const t = term({ screen: `${earlier}\n$ `, submitAfter: 1 }); // no promptBlock at all; the 1 is a fuse
  const withMarker = await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0], marker: NUDGE.nudgeMarker(ours) });
  assert.equal(withMarker.outcome, 'empty');
  assert.equal(t.writes.length, 0);

  // And the control: the OLD behaviour on the same screen presses Enter forever. Bounded here by
  // a submit that the test itself grants, because the real loop has no bound at all.
  const t2 = term({ screen: `${earlier}\n$ `, submitAfter: 3 });
  const withoutMarker = await SV.retryUnsubmittedEnter(t2.io, ours, { backoffMs: [0] });
  assert.equal(withoutMarker.outcome, 'submitted');
  assert.equal(t2.writes.length, 3, 'three Enters into a prompt that never held our text');
});

test('a draft that really IS on the prompt is still retried — the fix must not give up early', async () => {
  const ours = NUDGE.inboxNudgeText(['new-id-2']);
  const t = term({ screen: ours, box: ours, submitAfter: 2 });
  const r = await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0], marker: NUDGE.nudgeMarker(ours) });
  assert.equal(r.outcome, 'submitted');
  assert.equal(t.writes.length, 2, 'it kept pressing while the text was genuinely there');
});

test('a box holding SOMEONE ELSE’s text is not ours either', async () => {
  const ours = NUDGE.inboxNudgeText(['new-id-2']);
  const t = term({ screen: ours, box: '/compact keep the plan', submitAfter: 1 }); // fuse
  const r = await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0], marker: NUDGE.nudgeMarker(ours) });
  assert.equal(r.outcome, 'empty', 'our text is gone from the prompt, whatever replaced it');
  assert.equal(t.writes.length, 0);
});

test('an UNREADABLE box proves nothing and falls back to the old screen test', async () => {
  const ours = NUDGE.inboxNudgeText(['new-id-2']);
  // promptBlock present but returning null is the "cannot read it" case, and it must not be
  // read as "empty" — that would release every hold on a terminal we simply cannot parse.
  const t = term({ screen: ours, box: null, submitAfter: 2 });
  const r = await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0], marker: NUDGE.nudgeMarker(ours) });
  assert.equal(r.outcome, 'submitted');
  assert.ok(t.writes.length > 0, 'it kept trying, because nothing proved the prompt was empty');
});

test('a box reader that THROWS is unreadable too — the catch is not decoration', async () => {
  // Found by mutating my own refactor: Jim's M11 (an unreadable box read as '') died against
  // `readBox`, and when I lifted the try/catch into the shared `readPromptBlock` it came back
  // to life, because the only unreadable case any test drove was a reader RETURNING null. A
  // reader that throws — a terminal mid-resize, a disposed xterm — must mean the same thing,
  // and the catch that makes it mean the same thing now has a test of its own.
  const ours = NUDGE.inboxNudgeText(['new-id-2']);
  const t = term({ screen: ours, box: null, submitAfter: 2 });
  t.io.promptBlock = () => { throw new Error('xterm is gone'); };
  const r = await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0], marker: NUDGE.nudgeMarker(ours) });
  assert.equal(r.outcome, 'submitted', 'a throw is no evidence, so the screen test decides');
  assert.ok(t.writes.length > 0, 'and it keeps pressing, never releasing on an exception');
});

test('a marker that is NOT in the typed text is ignored, not trusted', async () => {
  // Otherwise a careless caller turns the hold into an instant release for every delivery:
  // the match would look for something that can never be on screen.
  const ours = NUDGE.inboxNudgeText(['new-id-2']);
  const t = term({ screen: ours, submitAfter: 2 });
  const r = await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0], marker: 'not-in-the-text-at-all' });
  assert.equal(r.outcome, 'submitted', 'it fell back to draftTail instead of reporting empty');
  assert.equal(t.writes.length, 2);
});

test('the marker is matched WHOLE — a suffix is what made draftTail weak in the first place', async () => {
  // A nudge naming several ids can END with the same id as an earlier one, so matching the last
  // N characters of the marker would rebuild the bug one level down. Matching the whole id list
  // cannot be satisfied by a different nudge's echo.
  const shared = '2026-10-26T04-11-52-871Z-032116';
  const earlier = NUDGE.inboxNudgeText([shared]);
  const ours = NUDGE.inboxNudgeText(['2026-10-26T05-00-00-000Z-aaaaaa', shared]);
  assert.ok(NUDGE.nudgeMarker(ours).endsWith(`${shared}.`) && NUDGE.nudgeMarker(earlier).endsWith(`${shared}.`),
    'the two markers really do end with the same id — which is the trap a suffix match falls into');

  // The screen holds ONLY the earlier nudge's transcript. Ours is not on the prompt.
  // `submitAfter: 1` is a FUSE, not part of the claim: this loop is unbounded by design, so a
  // regression here would HANG the suite instead of reporting. With the fix no Enter is ever
  // sent and the fuse never burns; with a suffix match the first Enter trips it and the
  // assertions below fail in milliseconds. Found by mutating: the test hung for five minutes.
  const t = term({ screen: `${earlier}\n$ `, submitAfter: 1 });
  const r = await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0], marker: NUDGE.nudgeMarker(ours) });
  assert.equal(r.outcome, 'empty', 'the whole marker is absent, so the hold ends');
  assert.equal(t.writes.length, 0);

  // And the control: our FULL text on screen is still "ours", so a real draft is still retried.
  const live = term({ screen: ours, submitAfter: 2 });
  const r2 = await SV.retryUnsubmittedEnter(live.io, ours, { backoffMs: [0], marker: NUDGE.nudgeMarker(ours) });
  assert.equal(r2.outcome, 'submitted');
});

// ── Jim's P2: main's path, where the NEW marker hides inside the OLD echo ───

test("Jim's P2, subset: a nudge for [x2] must not match the echo of [x1, x2]", async () => {
  // Matching the whole id list stopped [x1, x2] from matching an echo of [x1]. It did NOT stop
  // the reverse: a bare id list is a substring of any LONGER list that ends with it, so the
  // shorter nudge kept pressing Enter at an empty prompt — the t-2077 shape, one level down.
  // Jim found it by executing main's IO, not by reading. Anchoring the marker with its own
  // delimiters is what closes it: 'at least: x1, x2.' does not contain 'at least: x2.'.
  const earlier = NUDGE.inboxNudgeText(['x1', 'x2']);
  const ours = NUDGE.inboxNudgeText(['x2']);

  // The premise, stated as an assertion so the test cannot quietly stop testing it: the BARE id
  // list would still match, which is exactly why the bare list is no longer what we match on.
  assert.ok(earlier.replace(/\s+/g, '').includes('x2'), 'the bare id IS in the earlier echo');
  assert.ok(!earlier.replace(/\s+/g, '').includes(NUDGE.nudgeMarker(ours).replace(/\s+/g, '')),
    'but the ANCHORED marker is not');

  // submitAfter is a fuse: this loop is unbounded, so a regression must fail, never hang.
  const t = term({ screen: `${earlier}\n$ `, submitAfter: 1 });
  const r = await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0], marker: NUDGE.nudgeMarker(ours) });
  assert.equal(r.outcome, 'empty', 'nothing of ours is on the prompt, so the hold ends');
  assert.equal(t.writes.length, 0, 'and not one Enter is pressed into it');
});

test("Jim's P2, same ids re-nudged: ONE copy on screen is not evidence of whose it is", async () => {
  // A re-nudge naming an id that is still pending types text IDENTICAL to the echo of the last
  // one — by construction, so no anchoring can tell them apart. The count was meant to separate
  // them: is there MORE of it than before we typed?
  //
  // Kelly's K1 is why this half now expects the OPPOSITE of what it first asserted. The caller
  // counts before typing, but the retry's reference is read after all of typeAndSubmit, and an
  // echo that scrolls out of the tail inside that window is never subtracted. At the reference
  // this case — one old echo, our draft nowhere — and the case where the echo has gone and the
  // single copy IS ours produce the very same number. The screen cannot separate them, so the
  // cost asymmetry decides, and it says hold: a delay against a message lost off the prompt.
  // The world where our text is on neither the prompt nor the screen is mostly the collapsed
  // `[Pasted text …]` box, where the draft really is on the prompt, unsent.
  const ids = ['2026-10-29T14-38-54-831Z-god-q5'];
  const earlier = NUDGE.inboxNudgeText(ids);
  const ours = NUDGE.inboxNudgeText(ids);
  const marker = NUDGE.nudgeMarker(ours);
  assert.equal(marker, NUDGE.nudgeMarker(earlier), 'the two markers are the same string');

  // One copy on screen and a baseline of one: indistinguishable, so it HOLDS.
  const t = term({ screen: `${earlier}\n$ `, submitAfter: 2 }); // fuse
  const r = await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0], marker, markerBaseline: 1 });
  assert.notEqual(r.outcome, 'empty', 'one copy proves nothing about whose it is: never release on it');
  assert.ok(t.writes.length > 0);

  // The control that makes the number mean something: our draft really IS on the prompt, so the
  // screen holds the echo AND the draft — two against a baseline of one, and the retry presses.
  const live = term({ screen: `${earlier}\n${ours}`, submitAfter: 2 });
  const r2 = await SV.retryUnsubmittedEnter(live.io, ours, { backoffMs: [0], marker, markerBaseline: 1 });
  assert.equal(r2.outcome, 'submitted', 'two occurrences against a baseline of one is still ours');
  assert.ok(live.writes.length > 0, 'and it really did press Enter');
});

test("Jim's re-check: the echo scrolls out FIRST, and a fixed baseline then releases an unsent draft", async () => {
  // The bug my own baseline introduced, and it fails in the EXPENSIVE direction — the one my
  // own cost asymmetry says to avoid. Main's screen is a raw tail of fixed size: oldest text
  // out first. Every echo the baseline counted is OLDER than our draft, so it leaves the tail
  // BEFORE our draft does. The count then falls to 1 (our draft, still on the prompt, still
  // unsent), `1 > baseline 1` is false, and the retry reports an empty prompt and gives up.
  //
  // The fix is to let the baseline DECAY: a drop in the count is an echo leaving, because on a
  // FIFO tail nothing younger can leave first, so the baseline drops with it.
  const ids = ['2026-10-29T15-41-57-923Z-d928df'];
  const earlier = NUDGE.inboxNudgeText(ids);
  const ours = NUDGE.inboxNudgeText(ids);
  const t = term({ screen: `${earlier}\n${ours}`, submitAfter: 3 }); // fuse: this loop is unbounded
  // After the first round the tail has scrolled: the older echo is gone, our draft remains.
  t.io.onRound = (info) => { t.rounds.push(info); t.screen = ours; };

  const r = await SV.retryUnsubmittedEnter(t.io, ours, {
    backoffMs: [0], marker: NUDGE.nudgeMarker(ours), markerBaseline: 1
  });
  assert.notEqual(r.outcome, 'empty', 'our draft is still on the prompt: releasing it loses the message');
  assert.ok(t.writes.length >= 2, 'it keeps pressing Enter after the echo scrolls out');
});

test('the reference read can RACE the render: a count that starts at zero and climbs', async () => {
  // Two mutants survived my first decay tests — decaying on a RISE as well as a drop, and never
  // updating the reference after the first round — and I talked myself into believing both were
  // equivalent. An exhaustive walk over short count sequences said otherwise and handed me this
  // trace, which is the one both of them get wrong.
  //
  // The reference is read the instant the retry starts, and nothing guarantees the tail has
  // rendered our draft yet, or that the old echo has not already gone. So the reference can be
  // ZERO and the count can then CLIMB. A rise is not an echo leaving and must never move the
  // baseline; and the reference must keep up, or the next real drop is measured from a stale
  // number. Both mistakes end the same way: a draft still on the prompt, released.
  const ids = ['reference-raced-the-render'];
  const earlier = NUDGE.inboxNudgeText(ids);
  const ours = NUDGE.inboxNudgeText(ids);
  const t = term({ screen: '', submitAfter: 3 }); // fuse
  let reads = 0;
  t.io.screen = () => {
    reads++;
    if (reads <= 1) return '';                       // the reference, before anything rendered
    if (reads <= 3) return `${earlier}\n${ours}`;    // round 1: echo and draft both visible
    return ours;                                     // round 2 on: the older echo has scrolled out
  };

  const r = await SV.retryUnsubmittedEnter(t.io, ours, {
    backoffMs: [0], marker: NUDGE.nudgeMarker(ours), markerBaseline: 1
  });
  assert.notEqual(r.outcome, 'empty', 'the draft never left the prompt, so the hold must not end');
  assert.ok(t.writes.length >= 2, 'it keeps pressing across the rise AND the later drop');
});

test('the reference count is taken BEFORE the first round, or the first drop is missed', async () => {
  // My first set of decay tests all let the echo scroll out AFTER round 1 had already read the
  // screen — and in that shape round 1 itself supplies the reference, so deleting the reference
  // read changed nothing and the mutant survived. The backoff before round 1 is ten seconds:
  // the echo scrolling out inside it is not a corner case, it is the common one. Here the tail
  // has already scrolled by the time round 1 looks, so the reference taken at entry is the only
  // thing that knows there were ever two copies.
  const ids = ['scrolled-before-round-1'];
  const earlier = NUDGE.inboxNudgeText(ids);
  const ours = NUDGE.inboxNudgeText(ids);
  const t = term({ screen: `${earlier}\n${ours}`, submitAfter: 3 }); // fuse
  let reads = 0;
  t.io.screen = () => { reads++; return reads <= 1 ? `${earlier}\n${ours}` : ours; };

  const r = await SV.retryUnsubmittedEnter(t.io, ours, {
    backoffMs: [0], marker: NUDGE.nudgeMarker(ours), markerBaseline: 1
  });
  assert.ok(reads > 1, 'the reference read really happened before the loop');
  assert.notEqual(r.outcome, 'empty', 'our draft is on the prompt and the echo is the thing that left');
  assert.ok(t.writes.length >= 2, 'so it keeps pressing');
});

test('the decay is clamped at zero — a baseline below zero would be a hold that never ends', async () => {
  // A drop bigger than the baseline is real: a screen clear takes everything at once. If the
  // subtraction were allowed to go negative, `n > baseline` would be true with NOTHING on the
  // screen, and the retry would press Enter forever at a prompt it has no evidence about —
  // the failure this whole card is about, arriving from the other side. Clamped at zero, an
  // empty screen is simply no evidence of our draft, which is what the pre-t-2081 presence
  // test concluded too.
  const ids = ['cleared-screen'];
  const earlier = NUDGE.inboxNudgeText(ids);
  const ours = NUDGE.inboxNudgeText(ids);
  const t = term({ screen: `${earlier}\n${ours}`, submitAfter: 4 }); // fuse
  t.io.onRound = (info) => { t.rounds.push(info); t.screen = ''; };    // a clear: both copies gone

  const r = await SV.retryUnsubmittedEnter(t.io, ours, {
    backoffMs: [0], marker: NUDGE.nudgeMarker(ours), markerBaseline: 1
  });
  assert.equal(r.outcome, 'empty', 'nothing on the screen is no evidence, so the hold ends');
  assert.ok(t.writes.length < 4, 'and it did NOT run to the fuse, which is what a negative baseline would do');
});

test('a count that RISES never raises the baseline — repaints err toward "still ours"', async () => {
  // A TUI repaint can put several copies of the draft in a raw tail. Jim named this as the
  // limit that stays, and it errs the CHEAP way: more copies than before means our text is
  // still there. The decay must be one-directional, or a repaint would quietly raise the bar
  // our own draft has to clear and release it on the way back down.
  const ids = ['repainted'];
  const earlier = NUDGE.inboxNudgeText(ids);
  const ours = NUDGE.inboxNudgeText(ids);
  const t = term({ screen: `${earlier}\n${ours}`, submitAfter: 3 }); // fuse
  t.io.onRound = (info) => { t.rounds.push(info); t.screen = `${earlier}\n${ours}\n${ours}`; };

  const r = await SV.retryUnsubmittedEnter(t.io, ours, {
    backoffMs: [0], marker: NUDGE.nudgeMarker(ours), markerBaseline: 1
  });
  assert.notEqual(r.outcome, 'empty', 'three copies against a baseline of one is still ours');
  assert.ok(t.writes.length >= 2, 'and it keeps pressing');
});

test('the baseline is ignored when the marker is NOT the thing being matched', async () => {
  // The baseline is a count OF THE MARKER. When the marker cannot be verified in the typed text
  // the retry falls back to `draftTail`, and a number measured for a different string would be
  // worse than no number at all: a baseline of 1 against a tail that occurs once would read a
  // live draft as gone and release a message that was never sent.
  const ours = NUDGE.inboxNudgeText(['only-id']);
  const t = term({ screen: ours, submitAfter: 2 }); // our draft IS on the prompt
  const r = await SV.retryUnsubmittedEnter(t.io, ours, {
    backoffMs: [0], marker: 'at least: never-typed.', markerBaseline: 1
  });
  assert.equal(r.outcome, 'submitted', 'an unverifiable marker drops its baseline with it');
  assert.ok(t.writes.length > 0);
});

test('markerOccurrences counts squashed and non-overlapping, the same way on both sides', () => {
  // Exported precisely so the caller's baseline and the retry's count cannot drift apart.
  assert.equal(SV.markerOccurrences('a at least: x. b at least: x. c', 'at least: x.'), 2);
  assert.equal(SV.markerOccurrences('at  least:\n x.', 'at least: x.'), 1, 'wrapped lines still count');
  assert.equal(SV.markerOccurrences('nothing here', 'at least: x.'), 0);
  assert.equal(SV.markerOccurrences('aaaa', ''), 0, 'an empty needle counts nothing, never everything');
  assert.equal(SV.markerOccurrences('aaaa', 'aa'), 2, 'non-overlapping');
});

// ── Jim's P3: a box that is not showing its text ────────────────────────────

test('a COLLAPSED-PASTE placeholder is unreadable, not an empty prompt', async () => {
  // Every nudge is sent as a bracketed paste, and a TUI may render one as '[Pasted text #1 +N
  // lines]'. Read literally that box holds no marker, which would end the hold while our draft
  // is still on the prompt, unsent — this card's own failure, reintroduced by its fix.
  const ours = NUDGE.inboxNudgeText(['new-id-2']);
  const t = term({ screen: ours, box: '[Pasted text #1 +42 lines]', submitAfter: 2 });
  const r = await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0], marker: NUDGE.nudgeMarker(ours) });
  assert.equal(r.outcome, 'submitted', 'it falls through to the screen, which still sees our draft');
  assert.ok(t.writes.length > 0, 'and keeps pressing Enter, which is the safe direction');
});

test('the placeholder still reaches the LOG — unreadable as evidence, not as diagnosis', async () => {
  // The decision treats it as no answer; the diagnostic must not, or the next investigator is
  // left with the same blank the last episode left.
  const ours = NUDGE.inboxNudgeText(['new-id-2']);
  const t = term({ screen: ours, box: '[Pasted text #1 +42 lines]', submitAfter: 1 });
  await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0], marker: NUDGE.nudgeMarker(ours) });
  const first = t.rounds.find((r) => r.box !== undefined);
  assert.equal(first.box, '[Pasted text #1 +42 lines]');
  assert.equal(first.boxEmpty, false);
});

// ── item 3: the diagnostic that makes the next episode readable ─────────────

test('the box is sampled on round 1 and every tenth round, bounded, never every round', async () => {
  const ours = NUDGE.inboxNudgeText(['new-id-2']);
  const t = term({ screen: ours, box: ours, submitAfter: 25 });
  await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0], marker: NUDGE.nudgeMarker(ours) });
  const sampled = t.rounds.filter((r) => r.box !== undefined).map((r) => r.round);
  assert.deepEqual(sampled, [1, 10, 20], 'round 1 so a short episode says something, then every tenth');
  assert.ok(t.rounds.length > sampled.length, 'the other rounds stay a counter');
  assert.equal(SV.BOX_SAMPLE_EVERY, 10);
});

test('the sample is squashed and truncated, so a wrapped box cannot flood the ledger', async () => {
  const ours = NUDGE.inboxNudgeText(['new-id-2']);
  const t = term({ screen: ours, box: `${'x '.repeat(400)}`, submitAfter: 1 });
  await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0] });
  const first = t.rounds.find((r) => r.box !== undefined);
  assert.ok(first, 'the first round sampled');
  assert.equal(first.box.length, SV.BOX_SAMPLE_CHARS);
  assert.ok(!/\n/.test(first.box), 'newlines squashed out');
  assert.equal(first.boxEmpty, false);
});

test('an EMPTY box is recorded as empty, which is the answer the last episode lacked', async () => {
  const ours = NUDGE.inboxNudgeText(['new-id-2']);
  const t = term({ screen: `${NUDGE.inboxNudgeText(['older'])}`, box: '   ', submitAfter: 1 }); // fuse
  await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0] });
  const first = t.rounds.find((r) => r.box !== undefined);
  assert.equal(first.boxEmpty, true);
  assert.equal(first.box, '');
});

test('the round that ENDS the hold always carries the box, whatever the interval', async () => {
  // It happens once per episode by definition, and it is the one round the next investigator
  // needs: it is the moment the code concluded "the prompt is not ours". Returning before
  // logging it is what made the last 4.1-hour episode undiagnosable.
  const ours = NUDGE.inboxNudgeText(['new-id-2']);
  const t = term({ screen: NUDGE.inboxNudgeText(['older']), box: '', submitAfter: 1 }); // fuse
  const r = await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0] });
  assert.equal(r.outcome, 'empty');
  const last = t.rounds[t.rounds.length - 1];
  assert.equal(last.skippedReason, 'the prompt no longer holds our draft');
  assert.equal(last.boxEmpty, true);
  assert.equal(last.box, '');
});

test('no promptBlock, no sampling — main’s path logs exactly what it logged before', async () => {
  const ours = NUDGE.inboxNudgeText(['new-id-2']);
  const t = term({ screen: ours, submitAfter: 12 });
  await SV.retryUnsubmittedEnter(t.io, ours, { backoffMs: [0] });
  assert.ok(t.rounds.length >= 10);
  assert.equal(t.rounds.filter((r) => r.box !== undefined).length, 0);
});

// ── god's add-on: the deliveryHeld banner on the god panel, EXECUTED ────────
//
// Jim's t-2077 note: god cannot UNSTICK itself, so for the headline case — god deaf behind a
// held nudge — the human's StuckBanner is the only path. "It is wired" is the claim; these run
// the chain instead of reading it.

const STUCK = loadTs('src/main/stuckAgent.ts');
const fsx = require('node:fs');
const pathx = require('node:path');

/** The same spy shape main builds in agentStuckSignals, with nothing stuck but the hold. */
function godFacts(unsubmittedAgoMs) {
  const now = 1_800_000_000_000;
  return STUCK.stuckFactsFor('god', {
    now: () => now,
    registeredCwd: () => '/floor/god',
    expand: (p) => p,
    exists: () => true,
    halted: () => false,
    haltInfo: () => ({ at: null, enforced: false }),
    lastOutputAt: () => now - 1000,
    terminalBlocked: () => null,
    unsubmittedSince: () => (unsubmittedAgoMs === null ? 0 : now - unsubmittedAgoMs),
    closingActive: () => false,
    steers: () => [],
    inboxSubjects: () => [],
    marker: () => null
  });
}

test("god's own held delivery really does raise deliveryHeld, for the agent id 'god'", () => {
  assert.deepEqual(STUCK.stuckSignals(godFacts(null)), [], 'no hold, no signal');
  assert.deepEqual(STUCK.stuckSignals(godFacts(60_000)), [], 'a one-minute hold is just a slow prompt');
  assert.deepEqual(STUCK.stuckSignals(godFacts(STUCK.DELIVERY_HELD_STUCK_MS + 1)), ['deliveryHeld'],
    'past the grace it is a signal, and nothing about god is special-cased out of it');
  // The episodes this exists for were hours, not minutes.
  assert.deepEqual(STUCK.stuckSignals(godFacts(4.1 * 60 * 60_000)), ['deliveryHeld']);
});

test('the banner has a sentence for it, in every locale, so it cannot render a raw key', () => {
  // StuckBanner labels a signal with t(`stuckBanner.${s}`). A missing key renders the key
  // itself, which on god's own panel is the one place nobody would be able to act on.
  for (const loc of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const j = JSON.parse(fsx.readFileSync(pathx.join(__dirname, '..', 'src/renderer/src/i18n/locales', `${loc}.json`), 'utf8'));
    const s = j.stuckBanner?.deliveryHeld;
    assert.equal(typeof s, 'string', `${loc}: stuckBanner.deliveryHeld is missing`);
    assert.ok(s.length > 0 && s !== 'deliveryHeld', `${loc}: it must read as a sentence, not the key`);
  }
});

test('the god panel renders the banner at all — it is not an agent-header-only control', () => {
  // SOURCE CHECK, labelled, and deliberately the only one here: CommandCenterPanel is TSX and
  // needs React to run. god's view is this panel in both skins, so if the banner were only in
  // the agent headers it would never reach the one agent that cannot UNSTICK itself.
  const panel = fsx.readFileSync(pathx.join(__dirname, '..', 'src/renderer/src/components/CommandCenterPanel.tsx'), 'utf8');
  assert.match(panel, /<StuckBanner agent=\{agent\} onRecover=/);
  assert.match(panel, /from '\.\/StuckBanner'/);
  // And StuckBanner itself renders whatever main reports, with no allow-list to fall out of.
  const banner = fsx.readFileSync(pathx.join(__dirname, '..', 'src/renderer/src/components/StuckBanner.tsx'), 'utf8');
  assert.match(banner, /const reasons = signals\.map\(\(s\) => t\(`stuckBanner\.\$\{s\}`\)\)/);
  assert.match(banner, /if \(!signals\.length\) return null;/);
});

test("the renderer's OWN hold reaches main, which is where the signal is read from", () => {
  // The chain that matters for the headline case: every one of god's 3,569 retry rounds is
  // logged with path 'renderer', and unsubmittedSince lives in main's workerWake. If the
  // renderer's hold never reached main, deliveryHeld would be dead for exactly the agent it was
  // written for. It does reach it — t-896 forwards the verdict — and this pins that bridge.
  const idx = fsx.readFileSync(pathx.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.match(idx, /else if \(ev\.kind === 'deliver-unsubmitted'\) workerWake\.noteUnsubmitted\(ev\.agentId\);/);
  assert.match(idx, /unsubmittedSince: \(id\) => workerWake\.unsubmittedSince\(id\)/);
});

test("main really does take the baseline BEFORE it types — a SOURCE check, not an executed one", () => {
  // Labelled for what it is: the call site lives inside main's wake path, which needs an
  // Electron window, a pty and a hive to run, so this reads the file instead of driving it.
  // It is here because the baseline is the half of Jim's P2 that the retry CANNOT enforce:
  // `retryUnsubmittedEnter` receives a number and has no way to know whether it was measured
  // before or after the text was typed. Measured after, it would count our own draft, and the
  // first round would read "no more than before" and release a message still on the prompt.
  // Three times on my last card I pinned a function and left its call site unguarded; this is
  // the guard for this one.
  const idx = fsx.readFileSync(pathx.join(__dirname, '..', 'src/main/index.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');  // code only: a comment quoting
                                                                  // these names is not a wiring
  const baselineAt = idx.indexOf('const markerBaseline = marker ? markerOccurrences(');
  const typeAt = idx.indexOf('void typeAndSubmit({');
  assert.ok(baselineAt !== -1, 'main computes a baseline for the nudge it is about to type');
  assert.ok(typeAt !== -1, 'and the wake path still types through typeAndSubmit');
  assert.ok(baselineAt < typeAt, 'the count is taken BEFORE the text is typed, not after');
  assert.match(idx, /\}, text, \{ marker, markerBaseline \}\)/,
    'and both really reach the retry — a baseline that is computed and dropped is worse than none');
});

// ── the bridge: main's validator is an allow-list ──────────────────────────

test('the box sample survives main’s validator — an allow-list drops what it does not name', () => {
  // Found by reading, not by a red test, and it would have made item 3 useless exactly where it
  // is needed: every one of god's 3,569 rounds is logged from the RENDERER, and the renderer's
  // event crosses IPC into sanitizeDeliveryLog, which copies only the fields it names.
  const ev = SV.sanitizeDeliveryLog(
    { kind: 'deliver-enter-retry', agentId: 'god', enters: 4, box: 'You have new hive inbox', boxEmpty: false },
    'renderer'
  );
  assert.equal(ev.box, 'You have new hive inbox');
  assert.equal(ev.boxEmpty, false);
});

test('an EMPTY box is kept, because "" is the answer that matters', () => {
  // Jim's M7 SURVIVED here: this case used to pass '   ', which is TRUTHY, so a sanitizer
  // mutated to `&& r.box` kept it and the test never noticed that a real '' would be dropped.
  // The empty string is the whole point of the field — "the prompt held nothing" is the answer
  // the last episode could not give — so it is the value the test has to carry.
  const ev = SV.sanitizeDeliveryLog(
    { kind: 'deliver-enter-retry', agentId: 'god', box: '', boxEmpty: true }, 'renderer'
  );
  assert.equal(ev.box, '', 'kept as an empty string, not dropped as falsy');
  assert.equal(ev.boxEmpty, true);

  // And the whitespace-only box, which must arrive as '' too rather than as three spaces.
  const blank = SV.sanitizeDeliveryLog(
    { kind: 'deliver-enter-retry', agentId: 'god', box: '   ', boxEmpty: true }, 'renderer'
  );
  assert.equal(blank.box, '');
  assert.equal(blank.boxEmpty, true);
});

test('a hostile box is cleaned and bounded like every other field off the wire', () => {
  const ev = SV.sanitizeDeliveryLog(
    { kind: 'deliver-enter-retry', agentId: 'god', box: `\u001b[2J\u0007${'x'.repeat(500)}`, boxEmpty: 'yes' },
    'renderer'
  );
  assert.ok(!/[\u0000-\u001f\u007f]/.test(ev.box), 'control characters are gone');
  assert.ok(ev.box.length <= SV.BOX_SAMPLE_CHARS);
  assert.equal(ev.boxEmpty, undefined, 'a non-boolean is dropped, not coerced');
});

test('the renderer DECLARES the pair, so the next person does not have to find it by reading', () => {
  // SOURCE CHECK, labelled. The fields reached main fine before this; TypeScript did not object
  // because they went in through a spread, which skips excess-property checking. A green
  // typecheck said nothing about whether main would keep them.
  const hook = fsx.readFileSync(pathx.join(__dirname, '..', 'src/renderer/src/hooks/useHive.ts'), 'utf8');
  const sig = hook.slice(hook.indexOf('function logDelivery(ev: {'), hook.indexOf('}): void {'));
  assert.match(sig, /box\?: string;/);
  assert.match(sig, /boxEmpty\?: boolean;/);
});
