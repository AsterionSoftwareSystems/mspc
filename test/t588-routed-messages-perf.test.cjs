'use strict';

/**
 * t-588 (Kelly's BLOCK on 8e551fc) — the Inbox EVERYONE feed's own reader,
 * hive.ts's `routedMessagesFeed()`. Reusing `voiceMessages()` (built for a
 * one-off voice query) on a 5s poll cost up to ~1s of the Electron MAIN
 * process blocked per call on this floor's 5,501 message files, since
 * voiceMessages() does a full synchronous re-scan + re-redact of every
 * message on EVERY call, before slicing to the limit.
 *
 * `routedMessagesFeed()` fixes the SHAPE of the cost, not just the constant:
 * a message JSON is written once and never edited (only relocated into a
 * .done/.sent archive folder later), and its filename is always its own
 * `id` — so once an id has been read+redacted, it never needs re-reading,
 * no matter how many times the floor is polled or how large its history
 * grows. This is the exact behaviour Kelly's BLOCK asked to be PINNED by a
 * test, not just asserted in prose: "an unchanged floor triggers zero
 * readFile calls on the second poll."
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 't588-perf-'));
}

/** Write one raw message JSON, real shape, filename == id (the hive's own
 *  convention — see hive.ts's `deliver()`/`send()`). */
function writeMsg(dir, msg) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${msg.id}.json`), JSON.stringify(msg), 'utf8');
}

function makeAgentDirs(home, id) {
  const base = path.join(home, 'hive', 'agents', id);
  for (const d of ['inbox', path.join('inbox', '.done'), 'outbox', path.join('outbox', '.sent')]) {
    fs.mkdirSync(path.join(base, d), { recursive: true });
  }
  return base;
}

const MSG = (id, from, to, extra = {}) => ({
  id, conversation: 'c1', in_reply_to: null, from, to, act: 'inform',
  subject: `s-${id}`, body: `b-${id}`, hops: 0, requires_reply: false,
  created_at: id, // t-588's fixtures use the id itself as created_at — still a valid ISO-ish sortable string
  ...extra
});

/** Spy on readMessageFile the same way test/t583-s3-tick-cost.test.cjs already
 *  spies on `hive.registry` — wrap the real method, count calls. */
function countedReads(hive) {
  const real = hive.readMessageFile.bind(hive);
  let calls = 0;
  hive.readMessageFile = (p) => { calls++; return real(p); };
  return () => calls;
}

test('routedMessagesFeed: reads every message once, sorted newest-first, deduped by id even when it appears in both mailboxes', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const kevin = makeAgentDirs(home, 'kevin');
  const god = makeAgentDirs(home, 'god');

  writeMsg(path.join(kevin, 'outbox', '.sent'), MSG('2026-01-01T00-00-00-000Z-a', 'kevin', 'god'));
  writeMsg(path.join(god, 'inbox', '.done'), MSG('2026-01-01T00-00-00-000Z-a', 'kevin', 'god')); // same id, both mailboxes
  writeMsg(path.join(god, 'outbox'), MSG('2026-01-02T00-00-00-000Z-b', 'god', 'kevin'));

  const feed = await hive.routedMessagesFeed(40);
  assert.deepEqual(feed.map((m) => m.id), ['2026-01-02T00-00-00-000Z-b', '2026-01-01T00-00-00-000Z-a'], 'newest first, and the duplicate id counted once');
});

test('routedMessagesFeed: the SAME poll, called again with nothing new, reads ZERO files (the actual fix Kelly asked to be pinned)', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const kevin = makeAgentDirs(home, 'kevin');
  for (let i = 0; i < 12; i++) {
    writeMsg(path.join(kevin, 'inbox', '.done'), MSG(`2026-01-01T00-00-${String(i).padStart(2, '0')}-000Z-x${i}`, 'god', 'kevin'));
  }
  const calls = countedReads(hive);

  await hive.routedMessagesFeed(40);
  const afterFirst = calls();
  assert.equal(afterFirst, 12, 'the first poll reads every file once');

  await hive.routedMessagesFeed(40);
  assert.equal(calls(), afterFirst, 'the second poll — same files, nothing changed — reads NOTHING new');

  // A genuinely new message arrives between polls: only IT gets read.
  writeMsg(path.join(kevin, 'inbox'), MSG('2026-01-01T00-01-00-000Z-new', 'god', 'kevin'));
  const feed = await hive.routedMessagesFeed(40);
  assert.equal(calls(), afterFirst + 1, 'only the one new file is read, not the other 12 again');
  assert.equal(feed[0].id, '2026-01-01T00-01-00-000Z-new', 'and it is newest-first');
});

test('routedMessagesFeed: a message relocated to its .done/.sent archive between polls is NOT re-read (same id, new path)', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const kevin = makeAgentDirs(home, 'kevin');
  const id = '2026-01-01T00-00-00-000Z-move';
  writeMsg(path.join(kevin, 'inbox'), MSG(id, 'god', 'kevin'));
  const calls = countedReads(hive);
  await hive.routedMessagesFeed(40);
  assert.equal(calls(), 1);

  // Simulate the router archiving it: move inbox/<id>.json -> inbox/.done/<id>.json.
  fs.renameSync(path.join(kevin, 'inbox', `${id}.json`), path.join(kevin, 'inbox', '.done', `${id}.json`));
  const feed = await hive.routedMessagesFeed(40);
  assert.equal(calls(), 1, 'the id is already cached — the move is not a new id, so it costs nothing');
  assert.equal(feed.length, 1, 'and it still shows up exactly once, from its cached content');
});

test('routedMessagesFeed: no agents directory at all → empty, no throw', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  assert.deepEqual(await hive.routedMessagesFeed(40), []);
});

test('routedMessagesFeed: a malformed message file is skipped, not thrown, and never counted', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const kevin = makeAgentDirs(home, 'kevin');
  fs.writeFileSync(path.join(kevin, 'inbox', 'not-json.json'), 'not actually json', 'utf8');
  writeMsg(path.join(kevin, 'inbox'), MSG('2026-01-01T00-00-00-000Z-ok', 'god', 'kevin'));
  const feed = await hive.routedMessagesFeed(40);
  assert.deepEqual(feed.map((m) => m.id), ['2026-01-01T00-00-00-000Z-ok']);
});

test('routedMessagesFeed: subject and body are redacted, same as voiceMessages (a UI this visible needs the same secret-shaped-value guard)', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const kevin = makeAgentDirs(home, 'kevin');
  writeMsg(path.join(kevin, 'inbox'), MSG('2026-01-01T00-00-00-000Z-sec', 'god', 'kevin', {
    body: 'here is the key: api_key=sk-ant-abc123def456ghi789jklmno'
  }));
  const feed = await hive.routedMessagesFeed(40);
  assert.match(feed[0].body, /\[redacted\]/);
  assert.doesNotMatch(feed[0].body, /sk-ant-abc123/);
});

test('routedMessagesFeed: a warm poll over 1,000 already-cached messages stays well under Kelly\'s measured 0.86-1.33s (a scaled-down stand-in for the floor\'s 5,501 files)', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const kevin = makeAgentDirs(home, 'kevin');
  for (let i = 0; i < 1000; i++) {
    writeMsg(path.join(kevin, 'inbox', '.done'), MSG(`2026-01-01T00-00-00-${String(i).padStart(4, '0')}Z-m${i}`, 'god', 'kevin'));
  }
  await hive.routedMessagesFeed(40); // warm the cache — this call's own cost is not what's being measured
  const t0 = Date.now();
  const feed = await hive.routedMessagesFeed(40);
  const warmMs = Date.now() - t0;
  assert.equal(feed.length, 40, 'still returns the limit, from 1,000 cached messages');
  assert.ok(warmMs < 200, `a warm poll over 1,000 cached messages took ${warmMs}ms — expected well under voiceMessages()'s measured per-call cost`);
});

