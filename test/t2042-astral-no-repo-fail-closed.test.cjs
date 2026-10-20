'use strict';

/**
 * t-2042 (Kelly's N7, a t-2036 follow-up): mode:'astral' must never leave an
 * agent on the shared cwd — not even when that cwd isn't a git repository at
 * all. Before this card, the isolate block's own gate was
 * `opts.isolate === true && await isRepo(opts.cwd)`, so a non-repo cwd skipped
 * the ENTIRE block, including W1's fail-closed guard (t2036-astral-fail-closed
 * .test.cjs) — mode:'astral' spawned straight onto the shared cwd exactly like
 * 'git'/'auto' always have, silently giving up the one guarantee 'astral' was
 * asked for explicitly.
 *
 * 'git'/'auto' are UNCHANGED: a non-repo cwd is still a silent, intentional
 * no-op for them (isolation just isn't attempted) — no try/catch entered, no
 * select()/allocateWorkspace call, no log line.
 *
 * index.ts cannot be `require`d outside Electron, so (t-562j's pattern, reused
 * again — see t2036-astral-fail-closed.test.cjs's own header) the whole outer
 * isolate block is extracted by anchor text, brace-balanced, and run via an
 * AsyncFunction against mocked free variables (the block contains `await`,
 * unlike t-2034's W4 slice, so a plain `new Function` can't run it).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

/** Brace-balanced slice of the whole `if (opts.isolate === true) { ... }`
 *  block, anchored on its fixed opening — same technique as t-562j/t-2034's
 *  W4 slice, just over the outer block instead of the inner guard, and run as
 *  an AsyncFunction since the block itself awaits isRepo/selectBackend/
 *  allocateWorkspace. */
function sliceIsolateBlock(src) {
  const anchor = 'if (opts.isolate === true) {';
  const start = src.indexOf(anchor);
  assert.ok(start >= 0, "the t-2036/t-2042 isolate block (\"if (opts.isolate === true)\") must exist in spawnAgentCore");
  let depth = 0;
  for (let j = src.indexOf('{', start); j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(start, j + 1);
  }
  throw new Error('unbalanced t-2042 isolate block');
}

const BLOCK_SRC = sliceIsolateBlock(SRC);

/** Execute the real isolate block against mocked dependencies — exactly the
 *  free variables the slice references (opts/mode/agentId/origCwd/repoHere are
 *  all declared INSIDE the slice itself, from these). Spy counters on
 *  scmSelectOptions/selectBackend/randomUUID let a test prove the git/auto
 *  non-repo path never even reaches the allocate machinery, not just that it
 *  returns undefined. */
function runIsolateBlock({ repo, mode, agentId = 'agent-1', hiveId = 'agent-1', provider = 'claude' }) {
  const markDegradedCalls = [];
  const analyticsCalls = [];
  const consoleErrorCalls = [];
  const consoleWarnCalls = [];
  let syncKeepAwakeCalls = 0;
  let selectOptionsCalls = 0;
  let selectBackendCalls = 0;
  let randomUUIDCalls = 0;

  const opts = { isolate: true, cwd: '/shared/cwd', id: agentId, hive: hiveId ? { id: hiveId } : undefined };
  const isRepo = async () => repo;
  const readConfig = () => ({ sourceControl: { mode } });
  const scmSelectOptions = () => { selectOptionsCalls++; return { opts: {}, setFallback: () => {} }; };
  const selectBackend = async () => { selectBackendCalls++; throw new Error('selectBackend should not run in these tests'); };
  const randomUUID = () => { randomUUIDCalls++; return 'uuid'; };
  const worktreePaths = new Map();
  const scmWorkspaces = new Map();
  const hive = {
    registry: () => ({ agents: { [agentId]: { name: `Agent ${agentId}` } } }),
    markDegraded: (arg) => markDegradedCalls.push(arg)
  };
  const mainT = (key, vars) => `${key}(${JSON.stringify(vars)})`;
  // Echoes `input.cause` into the rendered card so a test can see whether index.ts
  // actually tagged the non-repo throw (t-2042, Kelly's N1) — not just that SOME
  // card got built.
  const scmAstralUnavailableCard = (t, input) => `CARD[${input.agentId}]${input.cause ? `[cause=${input.cause}]` : ''}: ${input.reason}`;
  const analytics = { track: (...args) => analyticsCalls.push(args) };
  const syncKeepAwake = () => { syncKeepAwakeCalls++; };
  const realConsoleError = console.error;
  const realConsoleWarn = console.warn;
  console.error = (...args) => consoleErrorCalls.push(args);
  console.warn = (...args) => consoleWarnCalls.push(args);
  // The real sentinel class (src/main/index.ts) is module-private and the slice
  // below references it as a free variable — any stand-in works, since the SAME
  // injected value is used for both the `new ScmNoRepoCwd(...)` throw and the
  // `e instanceof ScmNoRepoCwd` check inside the slice.
  class ScmNoRepoCwd extends Error {}

  const fn = new AsyncFunction(
    'opts', 'isRepo', 'readConfig', 'scmSelectOptions', 'selectBackend', 'randomUUID',
    'worktreePaths', 'scmWorkspaces', 'hive', 'mainT', 'scmAstralUnavailableCard', 'analytics', 'syncKeepAwake', 'provider', 'ScmNoRepoCwd',
    `${BLOCK_SRC}\nreturn undefined;`
  );

  return fn(opts, isRepo, readConfig, scmSelectOptions, selectBackend, randomUUID, worktreePaths, scmWorkspaces, hive, mainT, scmAstralUnavailableCard, analytics, syncKeepAwake, provider, ScmNoRepoCwd)
    .finally(() => { console.error = realConsoleError; console.warn = realConsoleWarn; })
    .then((result) => ({
      result, opts, markDegradedCalls, analyticsCalls, consoleErrorCalls, consoleWarnCalls,
      syncKeepAwakeCalls, selectOptionsCalls, selectBackendCalls, randomUUIDCalls, worktreePaths, scmWorkspaces
    }));
}

