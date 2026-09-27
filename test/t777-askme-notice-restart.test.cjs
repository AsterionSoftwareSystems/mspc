'use strict';

/**
 * t-777 — AFTER A RESTART, "NOBODY WAS TOLD" MUST STILL BE TRUE ON SCREEN.
 *
 * t-774 separated the two steps of answering an AskMe card: the answer is written on the card, and
 * then the god is told, which is what unblocks it. A failed second step leaves an answer nobody
 * knows about, so the tab shows a pending notice with a retry. That notice lived in the renderer
 * store — it survived navigation (t-774 level 1) and died with the process.
 *
 * The marker does NOT go on the card. Whether THIS machine told the god is local state, and the
 * shared humanQA schema is one the god reads and floor packages carry: measured, its export path
 * drops unknown keys and its import path REFUSES them. god signed the semantics and chose the
 * sidecar, so `tasks.json` keeps exactly q / a / askedAt / answeredAt / dismissedAt.
 *
 * THE FIRST RUN SEEDS. Measured on the live ledger before any code: 180 humanQA entries, 131 of
 * them answered. "Answered and unmarked = pending" would have fired 131 notices the first time it
 * ran, so the first run marks today's answered entries as told — they were — and the sidecar is
 * the authority from then on. Case 3 is that measurement, at scale, as a test.
 *
 * OWED MEANS ANSWERED **AND ATTEMPTED HERE** AND NOT TOLD. Storing only the deliveries could not
 * tell "answered here and the notify failed" from "the answer arrived some other way" — and the
 * other way is a product feature: the restore/import path carries `a` and `answeredAt`. Those came
 * back as notices nobody was owed, and a retry would have sent the god a duplicate. Cases 14–16 are
 * that rule; 15 is the one that keeps 14 honest, because "owe nothing, ever" would also pass 14.
 *
 * WHAT THIS DOES NOT PIN: no React, no IPC, no real Electron. These drive the main-side rules that
 * decide what is owed and what is recorded. The renderer's hydration is pinned by case 9 against
 * the real store, and how a browser paints it is nobody's test here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { pendingNotices, markNotified, markAttempted, entryKey } =
  loadTs('src/main/askMeNotified.ts');

/** The keys of the entries THIS machine answered. Owing a notice needs one: an answer that reached
 *  the ledger any other way was never attempted here and must stay silent (Kelly, in the gate). */
const triedHere = (...keys) => keys;

/** A ledger with the cards given, and a sidecar that starts absent unless one is passed. */
function world(tasks, file = null) {
  const state = { file, writes: 0, ledgerReads: 0 };
  const deps = {
    read: () => state.file,
    write: (next) => { state.writes += 1; state.file = JSON.parse(JSON.stringify(next)); },
    tasks: () => { state.ledgerReads += 1; return tasks === null ? null : { tasks }; }
  };
  return { deps, state };
}

const card = (id, qa, title) => ({ id, title: title ?? `card ${id}`, humanQA: qa });
const asked = (askedAt, over = {}) => ({ q: `question at ${askedAt}`, askedAt, ...over });
const answeredAt = (askedAt, answer = 'the answer') =>
  asked(askedAt, { a: answer, answeredAt: '2026-09-26T10:00:00.000Z' });

/* ───────────── 1–2 · the card's two requirements ───────────── */

test('t-777 (1) after a restart, an answered-but-untold entry is owed again', () => {
  // The sidecar says it has migrated and holds nothing: this answer landed after the seeding, and
  // the notice died with the process. Rebuilding it from the ledger + sidecar IS the card.
  const { deps } = world([card('t-1', [answeredAt('2026-09-26T09:00:00.000Z', 'yes, ship it')])],
    { seeded: true, notified: [], attempted: triedHere(entryKey('t-1', '2026-09-26T09:00:00.000Z', 0)) });
  assert.deepEqual(pendingNotices(deps), [{
    id: 't-1', title: 'card t-1', question: 'question at 2026-09-26T09:00:00.000Z',
    answer: 'yes, ship it', askedAt: '2026-09-26T09:00:00.000Z', index: 0
  }]);
});

