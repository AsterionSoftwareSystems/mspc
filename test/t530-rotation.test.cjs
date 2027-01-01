'use strict';

/**
 * t-530: log.jsonl and cost-ledger.jsonl roll over by size into NUMBERED
 * ARCHIVES THAT ARE NEVER PRUNED (god's decision, option (A), 2026-09-12), and
 * every reader follows the chain:
 *   - CostLedgerTotals folds the archives oldest first, then the active file, so
 *     lifetime spend never drops. The old fold reset whenever the active file got
 *     smaller than its offset, so a rename-based rotation silently threw away
 *     every row before it.
 *   - logTail tops up from the newest archive, so Activity is not blank after a
 *     rotation.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { rotateJsonlIfLarge, jsonlArchiveCount } = loadTs('src/main/jsonlRotate.ts');
const { HiveManager } = loadTs('src/main/hive.ts');
const { CostLedgerTotals, lifetimeUsdFromLedger } = loadTs('src/main/costLifetime.ts');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'hive.ts'), 'utf8');

function tmp(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t530-rot-'));
  // t-2155: seen on real Windows CI as an ENOTEMPTY here -- a rotated-away archive file can still
  // have a lingering handle (AV scan, or the OS not yet done closing it) for a moment after this
  // suite's own code is done with it. maxRetries/retryDelay is Node's documented answer to exactly
  // this transient case, not a reason to skip the test.
  t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return d;
}

function hiveIn(t, bytes) {
  const home = tmp(t);
  fs.mkdirSync(path.join(home, 'hive'), { recursive: true });
  const hive = new HiveManager(() => home);
  hive.jsonlRotateBytes = bytes;
  return { root: path.join(home, 'hive'), hive };
}

/** Every byte ever written: the archives oldest first, then the active file. */
function chain(p) {
  const files = [];
  for (let n = 1; fs.existsSync(`${p}.${n}`); n++) files.push(`${p}.${n}`);
  if (fs.existsSync(p)) files.push(p);
  return files.map((f) => fs.readFileSync(f, 'utf8')).join('');
}

/** One ledger row in the exact shape appendCostLedger writes. */
const row = (agent, session, usd) => JSON.stringify({
  agent_id: agent, session_id: session, ts: 0,
  input: 0, output: 0, cache_read: 0, cache_creation: 0, model: '', usd
});

test('below the size nothing moves; at the size the file becomes the next numbered archive, oldest first', (t) => {
  const d = tmp(t);
  const p = path.join(d, 'x.jsonl');
  fs.writeFileSync(p, 'a\n');
  assert.equal(rotateJsonlIfLarge(p, 100), false);
  assert.equal(jsonlArchiveCount(p), 0);

  fs.writeFileSync(p, `${'1'.repeat(100)}\n`);
  assert.equal(rotateJsonlIfLarge(p, 100), true);
  assert.equal(fs.existsSync(p), false, 'the next append starts a fresh file');
  fs.writeFileSync(p, `${'2'.repeat(100)}\n`);
  assert.equal(rotateJsonlIfLarge(p, 100), true);

  assert.equal(jsonlArchiveCount(p), 2);
  assert.equal(fs.readFileSync(`${p}.1`, 'utf8')[0], '1', '.1 is the oldest and keeps its bytes');
  assert.equal(fs.readFileSync(`${p}.2`, 'utf8')[0], '2', 'no archive is overwritten');
  assert.equal(rotateJsonlIfLarge(path.join(d, 'missing.jsonl'), 1), false);
});

test('appendLog rotates, and no event is lost, split or reordered across the archives', (t) => {
  const { root, hive } = hiveIn(t, 300);
  for (let i = 0; i < 60; i++) hive.appendLog({ kind: 'probe', i });
  const p = path.join(root, 'log.jsonl');
  assert.ok(jsonlArchiveCount(p) >= 3, 'the small size forced several rotations');
  const all = chain(p).trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(all.map((e) => e.i), [...Array(60).keys()]);
  for (let n = 1; n <= jsonlArchiveCount(p); n++) {
    assert.ok(fs.readFileSync(`${p}.${n}`, 'utf8').endsWith('\n'), 'an archive ends on a whole line');
  }
});

test('logTail right after a rotation still returns the last n events, topped up from the newest archive', (t) => {
  const { root, hive } = hiveIn(t, 300);
  for (let i = 0; i < 60; i++) hive.appendLog({ kind: 'probe', i });
  hive.jsonlRotateBytes = 1; // rotate on the next append, whatever the size
  hive.appendLog({ kind: 'probe', i: 60 });
  const p = path.join(root, 'log.jsonl');
  assert.equal(fs.readFileSync(p, 'utf8').trim().split('\n').length, 1, 'the active log holds one event');
  assert.deepEqual(hive.logTail(5).map((e) => e.i), [56, 57, 58, 59, 60]);
});

test('the cost ledger rotates without losing a row, and its archives stay out of the hive git', (t) => {
  const { root, hive } = hiveIn(t, 400);
  for (let i = 0; i < 40; i++) {
    hive.appendCostLedger({ agentId: 'a', sessionId: 's1', ts: i, input: 0, output: 0, cacheRead: 0, cacheCreation: 0, model: 'm', usd: i });
  }
  const p = path.join(root, 'cost-ledger.jsonl');
  assert.ok(jsonlArchiveCount(p) >= 2);
  assert.equal(chain(p).trim().split('\n').length, 40);
  // commit() runs `git add -A`; an unignored 50 MB archive would be versioned.
  assert.match(SRC, /const want = \[[^\]]*'cost-ledger\.jsonl\.\*'/);
});

