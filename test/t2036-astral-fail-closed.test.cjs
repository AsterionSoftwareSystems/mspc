'use strict';

/**
 * t-2036 — god's W1 follow-up (from angela's t-2036 review): `sourceControl.mode:
 * 'astral'` is requested EXPLICITLY, not defaulted into. Unlike 'git'/'auto',
 * which keep the pre-existing best-effort posture (an isolation failure falls
 * back to the shared cwd rather than blocking the spawn), a failure to deliver
 * 'astral' must fail the SPAWN closed — no PTY, no shared cwd, an actionable
 * card naming what's missing and how to fix it.
 *
 * index.ts cannot be `require`d outside Electron, so per this repo's convention
 * (t-562j's `sliceGuard`/`new Function` pattern) the guard is extracted from the
 * real source by anchor text, brace-balanced, and run in isolation against
 * mocked dependencies. Deleting or defeating the guard makes these go red.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');

/** Brace-balanced slice of the fail-closed guard, anchored on its fixed opening
 *  condition so a mutant that guts the body (but leaves the anchor) still gets
 *  sliced and then fails the behavioral assertions below. */
function sliceGuard(src) {
  const anchor = "if (mode === 'astral') {";
  const start = src.indexOf(anchor);
  assert.ok(start >= 0, "the t-2036 W1 fail-closed guard (\"if (mode === 'astral')\") must exist in spawnAgentCore's isolation catch");
  let depth = 0;
  for (let j = src.indexOf('{', start); j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(start, j + 1);
  }
  throw new Error('unbalanced t-2036 W1 guard block');
}

const GUARD_SRC = sliceGuard(SRC);

/** Execute the real guard against mocked dependencies — exactly the free
 *  variables the slice references in the real catch block. Returns the
 *  guard's `{ ok: false, error }` (an early return inside the real code exits
 *  spawnAgentCore entirely) or `undefined` when the mode isn't 'astral' —
 *  "continue on to the pre-existing fail-open console.error below", unchanged. */
function runGuard({ e, mode, agentId, provider, hiveId }) {
  const markDegradedCalls = [];
  const analyticsCalls = [];
  let syncKeepAwakeCalls = 0;
  const hive = {
    registry: () => ({ agents: { [agentId]: { name: `Agent ${agentId}` } } }),
    markDegraded: (arg) => markDegradedCalls.push(arg)
  };
  const mainT = (key, vars) => `${key}(${JSON.stringify(vars)})`;
  const scmAstralUnavailableCard = (t, input) => `CARD[${input.agentId}]: ${input.reason}`;
  const analytics = { track: (...args) => analyticsCalls.push(args) };
  const syncKeepAwake = () => { syncKeepAwakeCalls++; };
  const opts = hiveId ? { hive: { id: hiveId } } : {};
  // t-2042 (Kelly's N1): the real catch block now checks `e instanceof ScmNoRepoCwd`
  // (to tag the card's cause) — a free variable the slice needs resolvable, even
  // though none of these `e` values are ever one.
  class ScmNoRepoCwd extends Error {}
  const fn = new Function(
    'e', 'mode', 'agentId', 'provider', 'opts', 'hive', 'mainT', 'scmAstralUnavailableCard', 'analytics', 'syncKeepAwake', 'ScmNoRepoCwd',
    `${GUARD_SRC}\nreturn undefined;`
  );
  const result = fn(e, mode, agentId, provider, opts, hive, mainT, scmAstralUnavailableCard, analytics, syncKeepAwake, ScmNoRepoCwd);
  return { result, markDegradedCalls, analyticsCalls, syncKeepAwakeCalls };
}

test("t-2036 W1: mode:'astral' + select()/allocateWorkspace failing fails the spawn CLOSED — ok:false, no PTY, actionable error", () => {
  const { result, analyticsCalls, syncKeepAwakeCalls } = runGuard({
    e: new Error('astral unavailable: package not found ("astral-scm")'),
    mode: 'astral', agentId: 'agent-1', provider: 'claude', hiveId: 'agent-1'
  });
  assert.equal(result.ok, false, 'the spawn must be refused, never falling through to ptyManager.spawn');
  assert.match(result.error, /ASTRAL backend requested but unavailable/);
  assert.match(result.error, /package not found/, 'the underlying reason must be in the error, not a generic message');
  assert.deepEqual(analyticsCalls, [['agent_spawn_failed', { provider: 'claude', reason: 'scm_astral_unavailable' }]]);
  assert.equal(syncKeepAwakeCalls, 1, 'must still release the power-save blocker on this failure path, same as every other spawn-refusal');
});

test("t-2036 W1: a hive-registered agent gets an actionable DEGRADED CARD (not just a thrown error nobody sees)", () => {
  const { markDegradedCalls } = runGuard({
    e: new Error('astral reported not ok'), mode: 'astral', agentId: 'agent-7', provider: 'claude', hiveId: 'agent-7'
  });
  assert.equal(markDegradedCalls.length, 1);
  const call = markDegradedCalls[0];
  assert.equal(call.agentId, 'agent-7');
  assert.equal(call.reason, 'scm-astral-unavailable');
  assert.match(call.message, /CARD\[Agent agent-7\]: astral reported not ok/, 'the card must carry the real agent name and the real underlying reason, not an invented one');
});

test("t-2036 W1: a HIVE-LESS spawn attempt still fails closed (no card to mark, but no PTY/shared-cwd either)", () => {
  const { result, markDegradedCalls } = runGuard({
    e: new Error('astral unavailable'), mode: 'astral', agentId: 'headless-x', provider: 'claude', hiveId: null
  });
  assert.equal(result.ok, false, 'a doomed astral spawn is just as doomed without a hive id — the refusal is not conditional on having a floor card');
  assert.equal(markDegradedCalls.length, 0, 'nothing to mark when there is no hive agent id — but the spawn is still refused');
});

test("t-2036: 'git' and 'auto' modes are UNCHANGED — the guard falls through (undefined) so the pre-existing fail-open console.error still runs", () => {
  for (const mode of ['git', 'auto']) {
    const { result, markDegradedCalls, analyticsCalls, syncKeepAwakeCalls } = runGuard({
      e: new Error('whatever'), mode, agentId: 'agent-1', provider: 'claude', hiveId: 'agent-1'
    });
    assert.equal(result, undefined, `mode '${mode}' must fall through to the existing best-effort isolation-failure handling, never fail the spawn`);
    assert.equal(markDegradedCalls.length, 0);
    assert.equal(analyticsCalls.length, 0);
    assert.equal(syncKeepAwakeCalls, 0);
  }
});

test('t-2036 W1: the fail-closed guard returns BEFORE the pre-existing fail-open log line, never after', () => {
  const guardAt = SRC.indexOf("if (mode === 'astral') {");
  const fallthroughAt = SRC.indexOf("console.error('[worktree] isolation failed:', e);");
  assert.ok(guardAt >= 0 && fallthroughAt >= 0);
  assert.ok(guardAt < fallthroughAt, "the astral fail-closed check must be the FIRST thing the catch block does, so 'git'/'auto' are the only paths that ever reach the fail-open log");
});