test('t-777 (2) what was already told is NEVER told again', () => {
  // The entry is ATTEMPTED as well, or this case would pass for the wrong reason: under the
  // attempted-here rule an entry with no attempt is excluded before `notified` is even consulted,
  // which would make this a test of nothing (Kelly's K5, found on case 6 and true here too).
  const key = entryKey('t-1', '2026-09-26T09:00:00.000Z', 0);
  const { deps } = world([card('t-1', [answeredAt('2026-09-26T09:00:00.000Z')])],
    { seeded: true, notified: [key], attempted: [key] });
  assert.deepEqual(pendingNotices(deps), []);
});

/* ───────────── 3 · the migration, at the size that made it necessary ───────────── */

test('t-777 (3) the FIRST run seeds instead of flooding — 131 old answers, zero notices', () => {
  // The live ledger's shape when this was written: 180 entries, 131 answered. Without the seed
  // every one of them would have been announced as owed on the first start after the upgrade.
  const tasks = [];
  for (let i = 0; i < 131; i += 1) tasks.push(card(`t-old-${i}`, [answeredAt(`2026-09-0${(i % 9) + 1}T0${i % 10}:00:00.000Z`)]));
  for (let i = 0; i < 49; i += 1) tasks.push(card(`t-open-${i}`, [asked(`2026-09-10T0${i % 10}:00:00.000Z`)]));
  const { deps, state } = world(tasks);

  assert.deepEqual(pendingNotices(deps), [], 'a first run owes nothing: history was told long ago');
  assert.equal(state.writes, 1, 'and it records that it migrated, exactly once');
  assert.equal(state.file.seeded, true);
  assert.equal(state.file.notified.length, 131, 'the 131 answered entries, and only those');
});

test('t-777 (4) seeding does not blind the NEXT failure', () => {
  // The risk of a migration that marks everything: it could swallow what comes after. It does not
  // — an answer that arrives post-seed and is not recorded as told is owed.
  const tasks = [card('t-old', [answeredAt('2026-09-01T09:00:00.000Z')])];
  const { deps, state } = world(tasks);
  assert.deepEqual(pendingNotices(deps), []);

  tasks.push(card('t-new', [answeredAt('2026-09-26T11:00:00.000Z', 'the fresh one')]));
  markAttempted(deps, 't-new', '2026-09-26T11:00:00.000Z', 0);   // answered HERE, notify failed
  const owed = pendingNotices(deps);
  assert.equal(owed.length, 1);
  assert.equal(owed[0].id, 't-new');
  assert.equal(state.file.seeded, true, 'and the seed still stands');
});

/* ───────────── 5–6 · what counts as owed ───────────── */

test('t-777 (5) an unanswered ask is not owed — there is nothing to tell yet', () => {
  // Attempted on purpose, so "nothing to tell yet" is what excludes it and not the missing attempt.
  const { deps } = world([card('t-1', [asked('2026-09-26T09:00:00.000Z')])],
    { seeded: true, notified: [], attempted: [entryKey('t-1', '2026-09-26T09:00:00.000Z', 0)] });
  assert.deepEqual(pendingNotices(deps), []);
});

test('t-777 (6) a dismissed entry is not owed, even if it carries an answer', () => {
  // Dismissal takes the ask off the board without answering; a leftover answer on a dismissed
  // entry is not a message anyone is waiting for.
  // Kelly's K5: with the attempted-here rule this fixture excluded the entry for having no attempt,
  // so the mutant that counts a dismissed entry as owed SURVIVED — the case was vacuous. Attempted
  // AND dismissed is the state that actually tests dismissal.
  const entry = answeredAt('2026-09-26T09:00:00.000Z');
  const { deps } = world([card('t-1', [{ ...entry, dismissedAt: '2026-09-26T09:30:00.000Z' }])],
    { seeded: true, notified: [], attempted: [entryKey('t-1', '2026-09-26T09:00:00.000Z', 0)] });
  assert.deepEqual(pendingNotices(deps), []);
});

