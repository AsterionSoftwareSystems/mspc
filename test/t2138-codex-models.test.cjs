// t-2138 (B): Codex picker = static catalog merged with the installed CLI's own list.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { parseCodexModelsCache, mergeCodexModels, pickNewestCatalog } = loadTs('src/shared/codexModels.ts');
const { compareVersions } = loadTs('src/main/codexUpdate.ts');

// The shape of ~/.codex/models_cache.json written by codex-cli 0.154.0 on this machine.
const cache154 = JSON.stringify({ fetched_at: '2026-09-28T10:00:00Z', etag: 'x', client_version: '0.154.0', models: [
  { slug: 'gpt-6-astra', display_name: 'GPT-6-Astra', visibility: 'list' },
  { slug: 'gpt-reserve', display_name: 'reserve', visibility: 'hide' },
  { slug: 'gpt-5.6-sol', display_name: 'GPT-5.6-Sol', visibility: 'list' },
  { slug: 'gpt-5.6-luna', display_name: 'GPT-5.6-Luna', visibility: 'list' },
  { slug: 'gpt-7-preview', display_name: 'GPT-7 Preview', visibility: 'list' }
] });
const STATIC = [
  { label: 'CLI default' },
  { id: 'gpt-6-astra', label: 'GPT-6 Astra' },
  { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol · needs Codex CLI 0.159+' },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
  { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' },
  { id: 'gpt-5.5', label: 'GPT-5.5', legacy: true }
];

test('merge: static order and labels win; unknown-to-CLI marked, not hidden; live extras appended; hide never added', () => {
  const out = mergeCodexModels(STATIC, parseCodexModelsCache(cache154), ' · needs Codex update');
  assert.deepEqual(out.map((m) => m.id), [undefined, 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.5', 'gpt-5.6-luna', 'gpt-7-preview']);
  assert.equal(out[1].needsCliUpdate, undefined);
  assert.equal(out[2].label, 'GPT-6.1 Sol · needs Codex CLI 0.159+', 'an existing note is not doubled');
  assert.equal(out[2].needsCliUpdate, true);
  assert.equal(out[3].label, 'GPT-6 Luna · needs Codex update');
  assert.equal(out[5].legacy, true);
  assert.equal(out[7].label, 'GPT-7 Preview');
  assert.ok(!out.some((m) => m.id === 'gpt-reserve'));
});

test('no live list (no CLI, unreadable cache): the static catalog is returned unchanged', () => {
  assert.deepEqual(mergeCodexModels(STATIC, null, ' x'), STATIC);
  assert.equal(parseCodexModelsCache('not json'), null);
  assert.equal(parseCodexModelsCache('{"models": 3}'), null);
});

test('the newest CLI cache wins across the user home and worker homes', () => {
  const a = { clientVersion: '0.154.0', fetchedAt: '2026-11-01', models: [] };
  const b = { clientVersion: '0.174.0', fetchedAt: '2026-10-01', models: [] };
  const c = { clientVersion: '0.174.0', fetchedAt: '2026-12-01', models: [] };
  assert.equal(pickNewestCatalog([a, b, c], compareVersions), c);
  assert.equal(pickNewestCatalog([], compareVersions), null);
});

test('Claude picker unchanged: only codex merges the live list', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/store/config.ts'), 'utf8');
  assert.match(src, /if \(provider !== 'codex' \|\| !codexLive\) return list;/);
});

test('C: Mythos 5.1/5.2 and Fable 5.2 are offered and priced from the published table', () => {
  const cat = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src/shared/modelCatalog.json'), 'utf8')).providers.claude;
  const byId = new Map(cat.map((m) => [m.id, m]));
  for (const id of ['claude-fable-5-2', 'claude-mythos-5-2', 'claude-mythos-5-1']) assert.ok(byId.has(id), id);
  assert.match(byId.get('claude-mythos-5-2').label, /restricted access/);
  const { priceFor } = loadTs('src/main/pricing.ts');
  const p = (id) => { const x = priceFor(id); return [x.inputPerM, x.outputPerM, x.cacheReadPerM, x.cacheWritePerM]; };
  assert.deepEqual(p('claude-fable-5-2'), [8, 40, 0.2, 10]);
  assert.deepEqual(p('claude-mythos-5-2'), [8, 40, 0.2, 10]);
  assert.deepEqual(p('claude-mythos-5-1'), [10, 50, 0.25, 12.5]);
  assert.deepEqual(p('claude-fable-5-1'), [10, 50, 0.25, 12.5], 'unchanged');
  assert.deepEqual(p('claude-opus-5-5'), [4, 20, 0.2, 5], 'unchanged');
});
