'use strict';

/**
 * t-937 — the model catalog brought up to the vendors' 2026-09-28 lineup (Jim's report,
 * research/munder-difflin/t937-model-lineup-2026-09-28.md), under the human's rule: "don't remove
 * the old ones — put them under a see-older button". So nothing is deleted: superseded rows carry
 * `legacy: true`, and the pickers fold them.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const catalog = require('../src/shared/modelCatalog.json');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { modelsForProviderAtVersion, visibleModels, foldSummary } = loadTs('src/renderer/src/store/config.ts');
const { priceFor } = loadTs('src/main/pricing.ts');
const { OSS_PROVIDER_PICKS, hasOssQuickPicks } = loadTs('src/shared/ossModels.ts');
const entries = (p) => catalog.providers[p] ?? [];
const byId = (p, id) => entries(p).find((m) => m.id === id);

/** Every id the catalog offered on main 7dd2eb289, before this card. GENERATED from that commit,
 *  not retyped. The human's rule makes this a subset check forever: a later card may add, relabel
 *  or mark legacy, never delete. */
const IDS_BEFORE_T937 = {
  "claude": ["claude-fable-5-1", "claude-fable-5", "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-8[1m]", "claude-opus-4-7", "claude-opus-4-6", "claude-sonnet-5", "claude-sonnet-4-6", "claude-sonnet-4-6[1m]", "claude-haiku-4-5-20251001"],
  "codex": ["gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5"],
  "grok": ["grok-4.6", "grok-4.5"],
  "kimi": ["kimi-code/k3", "kimi-code/kimi-for-coding", "kimi-code/kimi-for-coding-highspeed"],
  "gemini": ["auto", "pro", "flash", "flash-lite"],
  "antigravity": ["Gemini 3.1 Pro (High)", "Gemini 3.1 Pro (Low)", "Gemini 3.5 Flash (High)", "Gemini 3.5 Flash (Medium)", "Gemini 3.5 Flash (Low)", "Claude Sonnet 4.6 (Thinking)", "Claude Opus 4.6 (Thinking)", "GPT-OSS 120B (Medium)"],
  "qwen": ["qwen3-coder-plus", "qwen3-coder", "qwen-max"],
  "opencode": ["anthropic/claude-sonnet-5", "anthropic/claude-haiku-4-5", "openai/gpt-5", "openai/gpt-5-mini", "openrouter/anthropic/claude-sonnet-4.5", "google/gemini-2.5-pro", "local/llama3"],
  "crush": ["anthropic/claude-sonnet-5", "anthropic/claude-opus-5", "anthropic/claude-opus-5-5", "openai/gpt-4o", "openai/o3", "gemini/gemini-2.5-pro", "openrouter/auto", "openai/local"],
  "pi": ["anthropic/claude-sonnet-5", "anthropic/claude-opus-5", "anthropic/claude-opus-5-5", "openai/gpt-5", "google/gemini-2.5-pro", "groq/llama-3.3-70b", "local/llama3"],
  "copilot": ["auto", "claude-sonnet-4.5", "claude-sonnet-4", "gpt-5.4", "gpt-5"],
  "cursor": ["auto", "gpt-5.6-luna-high", "gpt-5.6-sol-medium", "gpt-5.6-sol-high", "composer-2.5", "composer-2.5-fast", "gpt-5.2", "claude-opus-4-8-high", "claude-sonnet-5-thinking-high"],
  "custom": []
};

test('t937: NO entry was deleted — every id offered before this card is still offered, per engine', () => {
  for (const [provider, before] of Object.entries(IDS_BEFORE_T937)) {
    const now = new Set(entries(provider).map((m) => m.id));
    const gone = before.filter((id) => !now.has(id));
    assert.deepEqual(gone, [], `${provider}: removed ${gone.join(', ')} — mark it legacy instead`);
  }
});

