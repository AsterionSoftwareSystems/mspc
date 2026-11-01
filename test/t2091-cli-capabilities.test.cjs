'use strict';

/**
 * t-2091 — the model catalog brought up to the vendors' 2026-10-31 lineup (Kevin's report,
 * research/munder-difflin/t-2091-kevin.md), under the human's rule: "don't remove the old ones —
 * put them under a see-older button". So nothing is deleted: superseded rows carry `legacy: true`,
 * and the pickers fold them. Follows t937-model-lineup.test.cjs's pattern exactly.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const catalog = require('../src/shared/modelCatalog.json');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { providerPreset } = loadTs('src/shared/agentProvider.ts');
const { OSS_LOCAL_PICKS, OSS_PROVIDER_PICKS } = loadTs('src/shared/ossModels.ts');
const entries = (p) => catalog.providers[p] ?? [];
const byId = (p, id) => entries(p).find((m) => m.id === id);

/** Every id the catalog offered on MSPC main 99bc6fa4f, before this card. GENERATED from that
 *  commit, not retyped. The human's rule makes this a subset check forever: a later card may add,
 *  relabel or mark legacy, never delete. */
const IDS_BEFORE_T2091 = {
  "claude": ["claude-fable-5-1", "claude-fable-5", "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-8[1m]", "claude-opus-4-7", "claude-opus-4-6", "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6", "claude-sonnet-4-6[1m]", "claude-haiku-5-5", "claude-haiku-4-5-20251001"],
  "codex": ["gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5"],
  "grok": ["grok-4.7", "grok-4.6", "grok-4.5"],
  "kimi": ["kimi-code/k3", "kimi-code/k3-256k", "kimi-code/kimi-for-coding", "kimi-code/kimi-for-coding-highspeed"],
  "gemini": ["auto", "pro", "flash", "flash-lite"],
  "antigravity": ["Gemini 3.8 Flash (Medium)", "Gemini 3.7 Flash (Medium)", "Gemini 3.6 Flash (Medium)", "Gemini 3.1 Pro (High)", "Gemini 3.1 Pro (Low)", "Gemini 3.5 Flash (High)", "Gemini 3.5 Flash (Medium)", "Gemini 3.5 Flash (Low)", "Claude Sonnet 4.6 (Thinking)", "Claude Opus 4.6 (Thinking)", "GPT-OSS 120B (Medium)"],
  "qwen": ["qwen3-coder-plus", "qwen3-coder-next", "qwen3.7-plus", "qwen3-max-2026-01-23", "qwen3-coder", "qwen-max"],
  "opencode": ["anthropic/claude-sonnet-5-5", "anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5", "anthropic/claude-haiku-4-5", "openai/gpt-5", "openai/gpt-5-mini", "openrouter/anthropic/claude-sonnet-5.5", "openrouter/anthropic/claude-sonnet-4.5", "google/gemini-3.8-flash", "google/gemini-2.5-pro", "local/llama3"],
  "crush": ["anthropic/claude-sonnet-5-5", "anthropic/claude-sonnet-5", "anthropic/claude-opus-5", "anthropic/claude-opus-5-5", "openai/gpt-5.6-sol", "openai/gpt-4o", "openai/o3", "gemini/gemini-3.8-flash", "gemini/gemini-2.5-pro", "openrouter/auto", "openai/local"],
  "pi": ["anthropic/claude-sonnet-5-5", "anthropic/claude-sonnet-5", "anthropic/claude-opus-5", "anthropic/claude-opus-5-5", "openai/gpt-5", "google/gemini-3.8-flash", "google/gemini-2.5-pro", "groq/llama-3.3-70b-versatile", "groq/llama-3.3-70b", "local/llama3"],
  "copilot": ["auto", "claude-opus-5.5", "claude-sonnet-4.5", "claude-sonnet-4", "gpt-5.4", "gpt-5"],
  "cursor": ["auto", "gpt-5.6-luna-high", "gpt-5.6-sol-medium", "gpt-5.6-sol-high", "composer-2.5", "composer-2.5-fast", "gpt-5.2", "claude-opus-4-8-high", "claude-sonnet-5-thinking-high"],
  "custom": []
};

test('t2091: NO entry was deleted — every id offered before this card is still offered, per engine', () => {
  for (const [provider, before] of Object.entries(IDS_BEFORE_T2091)) {
    const now = new Set(entries(provider).map((m) => m.id));
    const gone = before.filter((id) => !now.has(id));
    assert.deepEqual(gone, [], `${provider}: removed ${gone.join(', ')} — mark it legacy instead`);
  }
});

