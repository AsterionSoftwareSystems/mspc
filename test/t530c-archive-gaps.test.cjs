'use strict';

/**
 * t-530c (god's decisions on Stanley's review of d97532b):
 *   (b) An archive deleted by hand leaves a gap, and rotation never refills it:
 *       the next archive is one past the HIGHEST number that exists. Readers
 *       follow the numbers that exist, in order. Before, rotation refilled the
 *       first gap with NEWER events, so logTail read them out of order and the
 *       cost fold stopped at the gap and undercounted everything past it.
 *   (d) A rename that fails (on Windows, a reader holding the file) is logged
 *       once per failure streak, written straight to log.jsonl so nothing calls
 *       back into the rotation.
 *   (a) log.jsonl and log.jsonl.* stay out of the hive git.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { rotateJsonlIfLarge, jsonlArchiveNumbers } = loadTs('src/main/jsonlRotate.ts');
const { HiveManager } = loadTs('src/main/hive.ts');
const { CostLedgerTotals, lifetimeUsdFromLedger } = loadTs('src/main/costLifetime.ts');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'hive.ts'), 'utf8');

function tmp(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t530c-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

function hiveIn(t, bytes) {
  const home = tmp(t);
  fs.mkdirSync(path.join(home, 'hive'), { recursive: true });
  const hive = new HiveManager(() => home);
  hive.jsonlRotateBytes = bytes;
  return { root: path.join(home, 'hive'), hive };
}

/** Every event ever written: the archives that exist, in order, then the active file. */
function events(p) {
  const files = [...jsonlArchiveNumbers(p).map((n) => `${p}.${n}`), p].filter((f) => fs.existsSync(f));
  return files.flatMap((f) => fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)));
}

const row = (agent, session, usd) => JSON.stringify({
  agent_id: agent, session_id: session, ts: 0,
  input: 0, output: 0, cache_read: 0, cache_creation: 0, model: '', usd
});

test('rotation goes one past the highest archive, so a gap left by a deleted one is never refilled', (t) => {
  const d = tmp(t);
  const p = path.join(d, 'x.jsonl');
  fs.writeFileSync(`${p}.1`, 'one\n');
  fs.writeFileSync(`${p}.3`, 'three\n');
  fs.writeFileSync(p, `${'x'.repeat(100)}\n`);
  assert.equal(rotateJsonlIfLarge(p, 100), true);
  assert.deepEqual(jsonlArchiveNumbers(p), [1, 3, 4]);
  assert.equal(fs.readFileSync(`${p}.3`, 'utf8'), 'three\n', 'no archive is overwritten');
});

test('logTail returns exactly the surviving events, in order, after a middle archive is deleted', (t) => {
  const { root, hive } = hiveIn(t, 300);
  for (let i = 0; i < 60; i++) hive.appendLog({ kind: 'probe', i });
  const p = path.join(root, 'log.jsonl');
  const numbers = jsonlArchiveNumbers(p);
  assert.ok(numbers.length >= 3);
  const middle = `${p}.${numbers[1]}`;
  const gone = fs.readFileSync(middle, 'utf8').trim().split('\n').map((l) => JSON.parse(l).i);
  fs.rmSync(middle);

  hive.jsonlRotateBytes = 1; // one more rotation after the deletion
  hive.appendLog({ kind: 'probe', i: 60 });
  hive.jsonlRotateBytes = 300;

  assert.ok(!jsonlArchiveNumbers(p).includes(numbers[1]), 'the gap stays a gap');
  const expected = [...Array(61).keys()].filter((i) => !gone.includes(i));
  assert.deepEqual(hive.logTail(200).map((e) => e.i), expected, 'every surviving event, oldest to newest, none out of place');
});

test('the cost fold follows the archives that exist, in order, across a gap', async (t) => {
  const d = tmp(t);
  const p = path.join(d, 'cost-ledger.jsonl');
  // No .2. a/s1 climbs to 5 in .1 and restarts at 1 in .3: that drop is a reset.
  const parts = [[`${p}.1`, [row('a', 's1', 5)]], [`${p}.3`, [row('a', 's1', 1)]], [`${p}.4`, [row('a', 's1', 4)]], [p, [row('b', 's2', 2)]]];
  for (const [f, rows] of parts) fs.writeFileSync(f, `${rows.join('\n')}\n`);
  const totals = new CostLedgerTotals();
  await totals.refreshFully(p);
  assert.deepEqual(totals.all(), lifetimeUsdFromLedger(parts.flatMap(([, rows]) => rows).join('\n')));
  assert.equal(totals.usdFor('a'), 9, '5 before the restart + 4 after it, read past the gap');
});

