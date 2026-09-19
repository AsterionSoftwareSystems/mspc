'use strict';

/**
 * t-752 F1: readAgentUsage parses each transcript file ONCE and splits its records by sessionId,
 * so N sessions asking about one shared project dir cost one parse of it, not N.
 *
 * Why (t-748): the cache key used to include the session filter, so nine agents sharing
 * /home/neindev8/Documentos re-parsed the same 380 MB nine times, synchronously on the main thread
 * (`telemetry:snapshot`), an 86 s freeze at every startup.
 *
 * THE OLD CODE IS THE ORACLE. test/fixtures/t752-transcript-before.ts is src/main/transcript.ts at
 * e125fb7c, byte for byte. Every "identical totals" check runs the old module and the new one on the
 * same files and compares with deepStrictEqual, so a float that differs in its last bit fails too.
 * "One parse per file" is measured by counting openSync calls on the .jsonl files.
 *
 * Controls: each check is also run against a mutated copy of the new source (anchors must match
 * exactly once) and must FAIL there; and the counter is proven to see the old code's repeated parses.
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

const SRC = path.join(__dirname, '..', 'src', 'main');
const NEW_SOURCE = fs.readFileSync(path.join(SRC, 'transcript.ts'), 'utf8');
const OLD_SOURCE = fs.readFileSync(path.join(__dirname, 'fixtures', 't752-transcript-before.ts'), 'utf8');
const PRICING_SOURCE = fs.readFileSync(path.join(SRC, 'pricing.ts'), 'utf8');
const INDEX_SOURCE = fs.readFileSync(path.join(SRC, 'usageIndex.ts'), 'utf8');
const REAL = { transcript: NEW_SOURCE, index: INDEX_SOURCE };
const OLD = { transcript: OLD_SOURCE, index: INDEX_SOURCE }; // the pre-t-752 transcript.ts is standalone; the index is unused by it

/** A fresh instance (own cache) of transcript.ts + usageIndex.ts, transpiled beside the real pricing.ts. `source` is the
 *  transcript.ts to load (the pre-t-752 fixture is a standalone one); `indexSource` is the usageIndex.ts (t-753 moved the
 *  parsing and the cache there, so that is where the mutation controls aim). */
function loadTranscript(spec) {
  const { transcript: source, index: indexSource } = spec;
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-t752-'));
  const compile = (src) => ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  }).outputText;
  fs.writeFileSync(path.join(out, 'pricing.js'), compile(PRICING_SOURCE), 'utf8');
  fs.writeFileSync(path.join(out, 'usageIndex.js'), compile(indexSource), 'utf8');
  fs.writeFileSync(path.join(out, 'transcript.js'), compile(source), 'utf8');
  return require(path.join(out, 'transcript.js'));
}

// Count how many times each .jsonl is opened (the parse opens it; a cache hit only stats it).
const realOpenSync = fs.openSync;
const opens = new Map();
fs.openSync = function countingOpenSync(p, ...rest) {
  if (typeof p === 'string' && p.endsWith('.jsonl')) opens.set(p, (opens.get(p) ?? 0) + 1);
  return realOpenSync.call(this, p, ...rest);
};
test.after(() => { fs.openSync = realOpenSync; });

// ── fixture ──────────────────────────────────────────────────────────────────────────────────────
let seed = 752;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const MODELS = ['claude-opus-4-8', 'claude-sonnet-5', 'claude-haiku-4-5', 'weird-model-9', 'claude-opus-4-8[1m]', undefined, 5];

function record(sessionId, over = {}) {
  const usage = {
    input_tokens: Math.floor(rnd() * 5000),
    output_tokens: Math.floor(rnd() * 900),
    cache_read_input_tokens: Math.floor(rnd() * 90000),
    cache_creation_input_tokens: Math.floor(rnd() * 3000)
  };
  if (rnd() < 0.1) delete usage.cache_read_input_tokens; // a missing field counts as 0
  if (rnd() < 0.05) usage.input_tokens = 'lots'; // so does a non-number
  const rec = { type: 'assistant', message: { model: pick(MODELS), usage }, ...over };
  if (sessionId !== undefined) rec.sessionId = sessionId;
  return JSON.stringify(rec);
}
const junk = () => ['not json at all', JSON.stringify({ type: 'user', sessionId: 's-a' }), JSON.stringify({ type: 'assistant', sessionId: 's-a', message: { model: 'claude-opus-4-8' } }), '', '   '];

const SESSIONS = ['s-a', 's-b', 's-c', 's-d', 's-e', 's-f'];
const ASK = [...SESSIONS, 'no-such-session', ''];

function lines(sessionIds, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(record(pick(sessionIds)));
    if (rnd() < 0.15) out.push(pick(junk()));
  }
  return out;
}

/** A project dir shaped like the shared one: files with several sessions interleaved, a file with
 *  session-less and non-string-sessionId records, and one ending in a torn line. */
