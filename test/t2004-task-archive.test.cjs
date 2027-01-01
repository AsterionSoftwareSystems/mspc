'use strict';

/**
 * t-2004 — automatic card archiving (tasks.json → tasks-archive.json).
 *
 * The floor's ledger is read whole on every renderer poll, every realtime
 * watcher tick, every full-text search and every writeTasks read-modify-write.
 * Measured on the live hive on 2026-10-06 it was 595 cards in 2,096,988 bytes,
 * 525 of them `done`. Archiving the settled ones is the only way that cost stops
 * growing — and the only thing that must never happen while doing it is losing a
 * card. These tests are about that invariant first and the policy second.
 *
 * Everything here EXECUTES the product code: the pure policy straight, and the
 * I/O through a real HiveManager over a real temp hive.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const A = loadTs('src/shared/taskArchive.ts');
const L = loadTs('src/shared/taskLedger.ts');
const { HiveManager } = loadTs('src/main/hive.ts');

const DAY = 86_400_000;
const NOW = Date.parse('2026-10-06T12:00:00.000Z');
const ago = (days) => new Date(NOW - days * DAY).toISOString();

// ── the pure policy ─────────────────────────────────────────────────────────

test('only done cards age out; todo/doing/blocked are never touched however old', () => {
  const tasks = ['todo', 'doing', 'blocked', 'done'].map((status) =>
    ({ id: status, status, createdAt: ago(400) }));
  const plan = A.planTaskArchive(tasks, { now: NOW, days: 7 });
  assert.deepEqual(plan.archive.map((c) => c.id), ['done']);
  assert.deepEqual(plan.keep.map((c) => c.id), ['todo', 'doing', 'blocked']);
});

// t-2006 CHANGED THIS EXPECTATION, by god's decision, and the old one is quoted
// here on purpose. Until 0.4.674 a done card carrying an ask that was never
// answered or dismissed was held back FOR EVER — 146 of the live ledger's 525
// done cards — and this test asserted exactly that ('open' and 'mixed' held,
// openQuestion: 2). The rule is now the one the product already applied in
// wedgeAsk.ts: reaching `done` closes the card's asks. So all four archive, and
// nothing is held. The humanQA entries are untouched on every one of them —
// that is the next test.
test("a done card's never-answered ask no longer holds it back (t-2006: done closes asks)", () => {
  const tasks = [
    { id: 'open', status: 'done', createdAt: ago(99), humanQA: [{ q: 'which?', askedAt: ago(98) }] },
    { id: 'answered', status: 'done', createdAt: ago(99), humanQA: [{ q: 'which?', a: 'that one' }] },
    { id: 'dismissed', status: 'done', createdAt: ago(99), humanQA: [{ q: 'which?', dismissedAt: ago(98) }] },
    { id: 'mixed', status: 'done', createdAt: ago(99), humanQA: [{ q: 'a', a: 'x' }, { q: 'b', askedAt: ago(98) }] }
  ];
  const plan = A.planTaskArchive(tasks, { now: NOW, days: 7 });
  assert.deepEqual(plan.archive.map((c) => c.id), ['open', 'answered', 'dismissed', 'mixed']);
  assert.equal(plan.held.openQuestion, 0, 'no done card is held by an ask any more');
});

test('t-2006: archiving a done card leaves its humanQA history byte-identical', () => {
  // The decision is about how asks are READ, never about rewriting them. The
  // alternative implementation — stamping dismissedAt on those 146 cards —
  // would have put words in the human's mouth about asks they never saw.
  const qa = [{ q: 'which?', askedAt: ago(98) }, { q: 'and then?', askedAt: ago(97) }];
  const card = { id: 'c', status: 'done', createdAt: ago(99), humanQA: qa };
  const [out] = A.planTaskArchive([card], { now: NOW, days: 7 }).archive;
  assert.deepEqual(out.humanQA, qa);
  assert.equal(JSON.stringify(out.humanQA), JSON.stringify(qa), 'not one byte changed');
});

test('t-2006: a card NOT done keeps its open ask open — the decision is scoped to done', () => {
  const A2 = loadTs('src/shared/humanQA.ts');
  for (const status of ['todo', 'doing', 'blocked']) {
    assert.equal(A2.hasOpenAsk({ status, humanQA: [{ q: 'which?' }] }), true, status + ' still waits on the human');
  }
  assert.equal(A2.hasOpenAsk({ status: 'done', humanQA: [{ q: 'which?' }] }), false, 'done closes it');
});

test('age is the LATEST of updatedAt and createdAt, so a card finished today survives its old createdAt', () => {
  const tasks = [
    { id: 'reopened-recently', status: 'done', createdAt: ago(60), updatedAt: ago(1) },
    { id: 'genuinely-old', status: 'done', createdAt: ago(60), updatedAt: ago(30) },
    // updatedAt older than createdAt: the max still rules, so this is young.
    { id: 'odd-order', status: 'done', createdAt: ago(2), updatedAt: ago(90) }
  ];
  const plan = A.planTaskArchive(tasks, { now: NOW, days: 7 });
  assert.deepEqual(plan.archive.map((c) => c.id), ['genuinely-old']);
  assert.equal(plan.held.tooRecent, 2);
});

test('a card with no parseable timestamp is left alone rather than guessed at', () => {
  const tasks = [
    { id: 'none', status: 'done' },
    { id: 'garbage', status: 'done', createdAt: 'last tuesday', updatedAt: 42 },
    { id: 'idless', status: 'done', createdAt: ago(99) }
  ];
  delete tasks[2].id;
  const plan = A.planTaskArchive(tasks, { now: NOW, days: 7 });
  assert.equal(plan.archive.length, 0);
  assert.equal(plan.held.noTimestamp, 2, 'both unstamped cards are counted');
  assert.equal(plan.keep.length, 3, 'the id-less entry passes through untouched');
});

test('exactly N days old is not yet OLDER than N days', () => {
  const at = (days) => A.planTaskArchive(
    [{ id: 'x', status: 'done', createdAt: ago(days) }], { now: NOW, days: 7 }
  ).archive.length;
  assert.equal(at(7), 0, 'the boundary is exclusive');
  assert.equal(at(7.001), 1);
});

test('the retention is clamped, so a hand-edited config cannot archive on sight', () => {
  assert.equal(A.taskArchiveDays(undefined), 7);
  assert.equal(A.taskArchiveDays('30'), 7, 'a string is not a number: fall back');
  assert.equal(A.taskArchiveDays(NaN), 7);
  assert.equal(A.taskArchiveDays(0), 1, 'floored at a day');
  assert.equal(A.taskArchiveDays(-5), 1);
  assert.equal(A.taskArchiveDays(0.5), 1, 'rounded UP: err toward keeping');
  assert.equal(A.taskArchiveDays(Infinity), 7, 'not finite: the default, not the ceiling');
  assert.equal(A.taskArchiveDays(1e9), 3650);
  assert.equal(A.taskArchiveDays(30), 30);
});

test('each archived card keeps its whole raw entry and gains archivedAt + archiveReason', () => {
  const card = {
    id: 't-1', status: 'done', assignee: 'oscar', result: 'shipped',
    humanQA: [{ q: 'ok?', a: 'yes' }], createdAt: ago(99),
    epic: 'hand-written', deps: ['t-0'] // fields no typed model knows about
  };
  const [out] = A.planTaskArchive([card], { now: NOW, days: 7 }).archive;
  for (const k of ['id', 'assignee', 'result', 'humanQA']) {
    assert.deepEqual(out[k], card[k], `${k} survives archiving`);
  }
  assert.deepEqual(out.epic, 'hand-written');
  assert.deepEqual(out.deps, ['t-0']);
  assert.equal(out.archivedAt, new Date(NOW).toISOString());
  assert.equal(out.archiveReason, 'done-idle');
  assert.equal(out.archiveAfterDays, 7, 'the threshold in force, so the entry stays explainable later');
});

test('re-archiving one card folds onto a single entry and keeps the FIRST archivedAt', () => {
  const first = A.mergeTaskArchive({ archived: [] },
    [{ id: 't-1', status: 'done', result: 'v1', archivedAt: '2026-01-01T00:00:00.000Z' }]);
  const second = A.mergeTaskArchive(first,
    [{ id: 't-1', status: 'done', result: 'v2', archivedAt: '2026-02-02T00:00:00.000Z' }]);
  assert.equal(second.archived.length, 1);
  assert.equal(second.archived[0].result, 'v2', 'the newer fields win');
  assert.equal(second.archived[0].archivedAt, '2026-01-01T00:00:00.000Z', 'when it first left stays true');
});

// ── through a real hive ─────────────────────────────────────────────────────

function hiveWith(t, tasks) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t2004-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'hive');
  fs.mkdirSync(root, { recursive: true });
  const p = path.join(root, 'tasks.json');
  fs.writeFileSync(p, JSON.stringify({ tasks }, null, 2));
  const archive = path.join(root, 'tasks-archive.json');
  return { hive: new HiveManager(() => home), p, archive, root };
}

const ledger = (p) => JSON.parse(fs.readFileSync(p, 'utf8')).tasks;
const archived = (p) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')).archived : null);

test('archiveDoneTasks moves the settled cards out and leaves the live board intact', (t) => {
  const { hive, p, archive } = hiveWith(t, [
    { id: 'old-done', status: 'done', assignee: 'kelly', result: 'r', createdAt: ago(40) },
    { id: 'fresh-done', status: 'done', createdAt: ago(1) },
    { id: 'working', status: 'doing', createdAt: ago(99) }
  ]);
  const r = hive.archiveDoneTasks({ now: NOW, days: 7 });
  assert.equal(r.archived, 1);
  assert.deepEqual(ledger(p).map((c) => c.id), ['fresh-done', 'working']);
  const rows = archived(archive);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'old-done');
  assert.equal(rows[0].assignee, 'kelly');
  assert.equal(rows[0].result, 'r');
  assert.match(rows[0].archivedAt, /^2026-10-06T12:00:00/);
});

test('archived cards stay readable: archivedTasks() and archivedTask(id)', (t) => {
  const { hive } = hiveWith(t, [{ id: 'gone', status: 'done', result: 'done well', createdAt: ago(40) }]);
  hive.archiveDoneTasks({ now: NOW, days: 7 });
  assert.deepEqual(hive.archivedTasks().map((c) => c.id), ['gone']);
  assert.equal(hive.archivedTask('gone').result, 'done well');
  assert.equal(hive.archivedTask('never-existed'), null);
});

test('a run with nothing to archive writes no archive file at all', (t) => {
  const { hive, p, archive } = hiveWith(t, [{ id: 'fresh', status: 'done', createdAt: ago(1) }]);
  const before = fs.readFileSync(p, 'utf8');
  const r = hive.archiveDoneTasks({ now: NOW, days: 7 });
  assert.equal(r.archived, 0);
  assert.equal(r.held.tooRecent, 1);
  assert.equal(fs.existsSync(archive), false, 'no file is created for an empty run');
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'and the ledger is byte-identical');
});

test('the write is atomic: no temp file is left behind and the ledger never half-exists', (t) => {
  const { hive, root, p, archive } = hiveWith(t, [
    { id: 'a', status: 'done', createdAt: ago(40) }, { id: 'b', status: 'todo', createdAt: ago(40) }
  ]);
  hive.archiveDoneTasks({ now: NOW, days: 7 });
  const strays = fs.readdirSync(root).filter((f) => /\.tmp(-|$)/.test(f));
  assert.deepEqual(strays, [], 'temp files are renamed into place, never left');
  // Both files parse as whole JSON — the property a temp+rename guarantees.
  assert.deepEqual(ledger(p).map((c) => c.id), ['b']);
  assert.deepEqual(archived(archive).map((c) => c.id), ['a']);
});

// ── no card may be lost ─────────────────────────────────────────────────────

/** One write by another process landing INSIDE writeTasks — between its own base
 *  read and its own write. mergeTaskLedger is called exactly there, which is the
 *  seam t-530 uses.
 *
 *  NOTE, because getting this wrong is what let the first cut of this card ship a
 *  data-loss bug: this is NOT the window archiving opens. It is downstream of it.
 *  The archive run's own gap — between the plan read and writeTasks starting — is
 *  hooked by `agentWritesBeforeLedgerWrite` below, and these two tests prove
 *  nothing about it. */
