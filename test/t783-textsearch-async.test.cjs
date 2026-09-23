'use strict';

/**
 * t-783 — the hive full-text search must not read the hive synchronously on the main
 * thread, and must return exactly what it returned before it stopped doing so.
 *
 * The card is a performance card, so it has two halves and they pull against each other:
 *
 *   1. THE COST MOVED. The reads are async and sequential, so the main thread is free
 *      while the bytes come off disk and only ONE file is resident at a time. The event
 *      loop turning during a search is the observable form of "every other window is not
 *      frozen"; the concurrency ceiling is the observable form of "one file at a time".
 *   2. NOTHING ELSE MOVED. A refactor that also changes which lines come back cannot
 *      prove it changed the cost, because there is no longer a fixed thing to compare.
 *      So the pre-t-783 algorithm is transcribed verbatim below and run as an ORACLE
 *      over a corpus built to hit its edges: the 3-hit-per-file cap, a match on the very
 *      first and very last line, a file with no trailing newline, CRLF, a line long
 *      enough that the +-40 char context has to clamp, and a file that matches nothing.
 *
 * The failure paths are PRODUCED, not stubbed: a real ENOENT (a missing memory.md, which
 * the old code skipped with existsSync) and a real EACCES (a memory.md with its read bit
 * taken off). A search over a hive where one agent directory is unreadable must still
 * return the other agents' hits — the old code's `existsSync` would have let the EACCES
 * escape as a rejected invoke, which is the silent-search failure this also closes.
 *
 * The deps used here are the SAME ONES index.ts wires (node:fs/promises, not a re-created
 * fake) — t-778: a harness that rebuilds the environment of the code under test goes stale
 * without ever failing.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { hiveTextSearch, scanText } = loadTs('src/main/hiveTextSearch.ts');

/** The deps index.ts wires, verbatim in shape. */
const realDeps = (root) => ({
  listAgents: () => fsp.readdir(path.join(root, 'agents')).catch(() => []),
  readText: (p) => fsp.readFile(p, 'utf8').catch(() => null)
});

/**
 * The pre-t-783 handler body, transcribed. This is the oracle: whatever it returns for a
 * corpus, the new module must return the same, or the performance claim is being bought
 * with a behaviour change nobody asked for.
 */
function legacySearch(root, query) {
  if (typeof query !== 'string' || !query.trim()) return { ok: false, results: [] };
  if (!root) return { ok: false, results: [] };
  const q = query.toLowerCase();
  const results = [];
  const targets = [
    { path: path.join(root, 'board.md'), source: 'board.md' },
    { path: path.join(root, 'tasks.json'), source: 'tasks.json' }
  ];
  const agentsDir = path.join(root, 'agents');
  if (fs.existsSync(agentsDir)) {
    for (const id of fs.readdirSync(agentsDir)) {
      targets.push({ path: path.join(agentsDir, id, 'memory.md'), source: `${id}/memory.md` });
    }
  }
  for (const t of targets) {
    if (!fs.existsSync(t.path)) continue;
    let hits = 0;
    for (const line of fs.readFileSync(t.path, 'utf8').split('\n')) {
      if (hits >= 3) break;
      const idx = line.toLowerCase().indexOf(q);
      if (idx === -1) continue;
      results.push({ source: t.source, excerpt: line.slice(Math.max(0, idx - 40), idx + q.length + 40).trim() });
      hits++;
    }
  }
  return { ok: true, results };
}

const bySource = (rs) => [...rs].sort((a, b) => (a.source + '\u0000' + a.excerpt).localeCompare(b.source + '\u0000' + b.excerpt));

/** A hive laid out the way the real one is, with every edge the oracle can see. */
function makeHive() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't783-'));
  fs.writeFileSync(path.join(root, 'board.md'), [
    'paper is the first line of the board',
    'nothing here',
    'the PAPER order came in uppercase'
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'tasks.json'), JSON.stringify({ tasks: [{ id: 't-1', title: 'paper reams' }] }));
  const agent = (id, body) => {
    fs.mkdirSync(path.join(root, 'agents', id), { recursive: true });
    fs.writeFileSync(path.join(root, 'agents', id, 'memory.md'), body);
  };
  // More than the 3-hit cap, so the cap itself is compared, not just the hits.
  agent('dwight', Array.from({ length: 7 }, (_, i) => `line ${i} sells paper today`).join('\n'));
  // No trailing newline, and the match is on that last line.
  agent('jim', 'first line\nsecond line\nthe last line mentions paper');
  // CRLF, plus a line long enough that the +-40 context must clamp at both ends.
  agent('pam', ['alpha\r', `${'x'.repeat(200)} paper ${'y'.repeat(200)}\r`, 'omega'].join('\n'));
  // Matches nothing at all.
  agent('kevin', 'cookies\nchili\n');
  // Directory with no memory.md: a real ENOENT on the read.
  fs.mkdirSync(path.join(root, 'agents', 'ghost'), { recursive: true });
  return root;
}

