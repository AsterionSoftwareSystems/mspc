'use strict';

/**
 * t-753 (F2 + F3 + F5): the transcript usage index.
 *
 *  F2  a read parses a bounded amount itself, the rest is parsed in bounded slices with a yield in between;
 *      unfinished totals are flagged `pending`; `onSettled` fires once when the queue drains.
 *  F3  the parsed totals persist; a restart re-reads nothing that did not change, only the tail of what grew,
 *      and refuses a cache that no longer describes the file (rewritten, shrunk, other version, other prices).
 *  F5  the entry cap is an LRU that never evicts what the current read touched.
 *
 * THE ORACLE IS STILL THE OLD CODE (test/fixtures/t752-transcript-before.ts, transcript.ts at e125fb7c): every
 * "identical" check runs it on the same files and compares with deepStrictEqual, floats included.
 *
 * Time is fake: the index takes its timers and its clock from the test, so "yields between slices", "one timer
 * at a time" and "the pause is at least as long as the slice" are asserted, not hoped. Work is measured by
 * counting readSync bytes on the .jsonl files.
 *
 * Controls: every claim above has a mutant of usageIndex.ts (anchors must match exactly once) that must fail
 * with the check's OWN message.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const { makeReplaceOnce } = require('./replace-once.cjs');

const FAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
process.env.HOME = FAKE_HOME;
process.env.USERPROFILE = FAKE_HOME;

const REPO = path.join(__dirname, '..');
const SRC = path.join(REPO, 'src', 'main');
const PRICING_SOURCE = fs.readFileSync(path.join(SRC, 'pricing.ts'), 'utf8');
const INDEX_SOURCE = fs.readFileSync(path.join(SRC, 'usageIndex.ts'), 'utf8');
const TRANSCRIPT_SOURCE = fs.readFileSync(path.join(SRC, 'transcript.ts'), 'utf8');
const OLD_SOURCE = fs.readFileSync(path.join(__dirname, 'fixtures', 't752-transcript-before.ts'), 'utf8');
const INDEX_TS = path.join(SRC, 'index.ts');
const INDEX_MAIN_SOURCE = fs.readFileSync(INDEX_TS, 'utf8');
const TELEMETRY_SOURCE = fs.readFileSync(path.join(SRC, 'telemetry.ts'), 'utf8');

const compile = (src) => ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
}).outputText;

/** usageIndex.ts (real or mutated) + the real pricing.ts, fresh. */
function loadIndex(indexSource = INDEX_SOURCE) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'usageindex-t753-'));
  fs.writeFileSync(path.join(out, 'pricing.js'), compile(PRICING_SOURCE), 'utf8');
  fs.writeFileSync(path.join(out, 'usageIndex.js'), compile(indexSource), 'utf8');
  return require(path.join(out, 'usageIndex.js'));
}
/** The pre-t-752 transcript.ts (the oracle), fresh (its own cache). */
function loadOld() {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'oracle-t753-'));
  fs.writeFileSync(path.join(out, 'pricing.js'), compile(PRICING_SOURCE), 'utf8');
  fs.writeFileSync(path.join(out, 'transcript.js'), compile(OLD_SOURCE), 'utf8');
  return require(path.join(out, 'transcript.js'));
}
const OLD = loadOld();

// ── counting IO on the .jsonl files ────────────────────────────────────────────────────────────────
const realOpenSync = fs.openSync;
const realReadSync = fs.readSync;
const realCloseSync = fs.closeSync;
const fdPath = new Map();
const io = { opens: new Map(), bytes: 0, reads: 0 };
fs.openSync = function countingOpenSync(p, ...rest) {
  const fd = realOpenSync.call(this, p, ...rest);
  if (typeof p === 'string' && p.endsWith('.jsonl')) { fdPath.set(fd, p); io.opens.set(p, (io.opens.get(p) ?? 0) + 1); }
  return fd;
};
fs.readSync = function countingReadSync(fd, ...rest) {
  const n = realReadSync.call(this, fd, ...rest);
  if (fdPath.has(fd)) { io.bytes += n; io.reads++; }
  return n;
};
fs.closeSync = function countingCloseSync(fd) { fdPath.delete(fd); return realCloseSync.call(this, fd); };
test.after(() => { fs.openSync = realOpenSync; fs.readSync = realReadSync; fs.closeSync = realCloseSync; });
const resetIo = () => { io.opens.clear(); io.bytes = 0; io.reads = 0; };

