'use strict';

/**
 * t-761: the ledger must survive a non-atomic writer, and a board must come back whenever anything
 * recoverable exists (HEAD or an aside). Where nothing recoverable exists, the live bytes are held
 * rather than given up — see the R1/H2 tests for exactly what is and is not guaranteed.
 *
 * What happened on 2026-09-19, twice (14:01:47Z and 14:25:22Z): an agent edited hive/tasks.json with a
 * plain `json.dump` straight onto the file. The renderer's 5 s poll read the 2.2 MB file mid-write, got
 * a truncated prefix, and readTasksLedger ran the corruption protocol — renaming the LIVE ledger away.
 * The writer then finished into the renamed inode, so the "corrupt" aside was perfectly valid JSON, and
 * the floor was left with no tasks.json at all. The git sweep's `add -A` then staged that disappearance
 * and committed it, which also destroyed the copy `git show HEAD:tasks.json` restores from.
 *
 * Three guards, each with a NEGATIVE CONTROL reproducing the pre-t-761 shape on the same fixture:
 *   (a) a failed parse is retried, and a file whose stamp CHANGED while retrying is a file being
 *       WRITTEN, not a corrupt one — no aside, nothing touched.
 *   (b) when HEAD cannot serve, the newest aside that PARSES is restored — including from the absent
 *       state the incident left behind (R1/H1), which the first cut could not reach.
 *   (c) the committer never lets `add -A` commit the ledger's deletion.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const HIVE = loadTs('src/main/hive.ts');
const COMMITTER = loadTs('src/main/hiveCommitter.ts');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 't761-'));
const asides = (root) => fs.readdirSync(root).filter((f) => f.startsWith('tasks.json.corrupt-'));
const card = (id, title) => ({ id, title, status: 'todo', detail: '', createdAt: new Date().toISOString() });

function makeHive() {
  const home = tmpDir();
  process.env.CTH_TEST_CONFIG_DIR = tmpDir();
  const mgr = new HIVE.HiveManager(() => home);
  return { mgr, root: path.join(home, 'hive') };
}

/** The writer's progress, staged deterministically. These two tests are about a RACE, and a race
 *  staged with real timers is a test that goes red when the suite is busy rather than when the guard
 *  is broken — measured on this very file: both time-based versions failed once it ran alongside
 *  other files. The seam runs where a writer would make progress (after a failed attempt), so the
 *  reader walks through the same states with no clock involved. */
const withWriter = (fn) => { HIVE.__setTasksReadRetryHook(fn); };
const noWriter = () => { HIVE.__setTasksReadRetryHook(null); };

/** t-2085 (#1): the ledger now also keeps `tasks.json.last-good`, written by the app's own writer
 *  and PREFERRED over HEAD and the asides (a git sweep can commit the damage into HEAD; that copy
 *  cannot be reached by another writer's serializer). Every case in this file is about HEAD and the
 *  asides, so each one drops that newer copy first and keeps staging exactly the state it was
 *  written for. last-good has its own coverage in t2085-ledger-hardening.test.cjs. */
const dropLastGood = (root) => fs.rmSync(path.join(root, 'tasks.json.last-good'), { force: true });

test('t-761 (a): a reader that catches a half-written ledger waits for it instead of quarantining it', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-keep', 'written before the race')]);
  const p = path.join(root, 'tasks.json');
  const whole = JSON.stringify({ tasks: [card('t-keep', 'written before the race'), card('t-new', 'the writer is adding me')] });
  fs.writeFileSync(p, whole.slice(0, 40), 'utf8'); // the prefix a non-atomic writer leaves behind
  withWriter(() => { fs.writeFileSync(p, whole, 'utf8'); }); // the writer completes between attempts
  try {
    const ledger = mgr.tasks();
    assert.equal(ledger.tasks.length, 2, 'the reader served the COMPLETE ledger the writer was producing');
    assert.deepEqual(asides(root), [], 'and quarantined nothing: a file being written is not a corrupt file');
    assert.ok(fs.existsSync(p), 'the live ledger is still where it was');
  } finally { noWriter(); }
});

