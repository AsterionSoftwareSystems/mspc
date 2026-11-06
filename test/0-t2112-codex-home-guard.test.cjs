'use strict';
/**
 * t-2112 guard: the suite must never grow the operator's real ~/.codex/{sessions,archived_sessions}/
 * munder-difflin. Five tests used to (a codex ensureAgent() with the real HOME, see
 * research/munder-difflin/t-2112-codex-home-dwight.md), leaving one empty dir per run: 6711 by
 * 2026-11-05.
 *
 * How: this file is named to sort FIRST in `node --test test/*.test.cjs`, so it snapshots the scan
 * roots at the start of the suite. It then waits until the runner has no other file process left
 * (helpers/codex-home-guard.cjs waitForQuiet) and compares. A new hive-id entry means some test in
 * this run reached HiveManager.exposeCodexDataDir without a decoy HOME (helpers/decoy-home.cjs).
 * The failure names the agent ids, which point at the test (pam-1, toby, cody-1, ...).
 *
 * Run alone (or where the runner's children cannot be listed: Windows, no pgrep) it compares at
 * once and covers only itself; it says so with a diagnostic rather than pretending.
 * Limitation, said rather than hidden: a non-suite process on the same machine that leaks into the
 * same HOME during the run is also reported (it is a real leak, just not necessarily this suite's).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { snapshot, grownEntries, waitForQuiet, scanRoot } = require('./helpers/codex-home-guard.cjs');

const HOME = os.homedir();
const BEFORE = snapshot(HOME); // at load: the start of the suite

test('t-2112 guard: the suite adds nothing under ~/.codex/*/munder-difflin', { timeout: 6 * 60 * 60 * 1000 }, async (t) => {
  const underRunner = Boolean(process.env.NODE_TEST_CONTEXT);
  const waited = underRunner ? await waitForQuiet() : false;
  if (!waited) t.diagnostic('compared without waiting for the rest of the suite (not under the node --test runner, or its children cannot be listed here)');
  const grown = grownEntries(BEFORE, snapshot(HOME));
  assert.deepEqual(grown, [],
    `this run created ${grown.length} entr${grown.length === 1 ? 'y' : 'ies'} under ${scanRoot(HOME, '*')}: ` +
    `a test reached HiveManager.exposeCodexDataDir with the real HOME. Wrap it in test/helpers/decoy-home.cjs. ` +
    `New: ${grown.slice(0, 10).join(' ')}`);
});

// ── the guard's own logic, executed against a fake home ────────────────────────────

function fakeHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2112-guard-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

test('t-2112 guard logic: a new hive-id dir in either kind is reported with its agent ids', (t) => {
  const home = fakeHome(t);
  const before = snapshot(home);
  assert.equal(before.size, 0, 'missing scan roots are an empty snapshot, not an error');
  fs.mkdirSync(path.join(scanRoot(home, 'sessions'), 'abc123def456', 'pam-1'), { recursive: true });
  fs.mkdirSync(path.join(scanRoot(home, 'archived_sessions'), 'abc123def456', 'pam-1'), { recursive: true });
  assert.deepEqual(grownEntries(before, snapshot(home)),
    ['archived_sessions/abc123def456/{pam-1}', 'sessions/abc123def456/{pam-1}']);
});

test('t-2112 guard logic: what is NOT a leak (pre-existing hive ids, a real agent added to one, Codex\'s own dated dirs)', (t) => {
  const home = fakeHome(t);
  fs.mkdirSync(path.join(scanRoot(home, 'sessions'), 'realhive0001', 'toby-mu5rfngz'), { recursive: true });
  const before = snapshot(home);
  fs.mkdirSync(path.join(scanRoot(home, 'sessions'), 'realhive0001', 'ryan-mu5rdo0z'));
  fs.mkdirSync(path.join(home, '.codex', 'sessions', '2026', '11', '06'), { recursive: true });
  assert.deepEqual(grownEntries(before, snapshot(home)), []);
});

test('t-2112 guard logic: waitForQuiet waits for a STABLE empty runner, and gives up honestly when it cannot tell', async () => {
  const seq = [[11, 12], [12], [], [13], [], [], [], [], [], [], [], []];
  let calls = 0;
  const done = await waitForQuiet({ siblings: () => seq[Math.min(calls++, seq.length - 1)], intervalMs: 1, stableMs: 3, sleep: async () => {} });
  assert.equal(done, true);
  // The empty poll at index 2 is followed by a new file (13): the wait must NOT end there.
  assert.ok(calls >= 8, `ended after ${calls} polls, before the runner was stably empty`);
  assert.equal(await waitForQuiet({ siblings: () => null, sleep: async () => {} }), false);
});

test('t-2112 decoy-home helper: os.homedir() reports the decoy, and restore() puts HOME back and removes it', () => {
  const { useDecoyHome } = require('./helpers/decoy-home.cjs');
  const realHome = os.homedir();
  const savedHome = process.env.HOME;
  const d = useDecoyHome('t2112-selftest-');
  try {
    assert.notEqual(d.home, realHome);
    assert.equal(os.homedir(), d.home);
    assert.ok(fs.existsSync(d.home));
  } finally { d.restore(); }
  assert.equal(process.env.HOME, savedHome);
  assert.equal(os.homedir(), realHome);
  assert.equal(fs.existsSync(d.home), false);
});
