'use strict';
/**
 * t-594 — the hourly standup (and every scheduled mission, and the heartbeat) asks god
 * to ACT, not to answer: nobody replies to 'scheduler' / 'heartbeat' (a reply there
 * bounces), yet they went out as a 'request' with hive.send's default
 * requires_reply = true — 54 of the fork's 58 messages showed "needs a reply".
 *
 * Now those two sends say requires_reply: false (still act 'request'). An ordinary
 * request between agents keeps the default (true): that default is untouched.
 * The text of the standup is not changed here (Jim translates it), nor the Inbox (Kevin).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

// hive.ts imports electron; in plain node that is the binary's path, so stand in a stub.
const electron = require.resolve('electron');
require.cache[electron] = { id: electron, filename: electron, loaded: true,
  exports: { Notification: class { show() {} static isSupported() { return false; } } } };

const { HiveManager } = loadTs('src/main/hive.ts');
const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't594-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'w1', name: 'Worker', provider: 'claude', cwd: home });
  const inboxOf = (id) => path.join(home, 'hive', 'agents', id, 'inbox');
  const delivered = (id, msgId) => JSON.parse(fs.readFileSync(path.join(inboxOf(id), `${msgId}.json`), 'utf8'));
  return { hive, delivered };
}

test('t594: a scheduled mission, sent the way the scheduler sends it, arrives WITHOUT requires_reply — still a request', async (t) => {
  const { hive, delivered } = await floor(t);
  const m = hive.send({ to: 'w1', act: 'request', subject: 'Hourly ops standup', body: 'Review every agent…', requires_reply: false }, 'scheduler');
  const got = delivered('w1', m.id);
  assert.equal(got.from, 'scheduler');
  assert.equal(got.act, 'request', 'act unchanged: anything that keys on a request still sees one');
  assert.equal(got.requires_reply, false);
});

test('t594: the heartbeat, sent the way index.ts sends it, arrives WITHOUT requires_reply', async (t) => {
  const { hive, delivered } = await floor(t);
  const m = hive.send({ to: 'w1', act: 'request', subject: 'Heartbeat', body: 'digest', requires_reply: false }, 'heartbeat');
  assert.equal(delivered('w1', m.id).requires_reply, false);
});

test('t594: an ordinary request between agents still defaults to requires_reply = true (the default is untouched)', async (t) => {
  const { hive, delivered } = await floor(t);
  const req = hive.send({ to: 'w1', act: 'request', subject: 'please review', body: '…' }, 'god');
  assert.equal(delivered('w1', req.id).requires_reply, true);
  const q = hive.send({ to: 'w1', act: 'query', subject: '?', body: '…' }, 'god');
  assert.equal(delivered('w1', q.id).requires_reply, true);
  const inf = hive.send({ to: 'w1', act: 'inform', subject: 'fyi', body: '…' }, 'god');
  assert.equal(delivered('w1', inf.id).requires_reply, false);
});

test('t594: index.ts sends exactly those two with requires_reply: false — and nothing changed the default', () => {
  const index = read('src/main/index.ts');
  assert.match(index, /hive\.send\(\{ to: m\.to, act: 'request', subject: m\.label, body: m\.body, requires_reply: false \}, 'scheduler'\);/);
  assert.match(index, /hive\.send\(\{ to: 'god', act: 'request', subject: 'Heartbeat', body: digest, requires_reply: false \}, 'heartbeat'\);/);
  assert.equal((index.match(/'scheduler'\);/g) || []).length, 1, 'the scheduler sends from one place');
  assert.match(read('src/main/hive.ts'), /requires_reply: partial\.requires_reply \?\? \['request', 'query', 'propose'\]\.includes\(act\),/);
});
