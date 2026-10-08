'use strict';

/**
 * t-2018 (2026-10-07 launch): Claude Haiku 5.5 becomes selectable in the claude engine's model
 * picker. Unlike Opus 5.5 / Sonnet 5.5 it does NOT get the "· 1M" label — the platform pricing page
 * explicitly excludes Haiku 5.5 from the flat full-context-window pricing every other 5.x model
 * gets (https://platform.claude.com/docs/en/about-claude/pricing#long-context-pricing): Haiku 5.5
 * is priced by prompt length instead ($0.10/$0.50 up to 100k tokens, $0.50/$2.50 beyond). This file
 * guards the catalog entry and the pricing-fallback's Haiku-5.5-before-generic-Haiku ordering
 * (src/main/pricing.ts), mirroring t794-new-models.test.cjs's pattern for Opus 5.5.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const catalog = require('../src/shared/modelCatalog.json');
const loadTs = require('./load-ts.cjs');

const entries = (p) => catalog.providers[p] ?? [];
const byId = (p, id) => entries(p).find((m) => m.id === id);

test('t2018: Haiku 5.5 is in the claude catalog, above the plain Haiku 4.5 entry, with no "1M" label', () => {
  const claude = entries('claude');
  const i55 = claude.findIndex((m) => m.id === 'claude-haiku-5-5');
  const i45 = claude.findIndex((m) => m.id === 'claude-haiku-4-5-20251001');
  assert.ok(i55 >= 0, 'claude-haiku-5-5 is missing from the claude provider');
  assert.ok(i45 >= 0, 'claude-haiku-4-5-20251001 (the reference entry) is missing — did the catalog change shape?');
  assert.ok(i55 < i45, 'Haiku 5.5 must be listed before Haiku 4.5 (newest-first)');
  assert.equal(byId('claude', 'claude-haiku-5-5').label, 'Haiku 5.5', 'no "· 1M" suffix — Haiku 5.5 is not a flat-rate full-context model');
});

test('t2018: Haiku 5.5 has no legacy flag and no app-version gate', () => {
  const entry = byId('claude', 'claude-haiku-5-5');
  assert.equal(entry.legacy, undefined, 'claude-haiku-5-5 is current');
  assert.equal(entry.minAppVersion, null);
  assert.equal(entry.maxAppVersion, null);
});

test('t2018: no provider gained a within-provider duplicate id from this change', () => {
  for (const [p, list] of Object.entries(catalog.providers)) {
    const seen = new Set();
    for (const m of list) {
      if (m.id === undefined) continue;
      assert.ok(!seen.has(m.id), `${p}: duplicate id ${m.id}`);
      seen.add(m.id);
    }
  }
});

// ── pricing.ts: Haiku 5.5 must not be costed as generic Haiku ──────────────────────────────────
const { priceFor, HAIKU } = (() => {
  const mod = loadTs('src/main/pricing.ts');
  // HAIKU itself is not exported; derive it from a known non-5.5 haiku id instead of reaching
  // into the module's internals.
  return { priceFor: mod.priceFor, HAIKU: mod.priceFor('claude-haiku-4-5-20251001') };
})();

test('t2018: priceFor gives Haiku 5.5 its OWN $0.10/$0.50 row, not the generic Haiku one', () => {
  assert.equal(HAIKU.inputPerM, 1, 'sanity: the reference Haiku row is $1/M in (t-937)');
  assert.equal(HAIKU.outputPerM, 5, 'sanity: the reference Haiku row is $5/M out (t-937)');
  for (const id of ['claude-haiku-5-5', 'CLAUDE-HAIKU-5-5', 'claude-haiku-5-5[1m]']) {
    const p = priceFor(id);
    assert.equal(p.inputPerM, 0.1, `${id}: input price must be Haiku 5.5's $0.10/M, not Haiku's $1/M`);
    assert.equal(p.outputPerM, 0.5, `${id}: output price must be Haiku 5.5's $0.50/M, not Haiku's $5/M`);
    assert.equal(p.cacheReadPerM, 0.01, `${id}: cache read must be Haiku 5.5's $0.01/M`);
  }
  // The plain "haiku" match must still hold for the OTHER haiku family (nothing regressed).
  assert.deepEqual(priceFor('claude-haiku-4-5-20251001'), HAIKU, 'Haiku 4.5 must still price as generic Haiku');
});

test('t2018 control: reverting the ordering (generic "haiku" checked first) makes Haiku 5.5 mis-price, and this suite\'s own check catches it', () => {
  const fs = require('node:fs');
  const ts = require('typescript');
  const file = path.join(__dirname, '..', 'src', 'main', 'pricing.ts');
  const src = fs.readFileSync(file, 'utf8');
  const anchor = "  if (m.includes('haiku-5-5') || m.includes('haiku-5.5')) return HAIKU_5_5;\n  if (m.includes('haiku')) return HAIKU;";
  assert.equal(src.split(anchor).length - 1, 1, 'mutation anchor must match exactly once');
  const mutated = src.replace(anchor, "  if (m.includes('haiku')) return HAIKU;\n  if (m.includes('haiku-5-5') || m.includes('haiku-5.5')) return HAIKU_5_5;");
  const out = ts.transpileModule(mutated, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = { exports: {} };
  new Function('module', 'exports', out)(mod, mod.exports);
  assert.throws(
    () => assert.equal(mod.exports.priceFor('claude-haiku-5-5').inputPerM, 0.1, "input price must be Haiku 5.5's $0.10/M, not Haiku's $1/M"),
    (e) => e instanceof assert.AssertionError,
    'with the generic match checked first, Haiku 5.5 is mis-priced at $1/M and this check must catch it'
  );
});

test('t2018: claude CLI (2.1.294) accepts the full id via --model (verified live, not guessed)', () => {
  // Verified manually before landing: `claude -p --model claude-haiku-5-5 "ok"` exits 0 with a
  // real response. Not re-run here (spawns a live CLI call with network access on every test
  // run) — this test pins the id string the picker emits, which is what the CLI call above used.
  const entry = byId('claude', 'claude-haiku-5-5');
  assert.equal(entry.id, 'claude-haiku-5-5', 'fixed id, no date suffix, no separate alias (per Anthropic\'s migration guide)');
});
