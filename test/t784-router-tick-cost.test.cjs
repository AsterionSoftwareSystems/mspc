'use strict';

/**
 * t-784 — THE ROUTER'S PER-TICK fs COST, and the invariant that constrains every way of lowering it.
 *
 * `startRouter` runs `routeOnce` every 1500 ms forever. Measured before the fix (the method and the
 * harness are the ones from research/munder-difflin/t784-measure-oscar.md — count the SYNC fs entry
 * points around ONE steady-state tick, after warm-up, on a synthetic hive):
 *
 *   bare fixture (outbox only, what the first report measured):  5N + 6   → 106 at N=20
 *   real fixture (cursor.json + inbox/, what the floor has):     6N + 6   → 126 at N=20
 *
 * The first report published 5N+6 and declared, in writing, that it made no claim about the live
 * floor. This file closes that gap rather than leaving it declared: the floor pays an extra read per
 * agent per tick for the cursor, which the bare fixture had no way to see.
 *
 * After: **3N + 2** on both fixtures — 62 at N=20, 122 at N=40.
 *
 * WHAT IS PINNED HERE IS THE SHAPE, NOT A NUMBER I LIKED. Each case below pins one property that one
 * change produced, so a regression says which change was undone:
 *   - agents/ is listed ONCE per tick (it was listed three times: routeOnce, scanInboxes, sweepStrays)
 *   - registry.json is read ONCE per tick (it was read twice: once in each of those two)
 *   - no per-agent statSync, because the listing already carries the type
 *   - no per-agent existsSync, because the call that follows it answers the same question
 *
 * AND THE INVARIANT, which is the reason this card could not simply be "make the fs calls async":
 * t-673 (Angela's ruling) requires `routeOnce` to be SYNCHRONOUS end-to-end so ticks cannot interleave
 * and instance state stays safe. A fix that lowered the syscall count by going async would be a
 * regression wearing a win's numbers, so it is pinned as its own case.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');

const LEAKED = [];
const t_after = (d) => LEAKED.push(d);
process.on('exit', () => { for (const d of LEAKED) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } } });

const SYNC_OPS = ['existsSync', 'readdirSync', 'statSync', 'readFileSync', 'writeFileSync',
  'appendFileSync', 'renameSync', 'mkdirSync', 'unlinkSync'];

/** Count sync fs entry points, and record WHICH path each listing/read touched. */
function counting(run) {
  const tally = {};
  const paths = { readdirSync: [], readFileSync: [], statSync: [], existsSync: [] };
  const orig = {};
  for (const op of SYNC_OPS) {
    orig[op] = fs[op];
    fs[op] = function (...a) {
      tally[op] = (tally[op] || 0) + 1;
      if (paths[op]) paths[op].push(String(a[0]));
      return orig[op].apply(fs, a);
    };
  }
  try { run(); } finally { for (const op of SYNC_OPS) fs[op] = orig[op]; }
  return { tally, paths, total: Object.values(tally).reduce((a, b) => a + b, 0) };
}

/** `kind: 'real'` is the floor's shape — cursor.json and inbox/ present. */
function hive(t, n, kind = 'real') {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `t784-${kind}-`));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hiveRoot = path.join(home, 'hive');
  const agents = {};
  for (let i = 0; i < n; i += 1) {
    const id = `agent-${i}`;
    agents[id] = { id, name: id, provider: 'claude' };
    fs.mkdirSync(path.join(hiveRoot, 'agents', id, 'outbox', '.sent'), { recursive: true });
    if (kind === 'real') {
      fs.mkdirSync(path.join(hiveRoot, 'agents', id, 'inbox', '.done'), { recursive: true });
      fs.writeFileSync(path.join(hiveRoot, 'agents', id, 'cursor.json'),
        JSON.stringify({ lastProcessed: '2026-09-26T00:00:00Z' }));
    }
  }
  fs.writeFileSync(path.join(hiveRoot, 'registry.json'), JSON.stringify({ godId: 'agent-0', agents }));
  return { home, hiveRoot, hive: new HiveManager(() => home) };
}

/** Tick 1 is not steady state — the first report nearly mis-reported the router as writing every
 *  tick because of exactly this. Warm up, then measure one tick. */