test('a rename that fails is logged once per failure streak, and every append still lands', (t) => {
  const { root, hive } = hiveIn(t, 200);
  const real = fs.renameSync;
  let failing = true;
  fs.renameSync = function (from, to) {
    if (failing && /log\.jsonl\.\d+$/.test(String(to))) {
      const e = new Error('EPERM: operation not permitted');
      e.code = 'EPERM';
      throw e;
    }
    return real.call(fs, from, to);
  };
  t.after(() => { fs.renameSync = real; });
  const p = path.join(root, 'log.jsonl');

  for (let i = 0; i < 30; i++) hive.appendLog({ kind: 'probe', i });
  let all = events(p);
  const warnings = () => all.filter((e) => e.kind === 'jsonl-rotate-failed');
  assert.equal(warnings().length, 1, 'one warning, not one per append');
  assert.deepEqual(warnings()[0].error, 'EPERM');
  assert.equal(warnings()[0].file, 'log.jsonl');
  assert.equal(all.filter((e) => e.kind === 'probe').length, 30, 'every append still landed');

  failing = false;
  hive.appendLog({ kind: 'probe', i: 30 }); // this rotation works, and ends the streak
  failing = true;
  for (let i = 31; i < 60; i++) hive.appendLog({ kind: 'probe', i });
  all = events(p);
  assert.equal(warnings().length, 2, 'a new failure streak after a working rotation is reported again');
});

test('log.jsonl and its archives stay out of the hive git, next to the cost ledger archives', () => {
  assert.match(SRC, /const want = \[[^\]]*'cost-ledger\.jsonl\.\*'[^\]]*'log\.jsonl\.\*'/);
  assert.match(SRC, /const want = \[[^\]]*'log\.jsonl'[^\]]*'log\.jsonl\.\*'/, 'the live log and its rotations are ignored');
});

// ── t-530e (Stanley's review of 3cda89c, god 4b1685) ─────────────────────────

test('a name that only looks like an archive (.01, .0, .1.bak, .tmp, .x3) is never one: not counted, not read, not touched', (t) => {
  const { root, hive } = hiveIn(t, 300);
  const p = path.join(root, 'log.jsonl');
  const decoy = `${JSON.stringify({ kind: 'decoy' })}\n`;
  for (const n of [1, 2]) fs.writeFileSync(`${p}.${n}`, `${JSON.stringify({ kind: 'probe', i: n })}\n`);
  for (const name of ['log.jsonl.01', 'log.jsonl.0', 'log.jsonl.1.bak', 'log.jsonl.tmp', 'log.jsonl.x3']) fs.writeFileSync(path.join(root, name), decoy);
  assert.deepEqual(jsonlArchiveNumbers(p), [1, 2]);
  fs.writeFileSync(p, `${'x'.repeat(400)}\n`);
  hive.appendLog({ kind: 'probe', i: 3 }); // rotates the active file
  assert.deepEqual(jsonlArchiveNumbers(p), [1, 2, 3], 'the next archive is .3; ".01" never counted as .1');
  assert.ok(!hive.logTail(200).some((e) => e.kind === 'decoy'), 'logTail reads no decoy');
  for (const name of ['log.jsonl.01', 'log.jsonl.0', 'log.jsonl.1.bak', 'log.jsonl.tmp', 'log.jsonl.x3']) {
    assert.equal(fs.readFileSync(path.join(root, name), 'utf8'), decoy, `${name} is left alone`);
  }
});

test('a failed rotation is reported once PER FILE: a cost-ledger failure does not silence the log\'s own', (t) => {
  const { root, hive } = hiveIn(t, 200);
  const real = fs.renameSync;
  fs.renameSync = function (from, to) {
    if (/(log\.jsonl|cost-ledger\.jsonl)\.\d+$/.test(String(to))) { const e = new Error('EPERM'); e.code = 'EPERM'; throw e; }
    return real.call(fs, from, to);
  };
  t.after(() => { fs.renameSync = real; });
  for (let i = 0; i < 20; i++) {
    hive.appendCostLedger({ agentId: 'a', sessionId: 's1', ts: i, input: 0, output: 0, cacheRead: 0, cacheCreation: 0, model: 'm', usd: i });
    hive.appendLog({ kind: 'probe', i });
  }
  const warnings = events(path.join(root, 'log.jsonl')).filter((e) => e.kind === 'jsonl-rotate-failed');
  assert.deepEqual(warnings.map((w) => w.file).sort(), ['cost-ledger.jsonl', 'log.jsonl']);
});

test('an archive restored by hand with a LOWER number than the fold already read is counted, not skipped', async (t) => {
  const d = tmp(t);
  const p = path.join(d, 'cost-ledger.jsonl');
  fs.writeFileSync(`${p}.2`, `${row('a', 's1', 2)}\n`);
  fs.writeFileSync(p, `${row('b', 's2', 4)}\n`);
  const totals = new CostLedgerTotals();
  await totals.refreshFully(p);
  assert.equal(totals.floorTotal(), 6);
  fs.writeFileSync(`${p}.1`, `${row('c', 's3', 1)}\n`); // .1 comes back
  await totals.refreshFully(p);
  assert.equal(totals.usdFor('c'), 1);
  assert.deepEqual(totals.all(), lifetimeUsdFromLedger([row('c', 's3', 1), row('a', 's1', 2), row('b', 's2', 4)].join('\n')));
});