test('t937: `legacy` is an optional boolean, only ever true, and ids stay unique per engine', () => {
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

test('t937: the additions are there, in the places the report asked for', () => {
  const claude = entries('claude').map((m) => m.id);
  assert.equal(byId('claude', 'claude-sonnet-5-5').label, 'Sonnet 5.5 · 1M');
  assert.ok(claude.indexOf('claude-sonnet-5-5') >= 0 && claude.indexOf('claude-sonnet-5-5') < claude.indexOf('claude-sonnet-5'),
    'Sonnet 5.5 sits above Sonnet 5');
  assert.equal(entries('grok')[1].id, 'grok-4.7', 'grok-4.7 first after the CLI-default row');
  assert.ok(byId('kimi', 'kimi-code/k3-256k'));
  assert.equal(byId('kimi', 'kimi-code/kimi-for-coding').label, 'Kimi K2.8 Preview (default)');
  for (const id of ['Gemini 3.8 Flash (Medium)', 'Gemini 3.7 Flash (Medium)', 'Gemini 3.6 Flash (Medium)']) assert.ok(byId('antigravity', id), id);
  for (const id of ['qwen3-coder-next', 'qwen3.7-plus', 'qwen3-max-2026-01-23']) assert.ok(byId('qwen', id), id);
  assert.ok(byId('copilot', 'claude-opus-5.5'));
  assert.equal(entries('copilot')[0].label, 'Copilot default', 'no retired model named as the default');
  assert.ok(byId('opencode', 'openrouter/anthropic/claude-sonnet-5.5'));
  assert.match(byId('codex', 'gpt-5.5').label, /2026-10-14/, 'GPT-5.5 says when Codex retires it');
});

test('t937: what the report could not verify is NOT invented', () => {
  // gpt-6-sol/luna are not listed by the installed codex CLI (0.154), so they are not added to
  // any NEW engine; cursor/copilot ids other than claude-opus-5.5 need their CLIs, which are not
  // installed here. (Haiku 5.5 was unverifiable at t-937's time but has since shipped — see t-2018.
  // Same pattern again: gpt-6-sol/luna/astra for COPILOT SPECIFICALLY were unverifiable here too,
  // but t-2091 (2026-10-31) verified them against GitHub's own docs.github.com supported-models
  // page — copilot is dropped from this loop for exactly that reason. opencode/crush/pi were NOT
  // touched by t-2091 for gpt-6 anything, so they stay in the loop.)
  for (const p of ['opencode', 'crush', 'pi']) {
    assert.ok(!entries(p).some((m) => /gpt-6-(sol|luna)/.test(m.id ?? '')), `${p}: no unverified gpt-6-sol/luna`);
  }
  const cursorBefore = new Set(IDS_BEFORE_T937.cursor);
  assert.deepEqual(entries('cursor').map((m) => m.id).filter((id) => id && !cursorBefore.has(id)), [], 'cursor: nothing added');
});

test('t937: the rows the report calls old are marked legacy — and the current ones are not', () => {
  const legacy = {
    // t-2138: Fable 5.2 supersedes Fable 5.1 (same tier); Mythos 5.1 likewise under Mythos 5.2.
    claude: ['claude-fable-5-1', 'claude-mythos-5-1', 'claude-fable-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-8[1m]', 'claude-opus-4-7', 'claude-opus-4-6', 'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-sonnet-4-6[1m]'],
    codex: ['gpt-5.5'], grok: ['grok-4.5'], kimi: ['kimi-code/kimi-for-coding-highspeed'],
    // t-2091 (2026-10-31): the Claude options were stale at the 4.6 generation, now folded
    // legacy alongside the pre-existing four. "Gemini 3.1 Pro (High)" stays current and
    // un-folded per Jim's first-pass review: agy is not installed here and neither source
    // confirms Argon's literal label, so the verified default is kept rather than folded away.
    antigravity: ['Gemini 3.1 Pro (Low)', 'Gemini 3.5 Flash (High)', 'Gemini 3.5 Flash (Medium)', 'Gemini 3.5 Flash (Low)', 'Claude Sonnet 4.6 (Thinking)', 'Claude Opus 4.6 (Thinking)'],
    qwen: ['qwen-max'],
    opencode: ['openai/gpt-5', 'openai/gpt-5-mini', 'openrouter/anthropic/claude-sonnet-4.5', 'google/gemini-2.5-pro'],
    crush: ['openai/gpt-4o', 'openai/o3', 'gemini/gemini-2.5-pro'],
    pi: ['openai/gpt-5', 'google/gemini-2.5-pro', 'groq/llama-3.3-70b'],
    copilot: ['claude-sonnet-4.5', 'claude-sonnet-4', 'gpt-5.4', 'gpt-5'],
    cursor: ['gpt-5.2', 'claude-opus-4-8-high']
  };
  for (const [p, ids] of Object.entries(legacy)) {
    const marked = entries(p).filter((m) => m.legacy).map((m) => m.id);
    assert.deepEqual(marked, ids, `${p}: legacy set`);
  }
  for (const id of ['claude-fable-5-2', 'claude-mythos-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-haiku-4-5-20251001']) {
    assert.equal(byId('claude', id).legacy, undefined, `${id} is current`);
  }
});

test('t937: the picker list carries `legacy` through, and folds it by default', () => {
  const opts = modelsForProviderAtVersion('claude', '0.4.664');
  assert.ok(opts.find((m) => m.id === 'claude-opus-5').legacy, 'legacy reaches the picker');
  assert.equal(opts.find((m) => m.id === 'claude-opus-5-5').legacy, undefined);
  const folded = visibleModels(opts, undefined, false);
  assert.ok(!folded.shown.some((m) => m.legacy), 'folded: no older model shown');
  assert.equal(folded.hidden, opts.filter((m) => m.legacy).length);
  const open = visibleModels(opts, undefined, true);
  assert.equal(open.shown.length, opts.length, 'open: every model, current and older');
  assert.equal(open.hidden, 0);
});

test('t937: an agent already on an older model sees it SELECTED while the list is folded', () => {
  const opts = modelsForProviderAtVersion('claude', '0.4.664');
  const { shown, hidden } = visibleModels(opts, 'claude-sonnet-4-6', false);
  assert.ok(shown.some((m) => m.id === 'claude-sonnet-4-6'), 'the selected legacy model is visible');
  assert.equal(shown.filter((m) => m.legacy).length, 1, 'and only that one of the older models');
  assert.equal(hidden, opts.filter((m) => m.legacy).length - 1);
  // the order is the catalog's: folding never moves a model
  const order = opts.map((m) => m.id);
  const positions = shown.map((m) => order.indexOf(m.id));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);
});

test('t937: every picker that renders the catalog folds it; the label lookups do not', () => {
  for (const file of ['AddAgentModal.tsx', 'EditAgentModal.tsx', 'SettingsModal.tsx']) {
    const src = read(`src/renderer/src/components/${file}`);
    // the RENDERED list goes through the fold — not merely the toggle's count
    assert.match(src, /visibleModels\([^\n]*\)\.shown(\.map\(|;)/, `${file}: renders the folded list`);
    assert.doesNotMatch(src, /\{(AGENT_MODELS|modelsForProvider\(provider\))\.map\(/, `${file}: a chip list rendered unfolded`);
    assert.match(src, /<OlderModelsToggle/, `${file}: has the Show older toggle`);
  }
  for (const file of ['OnboardingWizard.tsx', 'CommandCenterPanel.tsx']) {
    assert.match(read(`src/renderer/src/components/${file}`), /olderModelsGroup/, `${file}: older models grouped`);
  }
  const ccp = read('src/renderer/src/components/CommandCenterPanel.tsx');
  // god's model label and each agent row's label must resolve an older model too
  assert.match(ccp, /modelsForProvider\(godProvider\)\.find\(\(m\) => m\.id === god\.model\)/);
  assert.match(ccp, /modelsForProvider\(view\.agentProvider\)\.find\(\(m\) => m\.id === a\.model\)/);
  assert.match(ccp, /const currentModelKnown = modelsForProvider\(agentProvider\)\n\s*\.some\(/);
});

test('t937: the Show older copy exists in every locale, with accents in es-AR', () => {
  for (const loc of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const d = JSON.parse(read(`src/renderer/src/i18n/locales/${loc}.json`)).addAgent;
    for (const k of ['showOlderModels', 'showFewerModels', 'olderModelsGroup']) assert.ok(d[k], `${loc}: ${k}`);
    assert.match(d.showOlderModels, /\{\{count\}\}/, `${loc}: the fold says how many`);
  }
  const es = JSON.parse(read('src/renderer/src/i18n/locales/es-AR.json')).addAgent;
  assert.equal(es.showOlderModels, 'Ver más viejos ({{count}})');
  assert.equal(es.olderModelsGroup, 'Modelos más viejos');
});

test('t937: pricing — the three wrong families corrected, and Fable / Sonnet 5.x get their own rows', () => {
  const p = (id) => { const r = priceFor(id); return [r.inputPerM, r.outputPerM, r.cacheReadPerM, r.cacheWritePerM]; };
  assert.deepEqual(p('claude-opus-4-8'), [5, 25, 0.5, 6.25], 'Opus: $5/$25, not Opus 4.1\'s $15/$75');
  assert.deepEqual(p('claude-opus-5'), [5, 25, 0.5, 6.25]);
  assert.deepEqual(p('claude-haiku-4-5-20251001'), [1, 5, 0.1, 1.25], 'Haiku 4.5: $1/$5, not Haiku 3.5\'s');
  assert.deepEqual(p('claude-haiku-5-5'), [0.1, 0.5, 0.01, 0.125], 'Haiku 5.5 (t-2018): $0.10/$0.50, cache read 10%');
  assert.deepEqual(p('claude-opus-5-5'), [4, 20, 0.2, 5], 'Opus 5.5 cache read is 5% ($0.20)');
  assert.deepEqual(p('claude-fable-5-1'), [10, 50, 0.25, 12.5], 'Fable 5.1 no longer falls to Sonnet');
  assert.deepEqual(p('claude-fable-5'), [10, 50, 1, 12.5], 'Fable 5 cache read $1');
  for (const id of ['claude-sonnet-5', 'claude-sonnet-5-5', 'anthropic/claude-sonnet-5.5', 'claude-sonnet-5-5[1m]']) {
    assert.deepEqual(p(id), [2, 10, 0.2, 2.5], `${id}: Sonnet 5.x $2/$10`);
  }
  assert.deepEqual(p('claude-sonnet-4-6[1m]'), [3, 15, 0.3, 3.75], 'Sonnet 4.x keeps $3/$15');
});

test('t937: DeepSeek — deepseek-flash is canonical, the V4 names stay as legacy', () => {
  const slugs = OSS_PROVIDER_PICKS.map((p) => p.slug);
  assert.ok(slugs.includes('deepseek/deepseek-flash'));
  assert.ok(slugs.includes('openrouter/deepseek/deepseek-v4.1-flash'));
  for (const old of ['deepseek/deepseek-v4-flash', 'openrouter/deepseek/deepseek-v4-flash']) {
    const pick = OSS_PROVIDER_PICKS.find((p) => p.slug === old);
    assert.ok(pick, `${old} kept`);
    assert.equal(pick.legacy, true, `${old} folded`);
  }
});

test('t937: the /model CLI example names Sonnet 5.5', () => {
  assert.match(read('src/shared/claudeCommands.ts'), /claude --model claude-sonnet-5-5'/);
});

test('t937 (Ryan): Add agent\'s ONE toggle counts every row it folds — catalog chips AND the OSS picks', () => {
  // Measured by Ryan on aad14818e: OpenCode said "Show older (4)" and revealed 6 — the two legacy
  // DeepSeek OSS picks share the toggle but were not counted.
  const oss = OSS_PROVIDER_PICKS.map((p) => ({ ...p, id: p.slug }));
  const ossLegacy = oss.filter((p) => p.legacy).length;
  // t-2091 (2026-10-31): GLM-4.6 and Kimi K2.6 graduated past "bleeding-edge, left to the blogs"
  // to GLM-5.2/Kimi K2.7-Code respectively, so their predecessors joined the fold too (2 -> 4).
  assert.equal(ossLegacy, 4, 'the two DeepSeek V4 picks + GLM-4.6 + Kimi K2.6 are the OSS legacy rows');
  for (const provider of ['opencode', 'crush', 'pi']) {
    assert.ok(hasOssQuickPicks(provider), `${provider} renders the OSS row`);
    const catalog = modelsForProviderAtVersion(provider, '0.4.664');
    const catalogLegacy = catalog.filter((m) => m.legacy).length;
    const fold = foldSummary([catalog, oss], undefined, false);
    assert.equal(fold.hidden, catalogLegacy + ossLegacy, `${provider}: the count equals what opening reveals`);
    // what opening reveals, counted independently of foldSummary
    const revealed = [catalog, oss].reduce((n, l) => n + visibleModels(l, undefined, true).shown.length - visibleModels(l, undefined, false).shown.length, 0);
    assert.equal(fold.hidden, revealed, `${provider}: count == revealed rows`);
  }
  // a SELECTED legacy OSS pick is shown while folded, so it is not counted as hidden
  const sel = 'deepseek/deepseek-v4-flash';
  const catalog = modelsForProviderAtVersion('opencode', '0.4.664');
  const fold = foldSummary([catalog, oss], sel, false);
  assert.ok(visibleModels(oss, sel, false).shown.some((p) => p.id === sel), 'selected legacy OSS pick visible');
  assert.equal(fold.hidden, catalog.filter((m) => m.legacy).length + ossLegacy - 1);
  // a provider with no OSS row counts only its catalog (the OSS list is gated, not always added)
  assert.equal(hasOssQuickPicks('claude'), false);
  const claude = modelsForProviderAtVersion('claude', '0.4.664');
  assert.equal(foldSummary([claude, []], undefined, false).hidden, claude.filter((m) => m.legacy).length);
  // open: nothing hidden
  assert.equal(foldSummary([catalog, oss], undefined, true).hidden, 0);
});

test('t937 (Ryan): AddAgentModal feeds the OSS picks to the shared toggle only where it renders them', () => {
  const src = read('src/renderer/src/components/AddAgentModal.tsx');
  assert.match(src, /const ossPicks = hasOssQuickPicks\(provider\) \? OSS_PROVIDER_PICKS\.map\(/);
  assert.match(src, /foldSummary\(\[modelsForProvider\(provider\), ossPicks\], model, showOlderModels\)/);
});
