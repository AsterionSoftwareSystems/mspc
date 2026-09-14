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

/** Kelly's BLOCK on 3bba53d: a message JSON's filename is NOT always its own
 *  `id` — only deliver()'s own recipient-inbox copy is guaranteed named
 *  `${id}.json`; a SENDER's outbox copy can be named however that agent's send
 *  path named it. Use this (not writeMsg) whenever a fixture needs to reproduce
 *  that specific mismatch. */
function writeMsgNamed(dir, filename, msg) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), JSON.stringify(msg), 'utf8');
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

test('routedMessagesFeed: reads every message once, sorted newest-first, deduped by id even when both copies happen to share the SAME filename', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const kevin = makeAgentDirs(home, 'kevin');
  const god = makeAgentDirs(home, 'god');

  writeMsg(path.join(kevin, 'outbox', '.sent'), MSG('2026-01-01T00-00-00-000Z-a', 'kevin', 'god'));
  writeMsg(path.join(god, 'inbox', '.done'), MSG('2026-01-01T00-00-00-000Z-a', 'kevin', 'god')); // same id, same filename, both mailboxes
  writeMsg(path.join(god, 'outbox'), MSG('2026-01-02T00-00-00-000Z-b', 'god', 'kevin'));

  const feed = await hive.routedMessagesFeed(40);
  assert.deepEqual(feed.map((m) => m.id), ['2026-01-02T00-00-00-000Z-b', '2026-01-01T00-00-00-000Z-a'], 'newest first, and the duplicate id counted once');
});

test("routedMessagesFeed: the SAME message under TWO DIFFERENT filenames (a sender's freely-named outbox copy + the recipient's ${id}.json inbox copy) still collapses to ONE feed entry (Kelly's BLOCK on 3bba53d — her own repro shape, not the same-filename case above)", async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const kevin = makeAgentDirs(home, 'kevin');
  const god = makeAgentDirs(home, 'god');
  const msg = MSG('2026-01-01T00-00-00-000Z-real-id', 'kevin', 'god');
  // The sender's own outbox file, named however THAT agent's send path named it —
  // deliberately NOT `${id}.json`, matching Kelly's exact repro
  // ("o590-kevin-locales.json", "stanley-t598-dispatch-001.json" on the real floor).
  writeMsgNamed(path.join(kevin, 'outbox', '.sent'), 'arbitrary-outbox-filename.json', msg);
  writeMsg(path.join(god, 'inbox', '.done'), msg); // deliver()'s own naming convention: ${id}.json

  const feed = await hive.routedMessagesFeed(40);
  assert.equal(feed.length, 1, "one message, shown once — the cache correctly held TWO entries (one per filename), but the OUTPUT is deduped by the message's own id");
  assert.equal(feed[0].id, '2026-01-01T00-00-00-000Z-real-id');
});

