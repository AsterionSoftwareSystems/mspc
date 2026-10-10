'use strict';

/**
 * t-530 (t-523 audit §2): writeTasks is a read-modify-write, and tasks.json has
 * several writers with no lock: the app, the god's shell, webhooks, agents.
 * Before this change, a write that landed between writeTasks' read and its write
 * was silently lost. The caller's list IS the membership, so a card the other
 * writer added vanished, a card it deleted came back, and any field it changed
 * was overwritten with the caller's stale copy.
 *
 * Now writeTasks re-stats the file right before writing. If the file moved, it
 * re-reads and rebases (rebaseTaskWrite), so both writers' work survives.
 *
 * The other writer is simulated by a one-shot hook on mergeTaskLedger, which
 * writeTasks calls exactly between its read and its write. The hook writes
 * tasks.json by temp + rename, as an external writer would.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const L = loadTs('src/shared/taskLedger.ts');
const { HiveManager } = loadTs('src/main/hive.ts');

// ── the pure rebase ──────────────────────────────────────────────────────────

test('a card another writer added since the base stays, and one it deleted stays gone', () => {
  const base = [{ id: 'a', status: 'todo' }, { id: 'b', status: 'todo' }];
  const latest = [{ id: 'a', status: 'todo' }, { id: 'c', status: 'todo' }];
  const incoming = [{ id: 'a', status: 'doing' }, { id: 'b', status: 'todo' }];
  const out = L.mergeTaskLedger(latest, L.rebaseTaskWrite(base, latest, incoming));
  assert.deepEqual(out.map((t) => t.id), ['a', 'c']);
  assert.equal(out[0].status, 'doing', "this writer's own change still wins");
});

test('a field this writer left alone yields to the other writer; a field it changed wins', () => {
  const base = [{ id: 'a', status: 'todo', assignee: 'jim', note: 'x' }];
  const latest = [{ id: 'a', status: 'todo', assignee: 'kelly', note: 'x', result: 'new' }];
  const incoming = [{ id: 'a', status: 'done', assignee: 'jim', note: 'x' }];
  const [card] = L.mergeTaskLedger(latest, L.rebaseTaskWrite(base, latest, incoming));
  assert.deepEqual(card, { id: 'a', status: 'done', assignee: 'kelly', note: 'x', result: 'new' });
});

test("a card new to this writer is kept as sent, and entries without an id pass through", () => {
  const out = L.rebaseTaskWrite([], [{ id: 'z' }], [{ id: 'n', t: 1 }, 'raw', { noid: true }]);
  assert.deepEqual(out, [{ id: 'n', t: 1 }, 'raw', { noid: true }, { id: 'z' }]);
});

test('with no concurrent writer the rebase changes nothing', () => {
  const base = [{ id: 'a', s: 1 }, { id: 'b', s: 2 }];
  const incoming = [{ id: 'a', s: 3 }];
  assert.deepEqual(L.mergeTaskLedger(base, L.rebaseTaskWrite(base, base, incoming)), L.mergeTaskLedger(base, incoming));
});

// ── writeTasks, with another writer landing mid-write ───────────────────────

function hiveWith(t, tasks) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t530-rebase-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, 'hive');
  fs.mkdirSync(root, { recursive: true });
  const p = path.join(root, 'tasks.json');
  fs.writeFileSync(p, JSON.stringify({ tasks }, null, 2));
  return { hive: new HiveManager(() => home), p, root };
}

/** ONE write by another process, landing after writeTasks has read the ledger
 *  and before it writes. mergeTaskLedger is called exactly there. */
