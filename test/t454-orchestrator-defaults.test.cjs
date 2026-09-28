// t-454 (Nicolás: 'Opus 5 y astra 6 low'): a NEW orchestrator defaults to Opus 5 on Claude; on Codex it
// stays GPT-6 Astra, and nothing forces an effort, so the CLI's own default for Astra (LOW) applies.
// Defaults only: a stored godModel still wins, and no stored config is rewritten.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { providerPreset } = loadTs('src/shared/agentProvider.ts');
const CATALOG = JSON.parse(read('src/shared/modelCatalog.json'));
const catalogIds = JSON.stringify(CATALOG);

// t-938 (the human: 'por defecto que sea opus 5.5'): Opus 5 went legacy in t-937, so the Claude
// orchestrator default moved to Opus 5.5. The pins below follow it; the rest of t-454 is unchanged.
test('Claude: a new orchestrator is recommended Opus 5.5, an id the model picker offers', () => {
  const rec = providerPreset('claude').recommendedOrchestratorModel;
  assert.equal(rec, 'claude-opus-5-5');
  assert.ok(catalogIds.includes(`"id": "${rec}"`) || catalogIds.includes(`"id":"${rec}"`), 'the recommendation is in the catalog');
  const cfg = read('src/main/config.ts');
  assert.match(cfg, /^ {2}godModel: 'claude-opus-5-5',$/m, 'a new config (DEFAULTS) starts the god on Opus 5.5');
  assert.match(cfg, /^const MODEL_GOD = 'claude-opus-5-5';/m, 'the last-resort god model is Opus 5.5 too');
  assert.doesNotMatch(cfg, /claude-opus-4-8/, 'no Opus 4.8 default left in config.ts');
});

test('Codex: the orchestrator stays GPT-6 Astra, and nothing forces an effort (the CLI default, LOW, applies)', () => {
  const p = providerPreset('codex');
  assert.equal(p.recommendedOrchestratorModel, 'gpt-6-astra');
  const shown = JSON.stringify(p);
  assert.doesNotMatch(shown, /model_reasoning_effort|reasoning[_-]?effort/i, 'the preset carries no effort setting');
  assert.doesNotMatch(String(p.defaultCommand ?? ''), /medium/, 'the default command does not force medium');
});

test('defaults only: a stored godModel still wins, and stored configs are merged over the defaults, never rewritten', () => {
  const cfg = read('src/main/config.ts');
  assert.match(cfg, /return config\?\.godModel \?\? preset\.recommendedOrchestratorModel \?\? MODEL_GOD;/);
  assert.match(cfg, /\{ \.\.\.DEFAULTS, \.\.\.parsed \}/, 'a stored config (its own godModel included) overrides the defaults');
});

// t-938: the recommendation the copy names followed the default to Opus 5.5.
test('the onboarding copy names Opus 5.5 in every locale, and nowhere Opus 4.8', () => {
  for (const c of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const o = JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`)).onboarding.orchestrator;
    for (const k of ['cliAgentPlain', 'cliAgent']) {
      assert.ok(o[k].includes('Opus 5.5'), `${c} onboarding.orchestrator.${k} names Opus 5.5`);
      assert.ok(!o[k].includes('Opus 4.8'), `${c} onboarding.orchestrator.${k} still names Opus 4.8`);
    }
  }
  assert.doesNotMatch(read('src/renderer/src/components/OnboardingWizard.tsx'), /Opus 4\.8/);
});
