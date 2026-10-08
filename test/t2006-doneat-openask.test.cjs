'use strict';

/**
 * t-2006 — two changes, both from t-2004's HONEST LIMITS.
 *
 * 1) `doneAt`. Archiving had no honest "finished at" to age a card from: the
 *    ledger has only createdAt and updatedAt, so t-2004 used
 *    max(updatedAt, createdAt) and skipped cards with neither. Now every path
 *    that moves a card into `done` stamps doneAt, and archiving prefers it.
 *
 * 2) god's decision: reaching `done` CLOSES a card's open asks, for archiving
 *    and for the ASK ME board, following the product's own precedent in
 *    `wedgeAsk.humanWedgeResponse`. Before this, 146 of the live ledger's 525 done cards
 *    carried an ask never answered or dismissed and so were held on the board
 *    for ever. One shared predicate now serves every site.
 *
 * The mutant tests at the bottom are the point of the exercise: a predicate that
 * is merely CORRECT proves nothing about whether the four call sites actually
 * call it. Each mutant reverts the shared rule and asserts that site goes red.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const H = loadTs('src/shared/humanQA.ts');
const L = loadTs('src/shared/taskLedger.ts');
const A = loadTs('src/shared/taskArchive.ts');
const O = loadTs('src/main/teamlink/offloadRequest.ts');
const { HiveManager } = loadTs('src/main/hive.ts');

const DAY = 86_400_000;
const NOW = Date.parse('2026-10-08T12:00:00.000Z');
const ago = (d) => new Date(NOW - d * DAY).toISOString();
const ISO = '2026-10-08T12:00:00.000Z';

// ── stampDoneAt, the pure transform ─────────────────────────────────────────

test('a card moved INTO done is stamped with doneAt', () => {
  const out = L.stampDoneAt([{ id: 'a', status: 'doing' }], [{ id: 'a', status: 'done' }], ISO);
  assert.deepEqual(out, [{ id: 'a', status: 'done', doneAt: ISO }]);
});

test('a card CREATED as done is stamped too (no prior is not "already done")', () => {
  const out = L.stampDoneAt([], [{ id: 'new', status: 'done' }], ISO);
  assert.equal(out[0].doneAt, ISO);
});

test('a card ALREADY done on disk is NOT stamped — this is what protects the backlog', () => {
  // The whole reason stampDoneAt takes `prior`. Stamping every done card that
  // lacks the field would set doneAt=now on hundreds of cards finished weeks
  // ago, and since archiving ages from doneAt first, it would RESET the
  // seven-day clock on all of them: t-2004 archives 144 cards today, and that
  // version would archive none. So an already-done card keeps using the
  // max(updatedAt, createdAt) fallback.
  const prior = [{ id: 'a', status: 'done', createdAt: ago(99) }];
  const out = L.stampDoneAt(prior, [{ id: 'a', status: 'done', createdAt: ago(99) }], ISO);
  assert.equal('doneAt' in out[0], false, 'no stamp, so its real age survives');
});

test('an incoming doneAt is never overwritten ("if absent")', () => {
  const real = '2026-01-01T00:00:00.000Z';
  const out = L.stampDoneAt([{ id: 'a', status: 'doing' }], [{ id: 'a', status: 'done', doneAt: real }], ISO);
  assert.equal(out[0].doneAt, real);
});

test('a card that LEAVES done loses its doneAt, from any status, always', () => {
  for (const status of ['todo', 'doing', 'blocked']) {
    const out = L.stampDoneAt([{ id: 'a', status: 'done', doneAt: ISO }], [{ id: 'a', status }], ISO);
    assert.equal('doneAt' in out[0], false, status + ' must not keep a finished-at');
    assert.equal(out[0].status, status);
  }
  // Absolute, not transitional: a stale stamp goes even when the prior was not done.
  const stale = L.stampDoneAt([{ id: 'a', status: 'todo', doneAt: ISO }], [{ id: 'a', status: 'todo', doneAt: ISO }], ISO);
  assert.equal('doneAt' in stale[0], false);
});

test('stampDoneAt touches nothing else: other fields, other cards, id-less entries', () => {
  const merged = [{ id: 'a', status: 'done', result: 'r', epic: 'e' }, { id: 'b', status: 'todo', notes: 'n' }, 'raw', { noid: 1 }];
  const out = L.stampDoneAt([{ id: 'a', status: 'doing' }], merged, ISO);
  assert.deepEqual(out[0], { id: 'a', status: 'done', result: 'r', epic: 'e', doneAt: ISO });
  assert.deepEqual(out[1], { id: 'b', status: 'todo', notes: 'n' });
  assert.deepEqual(out[2], 'raw');
  assert.deepEqual(out[3], { noid: 1 });
});

// ── through writeTasks: every app path funnels here ─────────────────────────

function hiveWith(t, tasks) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t2006-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'hive');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'tasks.json'), JSON.stringify({ tasks }, null, 2));
  return { hive: new HiveManager(() => home), p: path.join(root, 'tasks.json'), root };
}
const ledger = (p) => JSON.parse(fs.readFileSync(p, 'utf8')).tasks;
const card = (p, id) => ledger(p).find((c) => c.id === id);

test('patchTask moving a card to done stamps doneAt, and moving it back clears it', (t) => {
  const { hive, p } = hiveWith(t, [{ id: 'a', status: 'doing', title: 'x' }]);
  hive.patchTask('a', { status: 'done' });
  const stamped = card(p, 'a').doneAt;
  assert.match(stamped, /^\d{4}-\d\d-\d\dT/, 'an ISO instant');
  assert.ok(Math.abs(Date.parse(stamped) - Date.now()) < 60_000, 'and it is now, not an invention');
  hive.patchTask('a', { status: 'doing' });
  assert.equal('doneAt' in card(p, 'a'), false, 'reopening drops it');
});

test('addTask creating a done card stamps it; an untouched done card on disk stays unstamped', (t) => {
  const { hive, p } = hiveWith(t, [{ id: 'old', status: 'done', createdAt: ago(99) }]);
  hive.addTask({ id: 'born-done', title: 't', status: 'done', dependsOn: [], priority: 1, createdAt: ago(0) });
  assert.ok(card(p, 'born-done').doneAt, 'created as done => stamped');
  assert.equal('doneAt' in card(p, 'old'), false, 'and the pre-existing done card is left alone');
});

test('a card finished through the generic writeTasks path is stamped too (not just the helpers)', (t) => {
  const { hive, p } = hiveWith(t, [{ id: 'a', status: 'blocked' }, { id: 'b', status: 'todo' }]);
  hive.writeTasks([{ id: 'a', status: 'done' }, { id: 'b', status: 'todo' }]);
  assert.ok(card(p, 'a').doneAt);
  assert.equal('doneAt' in card(p, 'b'), false);
});

// ── archiving ages by doneAt ────────────────────────────────────────────────

test('doneAt wins outright over updatedAt and createdAt', () => {
  assert.equal(A.lastActivityAt({ doneAt: ago(30), updatedAt: ago(1), createdAt: ago(99) }), Date.parse(ago(30)));
});

test('a card FINISHED today but created long ago is not archived — the bug doneAt fixes', () => {
  const tasks = [{ id: 'just-finished', status: 'done', createdAt: ago(99), updatedAt: ago(99), doneAt: ago(1) }];
  assert.equal(A.planTaskArchive(tasks, { now: NOW, days: 7 }).archive.length, 0);
});

test('a card finished long ago but EDITED yesterday is archived — doneAt beats the max()', () => {
  // The deliberate behaviour change from t-2004: under max(updatedAt, createdAt)
  // a late comment on a long-finished card reset its clock. Finished is finished.
  const tasks = [{ id: 'long-done', status: 'done', createdAt: ago(99), updatedAt: ago(1), doneAt: ago(60) }];
  assert.deepEqual(A.planTaskArchive(tasks, { now: NOW, days: 7 }).archive.map((c) => c.id), ['long-done']);
});

test('with no doneAt the t-2004 fallback is unchanged', () => {
  assert.equal(A.lastActivityAt({ updatedAt: ago(5), createdAt: ago(99) }), Date.parse(ago(5)));
  assert.equal(A.lastActivityAt({ createdAt: ago(99) }), Date.parse(ago(99)));
  assert.equal(A.lastActivityAt({}), null, 'still skipped, still not guessed');
  // A malformed doneAt must fall back, not poison the age.
  assert.equal(A.lastActivityAt({ doneAt: 'whenever', createdAt: ago(99) }), Date.parse(ago(99)));
});

test('an archived card carries its doneAt into the archive', (t) => {
  const { hive, root } = hiveWith(t, [{ id: 'a', status: 'done', createdAt: ago(99), doneAt: ago(40) }]);
  hive.archiveDoneTasks({ now: NOW, days: 7 });
  const rows = JSON.parse(fs.readFileSync(path.join(root, 'tasks-archive.json'), 'utf8')).archived;
  assert.equal(rows[0].doneAt, ago(40));
});

// ── one predicate, and MUTANTS proving each site calls it ───────────────────

test('the offload gate IS the shared rule, by identity — not a copy of it', () => {
  assert.equal(O.isOpenAsk, H.isOpenAskEntry);
});

/** Revert the shared rule to its pre-t-2006 self (no status clause) for one
 *  assertion, the way the old code read it. Each site that truly CALLS the
 *  shared function must visibly change behaviour. */