// ── fake time ──────────────────────────────────────────────────────────────────────────────────────
const SAVE_DELAY = 1e9; // a value no pump pause can equal, so tests tell save timers from pump timers
function fakeTime({ step = 0 } = {}) {
  const timers = [];
  let nextId = 1;
  let clock = 0;
  return {
    timers,
    now: () => { clock += step; return clock; },
    setTimer: (fn, ms) => { const t = { id: nextId++, fn, ms }; timers.push(t); return t.id; },
    clearTimer: (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
    pumpTimers: () => timers.filter((t) => t.ms !== SAVE_DELAY),
    /** Run the oldest pump timer; false when there is none. */
    runPump() {
      const i = timers.findIndex((t) => t.ms !== SAVE_DELAY);
      if (i < 0) return false;
      const [t] = timers.splice(i, 1);
      t.fn();
      return true;
    },
    drain(max = 200000) { let n = 0; while (this.runPump()) { if (++n > max) throw new Error('the pump never drained'); } return n; }
  };
}

// ── fixture: the shared-project shape from t-752, with multi-byte text and one very long line ─────
let seed = 753;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const MODELS = ['claude-opus-4-8', 'claude-sonnet-5', 'claude-haiku-4-5', 'weird-model-9', undefined];
const TEXTS = ['plain', 'acentuación ñandú', 'check ✓ marks', 'emoji 😀 pair', 'x'.repeat(700)];

function record(sessionId, over = {}) {
  const usage = {
    input_tokens: Math.floor(rnd() * 5000),
    output_tokens: Math.floor(rnd() * 900),
    cache_read_input_tokens: Math.floor(rnd() * 90000),
    cache_creation_input_tokens: Math.floor(rnd() * 3000)
  };
  const rec = { type: 'assistant', text: pick(TEXTS), message: { model: pick(MODELS), usage }, ...over };
  if (sessionId !== undefined) rec.sessionId = sessionId;
  return JSON.stringify(rec);
}
const junk = () => ['not json at all', JSON.stringify({ type: 'user', sessionId: 's-a' }), ''];
const SESSIONS = ['s-a', 's-b', 's-c', 's-d'];
const ASK = [undefined, ...SESSIONS, 'no-such-session'];
const lines = (ids, n) => { const out = []; for (let i = 0; i < n; i++) { out.push(record(pick(ids))); if (rnd() < 0.15) out.push(pick(junk())); } return out; };

function makeProject(prefix = 'proj') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-t753-`));
  const w = (name, ls) => fs.writeFileSync(path.join(dir, name), `${ls.join('\n')}\n`);
  w('one.jsonl', lines(['s-a', 's-b'], 50));
  w('two.jsonl', lines(['s-b', 's-c'], 40));
  w('three.jsonl', [...lines(['s-d'], 25), record(undefined), record(7), record(''), record('s-d', { text: 'L'.repeat(6000) }), ...lines(['s-a'], 8)]);
  fs.writeFileSync(path.join(dir, 'four.jsonl'), `${lines(['s-c', 's-d'], 30).join('\n')}\n${record('s-c').slice(0, 25)}`); // torn tail
  fs.writeFileSync(path.join(dir, 'skip.txt'), 'ignored');
  return dir;
}
const jsonl = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'));

/** What the OLD code says for this dir. It maps a cwd to ~/.claude/projects/<key>, so give it a cwd whose project dir
 *  is `dir`: a symlink from that project dir is the simplest, and the old code reads through it. */
function oracle(dir, sessionId) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cwd-t753-'));
  const pd = OLD.projectDir(cwd);
  fs.mkdirSync(path.dirname(pd), { recursive: true });
  fs.symlinkSync(dir, pd);
  return OLD.readAgentUsage(cwd, sessionId === undefined ? {} : { sessionId });
}
const totalsOf = (idx, dir, sessionId) => idx.read(dir, jsonl(dir), sessionId).totals;

function assertSameAsOld(idx, dir, what) {
  for (const sid of ASK) {
    assert.deepStrictEqual(totalsOf(idx, dir, sid), oracle(dir, sid), `${what}: ${sid === undefined ? 'unfiltered' : `session ${sid}`} differs from the old code`);
  }
}

const TINY = { syncBudgetBytes: 1, sliceBytes: 300, yieldMs: 2 };

// ── F2 ─────────────────────────────────────────────────────────────────────────────────────────────
function checkAsyncIdentical(indexSource) {
  const { UsageIndex } = loadIndex(indexSource);
  for (const slice of [64, 300, 5000, 1 << 20]) {
    const dir = makeProject();
    const time = fakeTime();
    const idx = new UsageIndex({ ...TINY, sliceBytes: slice, now: time.now, setTimer: time.setTimer, clearTimer: time.clearTimer });
    const first = idx.read(dir, jsonl(dir));
    assert.equal(first.pending, true, `slice ${slice}: a cold read with no sync budget must be pending`);
    time.drain();
    assert.equal(idx.idle(), true, `slice ${slice}: the pump must go idle`);
    assert.equal(idx.read(dir, jsonl(dir)).pending, false, `slice ${slice}: nothing is pending once drained`);
    assertSameAsOld(idx, dir, `slice ${slice}`);
  }
}

function checkBounded(indexSource) {
  const { UsageIndex } = loadIndex(indexSource);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'big-t753-'));
  for (let i = 0; i < 24; i++) fs.writeFileSync(path.join(dir, `f${i}.jsonl`), `${lines(SESSIONS, 120).join('\n')}\n`);
  const total = jsonl(dir).reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0);
  const budget = 20000;
  const slice = 8000;
  const time = fakeTime({ step: 3 });
  const idx = new UsageIndex({ syncBudgetBytes: budget, sliceBytes: slice, yieldMs: 1, now: time.now, setTimer: time.setTimer, clearTimer: time.clearTimer });
  assert.ok(total > 10 * budget, 'the fixture is far bigger than the sync budget');
  resetIo();
  const first = idx.read(dir, jsonl(dir));
  assert.ok(io.bytes <= budget + slice, `one read parsed ${io.bytes} bytes; the bound is the ${budget} budget plus one ${slice} slice`);
  assert.equal(first.pending, true, 'the rest is left pending');
  assert.equal(time.pumpTimers().length, 1, 'and exactly one pump timer is armed');
  let slices = 0;
  let last = -1;
  while (time.pumpTimers().length) {
    const t = time.pumpTimers()[0];
    if (slices > 0) assert.ok(t.ms >= 3, `the pause before a slice (${t.ms} ms) must be at least as long as the previous slice took (3 ms)`);
    resetIo();
    time.runPump();
    slices++;
    assert.ok(io.bytes <= slice, `a background slice read ${io.bytes} bytes, more than the ${slice} slice`);
    assert.ok(time.pumpTimers().length <= 1, 'a slice hands back to the event loop with at most one continuation armed (it never loops)');
    const now = idx.read(dir, jsonl(dir)).totals.outputTokens; // a read between slices (it parses within its own budget too)
    assert.ok(now >= last, 'totals never go backwards while the parse catches up');
    last = now;
    if (slices > 5000) throw new Error('never drained');
  }
  assert.ok(slices >= 5, `the background parse took ${slices} slices; it should be many small ones`);
  assert.equal(idx.read(dir, jsonl(dir)).pending, false);
  assertSameAsOld(idx, dir, 'after the bounded catch-up');
}

function checkSettled(indexSource) {
  const { UsageIndex } = loadIndex(indexSource);
  const dir = makeProject();
  const time = fakeTime();
  let settled = 0;
  const idx = new UsageIndex({ ...TINY, now: time.now, setTimer: time.setTimer, clearTimer: time.clearTimer, onSettled: () => { settled++; throw new Error('a listener that throws must not stop the index'); } });
  idx.read(dir, jsonl(dir));
  assert.equal(settled, 0, 'nothing is settled before the pump has run');
  time.drain();
  assert.equal(settled, 1, `onSettled fires once when the queue drains, not once per file (fired ${settled})`);
  idx.read(dir, jsonl(dir));
  assert.equal(time.pumpTimers().length, 0, 'a warm read arms nothing');
  assert.equal(settled, 1, 'and does not settle again');
}

test('t-753 F2: parsed in tiny slices (64 B .. 1 MiB) the totals are identical to the old code, torn tail, long line and multi-byte text included', () => {
  checkAsyncIdentical(INDEX_SOURCE);
});

test('t-753 F2: a read and each background slice parse a bounded amount, pause at least as long as the slice, and never loop', () => {
  checkBounded(INDEX_SOURCE);
});

test('t-753 F2: onSettled fires once per drain, survives a throwing listener, and a warm read arms nothing', () => {
  checkSettled(INDEX_SOURCE);
});

test('t-753 F2: with the default budget a small project is parsed in the read itself: no timer, not pending', () => {
  const { UsageIndex } = loadIndex(INDEX_SOURCE);
  const dir = makeProject();
  const time = fakeTime();
  const idx = new UsageIndex({ now: time.now, setTimer: time.setTimer, clearTimer: time.clearTimer });
  const r = idx.read(dir, jsonl(dir));
  assert.equal(r.pending, false);
  assert.equal(time.timers.length, 0);
  assert.equal(idx.idle(), true);
  assertSameAsOld(idx, dir, 'small project, default budget');
});

test('t-753 F2: growth while parsing and a rewrite mid-catch-up still converge to the old code\'s totals', () => {
  const { UsageIndex } = loadIndex(INDEX_SOURCE);
  const dir = makeProject();
  const time = fakeTime();
  const idx = new UsageIndex({ ...TINY, now: time.now, setTimer: time.setTimer, clearTimer: time.clearTimer });
  idx.read(dir, jsonl(dir));
  for (let i = 0; i < 6; i++) time.runPump();
  fs.appendFileSync(path.join(dir, 'one.jsonl'), `${lines(SESSIONS, 20).join('\n')}\n`); // grows while it is being parsed
  for (let i = 0; i < 6; i++) time.runPump();
  fs.writeFileSync(path.join(dir, 'two.jsonl'), `${lines(['s-c'], 4).join('\n')}\n`); // shrinks mid catch-up
  time.drain();
  idx.read(dir, jsonl(dir));
  time.drain();
  assert.equal(idx.read(dir, jsonl(dir)).pending, false);
  assertSameAsOld(idx, dir, 'after growth and a rewrite during the catch-up');
});

// ── F3 ─────────────────────────────────────────────────────────────────────────────────────────────
const APP = '0.4.653-test';

function warmedCache(indexSource = INDEX_SOURCE, over = {}) {
  const { UsageIndex } = loadIndex(indexSource);
  const dir = makeProject();
  const cachePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cache-t753-')), 'usage.json');
  const time = fakeTime();
  const opts = { ...TINY, cachePath, appVersion: APP, saveDelayMs: SAVE_DELAY, now: time.now, setTimer: time.setTimer, clearTimer: time.clearTimer, ...over };
  const a = new UsageIndex(opts);
  a.read(dir, jsonl(dir));
  time.drain();
  a.flushSync();
  return { UsageIndex, dir, cachePath, opts, time };
}
/** A second index over the same files and cache, as after a restart. */
function restart({ UsageIndex, cachePath }, over = {}) {
  const time = fakeTime();
  const idx = new UsageIndex({ ...TINY, cachePath, appVersion: APP, saveDelayMs: SAVE_DELAY, now: time.now, setTimer: time.setTimer, clearTimer: time.clearTimer, ...over });
  return { idx, time };
}

function checkWarmRestart(indexSource) {
  const w = warmedCache(indexSource);
  assert.ok(fs.existsSync(w.cachePath), 'the cache file was written');
  assert.equal(fs.existsSync(`${w.cachePath}.tmp`), false, 'and no temp file is left behind (atomic rename)');
  const { idx, time } = restart(w);
  resetIo();
  const r = idx.read(w.dir, jsonl(w.dir));
  assert.equal(io.opens.size, 0, `a restart over unchanged files opened ${io.opens.size} of them, expected none`);
  assert.equal(r.pending, false, 'and nothing is pending');
  assert.equal(time.timers.length, 0, 'and nothing is scheduled');
  assertSameAsOld(idx, w.dir, 'warm restart');
}

function checkTailOnly(indexSource) {
  const w = warmedCache(indexSource);
  const { idx, time } = restart(w, { syncBudgetBytes: 1 << 20, sliceBytes: 1 << 20 });
  const grown = path.join(w.dir, 'one.jsonl');
  const before = fs.statSync(grown).size;
  const tail = `${lines(SESSIONS, 12).join('\n')}\n`;
  fs.appendFileSync(grown, tail);
  resetIo();
  idx.read(w.dir, jsonl(w.dir));
  time.drain();
  assert.deepEqual([...io.opens.keys()], [grown], 'only the file that grew was opened');
  assert.ok(io.bytes <= Buffer.byteLength(tail) + 2 * 4096 + 2 * 4096, `it read ${io.bytes} bytes for a ${Buffer.byteLength(tail)} byte tail (plus fingerprints)`);
  assert.ok(before > 0);
  assertSameAsOld(idx, w.dir, 'restart + append');
}

/** Change one digit of an output_tokens value, in the first or the last record: same length, different totals. */
function bumpDigit(file, which) {
  const b = fs.readFileSync(file);
  const key = Buffer.from('"output_tokens":');
  const at = which === 'first' ? b.indexOf(key) : b.lastIndexOf(key);
  assert.ok(at >= 0, 'the fixture has an output_tokens value to change');
  const digit = at + key.length;
  b[digit] = 0x30 + ((b[digit] - 0x30 + 1) % 10);
  fs.writeFileSync(file, b);
}

function checkRewriteDetected(indexSource) {
  for (const [what, mutateFile] of [
    ['a same-size rewrite whose FIRST records differ', (f) => bumpDigit(f, 'first')],
    ['a same-size rewrite whose LAST records differ', (f) => bumpDigit(f, 'last')],
    ['a file that grew AND was rewritten', (f) => { fs.writeFileSync(f, `${lines(['s-a', 's-z'], 60).join('\n')}\n`); }],
    ['a file that shrank', (f) => { fs.writeFileSync(f, `${lines(['s-b'], 3).join('\n')}\n`); }]
  ]) {
    const w = warmedCache(indexSource);
    const { idx, time } = restart(w, { syncBudgetBytes: 1 << 20, sliceBytes: 1 << 20 });
    const f = path.join(w.dir, 'two.jsonl');
    const size = fs.statSync(f).size;
    mutateFile(f, size);
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(f, future, future); // a rewrite moves mtime; the cache must notice by content, not by trusting the old offset
    idx.read(w.dir, jsonl(w.dir));
    time.drain();
    for (const sid of ASK) {
      assert.deepStrictEqual(totalsOf(idx, w.dir, sid), oracle(w.dir, sid), `${what}: ${sid === undefined ? 'unfiltered' : `session ${sid}`} differs from the old code`);
    }
  }
}

function checkCacheRefused(indexSource, kind) {
  const w = warmedCache(indexSource);
  const doc = JSON.parse(fs.readFileSync(w.cachePath, 'utf8'));
  if (kind === 'app') doc.app = 'some-other-version';
  if (kind === 'pricing') doc.pricing = 'other-prices';
  if (kind === 'format') doc.v = 999;
  fs.writeFileSync(w.cachePath, kind === 'garbage' ? '{ not json' : JSON.stringify(doc));
  const { idx, time } = restart(w, { syncBudgetBytes: 1 << 20, sliceBytes: 1 << 20 });
  resetIo();
  idx.read(w.dir, jsonl(w.dir));
  time.drain();
  assert.equal(io.opens.size, jsonl(w.dir).length, `a cache refused for "${kind}" must be ignored: every file is parsed again (opened ${io.opens.size} of ${jsonl(w.dir).length})`);
  assertSameAsOld(idx, w.dir, `cache refused (${kind})`);
}

test('t-753 F3: a restart over unchanged files opens none of them and gives the old code\'s totals', () => {
  checkWarmRestart(INDEX_SOURCE);
});

test('t-753 F3: a restart re-reads only the tail of the file that grew', () => {
  checkTailOnly(INDEX_SOURCE);
});

test('t-753 F3: a rewritten, regrown or shrunk file is caught by its fingerprint and parsed from scratch', () => {
  checkRewriteDetected(INDEX_SOURCE);
});

for (const kind of ['app', 'pricing', 'format', 'garbage']) {
  test(`t-753 F3: a cache from ${{ app: 'another app version', pricing: 'another price table', format: 'another format', garbage: 'a corrupt file' }[kind]} is ignored`, () => {
    checkCacheRefused(INDEX_SOURCE, kind);
  });
}

test('t-753 F3: one bad entry in the cache is dropped, the rest are kept', () => {
  const w = warmedCache();
  const doc = JSON.parse(fs.readFileSync(w.cachePath, 'utf8'));
  const victim = path.join(w.dir, 'one.jsonl');
  doc.files[victim].all.outputTokens = 'lots';
  fs.writeFileSync(w.cachePath, JSON.stringify(doc));
  const { idx, time } = restart(w, { syncBudgetBytes: 1 << 20, sliceBytes: 1 << 20 });
  resetIo();
  idx.read(w.dir, jsonl(w.dir));
  time.drain();
  assert.deepEqual([...io.opens.keys()], [victim], 'only the file whose entry was bad is parsed again');
  assertSameAsOld(idx, w.dir, 'one bad entry');
});

function checkTtl(indexSource) {
  const w = warmedCache(indexSource);
  const doc = JSON.parse(fs.readFileSync(w.cachePath, 'utf8'));
  const stale = path.join(w.dir, 'two.jsonl');
  doc.files[stale].used = Date.now() - 40 * 24 * 3600 * 1000;
  fs.writeFileSync(w.cachePath, JSON.stringify(doc));
  const { idx, time } = restart(w, { syncBudgetBytes: 1 << 20, sliceBytes: 1 << 20 });
  resetIo();
  idx.read(w.dir, jsonl(w.dir));
  time.drain();
  assert.deepEqual([...io.opens.keys()], [stale], 'an entry not read for 40 days is not carried forward (only it is parsed again)');
  assertSameAsOld(idx, w.dir, 'after a TTL drop');
  // and what a session reads is stamped, so the next save carries it on
  idx.flushSync();
  const saved = JSON.parse(fs.readFileSync(w.cachePath, 'utf8'));
  assert.ok(Date.now() - saved.files[path.join(w.dir, 'one.jsonl')].used < 60_000, 'a file read this session is saved with a fresh timestamp');
}

test('t-753 F3: an entry nobody has read for a month is dropped on load; one read now is stamped fresh', () => {
  checkTtl(INDEX_SOURCE);
});

test('t-753 F3: deleted files drop out and new ones are parsed after a restart', () => {
  const w = warmedCache();
  const { idx, time } = restart(w, { syncBudgetBytes: 1 << 20, sliceBytes: 1 << 20 });
  fs.rmSync(path.join(w.dir, 'three.jsonl'));
  fs.writeFileSync(path.join(w.dir, 'five.jsonl'), `${lines(['s-a', 's-e'], 9).join('\n')}\n`);
  idx.read(w.dir, jsonl(w.dir));
  time.drain();
  assertSameAsOld(idx, w.dir, 'delete + new file after restart');
});

test('t-753 F3: saves are debounced (one timer), atomic, and a failing write never throws', async () => {
  const { UsageIndex } = loadIndex(INDEX_SOURCE);
  const dir = makeProject();
  const cachePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cache-t753-')), 'usage.json');
  const time = fakeTime();
  const idx = new UsageIndex({ syncBudgetBytes: 1 << 20, sliceBytes: 1 << 20, cachePath, appVersion: APP, saveDelayMs: SAVE_DELAY, now: time.now, setTimer: time.setTimer, clearTimer: time.clearTimer });
  idx.read(dir, jsonl(dir));
  const saves = time.timers.filter((t) => t.ms === SAVE_DELAY);
  assert.equal(saves.length, 1, 'a read that parsed something arms exactly one save timer');
  idx.read(dir, jsonl(dir));
  assert.equal(time.timers.filter((t) => t.ms === SAVE_DELAY).length, 1, 'and a warm read arms no second one');
  assert.equal(fs.existsSync(cachePath), false, 'nothing is written before the timer fires');
  saves[0].fn();
  await idx.save();
  assert.equal(fs.existsSync(cachePath), true, 'the timer writes the cache');
  assert.equal(fs.existsSync(`${cachePath}.tmp`), false, 'through a temp file that is renamed away');
  // a target that cannot be written: a directory where the file should be
  const blocked = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cache-t753-')), 'usage.json');
  fs.mkdirSync(blocked);
  const idx2 = new UsageIndex({ syncBudgetBytes: 1 << 20, cachePath: blocked, appVersion: APP, saveDelayMs: SAVE_DELAY, now: time.now, setTimer: time.setTimer, clearTimer: time.clearTimer });
  idx2.read(dir, jsonl(dir));
  await idx2.save();
  idx2.flushSync();
  assert.ok(true, 'neither an async nor a sync save threw');
});

// ── F5 ─────────────────────────────────────────────────────────────────────────────────────────────
function checkLru(indexSource) {
  const { UsageIndex } = loadIndex(indexSource);
  const many = (n) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'many-t753-')); for (let i = 0; i < n; i++) fs.writeFileSync(path.join(d, `f${i}.jsonl`), `${lines(SESSIONS, 4).join('\n')}\n`); return d; };
  const time = fakeTime();
  // A directory bigger than the cap must not thrash: its second read opens nothing.
  const idx = new UsageIndex({ maxEntries: 10, now: time.now, setTimer: time.setTimer, clearTimer: time.clearTimer });
  const big = many(25);
  idx.read(big, jsonl(big));
  resetIo();
  idx.read(big, jsonl(big));
  assert.equal(io.opens.size, 0, `a directory of 25 files under a cap of 10 was re-parsed on the second read (${io.opens.size} files opened): the cap thrashed`);
  // Older directories go first; what the current read touched stays.
  const a = many(6);
  const b = many(6);
  const idx2 = new UsageIndex({ maxEntries: 10, now: time.now, setTimer: time.setTimer, clearTimer: time.clearTimer });
  idx2.read(a, jsonl(a));
  idx2.read(b, jsonl(b));
  assert.ok(idx2.size() <= 10 || idx2.size() === 6, `entries ${idx2.size()}`);
  resetIo();
  idx2.read(b, jsonl(b));
  assert.equal(io.opens.size, 0, 'the directory read last is still cached');
  resetIo();
  idx2.read(a, jsonl(a));
  assert.ok(io.opens.size > 0, 'the directory read first was evicted, so reading it again parses it');
}

test('t-753 F5: the entry cap evicts the least recently read directory and never thrashes a directory bigger than itself', () => {
  checkLru(INDEX_SOURCE);
});

// ── integration through transcript.ts (pending, telemetry, wiring) ─────────────────────────────────
test('t-753: readAgentUsage reports pending while the index catches up and telemetry says "no data yet" until it has', () => {
  const loadTs = require('./load-ts.cjs');
  const transcript = loadTs('src/main/transcript.ts');
  const { TelemetryCollector } = loadTs('src/main/telemetry.ts');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cwd-t753-'));
  const dir = transcript.projectDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  const rows = Array.from({ length: 30 }, () => record('the-session'));
  fs.writeFileSync(path.join(dir, 'the-session.jsonl'), `${rows.join('\n')}\n`);
  const time = fakeTime();
  let settled = 0;
  transcript.configureUsageIndex({ syncBudgetBytes: 1, sliceBytes: 400, now: time.now, setTimer: time.setTimer, clearTimer: time.clearTimer, onSettled: () => { settled++; } });
  const telemetry = new TelemetryCollector({ resolveCwd: () => cwd, resolveSessionId: () => 'the-session' });
  assert.equal(telemetry.getAgentUsage('a'), null, 'while pending the fallback reports no sample rather than a partial total');
  assert.equal(transcript.readAgentUsage(cwd, { sessionId: 'the-session' }).pending, true, 'readAgentUsage flags pending');
  time.drain();
  assert.equal(settled, 1, 'the index says when it has caught up');
  const done = transcript.readAgentUsage(cwd, { sessionId: 'the-session' });
  assert.equal('pending' in done, false, 'no pending key once everything is final');
  const sample = telemetry.getAgentUsage('a');
  assert.ok(sample, 'and then the sample is there');
  assert.equal(sample.output, done.outputTokens);
  transcript.configureUsageIndex({}); // leave the singleton as the default
});

function checkWiring(indexSource, telemetrySource) {
  const count = (src, needle) => src.split(needle).length - 1;
  assert.equal(count(indexSource, "resolveSessionCwd, configureUsageIndex, closeUsageIndex } from './transcript';"), 1, 'index.ts imports configureUsageIndex and closeUsageIndex');
  assert.equal(count(indexSource, "cachePath: join(app.getPath('userData'), 'transcript-usage-cache.json'),\n      appVersion: app.getVersion(),\n      onSettled: republishFallbackUsage"), 1, 'the index is configured with a userData cache, the app version and the republish listener');
  assert.equal(count(indexSource, 'try { closeUsageIndex(); }'), 1, 'the quit path closes the index (writes the cache)');
  assert.equal(count(indexSource, 'telemetry.publishFallbackUsage(usageProvider.getAgentUsage(id));\n  }\n}\n\n/** One circuit-breaker beat'), 1, 'republishFallbackUsage pushes each agent\'s fallback sample');
  assert.equal(count(telemetrySource, '    if (u.pending) return null;\n'), 1, 'telemetry answers "no data yet" for a pending read');
}

test('t-753: index.ts configures the index at startup, closes it on quit and republishes when it settles; telemetry treats pending as no data', () => {
  checkWiring(INDEX_MAIN_SOURCE, TELEMETRY_SOURCE);
});

// ── mutation controls ──────────────────────────────────────────────────────────────────────────────
const replaceOnce = makeReplaceOnce('t753-usage-index mutation controls');
const mutant = (before, after) => replaceOnce(INDEX_SOURCE, before, after);

function failsWith(fn, marker) {
  let caught;
  try { fn(); } catch (e) { caught = e; }
  assert.ok(caught, `expected the check to fail (${marker})`);
  assert.equal(caught.code, 'ERR_ASSERTION', `the failure must be one of the check's own assertions, got ${caught && caught.name}: ${caught && caught.message}`);
  assert.ok(String(caught.message).includes(marker), `expected the failure to say "${marker}", got: ${caught.message}`);
}

