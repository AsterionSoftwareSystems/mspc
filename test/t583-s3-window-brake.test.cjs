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
  assert.match(fn, /const key = hookServer\.usageKeyFor\(agentId\);/, 'only the account the agent\'s OWN ticks report — Claude only');
  assert.match(fn, /return w && w\.resetsAt \* 1000 > nowMs \?/, 'a window past its reset is ignored');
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