function agentWritesMidArchive(t, p, mutate) {
  const real = L.mergeTaskLedger;
  let fired = false;
  L.mergeTaskLedger = function (...args) {
    if (!fired) {
      fired = true;
      const current = JSON.parse(fs.readFileSync(p, 'utf8')).tasks;
      fs.writeFileSync(`${p}.other`, JSON.stringify({ tasks: mutate(current) }, null, 2));
      fs.renameSync(`${p}.other`, p);
    }
    return real.apply(this, args);
  };
  t.after(() => { L.mergeTaskLedger = real; });
}

test("a card an agent adds inside writeTasks' own window is not lost (t-530's guard, inherited)", (t) => {
  const { hive, p, archive } = hiveWith(t, [
    { id: 'old', status: 'done', createdAt: ago(40) },
    { id: 'live', status: 'doing', createdAt: ago(2) }
  ]);
  agentWritesMidArchive(t, p, (tasks) => [...tasks, { id: 'brand-new', status: 'todo', createdAt: ago(0) }]);
  hive.archiveDoneTasks({ now: NOW, days: 7 });
  const ids = ledger(p).map((c) => c.id);
  assert.ok(ids.includes('brand-new'), "the agent's new card survived the archive run");
  assert.ok(ids.includes('live'));
  assert.ok(!ids.includes('old'), 'and the settled card still left');
  assert.deepEqual(archived(archive).map((c) => c.id), ['old']);
  // The whole point, stated as the invariant: every card that existed is still
  // somewhere — on the board or in the archive.
  const everywhere = new Set([...ids, ...archived(archive).map((c) => c.id)]);
  for (const id of ['old', 'live', 'brand-new']) assert.ok(everywhere.has(id), `${id} is still readable`);
});

