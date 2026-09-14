'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  classifyEngineAvailability,
  engineBlocksOnboarding,
  engineAvailabilityBadgeKey
} = loadTs('src/shared/engineAvailability.ts');
const { toolCatalog } = loadTs('src/shared/toolCatalog.ts');
const { AGENT_PROVIDER_PRESETS, canReceiveInbox } = loadTs('src/shared/agentProvider.ts');
const EN = require('../src/renderer/src/i18n/locales/en.json');

// Build what `tools:status` returns for a machine where `found` lists the only
// binaries present. Mirrors the main-process handler's shape without electron.
function statusesFor(found) {
  return toolCatalog().map((spec) => ({
    ...spec,
    installCommand: spec.install.posix,
    found: !!spec.bin && found.includes(spec.bin),
    path: spec.bin && found.includes(spec.bin) ? `/usr/local/bin/${spec.bin}` : null
  }));
}

test('an installed engine is installed, whatever its installer story', () => {
  const s = statusesFor(['claude', 'grok']);
  assert.equal(classifyEngineAvailability(s, 'claude').state, 'installed');
  assert.equal(classifyEngineAvailability(s, 'grok').state, 'installed');
  assert.equal(classifyEngineAvailability(s, 'grok').path, '/usr/local/bin/grok');
});

test('a missing engine with an installer installs on first run and does not block', () => {
  const s = statusesFor([]);
  for (const id of ['claude', 'codex', 'opencode', 'crush', 'pi', 'copilot']) {
    const a = classifyEngineAvailability(s, id);
    assert.equal(a.state, 'installs-on-first-run', id);
    assert.ok(a.installCommand.length > 0, id);
    assert.equal(engineBlocksOnboarding(a), false, id);
  }
});

test('the repro: grok, antigravity and qwen are offered by the wizard but cannot install', () => {
  const s = statusesFor([]);
  const offered = AGENT_PROVIDER_PRESETS.filter((p) => canReceiveInbox(p.id)).map((p) => p.id);
  for (const id of ['grok', 'antigravity', 'qwen']) {
    assert.ok(offered.includes(id), `${id} is on the picker`);
    const a = classifyEngineAvailability(s, id);
    assert.equal(a.state, 'not-installable', id);
    assert.equal(engineBlocksOnboarding(a), true, id);
    assert.equal(engineAvailabilityBadgeKey(a), 'engineStatus.notInstalled');
    // t-590: the explanation is the locale's engineStatus.notInstallable, rendered as the wizard renders it.
    const msg = EN.engineStatus.notInstallable.replace('{{name}}', 'Grok').replace('{{godName}}', 'Michael');
    assert.match(msg, /not installed/);
    assert.match(msg, /check again/);
    assert.match(msg, /Claude Code/);
    assert.doesNotMatch(msg, /[–—-]/, 'no dashes in user facing prose');
  }
});

test('no probe result means unknown, and unknown never blocks', () => {
  const a = classifyEngineAvailability(undefined, 'grok');
  assert.equal(a.state, 'unknown');
  assert.equal(engineBlocksOnboarding(a), false);
  assert.equal(engineAvailabilityBadgeKey(a), null);
  // a probe that ran but lacks the row behaves the same
  assert.equal(classifyEngineAvailability([], 'grok').state, 'unknown');
});

test('only the dead end has a message', () => {
  const s = statusesFor(['claude']);
  // t-590: the wizard shows engineStatus.notInstallable exactly while the pick blocks.
  assert.equal(engineBlocksOnboarding(classifyEngineAvailability(s, 'claude')), false);
  assert.equal(engineBlocksOnboarding(classifyEngineAvailability(s, 'codex')), false);
});
