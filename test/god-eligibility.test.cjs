'use strict';

/**
 * `isGodEligible` answers ONE question: may this provider drive the god /
 * orchestrator role? It is not the same question as `canReceiveInbox` (may the
 * router deliver mail here), and the fork separated them on purpose — a provider
 * can be a perfectly good worker and still be the wrong engine to orchestrate.
 *
 * It has four consumers, and the fourth is the one that makes the others more
 * than a courtesy: the two pickers (CommandCenterPanel, OnboardingWizard) and the
 * voice policy filter all FILTER by it, and `writeConfig` REFUSES a non-eligible
 * `godProvider` at the write boundary. A filtered picker is a courtesy; the gate
 * is the guarantee.
 *
 * PINNED AS IT IS, NOT AS ANYONE WISHES IT WERE: `cursor` comes back TRUE today,
 * inherited from canReceiveInbox, and whether that is right is an open decision
 * (t-387) that belongs to the operator, not to this file. If that decision lands,
 * this test changes WITH it. A test that asserts the desired answer instead of
 * the real one is exactly what this suite has been removing.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { AGENT_PROVIDER_PRESETS, isGodEligible, canReceiveInbox } = loadTs('src/shared/agentProvider.ts');

test('the default rule: with no explicit opinion, god-eligibility IS inbox-eligibility', () => {
  const inherited = AGENT_PROVIDER_PRESETS.filter((p) => p.godEligible === undefined);
  assert.ok(inherited.length > 0, 'the fallback must actually be exercised by the table');
  for (const preset of inherited) {
    assert.equal(
      isGodEligible(preset.id),
      canReceiveInbox(preset.id),
      `${preset.id}: no explicit godEligible, so it must track canReceiveInbox`
    );
  }
});

test('kimi is the one preset that says no explicitly, and the override wins', () => {
  const kimi = AGENT_PROVIDER_PRESETS.find((p) => p.id === 'kimi');
  assert.equal(kimi.godEligible, false, 'kimi carries the explicit opinion');
  assert.equal(canReceiveInbox('kimi'), true, 'and it still receives mail as a worker');
  assert.equal(isGodEligible('kimi'), false, 'the explicit false must beat the inherited true');

  const explicit = AGENT_PROVIDER_PRESETS.filter((p) => p.godEligible !== undefined).map((p) => p.id);
  assert.deepEqual(explicit, ['kimi'], 'exactly one preset overrides the default today');
});

test('the providers that refuse mail cannot drive the god role either', () => {
  for (const id of ['copilot', 'custom']) {
    assert.equal(canReceiveInbox(id), false, `${id}: refuses mail`);
    assert.equal(isGodEligible(id), false, `${id}: therefore not god-eligible`);
  }
});

test('cursor is god-eligible TODAY, by inheritance and not by decision', () => {
  const cursor = AGENT_PROVIDER_PRESETS.find((p) => p.id === 'cursor');
  assert.equal(cursor.godEligible, undefined, 'nobody has ruled on cursor explicitly');
  assert.equal(canReceiveInbox('cursor'), true);
  assert.equal(isGodEligible('cursor'), true, 'so it inherits true — this pins reality, not approval');
});

test('a missing provider answers as claude does, rather than throwing', () => {
  assert.equal(isGodEligible(undefined), isGodEligible('claude'));
  assert.equal(isGodEligible(undefined), true);
});

test('the whole table, by name: who may orchestrate today', () => {
  const eligible = AGENT_PROVIDER_PRESETS.filter((p) => isGodEligible(p.id)).map((p) => p.id);
  const refused = AGENT_PROVIDER_PRESETS.filter((p) => !isGodEligible(p.id)).map((p) => p.id);
  assert.deepEqual(refused, ['kimi', 'copilot', 'custom'], 'three refuse: one by decision, two by inheritance');
  assert.equal(eligible.length + refused.length, AGENT_PROVIDER_PRESETS.length, 'every preset answers');
  assert.equal(eligible.length, 10);
});