test("routedMessagesFeed: a message whose OWNER agent is entirely deleted drops out of the feed on the next poll (Kelly's eviction nit)", async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const kevin = makeAgentDirs(home, 'kevin');
  writeMsg(path.join(kevin, 'inbox'), MSG('2026-01-01T00-00-00-000Z-gone', 'god', 'kevin'));
  const before = await hive.routedMessagesFeed(40);
  assert.deepEqual(before.map((m) => m.id), ['2026-01-01T00-00-00-000Z-gone']);

  fs.rmSync(kevin, { recursive: true, force: true }); // the whole agent directory is gone
  const after = await hive.routedMessagesFeed(40);
  assert.deepEqual(after, [], "an id no longer seen in ANY listing is evicted, not left stale until restart");
});

test("routedMessagesFeed: never runs more than ROUTED_READ_CONCURRENCY (32) reads at once on a cold poll (Kelly's concurrency-cap nit)", async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const kevin = makeAgentDirs(home, 'kevin');
  for (let i = 0; i < 80; i++) writeMsg(path.join(kevin, 'inbox'), MSG(`2026-01-01T00-01-${String(i).padStart(2, '0')}-000Z-p${i}`, 'god', 'kevin'));

  let inFlight = 0;
  let maxInFlight = 0;
  const real = hive.readMessageFile.bind(hive);
  hive.readMessageFile = async (p) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try { return await real(p); } finally { inFlight--; }
  };
  const feed = await hive.routedMessagesFeed(200);
  assert.equal(feed.length, 80, 'every message still shows up — the cap limits concurrency, not correctness');
  assert.ok(maxInFlight <= 32, `at most 32 reads in flight at once, saw ${maxInFlight}`);
  assert.ok(maxInFlight > 1, 'sanity: reads really do overlap (not accidentally serialized to 1)');
});

test('CONTROL: without the id-cache check, the second poll would re-read every file (proves the "zero new reads" test above is not vacuous)', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const kevin = makeAgentDirs(home, 'kevin');
  for (let i = 0; i < 5; i++) writeMsg(path.join(kevin, 'inbox'), MSG(`2026-01-01T00-00-0${i}-000Z-c${i}`, 'god', 'kevin'));
  const calls = countedReads(hive);
  // Sabotage: force the cache to look empty every time, as if the has() guard were removed.
  const realHas = hive.routedMessageCache.has.bind(hive.routedMessageCache);
  hive.routedMessageCache.has = () => false;
  await hive.routedMessagesFeed(40);
  const first = calls();
  await hive.routedMessagesFeed(40);
  assert.equal(calls(), first * 2, 'WITHOUT the cache check, an unchanged poll re-reads every file again — this is exactly what the real code must never do');
  hive.routedMessageCache.has = realHas;
});