function withRevertedRule(t, fn) {
  const realHas = H.hasOpenAsk;
  const realOpen = H.openAskOf;
  H.hasOpenAsk = (c) => Array.isArray(c?.humanQA)
    && c.humanQA.some((e) => e && typeof e.q === 'string' && !e.a && !e.dismissedAt);
  H.openAskOf = (c) => (Array.isArray(c?.humanQA)
    ? c.humanQA.slice().reverse().find((e) => e && typeof e.q === 'string' && !e.a && !e.dismissedAt)
    : undefined);
  try { return fn(); } finally { H.hasOpenAsk = realHas; H.openAskOf = realOpen; }
}

test('MUTANT — reverting the rule makes the ARCHIVER hold a done card again', (t) => {
  const tasks = [{ id: 'a', status: 'done', createdAt: ago(99), humanQA: [{ q: 'well?' }] }];
  // Current rule: it archives.
  assert.deepEqual(A.planTaskArchive(tasks, { now: NOW, days: 7 }).archive.map((c) => c.id), ['a']);
  // Reverted: held back, which is the t-2004 behaviour this card removed.
  withRevertedRule(t, () => {
    const plan = A.planTaskArchive(tasks, { now: NOW, days: 7 });
    assert.equal(plan.archive.length, 0, 'the archiver reads the SHARED rule, not a private copy');
    assert.equal(plan.held.openQuestion, 1);
  });
});