test('t-761 (a): a file that keeps CHANGING while we retry is never quarantined, however long it takes', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-keep', 'written before the race')]);
  const p = path.join(root, 'tasks.json');
  fs.writeFileSync(p, '{"tasks":[{"id":"t-0"', 'utf8');
  let n = 0;
  withWriter(() => { fs.writeFileSync(p, `{"tasks":[{"id":"t-${++n}"`, 'utf8'); }); // still writing, never finishing
  try {
    const ledger = mgr.tasks();
    assert.deepEqual(ledger, { tasks: [] }, 'the reader serves nothing this round rather than guessing');
    assert.deepEqual(asides(root), [], 'and did NOT rename a file somebody is writing');
    assert.ok(fs.existsSync(p), 'the live path is untouched');
    const log = fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8');
    assert.ok(log.includes('"tasks-read-transient"'), 'the skipped round is on the record, not silent');
  } finally { noWriter(); }
});

test('t-761 (a) negative control: the pre-t-761 read destroys the ledger the writer is producing', () => {
  // Verbatim shape of the old code: ONE parse, and a rename on the first failure.
  const dir = tmpDir();
  const p = path.join(dir, 'tasks.json');
  const whole = JSON.stringify({ tasks: [card('t-keep', 'one')] });
  fs.writeFileSync(p, whole.slice(0, 20), 'utf8');
  let ledger;
  try { ledger = JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch { fs.renameSync(p, `${p}.corrupt-old-shape`); ledger = { tasks: [] }; }
  assert.deepEqual(ledger, { tasks: [] }, 'the old shape served an empty board');
  assert.ok(!fs.existsSync(p), 'and the live ledger is GONE — this is the floor with no board');
  fs.writeFileSync(`${p}.corrupt-old-shape`, whole, 'utf8'); // the writer finishes into the renamed inode
  assert.equal(JSON.parse(fs.readFileSync(`${p}.corrupt-old-shape`, 'utf8')).tasks.length, 1,
    'which is why the "corrupt" aside was later found to be perfectly valid JSON');
});

test('t-761 (a): a genuinely corrupt ledger that nobody is writing is still quarantined', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-good', 'the surviving card')]);
  dropLastGood(root);
  const p = path.join(root, 'tasks.json');
  fs.writeFileSync(p, '{"tasks":[{"id":"t-good","tit', 'utf8'); // stable garbage, no writer behind it
  const ledger = mgr.tasks();
  assert.equal(ledger.tasks[0].id, 't-good', 'restored from HEAD, as before');
  assert.equal(asides(root).length, 1, 'the protocol still fires when the bytes really are corrupt');
});

// ─── (b) a board comes back whenever something recoverable exists ────────────

test('t-761 (b): when HEAD cannot serve, the newest VALID aside is restored', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-a', 'first')]);
  dropLastGood(root);
  const p = path.join(root, 'tasks.json');
  const real = fs.readFileSync(p, 'utf8');
  // HEAD holds an EMPTY tasks.json: exactly what the sweep leaves after committing the disappearance.
  fs.writeFileSync(p, '', 'utf8');
  spawnSync('git', ['add', '-A'], { cwd: root });
  // -c user.* (t-2154): a CI runner has no global git identity, which makes this commit fail
  // and leaves HEAD looking undamaged -- masking exactly the case this test exists to hit.
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'the sweep commits the disappearance'], { cwd: root });
  // An earlier incident's aside holds the real ledger (the writer completed into the renamed inode).
  fs.writeFileSync(path.join(root, 'tasks.json.corrupt-2026-09-19T14-01-47-927Z-aaaaaa'), real, 'utf8');
  fs.writeFileSync(p, '{"tasks":[{"id":"t-a"', 'utf8'); // now corrupt the live one for real

  const ledger = mgr.tasks();
  assert.equal(ledger.tasks[0].id, 't-a', 'the board came back from the aside — served, not written');
  assert.equal(fs.readFileSync(p, 'utf8'), '{"tasks":[{"id":"t-a"', 'the live bytes are left exactly as they were');
  const log = fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8');
  assert.ok(log.includes('"from":"aside"') && log.includes('"restored":"in-memory"'), 'served in memory, and it says so');
});

