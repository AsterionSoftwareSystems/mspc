'use strict';

/**
 * Voice god-filter pin (t-425). The wiring is closed — this pins it BY BEHAVIOR:
 *
 * The voice `update_setting` path is the third of the three surfaces that choose
 * a god (t-359 H1: onboarding radios, Command Center select, voice), and the last
 * one to be gated. Its SETTING_POLICY table is PRIVATE to the module, so this
 * test does not read it — it drives the exported IPC surface and asserts what a
 * spoken request actually gets back:
 *
 *   - a NON-god-eligible provider is refused, and the refusal NAMES the allowed
 *     list (the policy's own `values` mechanism, not a throw out of writeConfig);
 *   - the named list is EXACTLY the isGodEligible-filtered preset ids — proving
 *     the table derives from the flag instead of hardcoding a copy that drifts;
 *   - an eligible provider proceeds to the confirm tier (echo, needsConfirm).
 *
 * `copilot` is the refusal probe on purpose: its ineligibility is structural
 * (canReceiveInbox: false — a god that cannot receive mail cannot orchestrate),
 * so this red can never be invalidated by a provider gaining a Status event the
 * way kimi one day might. kimi's own status is asserted RELATIVE to its preset,
 * not hardcoded, for exactly that reason.
 *
 * HOW THIS RUNS WITHOUT ELECTRON: same require-cache stub as
 * updates-disabled-layers.test.cjs — installed before the module loads, because
 * realtimeActions.ts imports `ipcMain` at module scope. Every dep the exercised
 * path does not need THROWS, so a widening of the update_setting path fails loud
 * here instead of silently leaning on a permissive stub.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const handlers = new Map();
const electronStub = {
  ipcMain: { handle: (channel, fn) => { handlers.set(channel, fn); } }
};
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true, children: [], paths: [], exports: electronStub
};

const loadTs = require('./load-ts.cjs');
const { registerRealtimeActionIpc } = loadTs('src/main/realtimeActions.ts');
const { AGENT_PROVIDER_PRESETS, isGodEligible } = loadTs('src/shared/agentProvider.ts');

const mustNotReach = (name) => () => { throw new Error(`update_setting must not reach deps.${name}`); };
const deps = new Proxy({
  // hiveEnabled is the gate runAction applies to EVERY verb before dispatching,
  // so it is a legitimate member of this path (measured: the throwing proxy
  // caught it on the first run).
  hiveEnabled: () => true,
  // The action log resolves the acting god's display name through the registry
  // (also measured via the throwing proxy) — a minimal empty roster suffices.
  hiveRegistry: () => ({ agents: {}, godId: 'god' }),
  // Current value is codex so that setting claude is a REAL change — with the
  // current value equal to the request, update_setting short-circuits as a
  // no-op (ok, no confirm) and the confirm-tier assertion would measure nothing.
  getConfigValue: (key) => (key === 'godProvider' ? 'codex' : undefined),
  hiveLog: () => {}
}, {
  get(target, prop) {
    if (prop in target) return target[prop];
    return mustNotReach(String(prop));
  }
});

registerRealtimeActionIpc(deps);
const action = handlers.get('realtime:action');

test('voice registers the realtime:action handler', () => {
  assert.equal(typeof action, 'function', 'realtime:action IPC handler must be registered');
});

test('a structurally ineligible provider is refused, naming the allowed list', async () => {
  const res = await action(null, { verb: 'update_setting', key: 'godProvider', value: 'copilot' });
  assert.equal(res.ok, false, 'copilot (canReceiveInbox: false) must never be accepted as god by voice');
  assert.match(res.spoken, /godProvider must be one of/, 'the refusal must name the allowed list, not throw');
  const eligible = AGENT_PROVIDER_PRESETS.filter((p) => isGodEligible(p.id)).map((p) => p.id);
  const spokenList = /must be one of: (.+)\.$/.exec(res.spoken);
  assert.ok(spokenList, `refusal did not carry the list: "${res.spoken}"`);
  assert.deepEqual(
    spokenList[1].split(',').map((s) => s.trim()).sort(),
    [...eligible].sort(),
    'the spoken allowed list must be EXACTLY the isGodEligible-filtered presets — a drifted copy here reopens t-359 H1 by voice'
  );
});

test("kimi's voice verdict tracks its preset, not a hardcoded belief", async () => {
  const res = await action(null, { verb: 'update_setting', key: 'godProvider', value: 'kimi' });
  if (isGodEligible('kimi')) {
    assert.equal(res.ok, true, 'kimi is preset-eligible, so voice must accept it to the confirm tier');
  } else {
    assert.equal(res.ok, false, 'kimi reports no ctx% today (no Status event) — voice must refuse it while the preset says ineligible');
  }
});

test('an eligible provider proceeds to the confirm tier with an echo', async () => {
  const res = await action(null, { verb: 'update_setting', key: 'godProvider', value: 'claude' });
  assert.equal(res.ok, true, 'claude is god-eligible and must pass the filter');
  assert.equal(res.needsConfirm, true, 'godProvider is confirm-tier: it must ask before persisting');
  assert.match(res.spoken, /claude/, 'the echo must name the new value');
});
