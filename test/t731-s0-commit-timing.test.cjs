'use strict';

/**
 * t-731 S0: the hive's commit() runs `git add -A` + `git commit` synchronously on the Electron main thread
 * (spawnSync, 8 s timeout, up to 5 attempts) and, until now, nothing measured what it cost. t-729 had to
 * INFER the startup stalls after 21:36Z because log.jsonl had no commit timing. S0 changes no behaviour: it
 * times each commit() that reaches git and logs { kind: 'commit', ms, ok, attempts, msg }.
 *
 * Real HiveManager, real git, in a temp home (the t529 pattern). No app, no window.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const HIVE = loadTs('src/main/hive.ts');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 't731s0-'));

/** A manager over a temp home; CTH_TEST_CONFIG_DIR keeps hive scaffolding away from Electron's app object. */
function makeHive() {
  const home = tmpDir();
  process.env.CTH_TEST_CONFIG_DIR = tmpDir();
  const mgr = new HIVE.HiveManager(() => home);
  return { mgr, root: path.join(home, 'hive') };
}
const card = (id) => ({ id, title: 'a card', status: 'todo', detail: '', createdAt: new Date().toISOString() });
const commitEvents = (root) =>
  fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8').split('\n').filter(Boolean)
    .map((l) => JSON.parse(l)).filter((e) => e.kind === 'commit');

test('t-731 S0: every commit that reaches git is timed and logged as {kind:"commit", ms, ok, attempts, msg}', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-1')]); // seeds the hive (hive: init) and commits the tasks write

  const events = commitEvents(root);
  const init = events.find((e) => e.msg === 'hive: init');
  const tasks = events.find((e) => e.msg === 'hive: tasks (1)');
  assert.ok(init, 'the init commit is on the record');
  assert.ok(tasks, 'the tasks commit is on the record');
  for (const e of [init, tasks]) {
    assert.equal(typeof e.ts, 'number');
    assert.ok(Number.isFinite(e.ms) && e.ms >= 0, `ms is a real duration, got ${e.ms}`);
    assert.equal(e.ok, true, 'a commit that landed is ok');
    assert.equal(e.attempts, 1, 'the first attempt landed');
  }
});

test('t-731 S0: a commit that gives up is logged too, with ok:false, its attempt count, and a duration that spans the retries', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-1')]); // hive exists and is clean
  const lock = path.join(root, '.git', 'index.lock');
  fs.writeFileSync(lock, ''); // fresh, so clearStaleLock (10 s) leaves it: every attempt fails on index.lock
  try {
    mgr.commit('hive: locked');
  } finally {
    fs.rmSync(lock, { force: true });
  }
  const e = commitEvents(root).filter((x) => x.msg === 'hive: locked').pop();
  assert.ok(e, 'the failed commit is on the record (logged in a finally, not only on success)');
  assert.equal(e.ok, false);
  assert.equal(e.attempts, 5, 'all five attempts were made');
  assert.ok(e.ms >= 600, `ms spans the retry sleeps (50+100+150+200+250 ms), got ${e.ms}`);
});

test('t-731 S0: the message is truncated to 60 characters so one long subject cannot bloat log.jsonl', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-1')]);
  mgr.commit('hive: ' + 'x'.repeat(200));
  const e = commitEvents(root).pop();
  assert.equal(e.msg.length, 60);
  assert.ok(e.msg.startsWith('hive: xxx'));
});

test('t-731 S0: behaviour is unchanged, the commit still lands in HEAD (tasks recovery reads it)', () => {
  const { mgr, root } = makeHive();
  mgr.writeTasks([card('t-keep')]);
  const { spawnSync } = require('node:child_process');
  const show = spawnSync('git', ['show', 'HEAD:tasks.json'], { cwd: root, encoding: 'utf8' });
  assert.equal(show.status, 0);
  assert.equal(JSON.parse(show.stdout).tasks[0].id, 't-keep', 'HEAD holds the ledger that was just written');
});