test('t-761 (b): an aside that does not parse is skipped for an older one that does', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-a', 'first')]);
  dropLastGood(root);
  const p = path.join(root, 'tasks.json');
  const real = fs.readFileSync(p, 'utf8');
  fs.writeFileSync(p, '', 'utf8');
  spawnSync('git', ['add', '-A'], { cwd: root });
  spawnSync('git', ['commit', '-q', '-m', 'empty in HEAD'], { cwd: root });
  fs.writeFileSync(path.join(root, 'tasks.json.corrupt-2026-09-19T10-00-00-000Z-aaaaaa'), real, 'utf8');       // older, good
  fs.writeFileSync(path.join(root, 'tasks.json.corrupt-2026-09-19T20-00-00-000Z-bbbbbb'), '{"tasks":[{', 'utf8'); // newer, junk
  fs.writeFileSync(p, '{"tasks":[{"id":"t-a"', 'utf8');
  const ledger = mgr.tasks();
  assert.equal(ledger.tasks[0].id, 't-a', 'the newest PARSEABLE aside is the one that counts');
});

test('t-761 (b) negative control: without the aside fallback the floor is left with no board at all', () => {
  // The pre-t-761 shape: aside, try HEAD, and on failure return empty with the file gone.
  const dir = tmpDir();
  const p = path.join(dir, 'tasks.json');
  fs.writeFileSync(p, '{"tasks":[{"id":"t-a"', 'utf8');
  const aside = `${p}.corrupt-old-shape`;
  fs.renameSync(p, aside);
  fs.writeFileSync(aside, JSON.stringify({ tasks: [card('t-a', 'first')] }), 'utf8'); // a perfectly good aside
  const ledger = { tasks: [] }; // HEAD unusable -> old code stopped here
  assert.deepEqual(ledger.tasks, [], 'the old shape served nothing');
  assert.ok(!fs.existsSync(p), 'and left no tasks.json, with a VALID copy sitting right next to it');
});

// ─── R1 (Ryan): the states his review reached that the first cut did not ─────

test('t-761 R1/H1: an ABSENT ledger with a valid aside is recovered, not served as an empty board', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-saved', 'the card that must come back')]);
  dropLastGood(root);
  const p = path.join(root, 'tasks.json');
  const real = fs.readFileSync(p, 'utf8');
  // The incident state exactly: the ledger was renamed away and nothing put it back, and HEAD is
  // empty because the sweep committed the disappearance.
  fs.writeFileSync(p, '', 'utf8');
  spawnSync('git', ['add', '-A'], { cwd: root });
  // -c user.* (t-2154): a CI runner has no global git identity, which makes this commit fail
  // and leaves HEAD looking undamaged -- masking exactly the case this test exists to hit.
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'the sweep commits the disappearance'], { cwd: root });
  fs.writeFileSync(path.join(root, 'tasks.json.corrupt-2026-09-19T14-01-47-927Z-aaaaaa'), real, 'utf8');
  fs.rmSync(p);

  const ledger = mgr.tasks();
  assert.equal(ledger.tasks[0].id, 't-saved', 'the board came back from the aside — absence is a recoverable state');
  assert.ok(fs.existsSync(p), 'and the live file exists again');
  assert.deepEqual(mgr.tasksShared().tasks[0].id, 't-saved', 'the shared reader agrees (it had its own early return)');
  assert.ok(fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8').includes('"tasks-restored-on-absence"'), 'on the record');
});

test('t-761 R1/H1: a FIRST RUN with no history is still a legitimately empty board', () => {
  const { mgr, root } = makeHive();
  const ledger = mgr.tasks();
  assert.deepEqual(ledger, { tasks: [] }, 'nothing to recover, nothing invented');
  assert.ok(!fs.existsSync(root) || asides(root).length === 0, 'and no aside appeared out of nowhere');
});

