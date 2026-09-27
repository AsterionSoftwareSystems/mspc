'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const {
  cleanupStaleGitTempObjects,
  GIT_TEMP_OBJECT_MIN_AGE_MS,
  HIVE_GC_AUTO,
  HIVE_TRANSIENT_GIT_PATHS
} = loadTs('src/main/hiveRepoMaintenance.ts');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 't868-'));
const git = (root, ...args) => spawnSync('git', args, {
  cwd: root,
  encoding: 'utf8',
  env: { ...process.env, LC_ALL: 'C' }
});

function legacyTrackedLog() {
  const home = tmp();
  process.env.CTH_TEST_CONFIG_DIR = tmp();
  const first = new HiveManager(() => home);
  first.ensureHive();
  const root = path.join(home, 'hive');
  fs.writeFileSync(path.join(root, 'log.jsonl'), 'legacy tracked runtime\n');
  assert.equal(git(root, 'add', '-f', '--', 'log.jsonl').status, 0);
  assert.equal(git(root, '-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-q', '-m', 'legacy tracked runtime').status, 0);
  fs.appendFileSync(path.join(root, 'log.jsonl'), 'new runtime churn\n');
  return { home, root };
}

function lockIndex(root, ageMs = 0) {
  const lock = path.join(root, '.git', 'index.lock');
  fs.writeFileSync(lock, '');
  if (ageMs > 0) {
    const old = new Date(Date.now() - ageMs);
    fs.utimesSync(lock, old, old);
  }
  return lock;
}

test('t-868: temp-object cleanup accepts only stale loose-object tmp_obj files', (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fanout = path.join(root, '.git', 'objects', 'ab');
  const decoyFanout = path.join(root, '.git', 'objects', 'zz');
  fs.mkdirSync(fanout, { recursive: true });
  fs.mkdirSync(decoyFanout, { recursive: true });
  const old = path.join(fanout, 'tmp_obj_Ab19z');
  const fresh = path.join(fanout, 'tmp_obj_fresh1');
  const validObject = path.join(fanout, '0123456789abcdef');
  const badName = path.join(fanout, 'tmp_obj_has-dash');
  const badFanout = path.join(decoyFanout, 'tmp_obj_old2');
  fs.writeFileSync(old, Buffer.alloc(41));
  fs.writeFileSync(fresh, 'fresh');
  fs.writeFileSync(validObject, 'object');
  fs.writeFileSync(badName, 'decoy');
  fs.writeFileSync(badFanout, 'decoy');
  const now = Date.now();
  const stale = new Date(now - GIT_TEMP_OBJECT_MIN_AGE_MS - 1);
  fs.utimesSync(old, stale, stale);
  fs.utimesSync(badName, stale, stale);
  fs.utimesSync(badFanout, stale, stale);

  const result = cleanupStaleGitTempObjects(root, now);
  assert.deepEqual(result, { inspected: 2, removed: 1, bytes: 41, failed: 0 });
  assert.equal(fs.existsSync(old), false, 'the stale exact-shape temp object was removed');
  for (const kept of [fresh, validObject, badName, badFanout]) {
    assert.equal(fs.existsSync(kept), true, `${kept} was outside the exact cleanup boundary`);
  }
});

