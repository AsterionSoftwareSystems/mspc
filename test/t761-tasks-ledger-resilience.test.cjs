'use strict';

/**
 * t-761: the ledger must survive a non-atomic writer, and the floor must never be left with no board.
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
 *   (b) when HEAD cannot serve, the newest aside that parses is restored, so a board always comes back.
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
  const p = path.join(root, 'tasks.json');
  fs.writeFileSync(p, '{"tasks":[{"id":"t-good","tit', 'utf8'); // stable garbage, no writer behind it
  const ledger = mgr.tasks();
  assert.equal(ledger.tasks[0].id, 't-good', 'restored from HEAD, as before');
  assert.equal(asides(root).length, 1, 'the protocol still fires when the bytes really are corrupt');
});

// ─── (b) the floor is never left without a board ─────────────────────────────

test('t-761 (b): when HEAD cannot serve, the newest VALID aside is restored', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-a', 'first')]);
  const p = path.join(root, 'tasks.json');
  const real = fs.readFileSync(p, 'utf8');
  // HEAD holds an EMPTY tasks.json: exactly what the sweep leaves after committing the disappearance.
  fs.writeFileSync(p, '', 'utf8');
  spawnSync('git', ['add', '-A'], { cwd: root });
  spawnSync('git', ['commit', '-q', '-m', 'the sweep commits the disappearance'], { cwd: root });
  // An earlier incident's aside holds the real ledger (the writer completed into the renamed inode).
  fs.writeFileSync(path.join(root, 'tasks.json.corrupt-2026-09-19T14-01-47-927Z-aaaaaa'), real, 'utf8');
  fs.writeFileSync(p, '{"tasks":[{"id":"t-a"', 'utf8'); // now corrupt the live one for real

  const ledger = mgr.tasks();
  assert.equal(ledger.tasks[0].id, 't-a', 'the board came back from the aside');
  assert.equal(JSON.parse(fs.readFileSync(p, 'utf8')).tasks[0].id, 't-a', 'and the live file exists again');
  const log = fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8');
  assert.ok(log.includes('"from":"aside"'), 'where it came from is on the record');
});

test('t-761 (b): an aside that does not parse is skipped for an older one that does', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-a', 'first')]);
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
