'use strict';
/**
 * t-613: MemPalace can print an error and still exit 0. On Nicolás's other machine `mempalace search` printed
 * "Failed to apply logs to the hnsw segment writer" (a ChromaDB HNSW index error) for a whole session with exit
 * code 0, and the app and the agents read that as "search ok, 0 results". memory.ts must settle such a run
 * ok:false with the error text, for search, wake-up and mine; a clean run, and a real "no results" answer, stay ok.
 *
 * The CLI here is a fake executable that prints canned text: never the real mempalace, never a palace.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { MemoryManager, cliErrorLine } = loadTs('src/main/memory.ts');
const HNSW = 'Failed to apply logs to the hnsw segment writer';
const skip = process.platform === 'win32' && 'the fake CLI is a POSIX shell script';

/** A manager whose CLI prints `stdout` / `stderr` and exits `code`. */
function withFakeCli(t, { stdout = '', stderr = '', code = 0 } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't613-'));
  fs.writeFileSync(path.join(home, 'out.txt'), stdout);
  fs.writeFileSync(path.join(home, 'err.txt'), stderr);
  const bin = path.join(home, 'fake-mempalace');
  fs.writeFileSync(bin, `#!/bin/sh\ncat '${home}/out.txt'\ncat '${home}/err.txt' >&2\nexit ${code}\n`, { mode: 0o755 });
  const memory = new MemoryManager(() => home, () => ({ enabled: true, model: 'minilm' }));
  memory.bin = () => bin; // the real one looks mempalace up on PATH
  t.after(() => { memory.stop(); fs.rmSync(home, { recursive: true, force: true }); });
  return { memory, home };
}

test('search: exit 0 with the HNSW error on stderr is a failure carrying that text', { skip }, async (t) => {
  const { memory } = withFakeCli(t, { stderr: `${HNSW}\n` });
  const r = await memory.search('deploy');
  assert.equal(r.ok, false);
  assert.match(r.error, /Failed to apply logs to the hnsw segment writer/);
});

test('search: exit 0 with "Error:" at the start of a stdout line is a failure', { skip }, async (t) => {
  const { memory } = withFakeCli(t, { stdout: `Error: ${HNSW}\n` });
  const r = await memory.search('deploy');
  assert.equal(r.ok, false);
  assert.match(r.error, /^search: Error: Failed to apply logs/);
});

test('wake-up: exit 0 with a Python Traceback is a failure reporting the exception line', { skip }, async (t) => {
  const { memory } = withFakeCli(t, {
    stderr: 'Traceback (most recent call last):\n  File "/x/cli.py", line 9, in main\n'
      + `chromadb.errors.InternalError: ${HNSW}\n`
  });
  const r = await memory.wakeUp();
  assert.equal(r.ok, false);
  assert.match(r.error, /^wake-up: chromadb\.errors\.InternalError: Failed to apply logs/);
});

test('search: exit 0 with clean results stays ok, and the output is passed through', { skip }, async (t) => {
  const stdout = `\n${'='.repeat(60)}\n  Results for: "deploy"\n${'='.repeat(60)}\n\n  [1] god / memory\n`
    + '      Source: memory.md\n      Match:  cosine_sim=0.512  bm25=1.02\n\n      We deploy from main.\n\n'
    + `  ${'-'.repeat(56)}\n\n`;
  const { memory } = withFakeCli(t, { stdout });
  const r = await memory.search('deploy');
  assert.equal(r.ok, true);
  assert.equal(r.output, stdout);
  assert.equal(r.error, undefined);
});

test('search: a real "no results" answer stays ok', { skip }, async (t) => {
  const { memory } = withFakeCli(t, { stdout: '\n  No results found for: "zzz"\n' });
  const r = await memory.search('zzz');
  assert.equal(r.ok, true);
});

test('search: a FOUND memory that quotes the error (indented, on stdout) is a hit, not a failure', { skip }, async (t) => {
  const stdout = '  [1] oscar / memory\n      Source: memory.md\n      Match:  cosine_sim=0.4  bm25=0.8\n\n'
    + '      Search error: quoted in a note, not printed by mempalace\n'
    + `      2026-09-15 mempalace printed "${HNSW}" and still exited 0\n`
    + '      Error: that was the whole session\n';
  const { memory } = withFakeCli(t, { stdout });
  const r = await memory.search('hnsw');
  assert.equal(r.ok, true);
});