function makeProject() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-t752-'));
  const { projectDir } = loadTranscript(REAL);
  const dir = projectDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  const w = (name, ls) => fs.writeFileSync(path.join(dir, name), `${ls.join('\n')}\n`);
  w('one.jsonl', lines(['s-a', 's-b'], 60));
  w('two.jsonl', lines(['s-b', 's-c'], 45));
  w('three.jsonl', [
    ...lines(['s-d'], 30),
    record(undefined), record(undefined),
    record(7), record(null), record(''), // non-string / empty sessionId: in the unfiltered sum only
    ...lines(['s-d', 's-a'], 10)
  ]);
  const torn = record('s-e', { message: { model: 'claude-sonnet-5', usage: { input_tokens: 1, output_tokens: 424242 } } });
  fs.writeFileSync(path.join(dir, 'four.jsonl'), `${lines(['s-e', 's-f'], 40).join('\n')}\n${torn.slice(0, 30)}`);
  fs.writeFileSync(path.join(dir, 'not-a-transcript.txt'), 'ignored');
  return { cwd, dir, tornTail: torn.slice(30) };
}

const asks = () => [undefined, ...ASK];
const label = (o) => (o === undefined ? 'unfiltered' : `session ${JSON.stringify(o)}`);

/** The new module against the old one on the same dir: every ask must be deepStrictEqual. */
function assertIdentical(api, oldApi, cwd, what) {
  for (const sid of asks()) {
    const opts = sid === undefined ? {} : { sessionId: sid };
    assert.deepStrictEqual(api.readAgentUsage(cwd, opts), oldApi.readAgentUsage(cwd, opts), `${what}: ${label(sid)} differs from the old code`);
  }
}

// Check 1: cold totals equal the old code's, for every session, an unknown one, '' and unfiltered.
function checkColdIdentical(spec) {
  const { cwd } = makeProject();
  assertIdentical(loadTranscript(spec), loadTranscript(OLD), cwd, 'cold');
}

// Check 2: still equal after appends, a rewrite, a delete and a new file (the incremental path).
function checkIncrementalIdentical(spec) {
  const { cwd, dir, tornTail } = makeProject();
  const api = loadTranscript(spec);
  const oldApi = loadTranscript(OLD);
  assertIdentical(api, oldApi, cwd, 'warm-up');
  fs.appendFileSync(path.join(dir, 'one.jsonl'), `${lines(SESSIONS, 25).join('\n')}\n`);
  fs.appendFileSync(path.join(dir, 'three.jsonl'), `${[record(undefined), record('s-f'), record(9)].join('\n')}\n`);
  assertIdentical(api, oldApi, cwd, 'after appends');
  const beforeTorn = api.readAgentUsage(cwd, { sessionId: 's-e' }).outputTokens;
  fs.appendFileSync(path.join(dir, 'four.jsonl'), `${tornTail}\n`); // the torn line completes
  assertIdentical(api, oldApi, cwd, 'after the torn line completes');
  assert.equal(api.readAgentUsage(cwd, { sessionId: 's-e' }).outputTokens, beforeTorn + 424242, 'the completed line counts exactly once, for its own session');
  fs.writeFileSync(path.join(dir, 'two.jsonl'), `${lines(['s-c'], 5).join('\n')}\n`); // shrinks: full re-parse
  assertIdentical(api, oldApi, cwd, 'after a rewrite');
  fs.rmSync(path.join(dir, 'one.jsonl'));
  fs.writeFileSync(path.join(dir, 'five.jsonl'), `${lines(['s-a', 's-z'], 12).join('\n')}\n`);
  assertIdentical(api, oldApi, cwd, 'after a delete and a new file');
}

// Check 3: each file is opened once however many sessions ask; warm asks open nothing; an append
// re-opens only the file that grew.
function checkParsedOnce(spec) {
  const { cwd, dir } = makeProject();
  const api = loadTranscript(spec);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f));
  opens.clear();
  for (const sid of asks()) api.readAgentUsage(cwd, sid === undefined ? {} : { sessionId: sid });
  for (const f of files) assert.equal(opens.get(f), 1, `${path.basename(f)} was opened ${opens.get(f)} times for ${asks().length} asks, expected 1`);
  opens.clear();
  for (const sid of asks()) api.readAgentUsage(cwd, sid === undefined ? {} : { sessionId: sid });
  assert.equal(opens.size, 0, 'warm asks must not open any file');
  fs.appendFileSync(files[0], `${record('s-a')}\n`);
  opens.clear();
  for (const sid of ['s-a', 's-b', 's-c']) api.readAgentUsage(cwd, { sessionId: sid });
  assert.deepEqual([...opens.keys()], [files[0]], 'an append re-reads only the file that grew');
  assert.equal(opens.get(files[0]), 1, 'and reads it once for all three sessions');
}

