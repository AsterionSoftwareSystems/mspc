'use strict';

/**
 * t-731 S1: the asynchronous, serialized, coalescing hive committer (src/main/hiveCommitter.ts).
 *
 * The committer is driven with a FAKE clock and a FAKE git runner, so each rule is exercised deterministically and in
 * microseconds: no real git, no real waiting. The integration with the real HiveManager and real git is in
 * t731-s1-async-commit.test.cjs. Assertions read fields and values the tests themselves produce, never text generated
 * by node:assert (its diff format differs between Node versions, S0 lesson).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { HiveCommitter } = loadTs('src/main/hiveCommitter.ts');

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };

/** A committer wired to a fake clock, a fake git and an event log. `script(args, call)` decides each git answer. */
function harness({ script, instantSleep = false, root = '/hive', ...opts } = {}) {
  let t = 0;
  let timerId = 0;
  const timers = [];
  const calls = [];
  const events = [];
  const sleeps = [];
  const locks = [];
  let inflight = 0;
  let maxInflight = 0;
  let firstRuns = 0;
  const ok = { ok: true, out: '', err: '' };

  const deps = {
    root: () => root,
    clearStaleLock: (r) => locks.push(r),
    beforeFirstRun: () => { firstRuns++; },
    log: (e) => events.push(e),
    now: () => t,
    setTimer: (fn, ms) => { const id = ++timerId; timers.push({ id, at: t + ms, fn }); return id; },
    clearTimer: (id) => { const i = timers.findIndex((x) => x.id === id); if (i >= 0) timers.splice(i, 1); },
    sleep: (ms) => {
      sleeps.push(ms);
      if (instantSleep) return Promise.resolve();
      return new Promise((res) => { const id = ++timerId; timers.push({ id, at: t + ms, fn: res }); });
    },
    runGit: async (args, cwd, timeoutMs) => {
      const call = { args, cwd, timeoutMs, at: t };
      calls.push(call);
      inflight++; maxInflight = Math.max(maxInflight, inflight);
      try { return script ? await script(args, call) : ok; } finally { inflight--; }
    },
    ...opts
  };
  const committer = new HiveCommitter(deps);
  async function advance(ms) {
    const target = t + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > target) break;
      timers.shift();
      t = Math.max(t, next.at);
      next.fn();
      await settle();
    }
    t = target;
    await settle();
  }
  return {
    committer, calls, events, sleeps, locks, advance,
    at: () => t,
    maxInflight: () => maxInflight,
    firstRuns: () => firstRuns,
    commits: () => calls.filter((c) => c.args[0] === 'commit'),
    pendingTimers: () => timers.length
  };
}

test('t-731 S1: N requests inside the debounce become ONE add + ONE commit, subject "first (+N more)", body lists every message', async () => {
  const h = harness();
  for (const m of ['hive: a', 'hive: b', 'hive: c', 'hive: d', 'hive: e']) h.committer.request(m);
  assert.equal(h.calls.length, 0, 'nothing runs before the debounce elapses (and nothing ran synchronously)');
  await h.advance(30_000);
  assert.equal(h.calls.filter((c) => c.args[0] === 'add').length, 1);
  assert.equal(h.commits().length, 1);
  assert.deepEqual(h.commits()[0].args, ['commit', '-q', '-m', 'hive: a (+4 more)', '-m', 'hive: a\nhive: b\nhive: c\nhive: d\nhive: e']);
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].coalesced, 5);
  assert.equal(h.events[0].result, 'committed');
  assert.equal(h.events[0].mode, 'async');
});

test('t-731 S1: a single request commits with its own message and no body', async () => {
  const h = harness();
  h.committer.request('hive: only');
  await h.advance(30_000);
  assert.deepEqual(h.commits()[0].args, ['commit', '-q', '-m', 'hive: only']);
});

test('t-868: the 30 s debounce is trailing but capped: continuous activity still commits at 60 s, it is not starved', async () => {
  const h = harness();
  for (let s = 0; s < 5; s++) { h.committer.request(`hive: e${s}`); await h.advance(10_000); }
  assert.equal(h.at(), 50_000);
  assert.equal(h.commits().length, 0, 'each request restarts the 30 s window, so nothing has run at 50 s');
  h.committer.request('hive: last'); // its window would end at 80 s; the cap is 60 s after the FIRST request
  await h.advance(10_000);
  assert.equal(h.commits().length, 1, 'the max wait fires');
  assert.equal(h.commits()[0].at, 60_000, 'exactly 60 s after the FIRST request');
});

test('t-868: an expedited task request cannot bypass the 30 s batching floor', async () => {
  const h = harness();
  h.committer.request('hive: tasks (1)', { expedite: true });
  await h.advance(1000);
  h.committer.request('hive: msg a→b (inform)');
  await h.advance(29_000);
  assert.equal(h.commits().length, 0, 'the later request shares the trailing debounce');
  await h.advance(1000);
  assert.equal(h.commits().length, 1);
  assert.equal(h.commits()[0].at, 31_000);
});