test("a field an agent changes inside writeTasks' own window is not overwritten", (t) => {
  const { hive, p } = hiveWith(t, [
    { id: 'old', status: 'done', createdAt: ago(40) },
    { id: 'live', status: 'doing', createdAt: ago(2) }
  ]);
  agentWritesMidArchive(t, p, (tasks) =>
    tasks.map((c) => (c.id === 'live' ? { ...c, status: 'done', result: 'just finished' } : c)));
  hive.archiveDoneTasks({ now: NOW, days: 7 });
  const live = ledger(p).find((c) => c.id === 'live');
  assert.equal(live.status, 'done', "the agent's status change survived");
  assert.equal(live.result, 'just finished', 'and so did the field it added');
});

test('if the archive cannot be READ, NO card leaves the ledger, and the refusal is loud', (t) => {
  const { hive, p, archive, root } = hiveWith(t, [
    { id: 'old', status: 'done', createdAt: ago(40) }, { id: 'live', status: 'todo', createdAt: ago(1) }
  ]);
  const before = ledger(p);
  // A DIRECTORY where the archive file must be: it exists, and reading it throws.
  fs.mkdirSync(archive);
  const r = hive.archiveDoneTasks({ now: NOW, days: 7 });
  assert.equal(r.archived, 0);
  assert.equal(r.reason, 'archive-unusable');
  assert.deepEqual(ledger(p), before, 'the ledger is untouched when the archive is unusable');
  assert.match(fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8'), /"archive-unreadable"/);
});

test('if the archive WRITE throws, NO card leaves the ledger either', (t) => {
  // The write branch is a different return than the read branch above, and the
  // ordering guarantee has to hold on both. Driven by making the hive root
  // read-only, so atomicWriteJson cannot even create its temp file.
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    t.skip('root ignores directory permissions, so this cannot be made to fail');
    return;
  }
  if (process.platform === 'win32') {
    t.skip('fs.chmodSync cannot make a directory read-only on NTFS the way this test needs (t-2154)');
    return;
  }
  const { hive, p, archive, root } = hiveWith(t, [
    { id: 'old', status: 'done', createdAt: ago(40) }, { id: 'live', status: 'todo', createdAt: ago(1) }
  ]);
  const before = fs.readFileSync(p, 'utf8');
  fs.chmodSync(root, 0o555);
  let r;
  // Restore the mode INLINE, not in a t.after: hiveWith's own cleanup hook is
  // registered first and so runs first, and it cannot delete a read-only root.
  try { r = hive.archiveDoneTasks({ now: NOW, days: 7 }); } finally { fs.chmodSync(root, 0o755); }
  assert.equal(r.archived, 0);
  assert.equal(r.reason, 'archive-write-failed');
  assert.equal(fs.existsSync(archive), false, 'no partial archive file was left');
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'and the ledger is byte-identical');
});