test('t-753 control MA: removing the sync budget makes a read parse everything (bounded check red)', () => {
  const m = mutant('      if (budget.left <= 0) break;\n', '');
  failsWith(() => checkBounded(m), 'one read parsed');
  checkAsyncIdentical(m); // the totals are still right: only the bound can see it
});

test('t-753 control MB: a pump that loops instead of yielding turns "never loops" red', () => {
  const m = mutant('this.armPump(Math.max(this.yieldMs, this.now() - started));', 'this.pumpOnce();');
  failsWith(() => checkBounded(m), 'a background slice read');
});

test('t-753 control MC: a pause that ignores how long the slice took turns the duty check red', () => {
  const m = mutant('this.armPump(Math.max(this.yieldMs, this.now() - started));', 'this.armPump(this.yieldMs);');
  failsWith(() => checkBounded(m), 'must be at least as long as the previous slice');
});

test('t-753 control MD: a slice that reads past its size (no per-slice cap) turns "bounded" red', () => {
  const m = mutant('let len = Math.min(remaining, this.sliceBytes);', 'let len = remaining;');
  failsWith(() => checkBounded(m), 'read');
});

test('t-753 control ME: never reporting pending turns the async check red', () => {
  const m = mutant('      if (!entry.done) pending = true;\n', '');
  failsWith(() => checkAsyncIdentical(m), 'must be pending');
});