test('t-731 S1: runs are SERIALIZED: a request during a run waits, and two git calls are never in flight at once', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  let first = true;
  const h = harness({ script: async (args) => { if (first && args[0] === 'add') { first = false; await gate; } return { ok: true, out: '', err: '' }; } });
  h.committer.request('hive: one');
  await h.advance(30_000); // run 1 starts and blocks inside `add`
  assert.equal(h.committer.isRunning(), true);
  h.committer.request('hive: two');
  await h.advance(5000);
  assert.equal(h.commits().length, 0, 'the second request did not start a second run while the first is in flight');
  release();
  await h.advance(0);
  await h.advance(30_000);
  assert.equal(h.commits().length, 2, 'both landed, one after the other');
  assert.equal(h.maxInflight(), 1);
});

test('t-731 S1: a write that has started is never killed on a short timer: every git call gets the 5 min watchdog, never 8 s', async () => {
  const h = harness();
  h.committer.request('hive: x');
  await h.advance(30_000);
  assert.ok(h.calls.length >= 2);
  for (const c of h.calls) assert.equal(c.timeoutMs, 300_000, `git ${c.args[0]} was given ${c.timeoutMs} ms`);
});

test('t-731 S1: a hang (watchdog) backs off at once and doubles; a success resets it; nothing is retried inside the backoff', async () => {
  let hang = true;
  const h = harness({ script: async () => (hang ? { ok: false, out: '', err: '', timedOut: true } : { ok: true, out: '', err: '' }) });
  h.committer.request('hive: a');
  await h.advance(30_000);
  assert.equal(h.events[0].timedOut, true);
  assert.equal(h.events[0].result, 'gave-up');
  const callsAfterFirst = h.calls.length;
  h.committer.request('hive: b');
  await h.advance(30_000);
  assert.equal(h.calls.length, callsAfterFirst, 'inside the 60 s backoff nothing is attempted');
  await h.advance(30_000);
  assert.ok(h.calls.length > callsAfterFirst, 'the retry happens once the 60 s are over');
  assert.equal(h.events[1].timedOut, true);
  const callsAfterSecond = h.calls.length;
  h.committer.request('hive: c');
  await h.advance(100_000);
  assert.equal(h.calls.length, callsAfterSecond, 'the second consecutive hang backs off 120 s, so 100 s is still inside it');
  hang = false;
  await h.advance(30_000);
  const last = h.events[h.events.length - 1];
  assert.equal(last.result, 'committed');
  h.committer.request('hive: d');
  await h.advance(30_000);
  assert.equal(h.events[h.events.length - 1].result, 'committed', 'after a success the backoff is gone: it ran after the plain debounce');
});

test('t-731 S1: index.lock contention retries up to 5 times with growing sleeps, then gives up WITHOUT a backoff (first failure)', async () => {
  const lock = { ok: false, out: '', err: "fatal: Unable to create '/hive/.git/index.lock': File exists." };
  const h = harness({ instantSleep: true, script: async () => lock });
  h.committer.request('hive: locked');
  await h.advance(30_000);
  assert.equal(h.events[0].attempts, 5);
  assert.equal(h.events[0].result, 'gave-up');
  assert.deepEqual(h.sleeps.filter((s) => s < 1000), [50, 100, 150, 200, 250]);
  h.committer.request('hive: again');
  await h.advance(30_000);
  assert.equal(h.events.length, 2, 'the next request retried after the plain debounce, no backoff after one failure');
});

test('t-731 S1: it succeeds on a later attempt when the lock clears', async () => {
  let n = 0;
  const h = harness({ instantSleep: true, script: async (args) => {
    if (args[0] === 'add') return { ok: true, out: '', err: '' };
    n++;
    return n < 3 ? { ok: false, out: '', err: 'index.lock exists' } : { ok: true, out: '', err: '' };
  } });
  h.committer.request('hive: eventually');
  await h.advance(30_000);
  assert.equal(h.events[0].result, 'committed');
  assert.equal(h.events[0].attempts, 3);
});

test("t-731 S1: 'nothing to commit' is result:'nothing' (ok:true) on the first attempt", async () => {
  const h = harness({ script: async (args) => (args[0] === 'commit' ? { ok: false, out: 'nothing to commit, working tree clean', err: '' } : { ok: true, out: '', err: '' }) });
  h.committer.request('hive: noop');
  await h.advance(30_000);
  assert.equal(h.events[0].result, 'nothing');
  assert.equal(h.events[0].ok, true);
  assert.equal(h.events[0].attempts, 1);
});

