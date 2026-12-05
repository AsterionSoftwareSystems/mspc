// t-938 (the human, after t-937 folded the older models: "por defecto que sea opus 5.5, y que se
// ofrezcan los de fable obvio"). A new Claude agent defaults to Opus 5.5, and EVERY default an engine
// starts on — config.ts DEFAULTS, the tier constants behind modelForRole, and each preset's
// recommendedOrchestratorModel — must be a model its engine's catalog offers AND not one t-937 marked
// legacy: a default that the picker folds away under "Show older" would open every new agent on a
// model the list itself calls old. Exceptions are the defaults the human has not decided yet; each is
// listed, commented, and must still be legacy (fix one and its exception has to go).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { AGENT_PROVIDER_PRESETS } = loadTs('src/shared/agentProvider.ts');
const CATALOG = JSON.parse(read('src/shared/modelCatalog.json')).providers;

// Not decided by the human in t-938 (god's brief: change only Claude and Crush; list the rest).
const UNDECIDED = new Map([
  // Copilot's own default, retired by GitHub on 2026-09-01 (t-937); a non-Claude engine.
  ['copilot:recommendedOrchestratorModel', 'claude-sonnet-4.5'],
  // t-941: the worker tier (MODEL_WORKER) was the other exception; decided claude-sonnet-5-5, so it is
  // checked like every other default now.
]);

/** The engine defaults, as { key, engine, id } — id undefined means "the CLI's own default". */
function engineDefaults(cfgSrc = read('src/main/config.ts'), presets = AGENT_PROVIDER_PRESETS) {
  const out = [];
  for (const p of presets) out.push({ key: `${p.id}:recommendedOrchestratorModel`, engine: p.id, id: p.recommendedOrchestratorModel });
  for (const name of ['defaultModel', 'godModel']) {
    const m = cfgSrc.match(new RegExp(`^ {2}${name}: '([^']+)',$`, 'm'));
    assert.ok(m, `config.ts DEFAULTS.${name} not found`);
    out.push({ key: `claude:${name}`, engine: 'claude', id: m[1] });
  }
  for (const name of ['MODEL_GOD', 'MODEL_WORKER', 'MODEL_HELPER']) {
    const m = cfgSrc.match(new RegExp(`^const ${name} = '([^']+)';`, 'm'));
    assert.ok(m, `config.ts ${name} not found`);
    out.push({ key: `claude:${name}`, engine: 'claude', id: m[1] });
  }
  return out;
}

/** The violations: a default that is not in its engine's catalog, or is legacy, and is not excepted. */
function violations(defaults, catalog = CATALOG) {
  const bad = [];
  for (const d of defaults) {
    if (d.id === undefined) continue; // the CLI's own default: nothing to be stale
    const entry = (catalog[d.engine] ?? []).find((m) => m.id === d.id);
    const problem = !entry ? 'not in the catalog' : entry.legacy === true ? 'legacy' : null;
    if (problem && UNDECIDED.get(d.key) !== d.id) bad.push(`${d.key} = ${d.id} (${problem})`);
  }
  return bad;
}

test('t938: a new Claude agent defaults to Opus 5.5, and the orchestrator defaults follow it', () => {
  const cfg = read('src/main/config.ts');
  assert.match(cfg, /^ {2}defaultModel: 'claude-opus-5-5',$/m, 'DEFAULTS.defaultModel');
  assert.match(cfg, /^ {2}godModel: 'claude-opus-5-5',$/m, 'DEFAULTS.godModel');
  assert.match(cfg, /^const MODEL_GOD = 'claude-opus-5-5';/m);
  const claude = AGENT_PROVIDER_PRESETS.find((p) => p.id === 'claude');
  assert.equal(claude.recommendedOrchestratorModel, 'claude-opus-5-5');
  // Settings' chip row starts from the same default when the stored config has none.
  assert.match(read('src/renderer/src/components/SettingsModal.tsx'), /cfgX\.defaultModel \?\? 'claude-opus-5-5'\)/);
});

test('t938: Crush recommends a current OpenAI-wire model (GPT-5.6 Sol), not the legacy GPT-4o', () => {
  const crush = AGENT_PROVIDER_PRESETS.find((p) => p.id === 'crush');
  assert.equal(crush.recommendedOrchestratorModel, 'openai/gpt-5.6-sol');
});

// Ryan (t-938 R1): a catalog-valid default can still miss the bridge. Crush has no base-URL env, so
// installCrushConfig writes a crush.json that redirects ONLY the provider matching the proxy's `api`
// to the loopback sidecar; any other provider goes straight upstream, and the sidecar never sees the
// traffic it synthesizes usage/context/Stop from. The default's provider prefix must be that one.
function crushWireProvider(hiveSrc) {
  const m = hiveSrc.match(/const wireProvider = api === 'anthropic' \? 'anthropic' : 'openai';/);
  assert.ok(m, 'installCrushConfig no longer derives the redirected provider the way this test mirrors');
  return (api) => (api === 'anthropic' ? 'anthropic' : 'openai');
}
function crushBridgeMismatch(preset, wire) {
  const id = preset.recommendedOrchestratorModel;
  if (id === undefined) return null;
  const provider = id.split('/')[0];
  return provider === wire(preset.bridge.api) ? null : `${id} routes via ${provider}, the sidecar redirects only ${wire(preset.bridge.api)}`;
}