test('t-752: cold totals are identical to the old code for every session, an unknown one, "" and unfiltered', () => {
  checkColdIdentical(REAL);
});

test('t-752: totals stay identical through appends, a torn line, a rewrite, a delete and a new file', () => {
  checkIncrementalIdentical(REAL);
});

test('t-752: each transcript file is parsed once however many sessions ask; only a grown file is re-read', () => {
  checkParsedOnce(REAL);
});

test('t-752: the fixture is a fair one (control): several sessions per file, records in no session, real cost', () => {
  const { cwd } = makeProject();
  const api = loadTranscript(REAL);
  const all = api.readAgentUsage(cwd);
  const perSession = SESSIONS.map((s) => api.readAgentUsage(cwd, { sessionId: s }));
  assert.ok(perSession.every((u) => u.outputTokens > 0), 'every session has usage');
  const sum = perSession.reduce((n, u) => n + u.outputTokens, 0);
  assert.ok(all.outputTokens > sum, 'the unfiltered total includes records that belong to no string session');
  assert.ok(all.estimatedCostUsd > 0 && !Number.isInteger(all.estimatedCostUsd), 'a non-integer cost, so a float-order slip would show');
  assert.equal(api.readAgentUsage(cwd, { sessionId: 'no-such-session' }).outputTokens, 0);
});

test('t-752 control: the open counter sees the OLD code re-parse a file once per session filter', () => {
  const { cwd, dir } = makeProject();
  const oldApi = loadTranscript(OLD);
  const one = path.join(dir, 'one.jsonl');
  opens.clear();
  for (const sid of asks()) oldApi.readAgentUsage(cwd, sid === undefined ? {} : { sessionId: sid });
  assert.ok(opens.get(one) >= SESSIONS.length, `old code opened one.jsonl ${opens.get(one)} times; the counter must see the repeat`);
  failsWith(() => checkParsedOnce(OLD), 'was opened');
});

// ── mutation controls: each anchor matches exactly once; each mutant must turn a check red ───────
const replaceOnce = makeReplaceOnce('t752-usage-once mutation controls');

/** The check must fail with ITS OWN assertion message (which the checks above write themselves): a
 *  mutant that merely broke the module (a TypeError, a syntax error) would also "throw", proving nothing. */
function failsWith(fn, marker) {
  let caught;
  try { fn(); } catch (e) { caught = e; }
  assert.ok(caught, `expected the check to fail (${marker})`);
  assert.equal(caught.code, 'ERR_ASSERTION', `the failure must be one of the check's own assertions, got ${caught && caught.name}: ${caught && caught.message}`);
  assert.ok(String(caught.message).includes(marker), `expected the failure to say "${marker}", got: ${caught.message}`);
}

/** A copy of the spec whose usageIndex.ts has one literal replaced (exactly once, or the helper throws by name). */
const mutate = (before, after) => ({ ...REAL, index: replaceOnce(INDEX_SOURCE, before, after) });

test('t-752 control M1: re-parsing a file per filtered read (the old cost) turns "parsed once" red', () => {
  const mutated = mutate(
    '      const entry = this.settle(path.join(dir, file), budget);\n',
    '      if (sessionId) this.entries.delete(path.join(dir, file));\n      const entry = this.settle(path.join(dir, file), budget);\n'
  );
  failsWith(() => checkParsedOnce(mutated), 'was opened');
  checkColdIdentical(mutated); // the totals stay right: only the cost check can see this one
});

test('t-752 control M2: a filtered read returning the whole file turns "identical totals" red', () => {
  const mutated = mutate(
    'const totals = sessionId ? entry.bySession.get(sessionId) : entry.all;',
    'const totals = entry.all;'
  );
  failsWith(() => checkColdIdentical(mutated), 'differs from the old code');
});

test('t-752 control M3: leaving session-less records out of the unfiltered sum turns "identical totals" red', () => {
  const mutated = mutate(
    '    addRecord(entry.all, model, rIn, rOut, rCacheWrite, rCacheRead, cost);\n',
    "    if (typeof rec.sessionId === 'string') addRecord(entry.all, model, rIn, rOut, rCacheWrite, rCacheRead, cost);\n"
  );
  failsWith(() => checkColdIdentical(mutated), 'differs from the old code');
});

test('t-752 control M4: swallowing a torn tail (moving the offset past it) turns "incremental identical" red', () => {
  const mutated = mutate(
    'if (nl < 0) { entry.done = true; break; }',
    'if (nl < 0) { entry.offset = entry.size; entry.done = true; break; }'
  );
  failsWith(() => checkIncrementalIdentical(mutated), 'differs from the old code');
});

test('t-752 control: a mutation whose anchor moved throws by name instead of passing silently', () => {
  assert.throws(() => replaceOnce(INDEX_SOURCE, 'this literal is nowhere in usageIndex.ts', 'x'), /matched 0 times, expected exactly 1/);
});
