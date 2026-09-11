'use strict';

// Activation-funnel telemetry (v0.4.7): the 5 new events must pass the analytics
// allowlist, enforce their closed enums (drop any unknown key), stay anonymous, and
// be wired at the four spawn-funnel sites in index.ts. index.ts imports electron and
// cannot load under plain node, so its wiring is asserted against the source text —
// the same pattern the rest of the suite uses for main-process wiring.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

// Stub the build-time key + PostHog BEFORE analytics.ts loads, exactly like
// update-applied.test.cjs, so the class runs end to end with no network or key.
globalThis.__POSTHOG_KEY__ = 'test-key';
globalThis.__POSTHOG_HOST__ = 'https://example.invalid';
delete process.env.DO_NOT_TRACK;

const captured = [];
// t-501: every PostHog client the class builds is recorded, so "the fork never
// builds one" is a measurement, not an inference from an empty `captured`.
const clients = [];
class FakePostHog {
  constructor() { clients.push(this); }
  capture(payload) { captured.push(payload); }
  async shutdown() {}
}
const posthogPath = require.resolve('posthog-node');
require.cache[posthogPath] = {
  id: posthogPath, filename: posthogPath, loaded: true, exports: { PostHog: FakePostHog }
};

const { Analytics } = loadTs('src/main/analytics.ts');
const { ANALYTICS_DISABLED } = loadTs('src/shared/buildFlags.ts');

function freshDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'md-telemetry-funnel-'));
}

/** One boot with every upstream precondition met, so what it sends is down to
 *  the fork's own decision alone. */
function bootedAnalytics() {
  const dir = freshDir();
  const a = new Analytics();
  a.init({ stateDir: dir, appVersion: '0.4.7', enabled: true });
  return { a, dir };
}

const FUNNEL = [
  ['onboarding_completed', { provider: 'gemini' }],
  ['agent_spawn_attempted', { provider: 'claude' }],
  ['agent_spawn_failed', { provider: 'codex', reason: 'cli_missing' }],
  ['agent_install_started', { provider: 'claude', rung: 'npm' }],
  ['agent_install_finished', { provider: 'claude', rung: 'npm', outcome: 'install_failed' }]
];

// t-501: upstream asserted what these sends carry. The fork builds with analytics
// OFF by decision (shared/buildFlags.ts ANALYTICS_DISABLED): init() returns before
// it mints an id, touches the version stamp or builds a client. So each test pins
// that truth, with every upstream precondition met (a key, consent, no
// DO_NOT_TRACK). Flip ANALYTICS_DISABLED and every one of them goes red.

test('the fork sends none of the five funnel events, even with a key, consent and no DO_NOT_TRACK', () => {
  assert.equal(ANALYTICS_DISABLED, true, 'the fork builds with analytics off (shared/buildFlags.ts)');
  const before = captured.length;
  const { a } = bootedAnalytics();
  for (const [event, props] of FUNNEL) a.track(event, props);
  assert.equal(captured.length, before, 'no funnel event may be captured');
  assert.equal(clients.length, 0, 'no PostHog client is ever built');
});

test('a smuggled property goes nowhere: the fork sends no event to carry it', () => {
  const before = captured.length;
  const { a } = bootedAnalytics();
  a.track('agent_spawn_failed', { provider: 'claude', reason: 'spawn_error', cwd: '/Users/someone/secret-repo' });
  assert.equal(captured.length, before);
  assert.ok(!JSON.stringify(captured).includes('secret-repo'), 'the path never reached a client');
});

test('the fork mints no install id, so no funnel event could ever be tied to an install', () => {
  const { a, dir } = bootedAnalytics();
  a.track('agent_install_finished', { provider: 'claude', rung: 'native', outcome: 'agent_launched' });
  assert.equal(fs.existsSync(path.join(dir, 'telemetry-install-id')), false);
  assert.deepEqual(fs.readdirSync(dir), [], 'booting writes nothing into the state dir');
});

// ── index.ts wires the funnel at the four spawn sites ─────────────────────────

const main = fs.readFileSync(path.resolve(__dirname, '..', 'src/main/index.ts'), 'utf8');

test('agent_spawn_attempted fires once per attempt, gated against the install relaunch', () => {
  assert.match(main, /if \(!opts\.noAutoInstall\) analytics\.track\('agent_spawn_attempted', \{ provider \}\);/);
});

test('the real spawn reports both success and failure', () => {
  assert.match(main, /if \(res\.ok\) analytics\.track\('agent_spawned', \{ provider \}\);/);
  assert.match(main, /else analytics\.track\('agent_spawn_failed', \{ provider, reason: spawnFailReason\(res\.error\) \}\);/);
});

test('the missing-CLI branch distinguishes installer-running, Mode 2, and spawn error', () => {
  assert.match(main, /analytics\.track\('agent_install_started', \{ provider, rung: rung\.kind \}\);/);
  assert.match(main, /analytics\.track\('agent_spawn_failed', \{ provider, reason: 'cli_missing' \}\);/);
});

test('the install-PTY exit reports whether the auto-installer completed', () => {
  assert.match(main, /analytics\.track\('agent_install_finished', \{ provider, rung: pending\.rung, outcome: 'agent_launched' \}\);/);
  assert.match(main, /analytics\.track\('agent_install_finished', \{ provider, rung: pending\.rung, outcome: 'install_failed' \}\);/);
});

test('onboarding completion is reported on the false to true transition', () => {
  assert.match(main, /if \(!wasOnboarded && next\.onboardingComplete\) \{/);
  assert.match(main, /analytics\.track\('onboarding_completed', \{ provider: next\.godProvider \?\? 'claude' \}\);/);
});