/* ───────────── 7 · entries are told apart, not lumped by card ───────────── */

test('t-777 (7) two asks on the SAME card are independent', () => {
  const tasks = [card('t-1', [
    answeredAt('2026-09-26T09:00:00.000Z', 'first'),
    answeredAt('2026-09-26T09:05:00.000Z', 'second')
  ])];
  const { deps } = world(tasks, { seeded: true, notified: [],
    attempted: triedHere(entryKey('t-1', '2026-09-26T09:00:00.000Z', 0), entryKey('t-1', '2026-09-26T09:05:00.000Z', 1)) });
  assert.deepEqual(pendingNotices(deps).map((n) => n.answer), ['first', 'second']);

  markNotified(deps, 't-1', '2026-09-26T09:00:00.000Z', 0);
  assert.deepEqual(pendingNotices(deps).map((n) => n.answer), ['second'],
    'telling the god about one answer must not silence the other');
});

/* ───────────── 8 · recording, pruning, and the two ledger-failure directions ───────────── */

test('t-777 (8) recording twice records once — the retry button is safe to hammer', () => {
  const tasks = [card('t-1', [answeredAt('2026-09-26T09:00:00.000Z')])];
  const { deps, state } = world(tasks, { seeded: true, notified: [] });
  markNotified(deps, 't-1', '2026-09-26T09:00:00.000Z', 0);
  markNotified(deps, 't-1', '2026-09-26T09:00:00.000Z', 0);
  assert.equal(state.file.notified.length, 1);
  assert.deepEqual(pendingNotices(deps), []);
});

test('t-777 (9) a mark for an entry the ledger no longer has is PRUNED', () => {
  // Same hazard as t-785's worker ids: a map keyed by something reusable, never swept, eventually
  // greets a new thing with an old answer. Here the sweep also keeps the file the size of the work.
  const tasks = [card('t-live', [answeredAt('2026-09-26T09:00:00.000Z')])];
  const stale = entryKey('t-gone', '2026-01-01T00:00:00.000Z', 0);
  const { deps, state } = world(tasks, { seeded: true, notified: [stale] });
  markNotified(deps, 't-live', '2026-09-26T09:00:00.000Z', 0);
  assert.deepEqual(state.file.notified, [entryKey('t-live', '2026-09-26T09:00:00.000Z', 0)],
    'the vanished entry leaves with its card');
});

test('t-777 (10) a ledger that cannot be READ prunes nothing and seeds nothing', () => {
  // Both directions of the same mistake. A failed read is not an empty ledger: pruning on it would
  // wipe every mark and re-announce everything, and seeding on it would claim a migration that
  // marked nothing — after which every real entry looks owed forever.
  const told = [entryKey('t-1', '2026-09-26T09:00:00.000Z', 0)];
  const { deps: pruneDeps, state: pruneState } = world(null, { seeded: true, notified: told });
  markNotified(pruneDeps, 't-2', '2026-09-26T10:00:00.000Z', 0);
  assert.deepEqual(pruneState.file.notified, [...told, entryKey('t-2', '2026-09-26T10:00:00.000Z', 0)],
    'nothing is swept away on a read failure');

  const { deps: seedDeps, state: seedState } = world(null);
  assert.deepEqual(pendingNotices(seedDeps), []);
  assert.equal(seedState.writes, 0, 'and no sidecar is written claiming a migration that never happened');
});

test('t-777 (11) a corrupt or absent sidecar reads as "first run", never as a flood', () => {
  const tasks = [card('t-1', [answeredAt('2026-09-26T09:00:00.000Z')])];
  for (const broken of [null, {}, { seeded: false, notified: [] }, { notified: 'not an array' }]) {
    const { deps } = world(tasks, broken);
    assert.deepEqual(pendingNotices(deps), [], `sidecar ${JSON.stringify(broken)} must seed, not flood`);
  }
  // …and a seeded file whose list is junk owes everything ONCE rather than throwing.
  const { deps } = world(tasks, { seeded: true, notified: 'not an array',
    attempted: triedHere(entryKey('t-1', '2026-09-26T09:00:00.000Z', 0)) });
  assert.equal(pendingNotices(deps).length, 1);
});