test('an unparseable archive is copied aside, never overwritten, and archiving continues', (t) => {
  const { hive, p, archive, root } = hiveWith(t, [{ id: 'old', status: 'done', createdAt: ago(40) }]);
  fs.writeFileSync(archive, '{ "archived": [ {"id": "earlier-card"');
  hive.archiveDoneTasks({ now: NOW, days: 7 });
  const asides = fs.readdirSync(root).filter((f) => f.startsWith('tasks-archive.json.corrupt-'));
  assert.equal(asides.length, 1, 'the bytes survive in exactly one aside');
  assert.match(fs.readFileSync(path.join(root, asides[0]), 'utf8'), /earlier-card/);
  assert.deepEqual(archived(archive).map((c) => c.id), ['old'], 'and the floor keeps working');
  assert.deepEqual(ledger(p), []);
});

test('a corrupt LEDGER is refused outright: nothing is archived and nothing is removed', (t) => {
  const { hive, p, archive, root } = hiveWith(t, [{ id: 'old', status: 'done', createdAt: ago(40) }]);
  fs.writeFileSync(p, '{ "tasks": [ {"id": "old"'); // torn, and no git to restore from
  const r = hive.archiveDoneTasks({ now: NOW, days: 7 });
  assert.equal(r.archived, 0);
  assert.equal(r.reason, 'corrupt-ledger');
  assert.equal(fs.existsSync(archive), false, 'no archive is written against a ledger we cannot read');
  assert.match(fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8'), /"tasks-archive-refused"/);
});

test('archiving twice in a row is idempotent and does not duplicate the archive', (t) => {
  const { hive, p, archive } = hiveWith(t, [{ id: 'old', status: 'done', createdAt: ago(40) }]);
  hive.archiveDoneTasks({ now: NOW, days: 7 });
  const second = hive.archiveDoneTasks({ now: NOW, days: 7 });
  assert.equal(second.archived, 0, 'the card is already gone from the ledger');
  assert.deepEqual(archived(archive).map((c) => c.id), ['old']);
  assert.deepEqual(ledger(p), []);
});

test('the run is logged with its count, its threshold and why the rest stayed', (t) => {
  const { hive, root } = hiveWith(t, [
    { id: 'old', status: 'done', createdAt: ago(40) },
    { id: 'asked', status: 'done', createdAt: ago(40), humanQA: [{ q: 'well?' }] },
    { id: 'fresh', status: 'done', createdAt: ago(1) },
    { id: 'undated', status: 'done' }
  ]);
  hive.archiveDoneTasks({ now: NOW, days: 7 });
  const line = fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8')
    .trim().split('\n').map((l) => JSON.parse(l)).find((e) => e.kind === 'tasks-archived');
  // t-2006: 'asked' now archives with 'old' (done closes its ask), so the count
  // is 2 and openQuestion is 0. The other two reasons are unchanged, and they
  // are what keeps this a real check rather than an always-zero one.
  assert.equal(line.count, 2);
  assert.equal(line.days, 7);
  assert.equal(line.remaining, 2);
  assert.deepEqual(line.held, { openQuestion: 0, noTimestamp: 1, tooRecent: 1 });
});

test('if the removal cannot be CONFIRMED after the archive landed, the cards are duplicated, never lost', (t) => {
  const { hive, p, archive, root } = hiveWith(t, [
    { id: 'old', status: 'done', result: 'keep me', createdAt: ago(40) },
    { id: 'live', status: 'todo', createdAt: ago(1) }
  ]);
  // The ordering's declared failure mode: the archive is durable, and THEN the
  // ledger write cannot happen. Driven by tearing tasks.json in the gap — the
  // archive merge runs immediately before the archive file is written, so the
  // ledger is whole when the plan is made and corrupt when writeTasks reads it.
  const real = A.mergeTaskArchive;
  let fired = false;
  A.mergeTaskArchive = function (...args) {
    if (!fired) {
      fired = true;
      fs.writeFileSync(p, '{ "tasks": [ {"id": "old"');       // torn by another writer
      fs.rmSync(path.join(root, '.git'), { recursive: true, force: true }); // nothing to restore from
    }
    return real.apply(this, args);
  };
  t.after(() => { A.mergeTaskArchive = real; });

  const r = hive.archiveDoneTasks({ now: NOW, days: 7 });
  assert.equal(r.archived, 0, 'the run does not claim an archive that did not leave the board');
  assert.equal(r.reason, 'ledger-unconfirmed');
  // The invariant, on the bad path: the card is READABLE, in the archive, whole.
  const rows = archived(archive);
  assert.deepEqual(rows.map((c) => c.id), ['old']);
  assert.equal(rows[0].result, 'keep me');
  const log = fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8');
  assert.match(log, /"tasks-archive-unconfirmed"/, 'and the uncertainty is loud, not rounded to success');
  assert.doesNotMatch(log, /"tasks-archived"/, 'never logged as a success');
});

test('and the NEXT run after that folds the duplicate back onto one archive entry', (t) => {
  const { hive, p, archive } = hiveWith(t, [{ id: 'old', status: 'done', createdAt: ago(40) }]);
  // First run archives it, then we put it back on the board by hand — the state
  // a refused ledger write leaves behind (in both files at once).
  hive.archiveDoneTasks({ now: NOW, days: 7 });
  const first = archived(archive)[0].archivedAt;
  fs.writeFileSync(p, JSON.stringify({ tasks: [{ id: 'old', status: 'done', createdAt: ago(40) }] }, null, 2));
  const later = NOW + 3 * DAY;
  const r = hive.archiveDoneTasks({ now: later, days: 7 });
  assert.equal(r.archived, 1);
  const rows = archived(archive);
  assert.equal(rows.length, 1, 'one entry, not two');
  assert.equal(rows[0].archivedAt, first, 'and it still says when the card FIRST left the board');
  assert.deepEqual(ledger(p), []);
});

test('the archive is VERSIONED: a card is recoverable from the hive repo, not just the file', async (t) => {
  // The archive becomes the only copy of a card once the ledger lets it go, so
  // "atomic write" is not enough on its own — it has to be in git too, the way
  // tasks.json is, or a lost file is a lost card. It is neither in .gitignore
  // nor in HIVE_TRANSIENT_GIT_PATHS, and this is what holds that true.
  const { hive, root } = hiveWith(t, [
    { id: 'old', status: 'done', result: 'the outcome', createdAt: ago(40) },
    { id: 'live', status: 'todo', createdAt: ago(1) }
  ]);
  hive.archiveDoneTasks({ now: NOW, days: 7 });
  assert.equal(await hive.flushCommits(20_000), true, 'the commit queue drained');
  const git = (args) => require('node:child_process')
    .execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  assert.equal(git(['ls-files', '--', 'tasks-archive.json']), 'tasks-archive.json');
  const fromHead = JSON.parse(git(['show', 'HEAD:tasks-archive.json']));
  assert.deepEqual(fromHead.archived.map((c) => c.id), ['old']);
  assert.equal(fromHead.archived[0].result, 'the outcome');
});

// ── t-2004 R1 (Jim): the window the archive run itself opens ────────────────
//
// archiveDoneTasks reads the ledger, writes tasks-archive.json, and only then
// calls writeTasks. A writer that lands between the read and that call sits in a
// window writeTasks cannot see — its own t-530 guard starts at its own base
// read, which is later. The first cut handed it the PLAN's full list, so that
// stale membership won: a card another agent had added was deleted, an edit to a
// live card was reverted, and a note added to the card being archived was lost
// from both files. Measured, in this exact shape, before the fix.

/** One write by another process landing in the archive run's own gap: the
 *  archive merge runs immediately before tasks-archive.json is written, which is
 *  inside that window and before writeTasks has read anything. */
function agentWritesBeforeLedgerWrite(t, p, mutate) {
  const real = A.mergeTaskArchive;
  let fired = false;
  A.mergeTaskArchive = function (...args) {
    if (!fired) {
      fired = true;
      const current = JSON.parse(fs.readFileSync(p, 'utf8')).tasks;
      fs.writeFileSync(`${p}.other`, JSON.stringify({ tasks: mutate(current) }, null, 2));
      fs.renameSync(`${p}.other`, p);
    }
    return real.apply(this, args);
  };
  t.after(() => { A.mergeTaskArchive = real; });
}

test('an agent adding, editing and annotating across the archive gap loses nothing', (t) => {
  const { hive, p, archive } = hiveWith(t, [
    { id: 'A', status: 'done', createdAt: ago(40) },
    { id: 'B', status: 'todo', notes: 'v0', createdAt: ago(1) }
  ]);
  agentWritesBeforeLedgerWrite(t, p, (tasks) => [
    ...tasks.map((c) => (c.id === 'B' ? { ...c, notes: 'v1' } : c.id === 'A' ? { ...c, notes: 'A-note' } : c)),
    { id: 'C', status: 'todo', title: 'brand new' }
  ]);
  hive.archiveDoneTasks({ now: NOW, days: 7 });
  const board = ledger(p);
  const byId = (id) => board.find((c) => c.id === id);
  assert.ok(byId('C'), 'the card the agent ADDED survived');
  assert.equal(byId('B').notes, 'v1', "the agent's edit to a live card survived");
  // A changed after it was planned, so it stays on the board WITH the note; its
  // archive copy is the stale duplicate the next round reconciles.
  assert.equal(byId('A').notes, 'A-note', "the note added to the card being archived survived");
  assert.deepEqual(archived(archive).map((c) => c.id), ['A'], 'and A is recoverable either way');
});

test('a card REOPENED across the archive gap stays on the board', (t) => {
  // This is the limit the first cut had to declare, and the fresh-read fix closes it.
  const { hive, p } = hiveWith(t, [{ id: 'A', status: 'done', createdAt: ago(40) }]);
  agentWritesBeforeLedgerWrite(t, p, (tasks) =>
    tasks.map((c) => (c.id === 'A' ? { ...c, status: 'doing', assignee: 'kelly' } : c)));
  const r = hive.archiveDoneTasks({ now: NOW, days: 7 });
  assert.equal(r.archived, 0, 'nothing is claimed as archived off the board');
  const a = ledger(p).find((c) => c.id === 'A');
  assert.equal(a.status, 'doing', 'the reopened card is still live work');
  assert.equal(a.assignee, 'kelly');
});

test('a card UNCHANGED across the archive gap is still archived normally', (t) => {
  // The control for the two above: the guard must not refuse everything.
  const { hive, p, archive } = hiveWith(t, [
    { id: 'A', status: 'done', createdAt: ago(40) }, { id: 'B', status: 'todo', createdAt: ago(1) }
  ]);
  agentWritesBeforeLedgerWrite(t, p, (tasks) => [...tasks, { id: 'C', status: 'todo' }]);
  const r = hive.archiveDoneTasks({ now: NOW, days: 7 });
  assert.equal(r.archived, 1);
  assert.deepEqual(ledger(p).map((c) => c.id), ['B', 'C']);
  assert.deepEqual(archived(archive).map((c) => c.id), ['A']);
});

test('the round after a changed-since-plan card reconciles it onto ONE archive entry', (t) => {
  const { hive, p, archive } = hiveWith(t, [{ id: 'A', status: 'done', createdAt: ago(40) }]);
  agentWritesBeforeLedgerWrite(t, p, (tasks) => tasks.map((c) => ({ ...c, notes: 'late note' })));
  hive.archiveDoneTasks({ now: NOW, days: 7 });
  const first = archived(archive)[0].archivedAt;
  assert.deepEqual(ledger(p).map((c) => c.id), ['A'], 'still on the board after round one');
  const r = hive.archiveDoneTasks({ now: NOW + DAY, days: 7 });
  assert.equal(r.archived, 1);
  const rows = archived(archive);
  assert.equal(rows.length, 1, 'one entry, not two');
  assert.equal(rows[0].notes, 'late note', 'and it carries the late note');
  assert.equal(rows[0].archivedAt, first, 'keeping when it first left the board');
  assert.deepEqual(ledger(p), []);
});

test('applyArchiveRemovals: only an unchanged planned card is dropped', () => {
  const planned = new Map([
    ['A', A.canonicalTask({ id: 'A', status: 'done', n: 1 })],
    ['D', A.canonicalTask({ id: 'D', status: 'done' })]
  ]);
  const fresh = [
    { id: 'A', status: 'done', n: 1 },        // unchanged → dropped
    { status: 'done', id: 'D' },              // same card, keys reordered → still dropped
    { id: 'B', status: 'todo' },              // never planned → kept
    { id: 'C', status: 'todo' }               // appeared after the plan → kept
  ];
  const r = A.applyArchiveRemovals(fresh, planned);
  assert.deepEqual(r.removed.sort(), ['A', 'D'], 'key order is not an edit');
  assert.deepEqual(r.keep.map((c) => c.id), ['B', 'C']);
  assert.deepEqual(r.changedSincePlan, []);
  // ...and one that changed is kept and named.
  const r2 = A.applyArchiveRemovals([{ id: 'A', status: 'done', n: 2 }], planned);
  assert.deepEqual(r2.removed, []);
  assert.deepEqual(r2.changedSincePlan, ['A']);
  assert.equal(r2.keep.length, 1);
});

test('the archive is reachable from the renderer: handlers registered, bridge exposed, read-only', () => {
  // SOURCE CHECK, not an execution: wiring ipcMain/contextBridge needs Electron,
  // which these tests do not run. The BEHAVIOUR behind these channels is covered
  // by the archivedTasks()/archivedTask() tests above; what this pins is that the
  // channels exist, that the preload bridge invokes the same names, and — the
  // part worth guarding — that no verb to TRIGGER archiving was ever added. That
  // would hand the renderer a one-click way to shrink the ledger.
  const main = fs.readFileSync(path.join(__dirname, '..', 'src/main/index.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'src/preload/index.ts'), 'utf8');
  for (const ch of ['hive:archivedTasks', 'hive:archivedTask']) {
    assert.ok(main.includes(`ipcMain.handle('${ch}'`), `main handles ${ch}`);
    assert.ok(preload.includes(`ipcRenderer.invoke('${ch}'`), `preload invokes ${ch}`);
  }
  assert.doesNotMatch(main, /ipcMain\.handle\('hive:archiveTasks'|ipcMain\.handle\('hive:runArchive'/,
    'archiving stays the app\'s own maintenance: no IPC verb triggers it');
});

test('an archived card is still found by the hive full-text search', async () => {
  // Archiving MOVES cards out of tasks.json, which the full-text search scans.
  // Without the archive in its target list, shrinking the ledger would silently
  // delete finished cards from the floor's search results — the opposite of the
  // "archived cards are still searchable" the card asks for.
  const S = loadTs('src/main/hiveTextSearch.ts');
  // hiveTextSearch() builds its targets with path.join(root, ...), the OS separator -- key
  // this fixture the same way rather than with a forward-slash literal (t-2154).
  const files = {
    [path.join('/h', 'board.md')]: 'the board',
    [path.join('/h', 'tasks.json')]: '{"tasks":[{"id":"t-live","title":"still working on the widget"}]}',
    [path.join('/h', 'tasks-archive.json')]: '{"archived":[{"id":"t-gone","title":"the flux capacitor rewrite"}]}'
  };
  const deps = {
    listAgents: async () => [],
    readText: async (p) => files[p] ?? null
  };
  const hit = await S.hiveTextSearch(deps, '/h', 'flux capacitor');
  assert.equal(hit.ok, true);
  assert.deepEqual(hit.results.map((r) => r.source), ['tasks-archive.json']);
  assert.match(hit.results[0].excerpt, /flux capacitor rewrite/);
  // and the live ledger still answers for itself
  const live = await S.hiveTextSearch(deps, '/h', 'widget');
  assert.deepEqual(live.results.map((r) => r.source), ['tasks.json']);
});