test('t-761 R1/H2: a PAUSED writer keeps its live path — the bytes are COPIED aside, never renamed away', () => {
  const { mgr, root } = makeHive();
  fs.mkdirSync(root, { recursive: true });
  const p = path.join(root, 'tasks.json');
  // No HEAD copy and no aside: nothing to put back. A writer opened the file, wrote a prefix, stalled.
  fs.writeFileSync(p, '{"tasks":[{"id":"t-x"', 'utf8');
  const before = fs.readFileSync(p, 'utf8');

  assert.deepEqual(mgr.tasks(), { tasks: [] }, 'the round serves nothing rather than guessing');
  assert.equal(asides(root).length, 1, 'the bytes ARE preserved at once — that is t-529\'s requirement');
  assert.equal(fs.readFileSync(path.join(root, asides(root)[0]), 'utf8'), before, 'byte for byte');
  assert.ok(fs.existsSync(p), 'and the live path is NOT taken away while nothing can replace it');
  assert.equal(fs.readFileSync(p, 'utf8'), before, 'the writer still owns its file');

  // The writer finally completes into that same path. No manual step, no restart: the next read is whole.
  fs.writeFileSync(p, JSON.stringify({ tasks: [card('t-x', 'finished at last')] }), 'utf8');
  assert.equal(mgr.tasks().tasks[0].id, 't-x', 'self-healing once the writer is done');
});

test('t-761 R1/H2: repeated reads of the same stuck bytes mint ONE aside, not one per poll', () => {
  const { mgr, root } = makeHive();
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'tasks.json'), '{"tasks":[{"id":"t-x"', 'utf8');
  for (let i = 0; i < 4; i++) mgr.tasks();   // the renderer polls every 5 s; this is four of them
  assert.equal(asides(root).length, 1, 'a poll that finds the same stuck bytes is not a new incident');
});

test('t-761 R1/H2: a deliberate WRITE still gets a board — refused once, then fresh over the same path', () => {
  const { mgr, root } = makeHive();
  fs.mkdirSync(root, { recursive: true });
  const p = path.join(root, 'tasks.json');
  fs.writeFileSync(p, '{"tasks":[{"id":"t-x"', 'utf8');

  mgr.writeTasks([card('t-fresh', 'someone wants a board')]);
  assert.ok(fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8').includes('"tasks-write-refused"'),
    'the call that DISCOVERS the corruption still refuses, exactly once (t-529c)');
  mgr.writeTasks([card('t-fresh', 'someone wants a board')]);
  assert.equal(JSON.parse(fs.readFileSync(p, 'utf8')).tasks[0].id, 't-fresh', 'the next one starts fresh');
  assert.equal(asides(root).length, 1, 'and the original bytes are still safe in their aside');
});

test('t-761 R3: the write after a corruption is based on what the read RECOVERED, never on empty', () => {
  // The hole R3 opened in itself. Once a READ stops restoring the file, a corrupt-and-preserved ledger
  // can still have a perfectly good candidate behind it (HEAD), and the write that takes the path used
  // to start from a hardcoded `{ tasks: [] }`. Membership is the writer's to decide (mergeTaskLedger
  // takes it from `incoming`), so that is NOT what is lost here — what is lost are the fields the
  // writer does not model. The god stores `result`, `repo`, `commit`, `origin` on a card; the renderer
  // knows nine fields and none of those. Merging against empty erases every one of them from a card we
  // had just recovered intact, which is precisely the silent shrink t-529 exists to prevent.
  const { mgr, root } = makeHive();
  const rich = { ...card('t-keep', 'has fields nobody else models'), result: 'posted to slack', repo: 'msp-company' };
  mgr.writeTasks([rich]);
  dropLastGood(root);
  const p = path.join(root, 'tasks.json');
  assert.equal(JSON.parse(fs.readFileSync(p, 'utf8')).tasks[0].result, 'posted to slack', 'fixture sane');
  fs.writeFileSync(p, '{"tasks":[{"id":"t-keep", "tit', 'utf8');

  mgr.tasks();                                                  // discovers, preserves, serves HEAD in memory
  mgr.writeTasks([card('t-keep', 'has fields nobody else models')]); // a PARTIAL model takes the path

  const healed = JSON.parse(fs.readFileSync(p, 'utf8')).tasks;
  assert.equal(healed.length, 1);
  assert.equal(healed[0].result, 'posted to slack', 'the recovered fields survived the write that healed the file');
  assert.equal(healed[0].repo, 'msp-company');
  assert.equal(asides(root).length, 1, 'and the corrupt bytes are still aside, exactly once');
});