test('a benign stderr line (a warning naming hnsw, no error word) does not fail the run', { skip }, async (t) => {
  const { memory } = withFakeCli(t, { stdout: '\n  No results found for: "x"\n', stderr: 'UserWarning: loading the hnsw index from disk\n' });
  const r = await memory.search('x');
  assert.equal(r.ok, true);
});

test('a non-zero exit is still a failure, as before', { skip }, async (t) => {
  const { memory } = withFakeCli(t, { stderr: 'boom\n', code: 1 });
  const r = await memory.search('x');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'boom');
});

test('mine: exit 0 with the error on stderr re-queues the agent, exactly like a non-zero exit', { skip }, async (t) => {
  const { memory, home } = withFakeCli(t, { stderr: `${HNSW}\n` });
  const agentDir = fs.mkdtempSync(path.join(home, 'agent-'));
  memory.lastMined.set('w-x', 123);
  await memory.mineAgent(agentDir, 'w-x');
  assert.equal(memory.lastMined.has('w-x'), false, 'the next tick must mine it again');
});

test('mine: exit 0 with a clean stderr keeps the agent marked as mined', { skip }, async (t) => {
  const { memory, home } = withFakeCli(t, { stderr: '' });
  const agentDir = fs.mkdtempSync(path.join(home, 'agent-'));
  memory.lastMined.set('w-x', 123);
  await memory.mineAgent(agentDir, 'w-x');
  assert.equal(memory.lastMined.get('w-x'), 123);
});

test('cliErrorLine: the explicit signatures, and what stays clean', () => {
  assert.equal(cliErrorLine('', `${HNSW}\n`), HNSW);
  assert.equal(cliErrorLine('', `[chroma] ERROR hnsw segment writer failed\n`), '[chroma] ERROR hnsw segment writer failed');
  assert.equal(cliErrorLine('Error: palace locked\n', ''), 'Error: palace locked');
  assert.equal(cliErrorLine('Traceback (most recent call last):\nValueError: bad\n', ''), 'ValueError: bad');
  assert.equal(cliErrorLine('      Error: quoted inside a found memory (6 spaces: content)\n', ''), null);
  assert.equal(cliErrorLine('\tError: tab-indented content\n', ''), null);
  assert.equal(cliErrorLine('  Error: palace locked\n', ''), 'Error: palace locked');
  assert.equal(cliErrorLine('\n  Search error: boom\n', ''), 'Search error: boom');
  assert.equal(cliErrorLine('Retrieval error: collection gone\n', ''), 'Retrieval error: collection gone');
  assert.equal(cliErrorLine(`  - # note: "${HNSW}" and Error: x\n`, ''), null, 'a wake-up bullet that quotes the error');
  assert.equal(cliErrorLine('', 'ERROR:chromadb.telemetry.product.posthog:Failed to send telemetry event\n'), null);
  assert.equal(cliErrorLine('No results found.\n', ''), null);
  assert.equal(cliErrorLine('', 'UserWarning: loading the hnsw index\n'), null);
  assert.equal(cliErrorLine('', ''), null);
});

// ── The REAL layouts, from mempalace 3.9.0 ──
// Captured 2026-09-15 on a throwaway palace (a fake agent whose memory.md quotes the HNSW error and has a line
// starting "Error:"). Found memory text is indented; "No results found for:" is an indented stdout line (exit 0);
// wake-up prints its headings flush-left and the memories as indented bullets; mine's notices and the embedding
// model's download progress go to stderr. None of them is an error, and cliErrorLine must say so.
const REAL_HIT = [
  '',
  '============================================================',
  '  Results for: "hnsw segment writer"',
  '============================================================',
  '',
  '  [1] w-x / general',
  '      Source: memory.md',
  '      Match:  cosine_sim=0.471  bm25=0.863',
  '',
  '      # w-x memory',
  `      - 2026-09-15 incident: mempalace printed "${HNSW}" for a whole session and still exited 0.`,
  '      Error: this line starts with Error on purpose, to see how a found memory line is printed.',
  '      - We deploy from main with the ff-only rule.',
  '',
  '  --------------------------------------------------------',
  ''
].join('\n');
const REAL_MISS = '\n  No results found for: "zebra quantum banana kaleidoscope"\n';
const REAL_WAKE = [
  'Wake-up text (~81 tokens):',
  '==================================================',
  '## L0 — IDENTITY',
  'No identity configured. Create ~/.mempalace/identity.txt',
  '',
  '## L1 — ESSENTIAL STORY',
  '',
  '[general]',
  `  - # w-x memory - 2026-09-15 incident: mempalace printed "${HNSW}" for a whole session and still exited 0. Error: this line starts with Error on purpose`,
  ''
].join('\n');
const REAL_MINE_STDERR = "  No mempalace.yaml found in /tmp/t613-real/agents/w-x — using auto-detected defaults (wing='w_x'). "
  + 'Directories with the same basename will share a wing; add mempalace.yaml to disambiguate.\n'
  + '/tmp/t613-real/home/.cache/chroma/onnx_models/all-MiniLM-L6-v2/onnx.tar.gz:   0%|          | 0.00/79.3M [00:00<?, ?iB/s]\n';