test('t-731 S1: flush() runs what is queued NOW (no debounce wait) and resolves true', async () => {
  const h = harness();
  h.committer.request('hive: a'); h.committer.request('hive: b'); h.committer.request('hive: c');
  const ok = await h.committer.flush(5000);
  assert.equal(ok, true);
  assert.equal(h.commits().length, 1);
  assert.equal(h.commits()[0].at, 0, 'it did not wait for the 30 s debounce');
  assert.equal(h.pendingTimers(), 0, 'and no stray timer is left behind');
});

test('t-731 S1: flush() on an idle committer resolves true at once, and on a hung git it times out false instead of hanging', async () => {
  const idle = harness();
  assert.equal(await idle.committer.flush(1000), true);
  const hung = harness({ script: () => new Promise(() => {}) });
  hung.committer.request('hive: stuck');
  const p = hung.committer.flush(1000);
  await settle();
  await hung.advance(1000);
  assert.equal(await p, false);
});

test('t-731 S1: takePendingMessages() hands the queue to the synchronous quit path and cancels the run', async () => {
  const h = harness();
  h.committer.request('hive: a'); h.committer.request('hive: b');
  assert.equal(h.committer.hasPending(), true);
  assert.deepEqual(h.committer.takePendingMessages(), ['hive: a', 'hive: b']);
  assert.equal(h.committer.hasPending(), false);
  await h.advance(60_000);
  assert.equal(h.calls.length, 0, 'nothing runs afterwards');
});

test('t-731 S1: more than 500 queued messages are counted but not all kept: "(+599 more)" and a bounded body', async () => {
  const h = harness();
  for (let i = 0; i < 600; i++) h.committer.request(`hive: m${i}`);
  await h.advance(30_000);
  const args = h.commits()[0].args;
  assert.equal(args[3], 'hive: m0 (+599 more)');
  assert.equal(args[5].split('\n').length, 500);
  assert.equal(h.events[0].coalesced, 600);
});

test('t-731 S1: it never throws or rejects: a throwing git or a throwing log is contained and reported', async () => {
  const boom = harness({ script: async () => { throw new Error('spawn exploded'); } });
  boom.committer.request('hive: x');
  await boom.advance(30_000);
  assert.equal(boom.events[0].result, 'gave-up');
  assert.equal(boom.events[0].error, 'spawn exploded');
  const noisy = harness({ log: () => { throw new Error('log exploded'); } });
  noisy.committer.request('hive: y');
  await noisy.advance(30_000);
  assert.equal(noisy.commits().length, 1, 'a failing log line did not stop the commit');
});

test('t-731 S1: the one-time probes run once across many runs, and a missing root drops the queue without touching git', async () => {
  const h = harness();
  for (let i = 0; i < 3; i++) { h.committer.request(`hive: r${i}`); await h.advance(30_000); }
  assert.equal(h.firstRuns(), 1);
  const none = harness({ root: null });
  none.committer.request('hive: nowhere');
  await none.advance(30_000);
  assert.equal(none.calls.length, 0);
  assert.equal(none.committer.hasPending(), false);
});

// ─── Kelly's review of the design (t-731): first pass, close(), and the stale-lock rule ───────────────────────────────

test('t-731 S1: the ASYNC first pass is awaited BEFORE the first `add` (the per-agent ignore files must exist before anything is staged)', async () => {
  const order = [];
  let releaseFirstPass;
  const gate = new Promise((r) => { releaseFirstPass = r; });
  const h = harness({
    beforeFirstRun: async () => { order.push('pass:start'); await gate; order.push('pass:end'); },
    script: async (args) => { order.push(args[0]); return { ok: true, out: '', err: '' }; }
  });
  h.committer.request('hive: first');
  await h.advance(30_000);
  assert.deepEqual(order, ['pass:start'], 'the run is parked inside the first pass and has issued no git at all');
  releaseFirstPass();
  await h.advance(0);
  assert.deepEqual(order, ['pass:start', 'pass:end', 'add', 'commit', 'status'], 't-813: a status probe runs after commit, checking for changes left outside the router\'s commit scope');
});

test('t-731 S1: close() drops the queue, refuses new requests, and an aborted run does not go on to spawn another git', async () => {
  let n = 0;
  const h = harness({ instantSleep: true, script: async () => { n++; return { ok: false, out: '', err: 'index.lock exists' }; } });
  h.committer.request('hive: a');
  await h.advance(30_000); // the run is retrying against the lock
  const callsAtClose = n;
  h.committer.close();
  h.committer.request('hive: after quit');
  await h.advance(60_000);
  assert.equal(h.committer.hasPending(), false, 'a request after close() is ignored');
  assert.ok(n <= callsAtClose + 2, `at most the in-flight call finished; no further attempts were spawned (${n} vs ${callsAtClose})`);
});