test('t-783: same results as the synchronous implementation it replaced', async () => {
  const root = makeHive();
  for (const q of ['paper', 'PAPER', 'the', 'xy', 'cookies', 'no-such-token']) {
    const got = await hiveTextSearch(realDeps(root), root, q);
    const want = legacySearch(root, q);
    assert.equal(got.ok, want.ok, q);
    assert.deepEqual(bySource(got.results), bySource(want.results), `results differ for ${JSON.stringify(q)}`);
  }
  // Parity is order-insensitive above (readdir order is the filesystem's), so the part of
  // the order this module DOES fix is asserted on its own.
  const { results } = await hiveTextSearch(realDeps(root), root, 'paper');
  assert.equal(results[0].source, 'board.md');
  assert.ok(results.some((r) => r.source === 'tasks.json'));
  assert.equal(results.filter((r) => r.source === 'dwight/memory.md').length, 3, '3-hit cap per file');
});

test('t-783: rejected inputs answer { ok: false } without touching the disk', async () => {
  const deps = { listAgents: async () => { throw new Error('listAgents must not run'); }, readText: async () => { throw new Error('readText must not run'); } };
  for (const bad of ['', '   ', null, undefined, 42, {}]) {
    assert.deepEqual(await hiveTextSearch(deps, '/some/root', bad), { ok: false, results: [] }, String(bad));
  }
  assert.deepEqual(await hiveTextSearch(deps, null, 'paper'), { ok: false, results: [] }, 'no hive root');
});

test('t-783: an unreadable agent file is skipped, not a failed search', async () => {
  const root = makeHive();
  const sealed = path.join(root, 'agents', 'toby', 'memory.md');
  fs.mkdirSync(path.dirname(sealed), { recursive: true });
  fs.writeFileSync(sealed, 'toby also sells paper');
  fs.chmodSync(sealed, 0o000);
  try {
    // Positive control first: with the bit on, toby's hit is there.
    fs.chmodSync(sealed, 0o644);
    const open = await hiveTextSearch(realDeps(root), root, 'paper');
    assert.ok(open.results.some((r) => r.source === 'toby/memory.md'), 'control: readable toby matches');

    fs.chmodSync(sealed, 0o000);
    if (fs.existsSync(sealed) && (() => { try { fs.readFileSync(sealed); return true; } catch { return false; } })()) {
      return; // running as root: the EACCES cannot be produced, so assert nothing.
    }
    const got = await hiveTextSearch(realDeps(root), root, 'paper');
    assert.equal(got.ok, true, 'the search still answers');
    assert.ok(!got.results.some((r) => r.source === 'toby/memory.md'), 'the unreadable file contributes nothing');
    assert.ok(got.results.some((r) => r.source === 'dwight/memory.md'), 'the other agents still do');
  } finally {
    fs.chmodSync(sealed, 0o644);
  }
});

test('t-783: a hive with no agents/ directory searches the board and the ledger', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't783-bare-'));
  fs.writeFileSync(path.join(root, 'board.md'), 'paper');
  const got = await hiveTextSearch(realDeps(root), root, 'paper');
  assert.deepEqual(got, { ok: true, results: [{ source: 'board.md', excerpt: 'paper' }] });
});

test('t-783: the reads are one at a time — never a fan-out over the whole hive', async () => {
  const root = makeHive();
  let live = 0;
  let peak = 0;
  const deps = {
    listAgents: () => fsp.readdir(path.join(root, 'agents')).catch(() => []),
    readText: async (p) => {
      live++;
      peak = Math.max(peak, live);
      await new Promise((r) => setImmediate(r));
      try { return await fsp.readFile(p, 'utf8'); } catch { return null; } finally { live--; }
    }
  };
  const got = await hiveTextSearch(deps, root, 'paper');
  assert.ok(got.results.length > 0, 'the corpus matched');
  assert.equal(peak, 1, `at most one file resident at a time (peak was ${peak})`);
});

test('t-783: the event loop keeps turning while the hive is being searched', async () => {
  const root = makeHive();
  let turns = 0;
  const tick = () => { turns++; timer = setImmediate(tick); };
  let timer = setImmediate(tick);
  const got = await hiveTextSearch(realDeps(root), root, 'paper');
  clearImmediate(timer);
  assert.ok(got.results.length > 0, 'the corpus matched');
  // A synchronous readFileSync pass over the same corpus yields nothing to the loop
  // between the call and its return: this is the frozen-windows regression, in a number.
  assert.ok(turns >= 2, `other work ran during the search (turns=${turns})`);
});

test('t-783: scanText keeps the excerpt inside its own line', () => {
  assert.deepEqual(scanText('a\nbb paper cc\nd', 'paper', 's'), [{ source: 's', excerpt: 'bb paper cc' }]);
  // Context is clamped to the line, never bleeding into the neighbours.
  const long = `${'x'.repeat(100)}paper${'y'.repeat(100)}`;
  assert.deepEqual(scanText(`head\n${long}\ntail`, 'paper', 's'), [{ source: 's', excerpt: `${'x'.repeat(40)}paper${'y'.repeat(40)}` }]);
  // One excerpt per matching line, even when the line matches twice.
  assert.deepEqual(scanText('paper and paper', 'paper', 's'), [{ source: 's', excerpt: 'paper and paper' }]);
  // The cap is per file, counted in lines.
  assert.equal(scanText('paper\npaper\npaper\npaper\npaper', 'paper', 's').length, 3);
  assert.deepEqual(scanText('', 'paper', 's'), []);
});