test('real 3.9.0: a search hit that quotes the error (and a found line starting "Error:") stays ok', { skip }, async (t) => {
  const { memory } = withFakeCli(t, { stdout: REAL_HIT });
  const r = await memory.search('hnsw segment writer');
  assert.equal(r.ok, true);
  assert.equal(r.output, REAL_HIT);
});

test('real 3.9.0: the "No results found for:" answer stays ok', { skip }, async (t) => {
  const { memory } = withFakeCli(t, { stdout: REAL_MISS });
  const r = await memory.search('zebra quantum banana kaleidoscope');
  assert.equal(r.ok, true);
  assert.equal(r.output, REAL_MISS);
});

test('real 3.9.0: a wake-up digest that quotes the error stays ok', { skip }, async (t) => {
  const { memory } = withFakeCli(t, { stdout: REAL_WAKE });
  const r = await memory.wakeUp();
  assert.equal(r.ok, true);
});

test('real 3.9.0: mine\'s stderr notices and download progress are not a failure (the agent stays mined)', { skip }, async (t) => {
  const { memory, home } = withFakeCli(t, { stderr: REAL_MINE_STDERR });
  const agentDir = fs.mkdtempSync(path.join(home, 'agent-'));
  memory.lastMined.set('w-x', 123);
  await memory.mineAgent(agentDir, 'w-x');
  assert.equal(memory.lastMined.get('w-x'), 123);
});

test('real 3.9.0: the same hit with the HNSW error on stderr is a failure', { skip }, async (t) => {
  const { memory } = withFakeCli(t, { stdout: REAL_HIT, stderr: `${HNSW}\n` });
  const r = await memory.search('hnsw segment writer');
  assert.equal(r.ok, false);
  assert.match(r.error, /^search: Failed to apply logs to the hnsw segment writer/);
  assert.equal(r.output, REAL_HIT, 'the results are still passed through');
});

// ── The real 3.9.0 ERROR shapes (Kelly's gate: mempalace speaks at 2 spaces on stdout) ──
test('real 3.9.0: exit 0 with "  Search error: <the HNSW error>" on stdout is a failure carrying that text', { skip }, async (t) => {
  const { memory } = withFakeCli(t, { stdout: `\n  Search error: ${HNSW}\n` });
  const r = await memory.search('deploy');
  assert.equal(r.ok, false);
  assert.equal(r.error, `search: Search error: ${HNSW}`);
});

test('real 3.9.0: exit 0 with "  Search error: <any other error>" is a failure too', { skip }, async (t) => {
  const { memory } = withFakeCli(t, { stdout: '\n  Search error: Collection [x] does not exist\n' });
  const r = await memory.search('deploy');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'search: Search error: Collection [x] does not exist');
});

test('real 3.9.0: exit 0 with the bare exception "  <the HNSW error>" (searcher.py:688) is a failure', { skip }, async (t) => {
  const { memory } = withFakeCli(t, { stdout: `\n  ${HNSW}\n` });
  const r = await memory.search('deploy');
  assert.equal(r.ok, false);
  assert.equal(r.error, `search: ${HNSW}`);
});

test('real 3.9.0: wake-up exit 0 with "Retrieval error: …" is a failure', { skip }, async (t) => {
  const { memory } = withFakeCli(t, { stdout: `Retrieval error: ${HNSW}\n` });
  const r = await memory.wakeUp();
  assert.equal(r.ok, false);
  assert.equal(r.error, `wake-up: Retrieval error: ${HNSW}`);
});

test('a non-zero exit with an empty stderr reports mempalace\'s own stdout reason', { skip }, async (t) => {
  const { memory } = withFakeCli(t, { stdout: `\n  Search error: ${HNSW}\n`, code: 1 });
  const r = await memory.search('deploy');
  assert.equal(r.ok, false);
  assert.equal(r.error, `Search error: ${HNSW}`);
});