test('MUTANT — reverting the rule makes the OFFLOAD gate call a done card "awaiting the human"', (t) => {
  const done = { status: 'done', humanQA: [{ q: 'which columns?' }] };
  assert.equal(O.offloadFactsFor({ has_human_qa: false }, done).has_human_qa, false);
  withRevertedRule(t, () => {
    assert.equal(O.offloadFactsFor({ has_human_qa: false }, done).has_human_qa, true,
      'offloadFactsFor reads the SHARED rule');
  });
  // ...and the safety direction still holds: the renderer can only be stricter.
  assert.equal(O.offloadFactsFor({ has_human_qa: true }, done).has_human_qa, true);
});

test('MUTANT — reverting the rule changes what taskArchive.hasOpenHumanQA answers', (t) => {
  const done = { status: 'done', humanQA: [{ q: 'well?' }] };
  assert.equal(A.hasOpenHumanQA(done), false);
  withRevertedRule(t, () => assert.equal(A.hasOpenHumanQA(done), true));
});

test('the ASK ME wedge pile and the kanban are wired to the shared rule (source)', () => {
  // SOURCE CHECK, labelled: adoptableWedgeCard needs Electron and the kanban is
  // JSX, so neither can be required here. What is pinned is the WIRING — the
  // import plus the delegating call — which is one line each and cannot diverge
  // in behaviour the way the four inlined copies did. Their shared behaviour is
  // covered by the executing tests above.
  const main = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  assert.match(main, /import \{ hasOpenAsk \} from '\.\.\/shared\/humanQA'/);
  assert.match(main, /t\.status === 'blocked' && hasOpenAsk\(t\)/, 'the wedge pile calls it');
  const board = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/TasksKanban.tsx'), 'utf8');
  assert.match(board, /import \{ openAskOf \} from '@shared\/humanQA'/);
  assert.match(board, /return openAskOf<HumanQA>\(t\);/);
  // And no site keeps a private copy of the three-clause expression.
  for (const f of ['src/main/index.ts', 'src/main/teamlink/offloadRequest.ts',
                   'src/renderer/src/components/TasksKanban.tsx', 'src/shared/taskArchive.ts']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const inlined = src.split('\n').filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'))
      .some((l) => /!e?\w*\.a && !e?\w*\.dismissedAt/.test(l));
    assert.equal(inlined, false, f + ' must not restate the predicate');
  }
});

test('wedgeAsk keeps its own job: classifying a human PATCH, with done still a dismissal', () => {
  // t-2006 generalised wedgeAsk's rule; it did not absorb the function. This is
  // about a patch the human just made, not about a card's state, so it stays.
  const W = loadTs('src/main/wedgeAsk.ts');
  assert.equal(W.humanWedgeResponse({ status: 'done' }), 'dismissed');
  assert.equal(W.humanWedgeResponse({ humanQA: [{ q: 'x', a: 'yes' }] }), 'answered');
  assert.equal(W.humanWedgeResponse({ status: 'doing' }), null);
});