test('t-753 control MF: never calling onSettled turns the settle check red', () => {
  const m = mutant('    try { this.onSettled?.(); }', '    try { /* never */ }');
  failsWith(() => checkSettled(m), 'onSettled fires once');
});

test('t-753 control MG: skipping the fingerprint check trusts a rewritten file (rewrite check red)', () => {
  const m = mutant(
    '        if (fp && now && now.head === fp.head && now.tail === fp.tail) entry.validated = true;\n        else this.reset(entry);\n',
    '        void fp; void now; entry.validated = true;\n'
  );
  failsWith(() => checkRewriteDetected(m), 'differs from the old code');
});

test('t-753 control MH: trusting a cache from another app version turns "cache refused" red', () => {
  const m = mutant('doc.app !== this.appVersion || ', '');
  failsWith(() => checkCacheRefused(m, 'app'), 'must be ignored');
});

test('t-753 control MI: trusting a cache written under other prices turns "cache refused" red', () => {
  const m = mutant(' || doc.pricing !== this.pricingId()', '');
  failsWith(() => checkCacheRefused(m, 'pricing'), 'must be ignored');
});

test('t-753 control MJ: persisting nothing turns "warm restart" red', () => {
  const m = mutant("      if (e.offset <= 0 || !e.fp || e.fp.at !== e.offset) continue; // nothing parsed, or no fingerprint to check it by\n", '      continue;\n');
  failsWith(() => checkWarmRestart(m), 'opened');
});