test('t938: the Crush default rides the provider the generated crush.json sends through the sidecar', () => {
  const wire = crushWireProvider(read('src/main/hive.ts'));
  const crush = AGENT_PROVIDER_PRESETS.find((p) => p.id === 'crush');
  assert.equal(crush.bridge.kind, 'proxy');
  assert.equal(crushBridgeMismatch(crush, wire), null);
  // mutant: the R1 value (catalog-valid, not legacy) is caught here even though the catalog check passes
  const r1 = { ...crush, recommendedOrchestratorModel: 'anthropic/claude-opus-5-5' };
  assert.deepEqual(violations(engineDefaults(undefined, AGENT_PROVIDER_PRESETS.map((p) => (p.id === 'crush' ? r1 : p)))), []);
  assert.notEqual(crushBridgeMismatch(r1, wire), null, 'anthropic/* default on an openai-api bridge survived');
});

test('t938: Fable 5.1 and Fable 5 are still offered, with the marks t-937 gave them', () => {
  const byId = new Map(CATALOG.claude.map((m) => [m.id, m]));
  // t-2138: Fable 5.2 is the current Fable; 5.1 stays offered under "Show older".
  assert.ok(byId.has('claude-fable-5-2') && byId.get('claude-fable-5-2').legacy === undefined, 'Fable 5.2 current');
  assert.ok(byId.has('claude-fable-5-1') && byId.get('claude-fable-5-1').legacy === true, 'Fable 5.1 offered, under Show older');
  assert.ok(byId.has('claude-fable-5') && byId.get('claude-fable-5').legacy === true, 'Fable 5 offered, under Show older');
  const ids = CATALOG.claude.map((m) => m.id);
  assert.ok(ids.indexOf('claude-fable-5-2') === 0 && ids.indexOf('claude-fable-5-1') < ids.indexOf('claude-opus-5-5'), 'Fable first');
});

test('t938: EVERY engine default is an id its catalog offers and not legacy (explicit exceptions only)', () => {
  const defaults = engineDefaults();
  assert.ok(defaults.length >= AGENT_PROVIDER_PRESETS.length + 5, 'every preset plus the five config.ts defaults');
  assert.deepEqual(violations(defaults), []);
});

test('t938: each exception is live — it names a default that exists and is still legacy', () => {
  const defaults = new Map(engineDefaults().map((d) => [d.key, d]));
  for (const [key, id] of UNDECIDED) {
    const d = defaults.get(key);
    assert.ok(d, `${key}: no such default`);
    assert.equal(d.id, id, `${key}: the default changed — drop or update its exception`);
    const entry = CATALOG[d.engine].find((m) => m.id === id);
    assert.ok(entry && entry.legacy === true, `${key}: ${id} is no longer legacy — the exception is dead`);
  }
});

test('t938 mutants: a default moved to a legacy id or to an id the catalog lacks turns the check red', () => {
  const cfg = read('src/main/config.ts');
  const mutants = [
    ['defaultModel back to Fable 5 (legacy)', cfg.replace("  defaultModel: 'claude-opus-5-5',", "  defaultModel: 'claude-fable-5',")],
    ['godModel back to Opus 5 (legacy)', cfg.replace("  godModel: 'claude-opus-5-5',", "  godModel: 'claude-opus-5',")],
    ['defaultModel to an invented id', cfg.replace("  defaultModel: 'claude-opus-5-5',", "  defaultModel: 'claude-opus-9',")],
    ['MODEL_HELPER to a legacy id', cfg.replace(/^const MODEL_HELPER = '[^']+';/m, "const MODEL_HELPER = 'claude-sonnet-5';")],
  ];
  for (const [name, src] of mutants) {
    assert.notEqual(src, cfg, `${name}: mutant did not apply`);
    assert.notDeepEqual(violations(engineDefaults(src)), [], `${name}: survived`);
  }
  const presetMutants = [
    ['crush back to GPT-4o (legacy)', 'crush', 'openai/gpt-4o'],
    ['claude orchestrator to an invented id', 'claude', 'claude-opus-9'],
    ['pi to a legacy id', 'pi', 'openai/gpt-5'],
  ];
  for (const [name, engine, id] of presetMutants) {
    const presets = AGENT_PROVIDER_PRESETS.map((p) => (p.id === engine ? { ...p, recommendedOrchestratorModel: id } : p));
    assert.notDeepEqual(violations(engineDefaults(cfg, presets)), [], `${name}: survived`);
  }
});
