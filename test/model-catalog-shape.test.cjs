'use strict';

/**
 * SHAPE AND INVARIANTS, NOT CONTENT — and that distinction is the whole design.
 *
 * A test that pins the exact list of models goes red on every vendor launch and
 * teaches everyone to edit the assertion without reading it. That is the same
 * defect as a hardcoded per-OS string: a table that ages by itself. So nothing
 * here asserts WHICH models exist. What it asserts is the things that are wrong
 * no matter what the catalog says this month:
 *
 *   - a preset recommends a model its own picker does not offer (the user is
 *     spawned on something they cannot see or choose)
 *   - an id gains a date suffix, which is how a complete id turns into a guess
 *   - a `[1m]` variant exists with no base id behind it
 *   - duplicate ids, empty labels, whitespace-padded ids
 *   - a provider key nobody recognises
 *
 * Every one of those is a defect at any point in the release calendar.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { AGENT_PROVIDER_PRESETS, providerPreset } = loadTs('src/shared/agentProvider.ts');
const catalog = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'src/shared/modelCatalog.json'), 'utf8')
);

const PROVIDERS = Object.keys(catalog.providers);
const entries = (p) => catalog.providers[p] ?? [];
const ids = (p) => entries(p).map((m) => m.id).filter((x) => typeof x === 'string');

/** Ids the VENDOR itself publishes with a date in them. An id here is the vendor's
 *  full name, not a suffix this repo appended — which is the thing the assertion
 *  below is actually guarding against. Keep this list tiny and justified; a new
 *  arrival means someone pasted a dated id, and that is the red we want. */
const VENDOR_DATED_IDS = new Set(['claude-haiku-4-5-20251001']);

test('the catalog is not empty and every provider key is a real provider', () => {
  assert.ok(PROVIDERS.length > 0, 'an empty catalog would make every loop below vacuous');
  const known = new Set(AGENT_PROVIDER_PRESETS.map((p) => p.id));
  for (const p of PROVIDERS) {
    assert.ok(known.has(p), `${p}: the catalog offers models for an engine that does not exist`);
  }
});

test('every entry is well formed: an id that is trimmed and unique, and a label that says something', () => {
  let total = 0;
  for (const p of PROVIDERS) {
    const seen = new Set();
    for (const m of entries(p)) {
      total++;
      assert.equal(typeof m.label, 'string', `${p}: an entry with no label`);
      assert.ok(m.label.trim().length > 0, `${p}: an empty label is a blank row in the picker`);
      if (m.id === undefined || m.id === null) continue; // the "CLI default" row
      assert.equal(typeof m.id, 'string', `${p}: a non-string id`);
      assert.equal(m.id, m.id.trim(), `${p}/${m.id}: a padded id is passed to the CLI verbatim`);
      assert.ok(m.id.length > 0, `${p}: an empty id`);
      assert.ok(!seen.has(m.id), `${p}: ${m.id} appears twice`);
      seen.add(m.id);
    }
  }
  assert.ok(total > 20, `only ${total} entries — the catalog looks truncated`);
});

test('`legacy` (t-937) is optional and only ever true — a fold marker, never a removal', () => {
  // The human's rule: old models go under a "Show older" button, they are not removed. So a row
  // either has no `legacy` key or has `legacy: true`; hiding by maxAppVersion would REMOVE it from
  // the picker, which is exactly what the marker exists to avoid.
  let marked = 0;
  for (const p of PROVIDERS) {
    for (const m of entries(p)) {
      if (!('legacy' in m)) continue;
      assert.equal(m.legacy, true, `${p}/${m.id}: legacy must be absent or true`);
      assert.ok(m.maxAppVersion === null || m.maxAppVersion === undefined,
        `${p}/${m.id}: a legacy row must not also be hidden by maxAppVersion`);
      marked++;
    }
  }
  assert.ok(marked > 0, 'no legacy row at all — the check above ran on nothing');
});

test('no id carries a date suffix this repo appended', () => {
  // A complete id is what the vendor publishes. Appending `-20260401` to
  // `claude-opus-5` is how a working selection becomes a 404 nobody can explain.
  const dated = [];
  for (const p of PROVIDERS) {
    for (const id of ids(p)) {
      if (/-\d{8}$/.test(id) && !VENDOR_DATED_IDS.has(id)) dated.push(`${p}/${id}`);
    }
  }
  assert.deepEqual(dated, [],
    'these ids end in a date that is not part of the vendor name — use the complete id instead');
});

test('a [1m] variant always has its base id in the same list', () => {
  // `[1m]` is a Claude Code suffix selecting the 1M-context variant of a model.
  // Offering the variant without the base means the picker has a 1M row and no
  // ordinary one, which reads as a missing model rather than a missing variant.
  for (const p of PROVIDERS) {
    const list = ids(p);
    for (const id of list) {
      if (!id.endsWith('[1m]')) continue;
      const base = id.slice(0, -'[1m]'.length);
      assert.ok(list.includes(base), `${p}: ${id} has no base entry ${base}`);
    }
  }
});

test('every preset recommends a model its OWN picker offers', () => {
  // recommendedOrchestratorModel is not decoration: config.godModel ??
  // preset.recommendedOrchestratorModel is what a god actually spawns with. A
  // recommendation absent from the catalog is a model the user is put on and
  // cannot find, and if the CLI has dropped it, a spawn that fails.
  const checked = [];
  for (const preset of AGENT_PROVIDER_PRESETS) {
    const rec = preset.recommendedOrchestratorModel;
    if (!rec) continue;                       // no opinion is a valid answer
    const list = ids(preset.id);
    if (list.length === 0) continue;          // no picker to disagree with
    checked.push(preset.id);
    assert.ok(list.includes(rec),
      `${preset.id}: recommends "${rec}", which its own picker does not offer (${list.join(', ')})`);
  }
  assert.ok(checked.length > 3,
    `only ${checked.length} presets were actually checked — the loop is nearly vacuous`);
});

test('the control: this file CAN fail — the checks are not passing on empty sets', () => {
  // Each loop above skips entries on purpose (the CLI-default row, presets with
  // no recommendation). This proves the skips have not eaten everything.
  assert.ok(ids('claude').length > 3, 'the claude picker looks empty');
  assert.ok(ids('codex').length > 3, 'the codex picker looks empty');
  assert.ok(providerPreset('claude').recommendedOrchestratorModel,
    'claude has no recommendation, so the strongest assertion above checks nothing for it');
});
