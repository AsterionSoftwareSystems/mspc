'use strict';

/**
 * The first screen a new user sees picks the engine that will run their god, and
 * it used to offer engines that cannot do the job — the wizard was filtering on
 * `canReceiveInbox`, which answers a different question. Adopting upstream's
 * structure moved it to `onboardingEngineChoices()`, which delegates to this
 * fork's `modelProvidersForAgent(true)` and therefore filters by isGodEligible.
 *
 * The second half is a copy bug the operator could see: one `stayAwakeDesc` key
 * held macOS-only text and was shown on every platform, with a button below it
 * deep-linking an x-apple.systempreferences: URI. On Linux that pane does not
 * exist. The generic-sounding key holding Mac-only copy IS the bug, so the key
 * was split per platform and the old names deleted.
 *
 * WHAT THIS DOES NOT PROVE, stated rather than implied:
 *   - that the wizard renders these rows. OnboardingWizard is a large component
 *     driven by stores and window.cth; the grouping function is exercised here,
 *     the JSX that consumes it is not.
 *   - that `platform === 'darwin' ? 'mac' : …` maps correctly. That ternary lives
 *     in the component. What is pinned here is the contract it depends on: every
 *     key it can possibly build exists in every locale, and the old generic names
 *     are gone so they cannot be resurrected by a copy-paste.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { onboardingEngineChoices } = loadTs('src/renderer/src/store/config.ts');
const { AGENT_PROVIDER_PRESETS, isGodEligible, canReceiveInbox } = loadTs('src/shared/agentProvider.ts');

const ids = (list) => list.map((p) => p.id);

test('the engines offered as orchestrator are exactly the god-eligible ones', () => {
  const { eligible } = onboardingEngineChoices();
  assert.deepEqual(
    ids(eligible),
    AGENT_PROVIDER_PRESETS.filter((p) => isGodEligible(p.id) && p.supportsModel).map((p) => p.id),
    'the wizard must not offer an engine the config layer would then refuse'
  );
  assert.ok(!ids(eligible).includes('kimi'), 'kimi is a worker here, not an orchestrator');
});

test('engines that cannot orchestrate are SHOWN, not hidden', () => {
  const { eligible, workersOnly } = onboardingEngineChoices();
  assert.deepEqual(ids(workersOnly).sort(), ['copilot', 'kimi'], 'the disabled rows are named, so the constraint is legible');
  const both = ids(eligible).filter((id) => ids(workersOnly).includes(id));
  assert.deepEqual(both, [], 'no preset may appear in both groups');
});

test('custom belongs to neither group — it is bring-your-own-command', () => {
  const { eligible, workersOnly } = onboardingEngineChoices();
  assert.ok(!ids(eligible).includes('custom'));
  assert.ok(!ids(workersOnly).includes('custom'));
});

test('the workers-only rows do NOT share one reason — this fork made them differ', () => {
  // Upstream prints a single hint, "Can't drain hive mail yet", because upstream's
  // disabled set is exactly the set with no inbox drain. Ours is not: this fork
  // GAVE Kimi a working hook bridge, so Kimi is in that group for a different
  // reason. Printing upstream's sentence over Kimi would put a claim on screen
  // that this fork's own code disproves — so the reason is derived per row.
  const { workersOnly } = onboardingEngineChoices();
  const reasons = new Set(workersOnly.map((p) => canReceiveInbox(p.id)));
  assert.equal(reasons.size, 2, 'the two rows need two different sentences');
  assert.equal(canReceiveInbox('kimi'), true, 'kimi DOES drain mail — the no-drain hint would be false over it');
  assert.equal(canReceiveInbox('copilot'), false, 'copilot is the row the no-drain hint is true for');
});

// ── i18n: the keys the wizard can build must exist wherever it can build them ──

const LOCALES = ['en', 'ar', 'zh-CN'];
const locale = (name) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/i18n/locales', `${name}.json`), 'utf8'));
const at = (obj, dotted) => dotted.split('.').reduce((o, k) => (o === undefined ? undefined : o[k]), obj);

test('every per-platform stay-awake key resolves in every locale', () => {
  for (const name of LOCALES) {
    const data = locale(name);
    for (const os of ['Mac', 'Windows', 'Linux']) {
      const key = `onboarding.permissions.stayAwakeDesc${os}`;
      const value = at(data, key);
      assert.equal(typeof value, 'string', `${name}: ${key} must resolve`);
      assert.ok(value.trim().length > 0, `${name}: ${key} must not be empty`);
    }
    // The deep-link button exists only where a deep link does. Linux gets the
    // text without a button rather than a button that goes nowhere.
    for (const os of ['Mac', 'Windows']) {
      assert.equal(typeof at(data, `onboarding.permissions.openBattery${os}`), 'string', `${name}: openBattery${os}`);
    }
    assert.equal(at(data, 'onboarding.permissions.openBatteryLinux'), undefined, `${name}: no Linux deep link exists`);
  }
});

test('the old generic key names are GONE, in every locale', () => {
  // Leaving a generic-sounding key holding Mac-only copy is the trap that caused
  // the bug; a key that still resolves is a key someone will reach for again.
  for (const name of LOCALES) {
    const data = locale(name);
    assert.equal(at(data, 'onboarding.permissions.stayAwakeDesc'), undefined, `${name}: stayAwakeDesc must not resolve`);
    assert.equal(at(data, 'onboarding.permissions.openBattery'), undefined, `${name}: openBattery must not resolve`);
  }
});

test('both workers-only hints exist everywhere, and they are different sentences', () => {
  for (const name of LOCALES) {
    const data = locale(name);
    const drain = at(data, 'onboarding.orchestrator.workersOnlyHint');
    const ctx = at(data, 'onboarding.orchestrator.workersOnlyHintNoContext');
    assert.equal(typeof drain, 'string', `${name}: workersOnlyHint`);
    assert.equal(typeof ctx, 'string', `${name}: workersOnlyHintNoContext`);
    assert.notEqual(drain, ctx, `${name}: two rows, two reasons — identical text would defeat the split`);
  }
});

test('a key that should not resolve does not — the lookup can actually fail', () => {
  // Control for the lookup itself: without this, a broken `at()` would make every
  // assertion above pass by returning undefined... or by never returning it.
  for (const name of LOCALES) {
    assert.equal(at(locale(name), 'onboarding.permissions.thisKeyDoesNotExist'), undefined);
    assert.notEqual(at(locale(name), 'onboarding.permissions.stayAwakeDescMac'), undefined);
  }
});