/* ───────────── 11b · the sidecar can go missing at the OTHER door too ───────────── */

test('t-777 (11b) a mark on an ABSENT sidecar seeds too — or the next start floods', () => {
  // Angela's R1. A sidecar deleted mid-session is gone for `markNotified` as well, and the next
  // thing to happen can be a retry rather than a mount. Writing `seeded: true` with one key would
  // tell the next start that every other answered entry was never announced.
  const tasks = [card('t-old', [answeredAt('2026-09-01T09:00:00.000Z')]),
    card('t-new', [answeredAt('2026-09-26T11:00:00.000Z', 'fresh')])];
  const { deps, state } = world(tasks, null);
  markNotified(deps, 't-new', '2026-09-26T11:00:00.000Z', 0);

  assert.equal(state.file.seeded, true);
  assert.deepEqual(pendingNotices(deps), [], 'the history must not come back as owed');
});

test('t-777 (11c) a first-run mark with an UNREADABLE ledger does not claim to have migrated', () => {
  // The same refusal as case 10, on this side: seeding needs a ledger, so a mark taken without one
  // records itself and leaves the migration for a start that can actually read the cards.
  const { deps, state } = world(null, null);
  markNotified(deps, 't-new', '2026-09-26T11:00:00.000Z', 0);
  assert.equal(state.file.seeded, false, 'nothing was seeded, so nothing may say it was');

  const tasks = [card('t-old', [answeredAt('2026-09-01T09:00:00.000Z')])];
  const later = { deps: { ...deps, tasks: () => ({ tasks }) }, state };
  later.deps.read = () => state.file;
  later.deps.write = (next) => { state.file = JSON.parse(JSON.stringify(next)); };
  assert.deepEqual(pendingNotices(later.deps), [], 'and the late start seeds instead of flooding');
});

/* ───────────── 14–16 · an answer this machine never handled is not a notice ───────────── */

test('t-777 (14) an answer that arrives from ELSEWHERE is never owed', () => {
  // Kelly's probe, as a test. The restore/import path (`floor:applyContent` -> `taskFrom`) carries
  // `a` and `answeredAt`, so a package can bring answers this machine never saw. Deriving pending
  // from "answered and unmarked" alone announced them as "nobody was told", and a retry would have
  // sent the god a DUPLICATE of an answer he already has.
  const mine = entryKey('t-mine', '2026-09-26T09:00:00.000Z', 0);
  const tasks = [card('t-mine', [answeredAt('2026-09-26T09:00:00.000Z', 'answered here')]),
    card('t-imported', [answeredAt('2026-09-20T09:00:00.000Z', 'answered somewhere else')])];
  const { deps } = world(tasks, { seeded: true, notified: [], attempted: triedHere(mine) });

  assert.deepEqual(pendingNotices(deps).map((n) => n.id), ['t-mine'],
    'the imported answer belongs to a machine that already told whoever it tells');
});

test('t-777 (15) a LOCAL answer whose notify failed is STILL owed after a restart', () => {
  // The half that keeps case 14 honest: a "fix" that simply owed nothing would pass 14 perfectly
  // and delete the entire point of this card. The attempt is what separates them.
  const tasks = [card('t-mine', [answeredAt('2026-09-26T09:00:00.000Z', 'yes, ship it')])];
  const { deps, state } = world(tasks, { seeded: true, notified: [], attempted: [] });
  assert.deepEqual(pendingNotices(deps), [], 'nothing attempted yet, so nothing is owed');

  markAttempted(deps, 't-mine', '2026-09-26T09:00:00.000Z', 0);   // the send starts…
  // …the process dies before the god answers, and the app comes back:
  assert.deepEqual(pendingNotices(deps).map((n) => n.answer), ['yes, ship it']);
  assert.deepEqual(state.file.notified, [], 'and nothing claims it was ever delivered');
});