test('t2091: `legacy` is an optional boolean, only ever true, and ids stay unique per engine', () => {
  for (const [provider, list] of Object.entries(catalog.providers)) {
    const seen = new Set();
    for (const m of list) {
      if ('legacy' in m) assert.equal(m.legacy, true, `${provider}/${m.id}: legacy must be absent or true`);
      if (m.id === undefined) continue;
      assert.ok(!seen.has(m.id), `${provider}: ${m.id} twice`);
      seen.add(m.id);
    }
  }
});

test('t2091: the additions are there, in the places the research note asked for', () => {
  assert.ok(byId('codex', 'gpt-6.1-sol'), 'GPT-6.1 Sol missing from codex');
  assert.ok(byId('codex', 'gpt-6.1-terra'), 'GPT-6.1 Terra missing from codex');
  const codexIds = entries('codex').map((m) => m.id);
  assert.ok(codexIds.indexOf('gpt-6.1-sol') < codexIds.indexOf('gpt-6-sol'), 'GPT-6.1 Sol sits above the plain GPT-6 Sol (newest-first)');

  assert.ok(byId('antigravity', 'Gemini 4 Argon (High)'), 'Gemini 4 Argon missing from antigravity');
  assert.equal(entries('antigravity')[1].id, 'Gemini 4 Argon (High)', 'Argon is the first real row (after the CLI-default placeholder)');
  for (const id of ['Claude Sonnet 5.5 (Thinking)', 'Claude Opus 5.5 (Thinking)']) assert.ok(byId('antigravity', id), id);

  for (const id of ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'claude-sonnet-5.5', 'claude-haiku-5.5', 'claude-opus-5', 'claude-sonnet-5', 'claude-opus-4.8', 'gemini-3.8-flash']) {
    assert.ok(byId('copilot', id), `copilot: ${id} missing`);
  }
  assert.equal(entries('copilot')[0].label, 'Copilot default', 'no retired model named as the default');

  for (const [p, id] of [['opencode', 'google/gemini-4-argon'], ['crush', 'gemini/gemini-4-argon'], ['pi', 'google/gemini-4-argon']]) {
    assert.ok(byId(p, id), `${p}: ${id} missing`);
  }
});

test('t2091: every gpt-6.1-* codex row pins the CLI-floor hint in its label (Kelly\'s KM2, required)', () => {
  // Jim's P2 fix (this floor runs codex-cli 0.154.0, gpt-6.1-* needs >= 0.159.0) is the only
  // user-facing protection against a spawn that fails here. Without this assertion a later
  // catalog refresh could drop the hint silently -- Kelly's mutant (dropping it from the label)
  // survived the first pass with no test change. Pin it directly.
  const sixOnePlus = entries('codex').filter((m) => typeof m.id === 'string' && /^gpt-6\.1-/.test(m.id));
  assert.ok(sixOnePlus.length >= 2, 'expected gpt-6.1-sol and gpt-6.1-terra to exist');
  for (const m of sixOnePlus) {
    assert.match(m.label, /needs Codex CLI 0\.159\+/, `${m.id}: label must carry the CLI-floor hint`);
  }
});

test('t2091: what the report could not verify is NOT invented', () => {
  // No Grok 5, no Kimi K4, no Qwen4/newer qwen3-max snapshot, no composer-3, no DeepSeek V5,
  // no new gpt-oss size — none of these cleared the research note's evidence bar, so none exist
  // anywhere in the catalog or the OSS picks.
  const haystack = JSON.stringify(catalog) + JSON.stringify(OSS_LOCAL_PICKS) + JSON.stringify(OSS_PROVIDER_PICKS);
  for (const unconfirmed of ['grok-5', 'grok-4.8', 'kimi-code/k4', 'qwen4', 'qwen3-max-2026-10', 'composer-3', 'deepseek-v5', 'deepseek-r2']) {
    assert.ok(!haystack.toLowerCase().includes(unconfirmed), `found unconfirmed id "${unconfirmed}" — it should not have been added`);
  }
  // cursor and kimi and grok and qwen and gemini got no catalog additions at all this card.
  for (const [p, before] of [['cursor', IDS_BEFORE_T2091.cursor], ['kimi', IDS_BEFORE_T2091.kimi], ['grok', IDS_BEFORE_T2091.grok], ['qwen', IDS_BEFORE_T2091.qwen], ['gemini', IDS_BEFORE_T2091.gemini]]) {
    const beforeSet = new Set(before);
    const added = entries(p).map((m) => m.id).filter((id) => id && !beforeSet.has(id));
    assert.deepEqual(added, [], `${p}: nothing added this card`);
  }
});