function steadyTick(h) {
  for (let i = 0; i < 5; i += 1) h.hive.routeOnce();
  return counting(() => h.hive.routeOnce());
}

test('t784: agents/ is listed ONCE per tick, not once per consumer', (t) => {
  const h = hive(t, 8);
  const { paths } = steadyTick(h);
  const agentsDir = path.join(h.hiveRoot, 'agents');
  const listings = paths.readdirSync.filter((p) => p === agentsDir);
  assert.equal(listings.length, 1,
    `routeOnce, scanInboxes and sweepStrays share one listing; saw ${listings.length}`);
});

test('t784: registry.json is read ONCE per tick, not once per consumer', (t) => {
  const h = hive(t, 8);
  const { paths } = steadyTick(h);
  const reads = paths.readFileSync.filter((p) => p === path.join(h.hiveRoot, 'registry.json'));
  assert.equal(reads.length, 1, `registry.json read ${reads.length} times in one tick`);
});

test('t784: no per-agent statSync and no per-agent existsSync in a steady tick', (t) => {
  const h = hive(t, 8);
  const { tally, paths } = steadyTick(h);
  // Three separate removals, so three separate assertions: a single `existsSync === 0` would be
  // tripped by either probe coming back and would not say which. Before: statSync = N (the
  // agent-dir type check) and existsSync = 2N+1 (the outbox probe plus the cursor probe).
  assert.equal(tally.statSync ?? 0, 0, 'the dirent carries the type; no stat is needed per agent');
  const probes = paths.existsSync ?? [];
  assert.equal(probes.filter((p) => p.endsWith(`${path.sep}outbox`)).length, 0,
    'the outbox probe is gone — the readdir that follows answers the same question');
  assert.equal(probes.filter((p) => p.endsWith('cursor.json')).length, 0,
    'the cursor probe is gone — readJson answers a missing file with the fallback');
  assert.equal(probes.length, 0, 'and no other per-agent existsSync crept in');
});

test('t784: the per-tick cost is 3N+2, measured at two sizes', (t) => {
  for (const n of [10, 20]) {
    const h = hive(t, n);
    const { total } = steadyTick(h);
    assert.equal(total, 3 * n + 2,
      `N=${n}: expected 3N+2 = ${3 * n + 2} sync fs calls in a steady tick, got ${total}`);
  }
  // The bare fixture the first report used must land on the same shape, so the win is not an
  // artefact of the richer fixture.
  const bare = hive(t, 20, 'bare');
  assert.equal(steadyTick(bare).total, 62, 'bare fixture pays the same 3N+2');
});

test('t784 INVARIANT (t-673): routeOnce is synchronous end-to-end', (t) => {
  const h = hive(t, 4);
  for (let i = 0; i < 5; i += 1) h.hive.routeOnce();

  // Two independent ways for "someone made a step async" to show up, because either alone can be
  // dodged: a thenable return, or an async fs call on the path.
  const asyncOps = ['readdir', 'readFile', 'writeFile', 'stat', 'rename', 'appendFile'];
  const orig = {};
  const used = [];
  for (const op of asyncOps) {
    orig[op] = fsp[op];
    fsp[op] = function (...a) { used.push(op); return orig[op].apply(fsp, a); };
  }
  let out;
  try { out = h.hive.routeOnce(); } finally { for (const op of asyncOps) fsp[op] = orig[op]; }

  assert.equal(typeof out, 'number', 'routeOnce returns a count, not a promise');
  assert.equal(typeof out?.then, 'undefined', 'and the count is not thenable');
  assert.deepEqual(used, [],
    'no async fs on the router path — ticks must not be able to interleave (t-673)');
});

/* ─────── the four places this change could have altered behaviour, each pinned ─────── */