test('t-777 (16) telling the god about ONE notice leaves the OTHER still owed', () => {
  // The invariant that is easy to lose: `markNotified` writes the whole file, so dropping
  // `attempted` from that write would erase every other notice's attempt and silence them all.
  // Measured before it was written — the same shape as the flood through markNotified's door.
  const tasks = [card('t-a', [answeredAt('2026-09-26T09:00:00.000Z', 'first')]),
    card('t-b', [answeredAt('2026-09-26T09:30:00.000Z', 'second')])];
  const { deps, state } = world(tasks, { seeded: true, notified: [], attempted: [] });
  markAttempted(deps, 't-a', '2026-09-26T09:00:00.000Z', 0);
  markAttempted(deps, 't-b', '2026-09-26T09:30:00.000Z', 0);
  assert.deepEqual(pendingNotices(deps).map((n) => n.answer), ['first', 'second']);

  markNotified(deps, 't-a', '2026-09-26T09:00:00.000Z', 0);
  assert.deepEqual(pendingNotices(deps).map((n) => n.answer), ['second'],
    'delivering one must not erase the attempt that keeps the other owed');
  assert.deepEqual(state.file.attempted, [entryKey('t-a', '2026-09-26T09:00:00.000Z', 0),
    entryKey('t-b', '2026-09-26T09:30:00.000Z', 0)], 'both attempts survive the delivery');
});

test('t-777 (17) an ATTEMPT for an entry the ledger no longer has is pruned too', () => {
  // Case 9's hazard on the new list: without this, `attempted` grows forever and a card id that
  // comes back (the ledger held duplicate ids once) inherits an attempt nobody made. Found by the
  // mutant that removes the sweep — it survived the other sixteen cases.
  const tasks = [card('t-live', [answeredAt('2026-09-26T09:00:00.000Z')])];
  const stale = entryKey('t-gone', '2026-01-01T00:00:00.000Z', 0);
  const { deps, state } = world(tasks, { seeded: true, notified: [], attempted: [stale] });
  markAttempted(deps, 't-live', '2026-09-26T09:00:00.000Z', 0);
  assert.deepEqual(state.file.attempted, [entryKey('t-live', '2026-09-26T09:00:00.000Z', 0)],
    'the vanished entry leaves with its card, on this list as well');
});

test('t-777 (18) the FIRST run does not swallow an attempt this machine is still making', () => {
  // Brand-new profile: the sidecar is absent, so `seeded` is still false when the person answers
  // and the notify fails. Measured before the fix: the seed on the next start marked every answered
  // entry as told — including that one — and the only notice genuinely owed vanished. The migration
  // now marks the history told EXCEPT what is still being tried.
  const tasks = [card('t-old', [answeredAt('2026-09-01T09:00:00.000Z')]),
    card('t-mine', [answeredAt('2026-09-26T11:00:00.000Z', 'just answered')])];
  const { deps, state } = world(tasks, null);
  markAttempted(deps, 't-mine', '2026-09-26T11:00:00.000Z', 0);
  assert.equal(state.file.seeded, false, 'an attempt does not claim a migration');

  assert.deepEqual(pendingNotices(deps).map((n) => n.id), ['t-mine'],
    'the restart owes the answer nobody was told about, and only that one');
  assert.deepEqual(state.file.notified, [entryKey('t-old', '2026-09-01T09:00:00.000Z', 0)],
    'the history is told; the one still being tried is NOT marked told');
  assert.deepEqual(state.file.attempted, [entryKey('t-mine', '2026-09-26T11:00:00.000Z', 0)]);
});

