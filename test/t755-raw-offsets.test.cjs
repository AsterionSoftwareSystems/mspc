'use strict';

/**
 * t-755 FU1 (Oscar's t-753 review): the one regime where the new usage index differs from the old code, MEASURED.
 *
 * t-753 moved the parse offset from `Buffer.byteLength(decodedText)` to raw bytes. They agree on valid UTF-8 (the
 * oracle in test/t753-usage-index.test.cjs covers that hard) and disagree after an INVALID byte: it decodes to U+FFFD,
 * which re-encodes to 3 bytes, so the old offset overshoots by 2 for each stray byte, and the next tail read starts
 * inside the next appended line, which then fails JSON.parse and is lost.
 *
 * Fixture: a transcript with a line holding a stray 0xFF (still valid JSON once decoded, so BOTH implementations count
 * that record), read warm, then extended with three more records. Expected totals are the arithmetic sum, written down
 * here, not taken from either implementation. The old module (test/fixtures/t752-transcript-before.ts) is run only to
 * show the bug is real and to pin its exact size (it loses the first record appended after the stray byte).
 *
 * Controls: a mutant of usageIndex.ts that goes back to `Buffer.byteLength(decoded)` must fail this test with its own
 * message, on the sync path and on the sliced one. t-756: that is checked one regime at a time (REGIMES / checkOneRegime)
 * and each failure must name ITS OWN regime, because a for-loop of assertions stops at the first one and would leave the
 * sliced path an unchecked member of the set -- true, but never measured.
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
const PRICING_SOURCE = fs.readFileSync(path.join(SRC, 'pricing.ts'), 'utf8');
const INDEX_SOURCE = fs.readFileSync(path.join(SRC, 'usageIndex.ts'), 'utf8');
const OLD_SOURCE = fs.readFileSync(path.join(__dirname, 'fixtures', 't752-transcript-before.ts'), 'utf8');
const compile = (src) => ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;

function load(name, source) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-t755-`));
  fs.writeFileSync(path.join(out, 'pricing.js'), compile(PRICING_SOURCE), 'utf8');
  fs.writeFileSync(path.join(out, `${name}.js`), compile(source), 'utf8');
  return require(path.join(out, `${name}.js`));
}

const rec = (output, text = 'ok') => `{"type":"assistant","sessionId":"s1","text":"${text}","message":{"model":"claude-haiku-4-5","usage":{"input_tokens":1,"output_tokens":${output},"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}`;
const bytes = (...parts) => Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p, 'utf8'))));

// Records and their outputs: 10 (before), 20 (holds the stray byte), then 100, 200, 400 appended afterwards.
const HEAD = bytes(rec(10), '\n', '{"type":"assistant","sessionId":"s1","text":"bad', Buffer.from([0xff]), 'byte","message":{"model":"claude-haiku-4-5","usage":{"input_tokens":1,"output_tokens":20,"cache_read_input_tokens":0,"cache_creation_input_tokens":0}}}\n');
const APPENDED = bytes(rec(100), '\n', rec(200), '\n', rec(400), '\n');
const EXPECTED = 10 + 20 + 100 + 200 + 400;

function scenario(indexSource, opts = {}) {
  const { UsageIndex } = load('usageIndex', indexSource);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-t755-'));
  const file = path.join(dir, 's1.jsonl');
  fs.writeFileSync(file, HEAD);
  const timers = [];
  const idx = new UsageIndex({ setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {}, ...opts });
  const drain = () => { while (timers.length) timers.shift().fn(); };
  const total = () => idx.read(dir, ['s1.jsonl']).totals.outputTokens;
  total();
  drain();
  assert.equal(total(), 10 + 20, 'the record holding the stray byte is counted (it is valid JSON once decoded)');
  fs.appendFileSync(file, APPENDED);
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(file, future, future);
  total();
  drain();
  return { got: total(), dir };
}

// t-756: the two regimes live in a named list so the mutation control can demand red in EACH of them ALONE. A control that
// only calls checkRawOffsets() proves the first regime the loop reaches and nothing about the second: the loop stops at the
// first failed assertion, so `parsed in 16-byte slices` was never a checked member, only a member of the set.
const REGIMES = [['read in one go', {}], ['parsed in 16-byte slices', { syncBudgetBytes: 1, sliceBytes: 16 }]];

function checkOneRegime(indexSource, [label, opts]) {
  const { got } = scenario(indexSource, opts);
  assert.equal(got, EXPECTED, `${label}: after a stray 0xFF and three appended records the total is ${got}, expected ${EXPECTED} (an offset that drifts loses records)`);
}

function checkRawOffsets(indexSource) {
  for (const regime of REGIMES) checkOneRegime(indexSource, regime);
}

test('t-755: a stray 0xFF does not shift the parse offset, so records appended after it are all counted (sync and 16-byte slices)', () => {
  checkRawOffsets(INDEX_SOURCE);
});

test('t-755 control: the OLD code really does lose the first record appended after the stray byte (the bug this fixes, measured)', () => {
  const old = load('transcript', OLD_SOURCE);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cwd-t755-'));
  const dir = old.projectDir(cwd);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 's1.jsonl');
  fs.writeFileSync(file, HEAD);
  assert.equal(old.readAgentUsage(cwd).outputTokens, 30, 'the old code counts the stray-byte record too');
  fs.appendFileSync(file, APPENDED);
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(file, future, future);
  const got = old.readAgentUsage(cwd).outputTokens;
  assert.equal(got, EXPECTED - 100, `the old incremental read totals ${got}: it overshoots by 2 bytes and loses the first appended record (100), so ${EXPECTED - 100} is what it must show`);
  // A from-scratch read of the same final file is right, which is why the oracle in t753 never saw this.
  const fresh = load('transcript', OLD_SOURCE);
  assert.equal(fresh.readAgentUsage(cwd).outputTokens, EXPECTED, 'a cold old read of the final file is correct: only the incremental path drifts');
});

const replaceOnce = makeReplaceOnce('t755-raw-offsets mutation controls');

function failsWith(fn, marker) {
  let caught;
  try { fn(); } catch (e) { caught = e; }
  assert.ok(caught, `expected the check to fail (${marker})`);
  assert.equal(caught.code, 'ERR_ASSERTION', `the failure must be one of the check's own assertions, got ${caught && caught.name}: ${caught && caught.message}`);
  assert.ok(String(caught.message).includes(marker), `expected the failure to say "${marker}", got: ${caught.message}`);
}

test('t-755 control: going back to Buffer.byteLength(decoded) offsets turns the raw-offset check red', () => {
  const mutated = replaceOnce(
    INDEX_SOURCE,
    "      parseUsageLines(buf.toString('utf8', 0, nl + 1), entry);\n      entry.offset += nl + 1;\n",
    "      const decoded = buf.toString('utf8', 0, nl + 1);\n      parseUsageLines(decoded, entry);\n      entry.offset += Buffer.byteLength(decoded, 'utf8');\n"
  );
  for (const regime of REGIMES) {
    // the marker is the regime's own label, so a red from the OTHER regime cannot stand in for this one
    failsWith(() => checkOneRegime(mutated, regime), `${regime[0]}: after a stray 0xFF`);
  }
});