test('lifetime spend is unchanged by a rotation in the middle of the fold', async (t) => {
  const d = tmp(t);
  const p = path.join(d, 'cost-ledger.jsonl');
  fs.writeFileSync(p, `${row('a', 's1', 1)}\n${row('a', 's1', 3)}\n`);
  const totals = new CostLedgerTotals();
  await totals.refreshFully(p);
  assert.equal(totals.usdFor('a'), 3);

  // A row the fold has not read yet, then the rotation, then a fresh active file.
  fs.appendFileSync(p, `${row('a', 's1', 5)}\n`);
  fs.renameSync(p, `${p}.1`);
  fs.writeFileSync(p, `${row('b', 's9', 2)}\n`);

  await totals.refreshFully(p);
  assert.equal(totals.usdFor('a'), 5, 'the rows before the rotation are still counted');
  assert.equal(totals.usdFor('b'), 2);
  assert.equal(totals.floorTotal(), 7);
});

test('a cold start folds every archive oldest first, and a restart that spans a rotation still counts', async (t) => {
  const d = tmp(t);
  const p = path.join(d, 'cost-ledger.jsonl');
  // a/s1 climbs to 5 in .1 and restarts at 1 in .2: that drop is a reset.
  const parts = [[row('a', 's1', 2), row('a', 's1', 5)], [row('a', 's1', 1)], [row('a', 's1', 4), row('b', 's2', 3)]];
  fs.writeFileSync(`${p}.1`, `${parts[0].join('\n')}\n`);
  fs.writeFileSync(`${p}.2`, `${parts[1].join('\n')}\n`);
  fs.writeFileSync(p, `${parts[2].join('\n')}\n`);

  const totals = new CostLedgerTotals();
  await totals.refreshFully(p);
  assert.deepEqual(totals.all(), lifetimeUsdFromLedger(parts.flat().join('\n')), 'same as one file holding every row');
  assert.equal(totals.usdFor('a'), 9, '5 before the restart + 4 after it');
});

test('a row torn at the end of an archive does not swallow the first row of the next file', async (t) => {
  const d = tmp(t);
  const p = path.join(d, 'cost-ledger.jsonl');
  fs.writeFileSync(`${p}.1`, `${row('a', 's1', 1)}\n${row('a', 's1', 2).slice(0, 20)}`);
  fs.writeFileSync(p, `${row('b', 's2', 7)}\n`);
  const totals = new CostLedgerTotals();
  await totals.refreshFully(p);
  assert.equal(totals.usdFor('a'), 1);
  assert.equal(totals.usdFor('b'), 7);
});

test('an active file replaced by another is refolded from the oldest archive, never double-counted', async (t) => {
  const d = tmp(t);
  const p = path.join(d, 'cost-ledger.jsonl');
  fs.writeFileSync(`${p}.1`, `${row('a', 's1', 4)}\n`);
  fs.writeFileSync(p, `${row('b', 's2', 1)}\n`);
  const totals = new CostLedgerTotals();
  await totals.refreshFully(p);
  assert.equal(totals.floorTotal(), 5);

  const other = path.join(d, 'other');
  fs.writeFileSync(other, `${row('b', 's2', 1)}\n${row('b', 's2', 2)}\n`);
  fs.renameSync(other, p); // a different inode, and larger
  await totals.refreshFully(p);
  assert.equal(totals.usdFor('a'), 4);
  assert.equal(totals.usdFor('b'), 2);
});

// Stanley's review of d97532b (B1): the fold's inode check had no test that
// would fail without it. The "replaced by another" test above passed by luck,
// because what a blind continuation skipped was lower than what it read next.
test('an active file replaced by another inode is refolded from scratch, even when it is not smaller and its highest rows sit before the old offset', async (t) => {
  const d = tmp(t);
  const p = path.join(d, 'cost-ledger.jsonl');
  fs.writeFileSync(`${p}.1`, `${row('a', 's1', 4)}\n`);
  fs.writeFileSync(p, `${row('b', 's2', 1)}\n${row('b', 's2', 1)}\n`);
  const totals = new CostLedgerTotals();
  await totals.refreshFully(p);
  assert.equal(totals.floorTotal(), 5);

  // Another file takes the ledger's name. Its HIGH rows fill exactly the bytes
  // the fold had already read, so continuing at the old offset would skip them.
  const replacement = `${row('b', 's9', 9)}\n${row('b', 's9', 9)}\n${row('b', 's10', 2)}\n`;
  const other = path.join(d, 'other');
  fs.writeFileSync(other, replacement);
  fs.renameSync(other, p);
  await totals.refreshFully(p);
  assert.deepEqual(totals.all(), lifetimeUsdFromLedger(`${row('a', 's1', 4)}\n${replacement}`));
  assert.equal(totals.usdFor('b'), 11, 's9 peaks at 9, s10 at 2');
});

test('an archive deleted by hand leaves the total at once, and nothing is counted twice', async (t) => {
  const d = tmp(t);
  const p = path.join(d, 'cost-ledger.jsonl');
  fs.writeFileSync(`${p}.1`, `${row('a', 's1', 1)}\n`);
  fs.writeFileSync(`${p}.2`, `${row('b', 's2', 2)}\n`);
  fs.writeFileSync(p, `${row('c', 's3', 4)}\n`);
  const totals = new CostLedgerTotals();
  await totals.refreshFully(p);
  assert.equal(totals.floorTotal(), 7);

  fs.rmSync(`${p}.2`);
  await totals.refreshFully(p);
  assert.equal(totals.usdFor('b'), 0, "the deleted archive's rows are gone with it");
  assert.equal(totals.floorTotal(), 5, 'the total is the fold of what is on disk, not what was');
});