test("CONTROL: two DIFFERENT ids that happen to share identical content are NOT merged by routedMessagesFeed itself — that grouping is groupRepeats' job, one layer up in the renderer, never main's dedup", async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const kevin = makeAgentDirs(home, 'kevin');
  writeMsg(path.join(kevin, 'inbox'), MSG('2026-01-01T00-00-01-000Z-x', 'scheduler', 'god', { subject: 's', body: 'b' }));
  writeMsg(path.join(kevin, 'inbox'), MSG('2026-01-01T00-00-02-000Z-y', 'scheduler', 'god', { subject: 's', body: 'b' }));
  const feed = await hive.routedMessagesFeed(40);
  assert.equal(feed.length, 2, 'two real, distinct messages — routedMessagesFeed dedups by id ONLY, never by content, no matter how similar');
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

// t-588d (Kelly's nit on 039a32c): one inner id, two DIFFERENT versions — a bounce keeps the id,
// so the sender's outbox/.sent copy says to 'kelly' while the copy delivered to god's inbox says to
// 'god' (her t598-review-kelly shape). The feed must show the DELIVERED (inbox) copy whichever copy
// is reached or read first.
const BOUNCE_ID = '2026-01-01T00-00-00-000Z-bounce';
const SENT_COPY = MSG(BOUNCE_ID, 'stanley', 'kelly');
const DELIVERED_COPY = MSG(BOUNCE_ID, 'stanley', 'god', { subject: `s-${BOUNCE_ID} (bounced to god: no agent 'kelly')` });

/** Make one kind of copy ('inbox' or 'outbox') finish reading FIRST: the other kind's reads are
 *  held back a little, so the order they land in the cache is forced both ways. */
function readsFinishFirst(hive, first) {
  const real = hive.readMessageFile.bind(hive);
  hive.readMessageFile = async (p) => {
    const kind = p.includes(`${path.sep}outbox${path.sep}`) ? 'outbox' : 'inbox';
    const msg = await real(p);
    if (kind !== first) await new Promise((r) => setTimeout(r, 30));
    return msg;
  };
}

for (const first of ['inbox', 'outbox']) {
  test(`t588d: the same id with a different 'to' in outbox/.sent and inbox/.done (SAME filename) -> the inbox version, with the ${first} copy read first`, async (t) => {
    const home = tmpHome();
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const hive = new HiveManager(() => home);
    writeMsg(path.join(makeAgentDirs(home, 'stanley'), 'outbox', '.sent'), SENT_COPY);
    writeMsg(path.join(makeAgentDirs(home, 'god'), 'inbox', '.done'), DELIVERED_COPY);
    readsFinishFirst(hive, first);
    const feed = await hive.routedMessagesFeed(40);
    assert.equal(feed.length, 1);
    assert.equal(feed[0].to, 'god', 'the delivered copy, not the sender\'s outbox copy');
    assert.match(feed[0].subject, /bounced to god/);
  });

  test(`t588d: the same id with a different 'to' under DIFFERENT filenames (a freely-named outbox copy) -> the inbox version, with the ${first} copy read first`, async (t) => {
    const home = tmpHome();
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const hive = new HiveManager(() => home);
    writeMsgNamed(path.join(makeAgentDirs(home, 'stanley'), 'outbox', '.sent'), 'stanley-t598-review-001.json', SENT_COPY);
    writeMsg(path.join(makeAgentDirs(home, 'god'), 'inbox', '.done'), DELIVERED_COPY);
    readsFinishFirst(hive, first);
    const feed = await hive.routedMessagesFeed(40);
    assert.equal(feed.length, 1);
    assert.equal(feed[0].to, 'god', 'the output dedupe keeps the delivered copy too');
  });
}

test('t588d: across polls — an outbox copy cached first is replaced by the inbox copy once it appears (ONE read), and an inbox copy is never replaced by a later outbox copy', async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const stanley = makeAgentDirs(home, 'stanley');
  const god = makeAgentDirs(home, 'god');
  const calls = countedReads(hive);

  writeMsg(path.join(stanley, 'outbox', '.sent'), SENT_COPY);
  assert.equal((await hive.routedMessagesFeed(40))[0].to, 'kelly', 'only the sender\'s copy exists yet');
  assert.equal(calls(), 1);

  writeMsg(path.join(god, 'inbox', '.done'), DELIVERED_COPY);
  assert.equal((await hive.routedMessagesFeed(40))[0].to, 'god', 'the delivered copy replaces it');
  assert.equal(calls(), 2, 'by reading just that one inbox file');

  const feed = await hive.routedMessagesFeed(40);
  assert.equal(feed[0].to, 'god');
  assert.equal(feed.length, 1);
  assert.equal(calls(), 2, 'and a warm poll after that reads nothing');

  // The other order: the inbox copy is cached first; an outbox copy showing up later changes nothing.
  const home2 = tmpHome();
  t.after(() => fs.rmSync(home2, { recursive: true, force: true }));
  const hive2 = new HiveManager(() => home2);
  const calls2 = countedReads(hive2);
  writeMsg(path.join(makeAgentDirs(home2, 'god'), 'inbox', '.done'), DELIVERED_COPY);
  assert.equal((await hive2.routedMessagesFeed(40))[0].to, 'god');
  writeMsg(path.join(makeAgentDirs(home2, 'stanley'), 'outbox', '.sent'), SENT_COPY);
  const feed2 = await hive2.routedMessagesFeed(40);
  assert.equal(feed2[0].to, 'god', 'a later outbox copy never replaces the delivered one');
  assert.equal(calls2(), 1, 'and the known file name is not re-read for it');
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

test("routedMessagesFeed: a warm poll over 1,000 already-cached messages re-reads NOTHING (t-588x — Kelly's original 0.86-1.33s measurement on voiceMessages() motivated this fix; a wall-clock threshold on the replacement flaked under machine load, so this checks the actual mechanism a warm poll relies on — zero file reads — deterministically, at the same 1,000-message scale as the original measurement)", async (t) => {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const kevin = makeAgentDirs(home, 'kevin');
  for (let i = 0; i < 1000; i++) {
    writeMsg(path.join(kevin, 'inbox', '.done'), MSG(`2026-01-01T00-00-00-${String(i).padStart(4, '0')}Z-m${i}`, 'god', 'kevin'));
  }
  await hive.routedMessagesFeed(40); // warm the cache — its own read cost is not what's being measured
  const calls = countedReads(hive);
  const feed = await hive.routedMessagesFeed(40);
  assert.equal(feed.length, 40, 'still returns the limit, from 1,000 cached messages');
  assert.equal(calls(), 0, 'a warm poll over 1,000 already-cached messages reads not a single file — the id-cache check, not raw speed, is what keeps this fast at any scale');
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

// t-588u (Kelly's nit 1 on 5f79e93): the renderer's narrowed feeds ask for 300; main used to
// clamp every call to 200, which the renderer tests (a stubbed feed) could never see.
test('t588u: routedMessagesFeed returns up to ROUTED_FEED_MAX_LIMIT (300), and that is exactly the Inbox\'s FEED_NARROW_LIMIT', async (t) => {
  const H = loadTs('src/main/hive.ts');
  assert.equal(H.ROUTED_FEED_MAX_LIMIT, 300);
  const panel = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/components/CommandCenterPanel.tsx'), 'utf8');
  const m = panel.match(/^const FEED_NARROW_LIMIT = (\d+);$/m);
  assert.ok(m, 'FEED_NARROW_LIMIT is a plain number in the panel');
  assert.equal(Number(m[1]), H.ROUTED_FEED_MAX_LIMIT, 'what the Inbox asks for is what main returns');
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  const kevin = makeAgentDirs(home, 'kevin');
  for (let i = 0; i < 350; i++) writeMsg(path.join(kevin, 'inbox', '.done'), MSG(`2026-01-01T00-00-00-${String(i).padStart(4, '0')}Z-w${i}`, 'god', 'kevin'));
  const feed = await hive.routedMessagesFeed(300);
  assert.equal(feed.length, 300, 'the real main path returns all 300 asked for (the old clamp gave 200)');
  assert.equal(feed[0].id, '2026-01-01T00-00-00-0349Z-w349', 'the newest first');
  assert.equal((await hive.routedMessagesFeed(10_000)).length, 300, 'and never more than the cap');
  assert.equal((await hive.routedMessagesFeed(40)).length, 40, 'the plain feed still gets its 40');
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