test('t784: a stray .json loose in agents/ is still swept (the outbox read now fails ENOTDIR)', (t) => {
  const h = hive(t, 2);
  const agentsDir = path.join(h.hiveRoot, 'agents');
  // Before, `existsSync(<file>/outbox)` was false and the loop skipped it. Now the readdir throws
  // ENOTDIR instead, and the skip has to be just as quiet or the sweep below never runs.
  fs.writeFileSync(path.join(agentsDir, 'loose.json'),
    JSON.stringify({ to: 'agent-0', subject: 'hello', body: 'b' }));

  h.hive.routeOnce();

  assert.equal(fs.existsSync(path.join(agentsDir, 'loose.json')), false, 'the stray is moved');
  assert.ok(fs.readdirSync(path.join(agentsDir, '.stray')).some((f) => f.endsWith('loose.json')),
    'and it is quarantined into agents/.stray, not deleted');
});

test('t784: an agent directory that is a SYMLINK is still scanned', (t) => {
  const h = hive(t, 1);
  const agentsDir = path.join(h.hiveRoot, 'agents');
  // A Dirent answers about the LINK; statSync answered about its TARGET. Dropping the stat
  // outright would silently stop scanning a symlinked agent dir — so the stat survives for
  // symlinks, and this is the case that proves it.
  const realDir = fs.mkdtempSync(path.join(os.tmpdir(), 't784-linked-'));
  t.after(() => fs.rmSync(realDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(realDir, 'inbox'), { recursive: true });
  fs.writeFileSync(path.join(realDir, 'cursor.json'), JSON.stringify({ lastProcessed: 'NOT-A-DATE' }));
  fs.symlinkSync(realDir, path.join(agentsDir, 'linked'));

  h.hive.routeOnce();

  // The poisoned cursor is the observable proof the symlinked dir was scanned at all.
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(realDir, 'cursor.json'), 'utf8')),
    { lastProcessed: null }, 'the symlinked agent was scanned and its poisoned cursor reset');
});

test('t784: an agent with NO cursor.json still writes nothing', (t) => {
  const h = hive(t, 3, 'bare'); // bare = no cursor.json anywhere
  for (let i = 0; i < 5; i += 1) h.hive.routeOnce();
  const { tally } = counting(() => h.hive.routeOnce());

  // The existsSync guard is gone and readJson answers a missing file with the fallback. The risk
  // was that the fallback took a different branch and started writing a cursor for every agent.
  assert.equal(tally.writeFileSync ?? 0, 0, 'no cursor is created for an agent that has none');
  assert.equal(fs.existsSync(path.join(h.hiveRoot, 'agents', 'agent-0', 'cursor.json')), false,
    'and none appears on disk');
});

test('t784: a poisoned cursor is still detected and reset', (t) => {
  const h = hive(t, 1);
  const cursor = path.join(h.hiveRoot, 'agents', 'agent-0', 'cursor.json');
  fs.writeFileSync(cursor, JSON.stringify({ lastProcessed: 'garbage-not-a-timestamp' }));

  h.hive.routeOnce();

  assert.deepEqual(JSON.parse(fs.readFileSync(cursor, 'utf8')), { lastProcessed: null },
    'the poison check still runs without its existsSync guard');
  const log = fs.readFileSync(path.join(h.hiveRoot, 'log.jsonl'), 'utf8');
  assert.match(log, /"kind":"cursor-poisoned"/, 'and it is still recorded');
});

test('t784: a hive with NO agents/ returns 0 — the ENOENT the old existsSync used to answer', () => {
  // Kelly's R5, undeclared by me. Folding `existsSync(agentsDir)` into the listing made ENOENT the
  // one swallowed case and everything else a rethrow — and I wrote exactly that in the commit
  // message without testing it. Case 6 covers the OTHER swallowed code (ENOTDIR, a stray file); the
  // per-clause rule applies to a catch's error codes just as much as to a memo's deps.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't784-noagents-'));
  t_after(home);
  fs.mkdirSync(path.join(home, 'hive'), { recursive: true });   // a hive root with no agents/ at all
  fs.writeFileSync(path.join(home, 'hive', 'registry.json'), JSON.stringify({ godId: null, agents: {} }));

  const hive = new HiveManager(() => home);
  let routed;
  assert.doesNotThrow(() => { routed = hive.routeOnce(); },
    'a hive that has no agents/ yet is an ordinary state — a new or half-built floor, not an error');
  assert.equal(routed, 0, 'and it routes nothing');
});