test('t2091: the rows the report calls superseded are marked legacy — and the new ones are not', () => {
  // Jim's first-pass review (2026-10-31): agy is not installed on this floor and neither
  // source gives agy's literal display string for Argon, so "Gemini 3.1 Pro (High)" stays
  // the verified default and is NOT folded — only (Low) and the Claude 4.6 rows are legacy.
  for (const id of ['Gemini 3.1 Pro (Low)', 'Claude Sonnet 4.6 (Thinking)', 'Claude Opus 4.6 (Thinking)']) {
    assert.equal(byId('antigravity', id).legacy, true, `${id} should now be legacy`);
  }
  for (const id of ['Gemini 4 Argon (High)', 'Gemini 3.1 Pro (High)', 'Claude Sonnet 5.5 (Thinking)', 'Claude Opus 5.5 (Thinking)', 'Gemini 3.8 Flash (Medium)']) {
    assert.equal(byId('antigravity', id).legacy, undefined, `${id} is current`);
  }
  for (const id of ['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-astra']) {
    assert.equal(byId('codex', id).legacy, undefined, `${id} is current`);
  }
});

test('t2091: antigravity default stays on the verified pick; Argon is offered but not yet the default (Jim\'s first-pass review)', () => {
  const preset = providerPreset('antigravity');
  assert.equal(preset.recommendedOrchestratorModel, 'Gemini 3.1 Pro (High)', 'default is unchanged until agy models confirms Argon\'s literal label');
  assert.ok(byId('antigravity', preset.recommendedOrchestratorModel), 'the default must be an offered id');
  assert.ok(byId('antigravity', 'Gemini 4 Argon (High)'), 'Argon is still offered as a picker row');
});

test('t2091: codex and copilot flagship defaults are UNCHANGED — no vendor-default change was confirmed for them', () => {
  assert.equal(providerPreset('codex').recommendedOrchestratorModel, 'gpt-6-astra', 'Astra remains the flagship/default per the vendor page');
  assert.equal(providerPreset('copilot').recommendedOrchestratorModel, 'claude-sonnet-4.5', 'Copilot\'s own default could not be confirmed changed — left as-is, not guessed');
});

test('t2091: gemini tier aliases are untouched — Argon GA needs no pin here (it resolves server-side)', () => {
  const geminiIds = entries('gemini').map((m) => m.id).filter((id) => typeof id === 'string');
  assert.deepEqual(geminiIds, IDS_BEFORE_T2091.gemini);
  assert.match(read('src/renderer/src/store/config.ts'), /Gemini 4 Argon's 2026-10-13 GA needed NO/);
});

test('t2091: OSS picks — GLM-5.2 and Kimi K2.7-Code are current, their predecessors folded legacy, Llama 4 Scout added without removing 3.3 70B', () => {
  const bySlug = (slug) => OSS_PROVIDER_PICKS.find((p) => p.slug === slug);
  assert.ok(bySlug('openrouter/z-ai/glm-5.2'), 'GLM-5.2 missing');
  assert.equal(bySlug('openrouter/z-ai/glm-5.2').legacy, undefined);
  assert.equal(bySlug('openrouter/z-ai/glm-4.6').legacy, true, 'GLM-4.6 should now be folded');
  assert.ok(bySlug('openrouter/moonshotai/kimi-k2.7-code'), 'Kimi K2.7-Code missing');
  assert.equal(bySlug('openrouter/moonshotai/kimi-k2.7-code').legacy, undefined);
  assert.equal(bySlug('openrouter/moonshotai/kimi-k2.6').legacy, true, 'Kimi K2.6 should now be folded');

  const byTag = (tag) => OSS_LOCAL_PICKS.find((p) => p.tag === tag);
  assert.ok(byTag('llama4:scout'), 'Llama 4 Scout missing from local picks');
  assert.ok(byTag('llama3.3:70b'), 'Llama 3.3 70B must still be offered — nothing removed');
});

test('t2091 control: this file CAN fail — IDS_BEFORE_T2091 is not vacuously empty for the providers under test', () => {
  assert.ok(IDS_BEFORE_T2091.antigravity.length > 5);
  assert.ok(IDS_BEFORE_T2091.codex.length > 3);
  assert.ok(IDS_BEFORE_T2091.copilot.length > 3);
});
