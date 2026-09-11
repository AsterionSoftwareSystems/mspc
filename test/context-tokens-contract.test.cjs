'use strict';

/**
 * `readContextTokens` is the reader behind the `ctx NN%` gauge for any provider
 * that has no `Status` event: the renderer's transcript poll calls it with
 * whatever path arrived as `transcript_path` on a hook payload.
 *
 * THE TRAP THIS FILE EXISTS TO PIN. It does not read "a transcript" — it reads a
 * CLAUDE CODE-SHAPED JSONL: scanning from the end for a record with
 * `type === 'assistant'` and summing `message.usage.{input_tokens, output_tokens,
 * cache_creation_input_tokens, cache_read_input_tokens}`. Any other shape returns
 * `null` — with NO exception and NO log. Nothing anywhere says so.
 *
 * That silence is the danger. A perfectly reasonable "fix" — forward
 * `transcript_path` from another engine's shim, one line, the way antigravity
 * already does — compiles, ships, looks done, and produces exactly nothing if
 * that engine writes its transcript in its own format. An invisible fix on top of
 * an invisible failure is indistinguishable from having done nothing, except for
 * the confidence it creates. A card to do that to four bridges at once was
 * written and withdrawn; this test is what would have caught it.
 *
 * WHAT THIS DOES NOT PROVE: what any given CLI actually writes. That needs the
 * engine running. What it does prove is the shape of the contract they have to
 * meet, so the next person meets it deliberately instead of by luck.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { readContextTokens } = loadTs('src/main/transcript.ts');

const WRONG_SHAPE =
  'forwarding `transcript_path` is not enough: the file has to be Claude-shaped JSONL '
  + '(a `type:"assistant"` record whose `message.usage` carries the token counts) or this '
  + 'returns null WITHOUT throwing and WITHOUT logging — the gauge just stays empty and '
  + 'nothing anywhere says why';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-contract-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return (name, content) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, content, 'utf8');
    return p;
  };
}

const claudeRecord = (usage) => JSON.stringify({ type: 'assistant', message: { usage } });

test('the shape it DOES read: a Claude-shaped assistant record, all four counters summed', (t) => {
  const write = tmp(t);
  const file = write('ok.jsonl', claudeRecord({
    input_tokens: 1000, output_tokens: 200,
    cache_creation_input_tokens: 50, cache_read_input_tokens: 7
  }));
  assert.equal(readContextTokens(file), 1257, 'cache counters are part of the context, not extras');
});

test('it scans from the END — the newest reading wins', (t) => {
  const write = tmp(t);
  const file = write('multi.jsonl', [
    claudeRecord({ input_tokens: 10 }),
    claudeRecord({ input_tokens: 70 })
  ].join('\n'));
  assert.equal(readContextTokens(file), 70, 'an old record must not mask the current context size');
});

test('ANOTHER ENGINE\'S OWN FORMAT reads as null — this is the whole trap', (t) => {
  const write = tmp(t);
  // The OpenAI-style shape any non-Claude CLI would plausibly write. It has the
  // tokens. It is valid JSONL. It says "assistant". It still returns null.
  const openai = write('openai.jsonl', JSON.stringify({
    role: 'assistant', usage: { prompt_tokens: 1000, completion_tokens: 200 }
  }));
  assert.equal(readContextTokens(openai), null, WRONG_SHAPE);

  // Right key, wrong record type.
  const wrongType = write('user.jsonl', JSON.stringify({
    type: 'user', message: { usage: { input_tokens: 999 } }
  }));
  assert.equal(readContextTokens(wrongType), null, WRONG_SHAPE);

  // Claude-shaped record, but the usage block never arrived.
  const noUsage = write('no-usage.jsonl', JSON.stringify({ type: 'assistant', message: {} }));
  assert.equal(readContextTokens(noUsage), null, WRONG_SHAPE);

  // Passes the `type` gate and STILL reads null: the counters must live under
  // `message.usage`, not at the top level. Without this case the test above
  // would be passing for the wrong reason — the type gate rejecting the fixture
  // before the usage lookup is ever reached — and a loosened usage lookup would
  // slip through unnoticed. It did, once, until a control said so.
  const flatUsage = write('flat-usage.jsonl', JSON.stringify({
    type: 'assistant', usage: { prompt_tokens: 1000, completion_tokens: 200 }
  }));
  assert.equal(readContextTokens(flatUsage), null, WRONG_SHAPE);
});

test('THE WORST CASE: right envelope, wrong counter NAMES, and it reads 0 — not null', (t) => {
  const write = tmp(t);
  // A record that clears every gate and whose usage block holds OpenAI's key
  // names. num() coerces each missing Claude key to 0, so the sum is 0 — a
  // SUCCESSFUL reading of an empty context. Downstream that is not "no data",
  // it is a gauge pinned at 0% forever, which reads as "this agent has plenty of
  // room" — the most confident possible way to be wrong.
  const file = write('oai-keys.jsonl', JSON.stringify({
    type: 'assistant', message: { usage: { prompt_tokens: 1000, completion_tokens: 200 } }
  }));
  assert.equal(
    readContextTokens(file), 0,
    'a usage block with the wrong key names does NOT fail — it reports zero context used'
  );
});

test('a file that is not JSONL at all reads as null, not as an error', (t) => {
  const write = tmp(t);
  // A JSON ARRAY is the most likely near-miss: same data, one line per element is
  // exactly what JSONL is NOT.
  const arr = write('array.json', JSON.stringify([claudeRecord({ input_tokens: 1000 })]));
  assert.equal(readContextTokens(arr), null, WRONG_SHAPE);
  assert.equal(readContextTokens(write('notes.md', '# session log\nnothing machine readable\n')), null, WRONG_SHAPE);
  assert.equal(readContextTokens(write('empty.jsonl', '')), null, 'an empty transcript is no reading, not zero');
});

test('a missing path or a directory reads as null — the caller cannot tell them apart', (t) => {
  const write = tmp(t);
  const dir = path.dirname(write('anchor', 'x'));
  assert.equal(readContextTokens(path.join(dir, 'does-not-exist.jsonl')), null);
  assert.equal(readContextTokens(dir), null, 'a path that is a directory is also just null');
});

test('an EMPTY usage block reads 0, not null — a real reading of zero', (t) => {
  const write = tmp(t);
  // Worth pinning because 0 and null are different downstream: null means "no
  // reading at all" and the gauge shows nothing, 0 means "measured, empty" and
  // the gauge shows 0%. A record with a usage block but no counters lands on 0.
  assert.equal(readContextTokens(write('zero.jsonl', claudeRecord({}))), 0);
});

test('EVERY failure is SILENT: no throw, no console output', (t) => {
  const write = tmp(t);
  const seen = [];
  const real = { log: console.log, warn: console.warn, error: console.error };
  console.log = (...a) => seen.push(['log', ...a]);
  console.warn = (...a) => seen.push(['warn', ...a]);
  console.error = (...a) => seen.push(['error', ...a]);
  try {
    for (const [name, body] of [
      ['openai.jsonl', JSON.stringify({ role: 'assistant', usage: { prompt_tokens: 1 } })],
      ['notes.md', 'not json'],
      ['empty.jsonl', '']
    ]) {
      assert.doesNotThrow(() => readContextTokens(write(name, body)), `${name} must not throw`);
    }
    assert.doesNotThrow(() => readContextTokens('/definitely/not/here.jsonl'));
  } finally {
    Object.assign(console, real);
  }
  assert.deepEqual(seen, [],
    'the silence is the hazard: a wrong-format transcript produces no exception and no log line, '
    + 'so a bridge that forwards the wrong file looks exactly like one that works');
});
