'use strict';

/*
 * Unit test for the realtime findCard matcher (src/main/realtimeActions.ts).
 *
 * t-680: this used to carry a CHARACTER-IDENTICAL hand-fork of findCard/
 * scoreCard because realtimeActions.ts is TypeScript and both functions were
 * module-private. Neither is true anymore — load-ts.cjs (already used by 40+
 * tests) transpiles a .ts file for a plain node test, and both functions are
 * now exported (still `export function`, no signature change: findCard still
 * takes `(deps, ref)`). This test imports the REAL functions and builds a
 * one-line deps shim rather than changing production to suit the test — the
 * same algorithm is also independently validated by
 * `node bin/find-task.cjs --selftest` (8/8) in the hive repo.
 *
 * WHY the fix under test exists: the old findCard lowercased the title only
 * (never normalized hyphens/punctuation), matched by contiguous substring, and
 * took the first hit — so spoken "message visibility" never matched the stored
 * "message-visibility", truncations/word-order changes missed, and ambiguous
 * refs silently mutated the wrong card (assign/update are immediate writes).
 *
 * Run: node test/realtime-findcard.test.cjs   (exit 0 = all pass)
 */

const assert = require('assert');
const loadTs = require('./load-ts.cjs');
const { findCard } = loadTs('src/main/realtimeActions.ts');

// ── fixtures (same synthetic cards as bin/find-task.cjs --selftest) ──────────
const TASKS = [
  { id: 'build-orchestrator-message-visibility-cli-ab12', title: 'Build orchestrator message-visibility CLI (hive-msg.cjs)', status: 'done' },
  { id: 'rt-2-realtime-session', title: 'Realtime Michael 2: WebRTC session — mic capture, VAD, barge-in', status: 'done' },
  { id: 'rt-3-toggle-ui', title: 'Realtime Michael 3: mic toggle + live state dot on AgentCard', status: 'done' },
  { id: 'test-3-playwright-e2e', title: 'Test harness 3: Playwright _electron E2E config + launch fixture', status: 'todo' },
  { id: 'ondev-d-oss-model-catalog', title: 'On-device D: research the open-source model catalog', status: 'done' },
];
// The real findCard(deps, ref) resolves its task list via deps.hiveTasks() —
// a one-line shim through the real seam, not a production signature bent to
// fit the test (t-680, god's ruling on the matching voice-messages shim).
const DEPS = { hiveTasks: () => ({ tasks: TASKS }) };
const find = (q) => findCard(DEPS, q);

// ── harness (mirrors test/slack.test.cjs) ────────────────────────────────────
let failures = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures++;
    console.log(`  ✗ ${name}\n     ${err.message}`);
  }
}

console.log('realtime findCard matcher tests (hyphen/punct, truncation, reorder, ambiguity)');

// 1. punctuation/hyphen tolerance: spoken form has no hyphen
test('punct: "message visibility" -> message-visibility CLI', () => {
  assert.ok(find('message visibility').card?.id.startsWith('build-orchestrator'));
});
// 2. truncated whole-query prefix
test('truncation: "build orchestr" -> message-visibility CLI', () => {
  assert.ok(find('build orchestr').card?.id.startsWith('build-orchestrator'));
});
// 3. word-order independence
test('reorder: "visibility orchestrator message" -> message-visibility CLI', () => {
  assert.ok(find('visibility orchestrator message').card?.id.startsWith('build-orchestrator'));
});
// 4. truncated single word (per-token prefix)
test('word-prefix: "playwright e2e" -> test-3', () => {
  assert.strictEqual(find('playwright e2e').card?.id, 'test-3-playwright-e2e');
});
// 5. exact id (after normalization)
test('exact-id: "test-3-playwright-e2e"', () => {
  assert.strictEqual(find('test-3-playwright-e2e').card?.id, 'test-3-playwright-e2e');
});
// 6. ambiguity: "realtime michael" matches rt-2 AND rt-3 closely -> must flag, not guess
test('ambiguous: "realtime michael" flags disambiguation (no silent write)', () => {
  const r = find('realtime michael');
  assert.strictEqual(r.card, null, 'must not pick a card when ambiguous');
  assert.ok(Array.isArray(r.ambiguous) && r.ambiguous.length >= 2, 'lists the close candidates');
});
// 7. a clear single match must NOT be flagged ambiguous
test('not-ambiguous: "playwright" resolves cleanly', () => {
  const r = find('playwright');
  assert.strictEqual(r.card?.id, 'test-3-playwright-e2e');
  assert.ok(!r.ambiguous, 'clean match is not flagged ambiguous');
});
// 8. garbage -> no match, no write
test('no-match: "buy groceries" -> none', () => {
  const r = find('buy groceries');
  assert.strictEqual(r.card, null);
  assert.ok(!r.ambiguous);
});

console.log(`\n${failures ? failures + ' FAILED' : 'all passed'}.`);
process.exit(failures ? 1 : 0);