function otherWriterLandsMidWrite(t, p, mutate) {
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

const ledger = (p) => JSON.parse(fs.readFileSync(p, 'utf8')).tasks;

test('writeTasks keeps a card another writer added between its read and its write', (t) => {
  const { hive, p, root } = hiveWith(t, [{ id: 'a', status: 'todo' }, { id: 'b', status: 'todo', result: 'r' }]);
  otherWriterLandsMidWrite(t, p, (tasks) => [...tasks, { id: 'c', title: 'added by the god', status: 'todo' }]);
  hive.writeTasks([{ id: 'a', status: 'doing' }, { id: 'b', status: 'todo' }]);
  const tasks = ledger(p);
  assert.deepEqual(tasks.map((x) => x.id), ['a', 'b', 'c'], "the god's card survives");
  assert.equal(tasks[0].status, 'doing');
  assert.equal(tasks[1].result, 'r', 'an unmentioned field still keeps its disk value');
  assert.match(fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8'), /"tasks-write-rebased"/);
});

test('writeTasks neither brings back a card another writer deleted nor undoes a field it changed', (t) => {
  const { hive, p } = hiveWith(t, [{ id: 'a', status: 'todo' }, { id: 'b', status: 'todo' }]);
  otherWriterLandsMidWrite(t, p, (tasks) => tasks.filter((x) => x.id !== 'b').map((x) => ({ ...x, assignee: 'kelly' })));
  hive.writeTasks([{ id: 'a', status: 'done' }, { id: 'b', status: 'todo' }]);
  // t-2006: this write moves `a` INTO done, so writeTasks now stamps doneAt on it
  // (stampDoneAt, applied at that single choke point). The rebase properties this
  // test is actually about are unchanged — b stays deleted, kelly's assignee
  // survives — so the stamp is asserted separately and then dropped, rather than
  // weakening the deepEqual that is the point of the test.
  const [card] = ledger(p);
  assert.match(card.doneAt, /^\d{4}-\d\d-\d\dT/, 'a card moved to done is stamped');
  const { doneAt: _stamp, ...rest } = card;
  assert.deepEqual([rest], [{ id: 'a', status: 'done', assignee: 'kelly' }]);
});

test('without another writer, writeTasks writes exactly the plain merge and logs no rebase', (t) => {
  const { hive, p, root } = hiveWith(t, [{ id: 'a', status: 'todo', result: 'r' }, { id: 'b', status: 'todo' }]);
  hive.writeTasks([{ id: 'a', status: 'doing' }]);
  assert.deepEqual(ledger(p), [{ id: 'a', status: 'doing', result: 'r' }], 'dropping b from the list still deletes it');
  const log = fs.existsSync(path.join(root, 'log.jsonl')) ? fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8') : '';
  assert.doesNotMatch(log, /"tasks-write-rebased"/);
});

// Stanley's review of 94aeb2f (B1): the corrupt-ledger refusal INSIDE the rebase
// loop had no test that failed without it. Without it, an unrestorable ledger
// reads as empty, the rebase takes every card as deleted by the other writer, and
// a shrunken ledger is written over the corruption: t-529's W2 loss, back through
// the new path.
test('a ledger corrupted mid-write that cannot be restored is refused inside the rebase, never overwritten with a shrunken one', (t) => {
  const { hive, p, root } = hiveWith(t, [{ id: 'a', status: 'todo' }, { id: 'b', status: 'todo', result: 'keep me' }]);
  hive.writeTasks([{ id: 'a', status: 'todo' }, { id: 'b', status: 'todo', result: 'keep me' }]); // the hive repo now exists, with this ledger in HEAD
  const real = L.mergeTaskLedger;
  let fired = false;
  L.mergeTaskLedger = function (...args) {
    if (!fired) {
      fired = true;
      fs.writeFileSync(p, '{ "tasks": [ {"id": "a"'); // torn by another writer
      fs.rmSync(path.join(root, '.git'), { recursive: true, force: true }); // and nothing to restore it from
    }
    return real.apply(this, args);
  };
  t.after(() => { L.mergeTaskLedger = real; });

  hive.writeTasks([{ id: 'a', status: 'doing' }, { id: 'b', status: 'todo' }]);

  const log = fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8');
  assert.match(log, /"tasks-write-refused"/);
  // t-761: the corrupt ledger stays where it is (copied aside, not renamed away); what must not happen
  // is a SHRUNKEN ledger written in its place, which is what this asserts now.
  assert.equal(fs.readFileSync(p, 'utf8'), '{ "tasks": [ {"id": "a"', 'nothing was written in place of the corrupt ledger');
  const asides = fs.readdirSync(root).filter((f) => f.startsWith('tasks.json.corrupt-'));
  assert.equal(asides.length, 1);
  assert.equal(fs.readFileSync(path.join(root, asides[0]), 'utf8'), '{ "tasks": [ {"id": "a"', 'the corrupt bytes are kept aside');
});

// ── t-530d (Stanley's review of 94aeb2f, god's decisions) ───────────────────

test('an entry without an id that the other writer added is carried over; one this writer dropped stays dropped', () => {
  const base = [{ id: 'a' }, { note: 'old' }];
  const latest = [{ id: 'a' }, { note: 'old' }, { note: 'added by the god' }];
  const incoming = [{ id: 'a', s: 1 }]; // this writer dropped { note: 'old' }
  const out = L.mergeTaskLedger(latest, L.rebaseTaskWrite(base, latest, incoming));
  assert.deepEqual(out, [{ id: 'a', s: 1 }, { note: 'added by the god' }]);
  // Two identical id-less entries where base had one: exactly one is new.
  const twice = L.rebaseTaskWrite([{ n: 1 }], [{ n: 1 }, { n: 1 }], [{ n: 1 }]);
  assert.deepEqual(twice, [{ n: 1 }, { n: 1 }]);
});

test('a card this writer changed and the other writer deleted stays deleted (declared: the deletion wins)', () => {
  const out = L.rebaseTaskWrite([{ id: 'a', s: 'todo' }], [], [{ id: 'a', s: 'answered' }]);
  assert.deepEqual(out, []);
});

test('a writer that lands on every attempt: after 3 rebases the write goes through and says so in the log', (t) => {
  const { hive, p, root } = hiveWith(t, [{ id: 'a', status: 'todo' }]);
  const real = L.mergeTaskLedger;
  let n = 0;
  L.mergeTaskLedger = function (...args) {
    n++;
    const current = JSON.parse(fs.readFileSync(p, 'utf8')).tasks;
    fs.writeFileSync(`${p}.other`, JSON.stringify({ tasks: [...current, { id: `x${n}` }] }, null, 2));
    fs.renameSync(`${p}.other`, p);
    return real.apply(this, args);
  };
  t.after(() => { L.mergeTaskLedger = real; });
  hive.writeTasks([{ id: 'a', status: 'doing' }]);
  const log = fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8');
  assert.equal((log.match(/"tasks-write-rebased"/g) ?? []).length, 3);
  assert.match(log, /"tasks-write-rebase-exhausted"/, 'the lost change is on the record');
  assert.equal(ledger(p)[0].status, 'doing');
});

// Stanley's P1 on 94aeb2f: a SECOND writer landing during the rebase itself. Both
// concurrent cards survive, and it takes exactly two rebases; one attempt instead
// of 3 (his X6) would lose the second writer's card.
test('a second writer landing during the rebase is folded in too, within the 3 attempts', (t) => {
  const { hive, p, root } = hiveWith(t, [{ id: 'a', status: 'todo' }]);
  const real = L.mergeTaskLedger;
  let n = 0;
  L.mergeTaskLedger = function (...args) {
    n++;
    if (n <= 2) {
      const current = JSON.parse(fs.readFileSync(p, 'utf8')).tasks;
      fs.writeFileSync(`${p}.other`, JSON.stringify({ tasks: [...current, { id: n === 1 ? 'c' : 'd' }] }, null, 2));
      fs.renameSync(`${p}.other`, p);
    }
    return real.apply(this, args);
  };
  t.after(() => { L.mergeTaskLedger = real; });
  hive.writeTasks([{ id: 'a', status: 'doing' }]);
  assert.deepEqual(ledger(p), [{ id: 'a', status: 'doing' }, { id: 'c' }, { id: 'd' }], 'both concurrent cards and this write survive');
  const log = fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8');
  assert.equal((log.match(/"tasks-write-rebased"/g) ?? []).length, 2);
  assert.doesNotMatch(log, /"tasks-write-rebase-exhausted"/);
});

// ── t-530e (Stanley's review of 242834d, god 58dc16) ─────────────────────────

test('D1: an id-less entry the other writer removed stays removed, even though this writer still holds it', () => {
  const base = [{ id: 'a' }, { note: 'x' }];
  const latest = [{ id: 'a' }];
  const incoming = [{ id: 'a', s: 1 }, { note: 'x' }];
  assert.deepEqual(L.mergeTaskLedger(latest, L.rebaseTaskWrite(base, latest, incoming)), [{ id: 'a', s: 1 }]);
});

test('D3: the same id-less entry re-serialized with another key order is one entry, not two', () => {
  const base = [{ a: 1, b: { c: 2, d: 3 } }];
  const latest = [{ b: { d: 3, c: 2 }, a: 1 }];
  const incoming = [{ a: 1, b: { c: 2, d: 3 } }];
  assert.equal(L.rebaseTaskWrite(base, latest, incoming).length, 1);
  // Where key order decides the outcome: this writer deleted the entry, and the other
  // writer only re-serialized it. Matched by content, it is the SAME entry, so this
  // writer's deletion stands; compared as raw strings, it would come back as an "addition".
  assert.deepEqual(L.rebaseTaskWrite(base, latest, []), [], "a re-serialization does not undo this writer's deletion");
});

test('D2 (declared): an id-less entry has no identity, so the other writer\'s edit wins, and two edits both stay', () => {
  const base = [{ note: 'x', s: 'todo' }];
  const theirs = [{ note: 'x', s: 'done' }];
  assert.deepEqual(L.rebaseTaskWrite(base, theirs, [{ note: 'x', s: 'todo' }]), [{ note: 'x', s: 'done' }], 'only their edit changed it: theirs survives');
  assert.deepEqual(L.rebaseTaskWrite(base, theirs, [{ note: 'x', s: 'blocked' }]), [{ note: 'x', s: 'blocked' }, { note: 'x', s: 'done' }], 'both edited it: both versions stay');
});
