'use strict';

/**
 * ADD AGENT USED TO ACCEPT A SESSION ID IT WAS GOING TO THROW AWAY.
 *
 * The spawn's generic resume arm (main/index.ts) needs one of two things from the
 * preset to act: a `resumeFlag` appended as `<flag> <id>`, or a `resumeSubcommand`
 * placed at argv[0]. A provider with neither gets past the `if` and nothing
 * happens. And `resumeNotFound` — the one signal that travels back to the dialog
 * and makes it say "started fresh" — is raised only on the Codex path. So for
 * kimi the id was typed, accepted, and dropped without a word.
 *
 * IT IS NOT FIXED BY GIVING KIMI A resumeFlag, and that is measured, not
 * preferred: `--agent-file` cannot be combined with `--session`/`--continue`, and
 * kimi's own preset says so in as many words right above `resumeFlag: undefined`.
 * A flag there would break the bridge that carries the hive protocol. The honest
 * fix is that the field stops accepting what it cannot use.
 *
 * THE PREDICATE IS THE POINT. Both the field and the provider-switch reset now
 * ask the same function, because the failure mode this whole card is about is two
 * copies of one rule quietly disagreeing — the UI thought it could resume, the
 * spawn knew it could not, and the user was the only one who found out.
 *
 * WHAT THIS DOES NOT PROVE, stated rather than implied: that the rendered input
 * actually carries `disabled`. The field lives inside AddAgentModal's `workspace`
 * section, and the section is component state that starts at `identity`, so a
 * static render never reaches it — there is no interaction in this harness to
 * switch tabs. The predicate is exercised for real; its three uses are pinned as
 * CALL SITES, which is weaker than a render and is said so here rather than
 * dressed up.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { AGENT_PROVIDER_PRESETS, providerCanResume, isClaudeProvider } = loadTs('src/shared/agentProvider.ts');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('the answer is the MECHANISM, not a list of engine names', () => {
  const can = AGENT_PROVIDER_PRESETS.filter((p) => providerCanResume(p.id)).map((p) => p.id);
  const cannot = AGENT_PROVIDER_PRESETS.filter((p) => !providerCanResume(p.id)).map((p) => p.id);
  // Both groups must be non-empty or every claim below is vacuous.
  assert.ok(can.length > 0, 'no provider can resume — the predicate answers false for everything');
  assert.ok(cannot.length > 0, 'every provider can resume — then there was nothing to fix');

  for (const preset of AGENT_PROVIDER_PRESETS) {
    const byMechanism = isClaudeProvider(preset.id) || !!preset.resumeFlag || !!preset.resumeSubcommand;
    assert.equal(providerCanResume(preset.id), byMechanism,
      `${preset.id}: the answer must follow the preset's resume mechanism, not a hardcoded name`);
  }
  assert.deepEqual(cannot, ['kimi', 'qwen', 'opencode', 'custom'],
    'the four engines with no resume mechanism today');
});

test('kimi is in the refusing group, and NOT by adding a flag it must not have', () => {
  const kimi = AGENT_PROVIDER_PRESETS.find((p) => p.id === 'kimi');
  assert.equal(providerCanResume('kimi'), false);
  assert.equal(kimi.resumeFlag, undefined,
    '`--agent-file` cannot be combined with --session/--continue — a flag here breaks the bridge');
  assert.equal(kimi.resumeSubcommand, undefined);
  // The preset carries that reason in prose directly above the field. If someone
  // deletes the warning while adding the flag, the line above already fails; this
  // keeps the REASON attached to the decision.
  const src = read('src/shared/agentProvider.ts');
  assert.match(src, /cannot be combined with `--session`\/`--continue`/,
    'the reason kimi spawns fresh must stay next to the field it explains');
});

test('claude answers true without a preset flag, because it resumes by another path', () => {
  const claude = AGENT_PROVIDER_PRESETS.find((p) => p.id === 'claude');
  assert.equal(providerCanResume('claude'), true);
  assert.ok(claude.resumeFlag, 'claude does carry one, and the predicate must not depend on that alone');
  // An unknown id must not inherit "can resume" — the install-ladder lesson.
  assert.equal(providerCanResume('a-provider-that-does-not-exist'), false,
    'an unrecognised engine must claim nothing');
  assert.equal(providerCanResume(undefined), true, 'undefined means claude, as everywhere else');
});

test('the THIRD copy is gone too — Restart & Continue asks the same predicate', () => {
  // CommandCenterPanel derived the rule by hand a third time, to decide whether
  // to offer "Restart & Continue". Measured equivalent BEFORE swapping it, across
  // all thirteen presets: the hand-written form and the predicate agree on every
  // one. They differ on exactly one input, `undefined` — the inline resolves it
  // through providerPreset to the `custom` fallback (false) while the predicate
  // reads it as claude (true), which is the house convention isGodEligible and
  // canReceiveInbox already follow. That input cannot reach this site:
  // `inferAgentProvider` is typed to return an AgentProvider, never undefined.
  // So this was a refactor, not a behaviour change — which is the thing worth
  // checking before calling something a refactor.
  const ui = read('src/renderer/src/components/CommandCenterPanel.tsx');
  assert.match(ui, /providerCanResume\(agentProvider\)/,
    'Restart & Continue must ask the predicate, not re-derive the rule a third time');
  assert.doesNotMatch(ui, /agentProvider === 'claude' \|\| agentPreset\.resumeFlag/,
    'the hand-written copy is back — three copies is how the first two stopped agreeing');

  // And the equivalence itself, so a future preset that breaks it is caught here
  // rather than by a user wondering why a button vanished.
  for (const preset of AGENT_PROVIDER_PRESETS) {
    const inline = preset.id === 'claude' || !!preset.resumeFlag || !!preset.resumeSubcommand;
    assert.equal(providerCanResume(preset.id), inline,
      `${preset.id}: the predicate no longer agrees with the rule it replaced`);
  }
});

test('the field and the provider reset ask the SAME predicate — CALL-SITE pin', () => {
  // A call-site pin rather than a definition pin: it goes red when nobody calls
  // the predicate, not merely when the function disappears. It is still weaker
  // than a render, and the header says why a render is not available here.
  const ui = read('src/renderer/src/components/AddAgentModal.tsx');
  const calls = [...ui.matchAll(/providerCanResume\s*\(/g)];
  assert.ok(calls.length >= 2,
    `AddAgentModal must ASK the predicate, not re-derive the rule (found ${calls.length} call sites)`);

  // The old inline triple is what the predicate replaced. If it comes back, the
  // two copies can drift again — which is the bug, not a style preference.
  assert.doesNotMatch(ui, /!nextPreset\.resumeFlag && !nextPreset\.resumeSubcommand/,
    'the rule was re-inlined next to the predicate — that is exactly how the two stopped agreeing');

  // The input must refuse the value, and `resuming` must refuse to send it even
  // if something put one there.
  assert.match(ui, /disabled=\{!canResume\}/, 'the resume input no longer refuses an id it cannot use');
  assert.match(ui, /const canResume = providerCanResume\(provider\)/, 'the field must derive from the predicate');
  assert.match(ui, /const resuming = canResume && resumeSessionId/,
    'a value that survives a provider switch must still not reach the spawn payload');
});