/** The sync close path, with git at its boundary: the calls are recorded, nothing is spawned. */
function syncGitHarness(mgr, { ledgerMissing, diffOut = 'D\ttasks.json\n', resetOk = true, reappearAfterAdd = false }) {
  const calls = [];
  const p = path.join(mgr.root(), 'tasks.json');
  mgr.git = (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'add' && reappearAfterAdd) fs.writeFileSync(p, '{"tasks":[]}', 'utf8');
    if (args[0] === 'diff') return { ok: true, out: diffOut, err: '', code: 0 };
    if (args[0] === 'reset') return { ok: resetOk, out: '', err: resetOk ? '' : 'index.lock', code: resetOk ? 0 : 1 };
    if (args[0] === 'commit') return { ok: true, out: '', err: '', code: 0 };
    return { ok: true, out: '', err: '', code: 0 };
  };
  if (ledgerMissing) fs.rmSync(p, { force: true });
  return calls;
}

test('t-761 R1/H3: the SYNC close path protects the ledger too', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-a', 'one')]);
  const calls = syncGitHarness(mgr, { ledgerMissing: true });
  mgr.commitSync('closing time');
  assert.ok(calls.includes('reset -q -- tasks.json'), `the deletion was unstaged on close; calls: ${calls.join(' | ')}`);
  assert.ok(calls.indexOf('reset -q -- tasks.json') < calls.findIndex((c) => c.startsWith('commit')), 'before the commit');
  assert.ok(fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8').includes('"tasks-deletion-unstaged"'), 'on the record');
});

test('t-761 R1/H3: a ledger that is present costs the close path no extra git calls', () => {
  const { mgr } = makeHive();
  mgr.writeTasks([card('t-a', 'one')]);
  const calls = syncGitHarness(mgr, { ledgerMissing: false });
  mgr.commitSync('closing time');
  assert.ok(!calls.some((c) => c.startsWith('diff') || c.startsWith('reset')), `guard stayed out of the way; calls: ${calls.join(' | ')}`);
});

test('t-761 R1/M1: when the deletion CANNOT be unstaged, the commit does not happen', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-a', 'one')]);
  const calls = syncGitHarness(mgr, { ledgerMissing: true, resetOk: false });
  mgr.commitSync('closing time');
  assert.ok(!calls.some((c) => c.startsWith('commit')), `no commit cemented the deletion; calls: ${calls.join(' | ')}`);
  assert.ok(fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8').includes('"tasks-deletion-unstage-failed"'), 'and it says so');
});

test('t-761 R2/MED: a diff that FAILS blocks the commit — "I could not check" is not "nothing to do" (sync)', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-a', 'one')]);
  const calls = [];
  const p = path.join(mgr.root(), 'tasks.json');
  mgr.git = (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'diff') return { ok: false, out: '', err: 'fatal: index file corrupt', code: 128 };
    return { ok: true, out: '', err: '', code: 0 };
  };
  fs.rmSync(p, { force: true });
  mgr.commitSync('closing time');
  assert.ok(!calls.some((c) => c.startsWith('commit')), `no commit while the check is unanswered; calls: ${calls.join(' | ')}`);
  assert.ok(fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8').includes('"tasks-deletion-unstage-failed"'), 'and it says so');
});

test('t-761 R2/MED: a diff that FAILS blocks the commit (async committer)', async () => {
  const calls = [];
  const logs = [];
  const c = new COMMITTER.HiveCommitter({
    root: () => '/hive',
    runGit: async (args) => {
      calls.push(args.join(' '));
      if (args[0] === 'diff') return { ok: false, out: '', err: 'fatal: index file corrupt', timedOut: false };
      return { ok: true, out: '', err: '', timedOut: false };
    },
    clearStaleLock: () => {}, log: (e) => logs.push(e),
    setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (h) => clearTimeout(h),
    sleep: () => Promise.resolve(), now: () => Date.now(),
    debounceMs: 0, expediteMs: 0, maxWaitMs: 0,
    ledgerExists: () => false
  });
  c.request('a message arrives');
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(!calls.some((a) => a.startsWith('commit')), `no commit while the check is unanswered; calls: ${calls.join(' | ')}`);
  assert.ok(logs.some((e) => e.kind === 'tasks-deletion-unstage-failed'), 'and it says so');
});