test('t-868: startup untracks runtime state, retains its files, keeps durable ledgers tracked, and pins gc.auto', (t) => {
  const home = tmp();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  process.env.CTH_TEST_CONFIG_DIR = tmp();
  const first = new HiveManager(() => home);
  first.ensureHive();
  const root = path.join(home, 'hive');
  const agent = path.join(root, 'agents', 'kimi-a');
  fs.mkdirSync(path.join(agent, '.kimi-code', 'sessions'), { recursive: true });
  fs.mkdirSync(path.join(agent, '.codex'), { recursive: true });
  const runtime = {
    log: path.join(root, 'log.jsonl'),
    owner: path.join(root, 'owner.lock'),
    cost: path.join(root, 'cost-ledger.jsonl'),
    kimi: path.join(agent, '.kimi-code', 'sessions', 'run.jsonl'),
    codex: path.join(agent, '.codex', 'history.jsonl')
  };
  fs.writeFileSync(runtime.log, 'runtime log\n');
  fs.writeFileSync(runtime.owner, '{"pid":1}\n');
  fs.writeFileSync(runtime.cost, '{"cost":1}\n');
  fs.writeFileSync(runtime.kimi, '{"turn":1}\n');
  fs.writeFileSync(runtime.codex, '{"turn":1}\n');
  fs.writeFileSync(path.join(root, 'usage.json'), '{"usage":1}\n');

  assert.equal(git(root, 'add', '-f', '--', ...Object.values(runtime), 'usage.json').status, 0);
  assert.equal(git(root, '-c', 'user.name=t', '-c', 'user.email=t@l', 'commit', '-q', '-m', 'legacy tracked runtime').status, 0);

  const second = new HiveManager(() => home);
  second.commit('hive: t868 maintenance');

  const tracked = git(root, 'ls-files').stdout.split('\n').filter(Boolean);
  for (const rel of ['log.jsonl', 'owner.lock', 'cost-ledger.jsonl',
    'agents/kimi-a/.kimi-code/sessions/run.jsonl', 'agents/kimi-a/.codex/history.jsonl']) {
    assert.equal(tracked.includes(rel), false, `${rel} is no longer versioned`);
  }
  for (const file of Object.values(runtime)) assert.equal(fs.existsSync(file), true, `${file} stays on disk`);
  assert.ok(tracked.includes('tasks.json'), 'the task ledger remains in history');
  assert.ok(tracked.includes('usage.json'), 'the usage ledger remains in history');
  assert.equal(HIVE_GC_AUTO, '6700', 'the local maintenance threshold cannot disable automatic GC');
  assert.equal(git(root, 'config', '--local', '--get', 'gc.auto').stdout.trim(), HIVE_GC_AUTO);
  assert.deepEqual([...HIVE_TRANSIENT_GIT_PATHS], [
    'cost-ledger.jsonl', 'log.jsonl', 'owner.lock',
    ':(glob)agents/*/.codex/**', ':(glob)agents/*/.kimi-code/**'
  ]);

  const ignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8').split('\n');
  for (const rule of ['log.jsonl', 'owner.lock', 'agents/*/.codex/', 'agents/*/.kimi-code/']) {
    assert.ok(ignore.includes(rule), `${rule} prevents the next runtime copy from being re-added`);
  }
  const mineIgnore = fs.readFileSync(path.join(agent, '.gitignore'), 'utf8').split('\n');
  assert.ok(mineIgnore.includes('.kimi-code/'), 'MemPalace also excludes Kimi session state');
});

test('t-868: sync maintenance fails closed under an index lock, then retries after stale-lock recovery', (t) => {
  const { home, root } = legacyTrackedLog();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const before = git(root, 'rev-parse', 'HEAD').stdout.trim();
  const lock = lockIndex(root);
  const manager = new HiveManager(() => home);

  manager.commit('hive: must fail closed');
  assert.equal(git(root, 'rev-parse', 'HEAD').stdout.trim(), before, 'the locked maintenance attempt committed nothing');
  assert.equal(git(root, 'ls-files', '--', 'log.jsonl').stdout.trim(), 'log.jsonl', 'the failed rm left the legacy index intact');
  assert.equal(fs.existsSync(lock), true, 'a fresh lock was not stolen');

  const stale = new Date(Date.now() - 20_000);
  fs.utimesSync(lock, stale, stale);
  manager.commit('hive: maintenance retry');
  assert.equal(fs.existsSync(lock), false, 'the retry cleared the now-stale lock before maintenance');
  assert.equal(git(root, 'ls-files', '--', 'log.jsonl').stdout.trim(), '', 'the retry untracked runtime state');
  assert.notEqual(git(root, 'rev-parse', 'HEAD').stdout.trim(), before, 'the retry, not the failed attempt, committed');
  assert.equal(fs.existsSync(path.join(root, 'log.jsonl')), true, 'untracking preserved the live file');
});

test('t-868: async first pass fails closed under an index lock, then retries instead of latching success', async (t) => {
  const { home, root } = legacyTrackedLog();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const before = git(root, 'rev-parse', 'HEAD').stdout.trim();
  const lock = lockIndex(root);
  const manager = new HiveManager(() => home, undefined, { commitMode: 'async', isLiveGit: () => false });

  manager.commit('hive: async must fail closed');
  assert.equal(await manager.flushCommits(60_000), true);
  assert.equal(git(root, 'rev-parse', 'HEAD').stdout.trim(), before, 'the locked first pass issued no add/commit');
  assert.equal(git(root, 'ls-files', '--', 'log.jsonl').stdout.trim(), 'log.jsonl', 'the failed async rm left the legacy index intact');
  assert.equal(fs.existsSync(lock), true, 'a fresh async lock was not stolen');

  const stale = new Date(Date.now() - 7 * 60_000);
  fs.utimesSync(lock, stale, stale);
  manager.commit('hive: async maintenance retry');
  assert.equal(await manager.flushCommits(60_000), true);
  assert.equal(fs.existsSync(lock), false, 'the next request cleared the stale lock before retrying first pass');
  assert.equal(git(root, 'ls-files', '--', 'log.jsonl').stdout.trim(), '', 'the retried first pass untracked runtime state');
  assert.notEqual(git(root, 'rev-parse', 'HEAD').stdout.trim(), before, 'the retry committed after maintenance succeeded');
  assert.equal(fs.existsSync(path.join(root, 'log.jsonl')), true, 'async untracking preserved the live file');
});