test("t-2042 N7: mode:'astral' + a non-repo cwd fails the spawn CLOSED — never the un-isolated shared cwd", async () => {
  const r = await runIsolateBlock({ repo: false, mode: 'astral' });
  assert.equal(r.result?.ok, false, 'the spawn must be refused, never falling through to ptyManager.spawn on the shared cwd');
  assert.match(r.result.error, /ASTRAL backend requested but unavailable/);
  assert.match(r.result.error, /not a git repository/, 'the real reason (no repo here) must be in the error, not a generic one');
  assert.equal(r.opts.cwd, '/shared/cwd', 'cwd must be left exactly as-is on refusal — never silently swapped or left ambiguous');
  assert.equal(r.selectOptionsCalls, 0, 'select()/allocateWorkspace machinery must never run — the non-repo check must short-circuit BEFORE it');
  assert.equal(r.selectBackendCalls, 0);
  assert.deepEqual(r.analyticsCalls, [['agent_spawn_failed', { provider: 'claude', reason: 'scm_astral_unavailable' }]]);
  assert.equal(r.syncKeepAwakeCalls, 1);
});

test('t-2042 N7: a hive-registered agent still gets the actionable degraded card on a non-repo astral refusal', async () => {
  const r = await runIsolateBlock({ repo: false, mode: 'astral', agentId: 'agent-7', hiveId: 'agent-7' });
  assert.equal(r.markDegradedCalls.length, 1);
  const call = r.markDegradedCalls[0];
  assert.equal(call.agentId, 'agent-7');
  assert.equal(call.reason, 'scm-astral-unavailable');
  assert.match(call.message, /CARD\[Agent agent-7\].*:.*not a git repository/);
});

test("t-2042 (Kelly's N1): the non-repo refusal tags the card with cause:'no-repo' — a real select()/allocateWorkspace failure must NOT", async () => {
  const noRepo = await runIsolateBlock({ repo: false, mode: 'astral', agentId: 'agent-7', hiveId: 'agent-7' });
  assert.match(noRepo.markDegradedCalls[0].message, /\[cause=no-repo\]/, 'the no-repo cause must reach the card, so it gets the right fix line (not "switch mode")');

  const realRepo = await runIsolateBlock({ repo: true, mode: 'astral', agentId: 'agent-8', hiveId: 'agent-8' });
  assert.equal(realRepo.markDegradedCalls.length, 1);
  assert.ok(!/\[cause=/.test(realRepo.markDegradedCalls[0].message), 'a real backend failure (repo present, selectBackend throwing) must NOT be mistaken for the no-repo cause');
});

for (const mode of ['git', 'auto']) {
  test(`t-2042: '${mode}' + a non-repo cwd is UNCHANGED — still a silent no-op, not a new failure`, async () => {
    const r = await runIsolateBlock({ repo: false, mode });
    assert.equal(r.result, undefined, `'${mode}' + non-repo must fall straight through — never fail the spawn`);
    assert.equal(r.opts.cwd, '/shared/cwd', 'cwd stays the shared cwd, exactly as before this card');
    assert.equal(r.selectOptionsCalls, 0, 'the allocate machinery must never even be reached for this mode+cwd combination');
    assert.equal(r.selectBackendCalls, 0);
    assert.equal(r.markDegradedCalls.length, 0);
    assert.equal(r.analyticsCalls.length, 0);
    assert.equal(r.syncKeepAwakeCalls, 0);
    assert.equal(r.consoleErrorCalls.length, 0, 'no new "[worktree] isolation failed" noise for a case that was always a deliberate, silent no-op');
    assert.equal(r.worktreePaths.size, 0);
    assert.equal(r.scmWorkspaces.size, 0);
  });
}

test('t-2042: a real repo is UNCHANGED for every mode — the new non-repo throw must never fire when there IS a repo', async () => {
  for (const mode of ['git', 'auto', 'astral']) {
    const r = await runIsolateBlock({ repo: true, mode });
    // selectBackend is mocked to always throw in these tests, so every mode
    // reaches it and then fails — the point here is only that it IS reached
    // (never short-circuited by the repo check), proving `repoHere` gated the
    // throw correctly rather than always firing.
    assert.equal(r.selectBackendCalls, 1, `mode '${mode}' with a real repo must still reach selectBackend — the non-repo throw must not fire when repoHere is true`);
  }
});
