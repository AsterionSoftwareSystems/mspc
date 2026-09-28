'use strict';

/**
 * t-794 (2026-09-22 launches): Claude Opus 5.5, ChatGPT 6 Sol and GPT Luna 6 become selectable.
 * model-catalog-shape.test.cjs already guards the catalog's INVARIANTS (no dated ids, no orphan
 * [1m], well-formed entries) for whatever the catalog says this month — this file guards the one
 * thing that test intentionally does NOT: that THESE THREE specific ids actually made it in, in the
 * right provider, plus the pricing fallback's Opus-5.5-before-generic-Opus ordering (src/main/pricing.ts).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const catalog = require('../src/shared/modelCatalog.json');
const loadTs = require('./load-ts.cjs');

const entries = (p) => catalog.providers[p] ?? [];
const byId = (p, id) => entries(p).find((m) => m.id === id);

test('t794: Opus 5.5 is in the claude catalog, above the plain Opus 5 entry', () => {
  const claude = entries('claude');
  const i55 = claude.findIndex((m) => m.id === 'claude-opus-5-5');
  const i5 = claude.findIndex((m) => m.id === 'claude-opus-5');
  assert.ok(i55 >= 0, 'claude-opus-5-5 is missing from the claude provider');
  assert.ok(i5 >= 0, 'claude-opus-5 (the reference entry) is missing — did the catalog change shape?');
  assert.ok(i55 < i5, 'Opus 5.5 must be listed before Opus 5 (newest-first)');
  assert.equal(byId('claude', 'claude-opus-5-5').label, 'Opus 5.5 · 1M');
});

test('t794: GPT-6 Sol and GPT-6 Luna are in the codex catalog, next to GPT-6 Astra', () => {
  const codex = entries('codex');
  const iAstra = codex.findIndex((m) => m.id === 'gpt-6-astra');
  const iSol = codex.findIndex((m) => m.id === 'gpt-6-sol');
  const iLuna = codex.findIndex((m) => m.id === 'gpt-6-luna');
  const iOld = codex.findIndex((m) => m.id === 'gpt-5.6-sol');
  assert.ok(iAstra >= 0 && iSol >= 0 && iLuna >= 0, 'one of gpt-6-astra/gpt-6-sol/gpt-6-luna is missing');
  assert.ok(iAstra < iSol && iSol < iLuna && iLuna < iOld, 'the gpt-6 family must sit together, newest-first, before the gpt-5.6 family');
  assert.equal(byId('codex', 'gpt-6-sol').label, 'GPT-6 Sol');
  assert.equal(byId('codex', 'gpt-6-luna').label, 'GPT-6 Luna');
});

test('t794: crush and pi (both already list anthropic/claude-opus-5) gain the analogous Opus 5.5 entry', () => {
  for (const provider of ['crush', 'pi']) {
    const list = entries(provider);
    const iBase = list.findIndex((m) => m.id === 'anthropic/claude-opus-5');
    const i55 = list.findIndex((m) => m.id === 'anthropic/claude-opus-5-5');
    assert.ok(iBase >= 0, `${provider}: anthropic/claude-opus-5 (the reference entry) is missing — did the catalog change shape?`);
    assert.ok(i55 >= 0, `${provider}: the analogous anthropic/claude-opus-5-5 is missing`);
    assert.equal(byId(provider, 'anthropic/claude-opus-5-5').label, 'Claude Opus 5.5 (Anthropic)');
  }
});

test('t794: no provider gained a within-provider duplicate id from this change', () => {
  for (const [p, list] of Object.entries(catalog.providers)) {
    const seen = new Set();
    for (const m of list) {
      if (m.id === undefined) continue;
      assert.ok(!seen.has(m.id), `${p}: duplicate id ${m.id}`);
      seen.add(m.id);
    }
  }
});

// ── pricing.ts: Opus 5.5 must not be costed as generic Opus ────────────────────────────────────
const { priceFor, OPUS } = (() => {
  const mod = loadTs('src/main/pricing.ts');
  // OPUS itself is not exported; derive it from a known non-5.5 opus id instead of reaching into
  // the module's internals.
  return { priceFor: mod.priceFor, OPUS: mod.priceFor('claude-opus-4-8') };
})();

test('t794: priceFor gives Opus 5.5 its OWN $4/$20 row, not the generic Opus one', () => {
  // t-937: the generic Opus row was Opus 4.1's $15/$75 (retired); every current Opus lists $5/$25.
  // Opus 5.5 ($4/$20) must still differ from it, which is what this test is for.
  assert.equal(OPUS.inputPerM, 5, 'sanity: the reference Opus row is $5/M in (t-937)');
  assert.equal(OPUS.outputPerM, 25, 'sanity: the reference Opus row is $25/M out (t-937)');
  for (const id of ['claude-opus-5-5', 'CLAUDE-OPUS-5-5', 'claude-opus-5-5[1m]']) {
    const p = priceFor(id);
    assert.equal(p.inputPerM, 4, `${id}: input price must be Opus 5.5's $4/M, not Opus's $15/M`);
    assert.equal(p.outputPerM, 20, `${id}: output price must be Opus 5.5's $20/M, not Opus's $75/M`);
  }
  // The plain "opus" match must still hold for every OTHER opus family (nothing regressed).
  for (const id of ['claude-opus-4-8', 'claude-opus-4-8[1m]', 'claude-opus-5', 'claude-opus-4-6']) {
    assert.deepEqual(priceFor(id), OPUS, `${id}: must still price as generic Opus`);
  }
});

test('t794 control: reverting the ordering (generic "opus" checked first) makes Opus 5.5 mis-price, and this suite\'s own check catches it', () => {
  const fs = require('node:fs');
  const ts = require('typescript');
  const file = path.join(__dirname, '..', 'src', 'main', 'pricing.ts');
  const src = fs.readFileSync(file, 'utf8');
  const anchor = "  if (m.includes('opus-5-5') || m.includes('opus-5.5')) return OPUS_5_5;\n  if (m.includes('opus')) return OPUS;";
  assert.equal(src.split(anchor).length - 1, 1, 'mutation anchor must match exactly once');
  const mutated = src.replace(anchor, "  if (m.includes('opus')) return OPUS;\n  if (m.includes('opus-5-5') || m.includes('opus-5.5')) return OPUS_5_5;");
  const out = ts.transpileModule(mutated, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = { exports: {} };
  new Function('module', 'exports', out)(mod, mod.exports);
  assert.throws(
    () => assert.equal(mod.exports.priceFor('claude-opus-5-5').inputPerM, 4, "input price must be Opus 5.5's $4/M, not Opus's $15/M"),
    (e) => e instanceof assert.AssertionError,
    'with the generic match checked first, Opus 5.5 is mis-priced at $15/M and this check must catch it'
  );
});