test('t-753 control MM: ignoring the TTL keeps a month-old entry (TTL check red)', () => {
  const m = mutant(' || Date.now() - p.used > USED_TTL_MS', '');
  failsWith(() => checkTtl(m), 'is not carried forward');
});

test('t-753 control MK: an LRU that may evict what the current read touched thrashes a big directory (cap check red)', () => {
  const m = mutant('.filter((e) => e.seen < this.seq)', '');
  failsWith(() => checkLru(m), 'thrashed');
});

test('t-753 control ML: unwiring the closeUsageIndex quit call, or telemetry\'s pending check, turns the wiring check red', () => {
  failsWith(() => checkWiring(replaceOnce(INDEX_MAIN_SOURCE, 'try { closeUsageIndex(); }', '/* removed */ try { void 0; }'), TELEMETRY_SOURCE), 'the quit path closes the index');
  failsWith(() => checkWiring(INDEX_MAIN_SOURCE, replaceOnce(TELEMETRY_SOURCE, '    if (u.pending) return null;\n', '')), 'telemetry answers');
});

test('t-753 control: a mutation whose anchor moved throws by name instead of passing silently', () => {
  assert.throws(() => mutant('this literal is nowhere in usageIndex.ts', 'x'), /matched 0 times, expected exactly 1/);
});
