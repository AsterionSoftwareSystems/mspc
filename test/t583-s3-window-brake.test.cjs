'use strict';

/**
 * t-583 S3 — the brake follows the plan Nicolás pays for: a CLAUDE agent trips when
 * its account's real 5-hour usage window (statusLine rate_limits, S1) reaches the
 * threshold — 85% by default, editable in Settings, 0 = off.
 *
 * - Today's token caps (per-agent, floor-wide) are untouched and still trip every
 *   agent on their own: the floor of safety, and the only brake when no window exists.
 * - Only Claude agents have a window (their own statusLine ticks report it). Kimi /
 *   Gemini / Codex get no new brake (god f05f4c, option c).
 * - A window whose reset time has passed is ignored until a fresh tick arrives, so a
 *   stale high reading never keeps braking.
 * - Same ladder as every other trip: steer first, one level per beat, recover one
 *   level per healthy beat; hardStop stays off unless the user opts in.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const { CircuitBreaker } = require('./load-ts.cjs')('src/main/breaker.ts');

const sample = (tokens = 1000) => ({ agentId: 'a', sessionId: 's', ts: 1, model: 'm', usd: 0, input: tokens, output: 0, cacheRead: 0, cacheCreation: 0 });
const RESET = 1789320600; // 2026-09-13T17:30:00Z
const win = (pct) => ({ usedPercentage: pct, resetsAt: RESET });

function beat(config, input, breaker = new CircuitBreaker(() => config)) {
  const [d] = breaker.tick([{ agentId: 'a', sample: sample(), progressing: true, ...input }], 1_000);
  return { state: d.state, action: d.action, breaker };
}

test('t583 S3: a Claude agent trips at 85% of its account\'s 5-hour window by default — not at 84%', () => {
  const at85 = beat({}, { window: win(85) });
  assert.equal(at85.state.level, 'steering');
  assert.equal(at85.action, 'steer', 'steer first, like every other trip');
  assert.equal(at85.state.reason, "usage window: the account's 5-hour window is 85% used (brake at 85%), resets 17:30 UTC");
  assert.equal(beat({}, { window: win(84) }).state.level, 'healthy');
  assert.equal(beat({}, { window: win(100) }).state.level, 'steering');
});

test('t583 S3: the threshold is editable; 0 turns the window brake off', () => {
  assert.equal(beat({ windowTripPercent: 70 }, { window: win(70) }).state.level, 'steering');
  assert.equal(beat({ windowTripPercent: 70 }, { window: win(69) }).state.level, 'healthy');
  assert.equal(beat({ windowTripPercent: 95 }, { window: win(90) }).state.level, 'healthy');
  assert.equal(beat({ windowTripPercent: 0 }, { window: win(100) }).state.level, 'healthy', '0 = off');
  assert.equal(beat({ enabled: false }, { window: win(100) }).state.level, 'healthy', 'the master switch still wins');
});

test('t583 S3: today\'s token caps stay the floor — they trip with no window, and with a low one', () => {
  const capOnly = beat({ agentTokenCaps: { a: 500 } }, {});
  assert.equal(capOnly.state.level, 'steering');
  assert.match(capOnly.state.reason, /^token limit: /, 'no window data → the caps are the brake, as before');
  const capWithLowWindow = beat({ agentTokenCaps: { a: 500 } }, { window: win(10) });
  assert.match(capWithLowWindow.state.reason, /^token limit: /, 'a low window never relaxes a cap');
  assert.equal(beat({ costCapTokens: 500 }, { window: win(10) }).state.level, 'steering', 'the floor-wide budget too');
  assert.equal(beat({}, {}).state.level, 'healthy', 'no window, no cap: nothing new trips');
});

test('t583 S3: same ladder — escalates one level per beat to the ceiling, recovers when the window resets', () => {
  const b = new CircuitBreaker(() => ({}));
  const tick = (pct) => b.tick([{ agentId: 'a', sample: sample(), progressing: true, ...(pct === null ? {} : { window: win(pct) }) }], 1_000)[0];
  assert.equal(tick(90).state.level, 'steering');
  const second = tick(90);
  assert.equal(second.state.level, 'constrained');
  assert.equal(second.action, 'constrain');
  assert.equal(tick(95).state.level, 'constrained', 'hardStop off: the ladder caps at constrained, never kills');
  assert.equal(tick(3).state.level, 'steering', 'the window reset: one level down per healthy beat');
  assert.equal(tick(null).state.level, 'healthy');
});

// ── wiring ──────────────────────────────────────────────────────────────────

test('t583 S3: pins — the beat passes each agent\'s live window; stale or non-Claude windows never reach the breaker', () => {
  const index = read('src/main/index.ts');
  assert.match(index, /inputs\.push\(\{\s*\n\s*agentId: id,\s*\n\s*sample,\s*\n\s*window: liveWindow\(id, now\), \/\/ t-583 S3/);
  const at = index.indexOf('function liveWindow(');
  assert.ok(at >= 0, 'liveWindow found');
  const fn = index.slice(at, index.indexOf('\n}\n', at));
  // t-583 S2b (Kelly's S3 note 4): the rule itself is behaviour-tested below (liveFiveHour); this pins
  // only the wiring — the agent's OWN tick key (Claude only), the store's entries, the beat's clock.
  assert.match(fn, /return liveFiveHour\(hookServer\.usageKeyFor\(agentId\), \(key\) => usageWindows\.entry\(key\), nowMs\);/);
  const breaker = read('src/main/breaker.ts');
  assert.match(breaker, /windowTripPercent: 85 \/\/ t-583 S3/);
  assert.match(breaker, /if \(w && cfg\.windowTripPercent > 0 && w\.usedPercentage >= cfg\.windowTripPercent\) \{/);
  const i = breaker.indexOf('usage window:');
  assert.ok(i > 0 && i < breaker.indexOf('// (a) per-agent token limit'), 'the window arm comes before, and never replaces, the caps');
  assert.match(breaker, /\/\/ \(a\) per-agent token limit[\s\S]*\/\/ \(a\) cost cap[\s\S]*\/\/ \(a\) token cap/, 'all three caps still evaluated');
});

test('t583 S3: pins — the Settings field saves a clamped 0-100 percent and reloads after save', () => {
  const s = read('src/renderer/src/components/SettingsModal.tsx');
  assert.match(s, /windowTripPercent: Number\.isFinite\(win as number\) \? Math\.min\(100, Math\.max\(0, Math\.round\(win as number\)\)\) : undefined/);
  assert.match(s, /setWindowTrip\(cc\.circuitBreaker\?\.windowTripPercent != null \? String\(cc\.circuitBreaker\.windowTripPercent\) : ''\);/);
  assert.match(s, /\{t\('settings\.autonomy\.windowTrip'\)\}\s*\n\s*<input\s*\n\s*type="number" min="0" max="100" step="5" value=\{windowTrip\}/);
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
  assert.equal(en.settings.autonomy.windowTripPlaceholder, '85 (0 = off)', 'the placeholder states the default and how to turn it off');
});

// ── t-583 S2b (god 54ae41, Kelly's S3 notes 3 + 4) ─────────────────────────────

const { liveFiveHour, clampWindowTripPercent } = require('./load-ts.cjs')('src/main/usageWindows.ts');

test('t583 S2b: liveFiveHour — only the agent\'s own account, only while its reset is ahead', () => {
  const NOW = RESET * 1000 - 60_000; // one minute before the 17:30Z reset
  const entries = {
    'claude:default': { fiveHour: { usedPercentage: 90, resetsAt: RESET } },
    'claude:cuenta-2': { fiveHour: { usedPercentage: 10, resetsAt: RESET } }
  };
  const entryFor = (k) => entries[k];
  assert.deepEqual(liveFiveHour('claude:default', entryFor, NOW), { usedPercentage: 90, resetsAt: RESET });
  assert.deepEqual(liveFiveHour('claude:cuenta-2', entryFor, NOW), { usedPercentage: 10, resetsAt: RESET }, 'its own key, never another account');
  assert.equal(liveFiveHour('claude:default', entryFor, RESET * 1000), undefined, 'at the reset: stale');
  assert.equal(liveFiveHour('claude:default', entryFor, RESET * 1000 + 1), undefined, 'past the reset: a stale 90% never keeps braking');
  assert.equal(liveFiveHour(undefined, entryFor, NOW), undefined, 'no tick yet (or a non-Claude engine): no window');
  assert.equal(liveFiveHour('claude:nobody', entryFor, NOW), undefined, 'an account with no entry');
  assert.equal(liveFiveHour('claude:x', () => ({ sevenDay: { usedPercentage: 99, resetsAt: RESET } }), NOW), undefined, 'the weekly window never brakes');
});

test('t583 S2b: windowTripPercent is clamped in main too, rounded into 0-100', () => {
  assert.equal(clampWindowTripPercent(85), 85);
  assert.equal(clampWindowTripPercent(84.6), 85);
  assert.equal(clampWindowTripPercent(-5), 0, 'below 0 → 0 (off)');
  assert.equal(clampWindowTripPercent(150), 100);
  assert.equal(clampWindowTripPercent(Number.NaN), undefined, 'not a number → unset → the default 85');
  assert.equal(clampWindowTripPercent('90'), undefined);
  const cfg = read('src/main/config.ts');
  assert.match(cfg, /next\.circuitBreaker = \{ \.\.\.patch\.circuitBreaker, windowTripPercent: clampWindowTripPercent\(patch\.circuitBreaker\.windowTripPercent\) \};/, 'writeConfig applies it');
});
