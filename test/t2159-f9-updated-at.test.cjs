'use strict';

/**
 * t-2159 F9 — no card carried an updatedAt, so the board's own staleness could not be
 * computed (Jim's assessment: 31/33 blocked and 42/42 todo cards over 30 days old, with no
 * way to tell a genuinely stale card from one patched five minutes ago). patchTask now
 * stamps it on every call.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-task-updatedat-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return new HiveManager(() => home);
}

function card(id, extra = {}) {
  return { id, title: id, status: 'todo', dependsOn: [], priority: 3, createdAt: '2026-08-15T08:00:00.000Z', ...extra };
}

test('t2159 F9: patchTask stamps updatedAt even when the patch never mentions it', () => {
  const hive = floor(test);
  hive.writeTasks([card('t1')]);
  assert.equal(hive.tasks().tasks[0].updatedAt, undefined);
  const before = Date.now();
  assert.equal(hive.patchTask('t1', { status: 'doing' }), true);
  const after = hive.tasks().tasks[0];
  assert.equal(after.status, 'doing');
  assert.ok(after.updatedAt, 'updatedAt must be stamped');
  const stampedMs = Date.parse(after.updatedAt);
  assert.ok(stampedMs >= before && stampedMs <= Date.now());
});

test('t2159 F9: an explicit updatedAt in the patch is kept, not overwritten', () => {
  const hive = floor(test);
  hive.writeTasks([card('t1')]);
  assert.equal(hive.patchTask('t1', { status: 'done', updatedAt: '2020-01-01T00:00:00.000Z' }), true);
  assert.equal(hive.tasks().tasks[0].updatedAt, '2020-01-01T00:00:00.000Z');
});

test('t2159 F9: re-patching advances the stamp', async () => {
  const hive = floor(test);
  hive.writeTasks([card('t1')]);
  hive.patchTask('t1', { status: 'doing' });
  const first = hive.tasks().tasks[0].updatedAt;
  await new Promise((r) => setTimeout(r, 5));
  hive.patchTask('t1', { status: 'blocked' });
  const second = hive.tasks().tasks[0].updatedAt;
  assert.ok(Date.parse(second) > Date.parse(first));
});