test('t-761 R1/M1: a ledger that REAPPEARS after the add is still checked in the index', () => {
  const { mgr } = makeHive();
  mgr.writeTasks([card('t-a', 'one')]);
  const calls = syncGitHarness(mgr, { ledgerMissing: true, reappearAfterAdd: true });
  mgr.commitSync('closing time');
  assert.ok(calls.some((c) => c.startsWith('diff --cached')), `the index was consulted, not the worktree; calls: ${calls.join(' | ')}`);
  assert.ok(calls.includes('reset -q -- tasks.json'), 'and the staged deletion was undone');
});

test('t-761 R2/H2b: a paused writer keeps its work even when a fallback IS available', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-old', 'the ledger before')]);      // this one ends up in HEAD: a real candidate
  dropLastGood(root);
  const p = path.join(root, 'tasks.json');
  // A writer opened the path and stalled mid-write. A fallback exists, which is exactly the case the
  // first cut still handled by renaming the path away and writing the candidate over it.
  fs.writeFileSync(p, '{"tasks":[{"id":"t-new","ti', 'utf8');

  const served = mgr.tasks();
  assert.equal(served.tasks[0].id, 't-old', 'the fallback IS served, so the UI is not blank');
  assert.equal(fs.readFileSync(p, 'utf8'), '{"tasks":[{"id":"t-new","ti', 'but the live path was NOT replaced');
  assert.equal(asides(root).length, 1, 'the bytes are preserved as evidence, by copy');

  // The writer finishes into the path it still owns. Its work is the board from here on.
  fs.writeFileSync(p, JSON.stringify({ tasks: [card('t-new', 'the work that would have been lost')] }), 'utf8');
  assert.equal(mgr.tasks().tasks[0].id, 't-new', "the writer's finished ledger is what gets served");
});

// ─── (c) history never learns that the board vanished ────────────────────────

function committerHarness(ledgerExists) {
  const calls = [];
  const logs = [];
  const deps = {
    root: () => '/hive',
    runGit: async (args) => {
      calls.push(args.join(' '));
      if (args[0] === 'diff') return { ok: true, out: 'D\ttasks.json\n', err: '', timedOut: false };
      return { ok: true, out: '', err: '', timedOut: false };
    },
    clearStaleLock: () => {},
    log: (e) => logs.push(e),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h),
    sleep: () => Promise.resolve(),
    now: () => Date.now(),
    debounceMs: 0, expediteMs: 0, maxWaitMs: 0,
    ...(ledgerExists === undefined ? {} : { ledgerExists })
  };
  return { c: new COMMITTER.HiveCommitter(deps), calls, logs };
}

test('t-761 (c): a MISSING ledger is unstaged instead of committed away', async () => {
  const { c, calls, logs } = committerHarness(() => false);
  c.request('a message arrives');
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(calls.includes('reset -q -- tasks.json'), `the deletion was unstaged; calls: ${calls.join(' | ')}`);
  assert.ok(logs.some((e) => e.kind === 'tasks-deletion-unstaged'), 'and it is on the record');
  const resetIdx = calls.indexOf('reset -q -- tasks.json');
  assert.ok(resetIdx < calls.findIndex((a) => a.startsWith('commit')), 'unstaged BEFORE the commit, or it changed nothing');
});

test('t-761 (c): a ledger that is present costs no git calls at all', async () => {
  const { c, calls } = committerHarness(() => true);
  c.request('a message arrives');
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(!calls.some((a) => a.startsWith('diff') || a.startsWith('reset')), `the guard stayed out of the way; calls: ${calls.join(' | ')}`);
});

test('t-761 (c) negative control: with the guard disabled the deletion goes into the commit', async () => {
  const { c, calls } = committerHarness(undefined); // the pre-t-761 committer: no ledgerExists at all
  c.request('a message arrives');
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(!calls.includes('reset -q -- tasks.json'), 'nothing protects the ledger');
  assert.ok(calls.some((a) => a.startsWith('commit')), 'and the commit runs with the deletion staged');
});