test('t-777 (19) the first-run seed inside markNotified does not swallow an attempt either', () => {
  // Case 18's hole through the OTHER door, and the fourth time this module needed the same guard.
  // New profile: A is answered and its notify FAILS (the attempt is recorded while `seeded` is still
  // false), then B is answered and its notify LANDS. This seed marked every live answered key as
  // told — A included — and A's notice was gone for good.
  const tasks = [card('t-A', [answeredAt('2026-09-26T09:00:00.000Z', 'answer A')]),
    card('t-B', [answeredAt('2026-09-26T10:00:00.000Z', 'answer B')])];
  const { deps, state } = world(tasks, null);
  markAttempted(deps, 't-A', '2026-09-26T09:00:00.000Z', 0);
  markAttempted(deps, 't-B', '2026-09-26T10:00:00.000Z', 0);
  markNotified(deps, 't-B', '2026-09-26T10:00:00.000Z', 0);

  assert.deepEqual(state.file.notified, [entryKey('t-B', '2026-09-26T10:00:00.000Z', 0)],
    'B was delivered so B is told; A is still being tried, so the seed leaves it alone');
  assert.deepEqual(pendingNotices(deps).map((n) => n.id), ['t-A'],
    'and after the restart A is still owed, which is the whole point of the card');
});

test('t-777 (20) recording an ATTEMPT does not forget what was already delivered', () => {
  // The fifth door, found by walking my own rule: `markAttempted` writes the whole file too, so if
  // it dropped `notified`, every entry already told would become attempted-and-untold again — the
  // duplicate notice to the god that this option exists to prevent. Measured: the mutant that
  // writes `notified: []` there survived the other nineteen cases.
  const tasks = [card('t-a', [answeredAt('2026-09-26T09:00:00.000Z', 'first')]),
    card('t-b', [answeredAt('2026-09-26T09:30:00.000Z', 'second')])];
  const { deps, state } = world(tasks, { seeded: true, notified: [], attempted: [] });
  markAttempted(deps, 't-a', '2026-09-26T09:00:00.000Z', 0);
  markNotified(deps, 't-a', '2026-09-26T09:00:00.000Z', 0);   // a is delivered
  markAttempted(deps, 't-b', '2026-09-26T09:30:00.000Z', 0);  // then b is tried

  assert.deepEqual(state.file.notified, [entryKey('t-a', '2026-09-26T09:00:00.000Z', 0)],
    'the delivery survives a later attempt on a different entry');
  assert.deepEqual(pendingNotices(deps).map((n) => n.id), ['t-b'],
    'so only b is owed — a is not announced twice');
});

/* ───────────── 12 · the index is what the timestamp alone cannot do ───────────── */

test('t-777 (12) two asks on one card in the SAME millisecond stay separate', () => {
  // This is the whole reason the key carries an index, and it is not hypothetical arithmetic: the
  // ledger held a pair of entries with an identical askedAt when this was written (on two cards
  // that wrongly SHARED an id — reported, and fixed at the root the same day). Without the index,
  // telling the god about the first answer would silence the second.
  const at = '2026-09-26T09:00:00.000Z';
  const tasks = [{ id: 't-1', title: 'card', humanQA: [
    { q: 'first ask', askedAt: at, a: 'first', answeredAt: at },
    { q: 'second ask', askedAt: at, a: 'second', answeredAt: at }
  ] }];
  const { deps } = world(tasks, { seeded: true, notified: [],
    attempted: triedHere(entryKey('t-1', at, 0), entryKey('t-1', at, 1)) });
  assert.deepEqual(pendingNotices(deps).map((n) => n.answer), ['first', 'second']);

  markNotified(deps, 't-1', at, 0);
  assert.deepEqual(pendingNotices(deps).map((n) => n.answer), ['second'],
    'the second answer is still owed — same card, same timestamp, different ask');
});

/* ───────────── 13 · the shared schema is untouched, which was god's condition ───────────── */

test('t-777 (13) nothing in this card writes to the humanQA entry', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/main/askMeNotified.ts'), 'utf8');
  assert.doesNotMatch(src, /notifiedAt/, 'the marker lives in the sidecar, not on the card');
  // And the floor package's whitelist stays exactly what the god writes today.
  const { FLOOR_TASK_QA_FIELDS } = loadTs('src/shared/floorPackage.ts');
  assert.deepEqual([...FLOOR_TASK_QA_FIELDS], ['q', 'a', 'askedAt', 'answeredAt', 'dismissedAt']);
});
