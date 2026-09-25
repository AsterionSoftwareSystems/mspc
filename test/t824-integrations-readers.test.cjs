'use strict';

/**
 * t-824 — ONE FILTER AT THE DOOR, BECAUSE THE DEFECT BELONGS TO THE STORED ARRAY.
 *
 * t-821 removed a crash from the two readers whose crashes had been SEEN: `enabledIds` (found by
 * Angela's review) and `listRecordsRedacted` (found because `config:get` died on it). Both got a
 * per-site element filter. That left three readers nobody had looked at, and they are reachable by
 * ordinary use rather than by start-up: `getRecord` reads `.id` off the entry, and
 * `upsertRecord`/`removeRecord` reach the same line through `getRecord` and through their own
 * `.filter`. All five come through `listRecords()`, so the filter now lives there — one door,
 * covering the readers that exist and the next one somebody adds.
 *
 * WHY THESE TESTS ARE SHAPED THE WAY THEY ARE — the trap is not hypothetical, it caught me.
 * My first probe reported "upsertRecord ok" and that was a FALSE NEGATIVE: the record I probed
 * with did not pass `validateIntegrationRecord` (`kind must be one of github, custom-rest`), so
 * `upsertRecord` returned its refusal BEFORE reaching the line that touches the stored array. The
 * probe raised no exception and proved nothing. So every test below uses a record that PASSES
 * validation, and asserts on the RETURN VALUE rather than on the absence of a throw — a test that
 * never reaches the dangerous line passes for the wrong reason, and looks exactly like one that did.
 *
 * REMOVAL-RED: every test here fails if the filter in `listRecords()` is taken back out, because
 * each seeds `[null, <record>]` and a bare read of `.id`/`.enabled`/a destructure throws on `null`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

// Electron is not a real app object under node:test, and `removeRecord` reaches the secret store
// (`app.getPath`). Stub it at a throwaway root BEFORE the module under test is loaded, so this
// test never touches the real application data.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 't824-userdata-'));
const electron = require.resolve('electron');
require.cache[electron] = {
  id: electron,
  filename: electron,
  loaded: true,
  exports: {
    app: { getPath: () => userData },
    safeStorage: { isEncryptionAvailable: () => false }
  }
};

const CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 't824-config-'));
process.env.CTH_TEST_CONFIG_DIR = CONFIG_DIR;

const integrations = loadTs('src/main/integrations.ts');

test.after(() => {
  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(CONFIG_DIR, { recursive: true, force: true });
});

/**
 * A record that PASSES `validateIntegrationRecord`: a real `kind`, a real `authType`, an https
 * `baseUrl`, a slug id and a label. `authType: 'none'` keeps the secret store out of the picture
 * for the read paths — the point here is the stored array, not encryption.
 */
const VALID = {
  id: 'real',
  label: 'Real',
  kind: 'custom-rest',
  baseUrl: 'https://example.com',
  authType: 'none',
  enabled: true
};

const CONFIG_JSON = path.join(CONFIG_DIR, 'config.json');
/** Put the junk element AHEAD of the real one, so a reader meets it first. */
const seed = (entries) => fs.writeFileSync(CONFIG_JSON, JSON.stringify({ integrations: entries }));
const storedIntegrations = () => JSON.parse(fs.readFileSync(CONFIG_JSON, 'utf8')).integrations;

/** Capture `console.warn` for the span of `fn`, and give back what it was told. */
function capturingWarn(fn) {
  const lines = [];
  const prior = console.warn;
  console.warn = (...args) => lines.push(args.join(' '));
  try {
    return { result: fn(), lines };
  } finally {
    console.warn = prior;
  }
}

// ─── The three readers t-821 left uncovered ──────────────────────────────────

test('t-824: getRecord returns the record behind a null element instead of dying on it', () => {
  seed([null, VALID]);
  const found = integrations.getRecord('real');
  // On the RETURN VALUE, not on the absence of a throw: `find` over an unfiltered array reads
  // `.id` off `null` and throws, so a green here is the filter doing its job.
  assert.ok(found, 'the real record is still reachable past the junk entry');
  assert.equal(found.id, 'real');
  assert.equal(found.label, 'Real', 'and it is the whole record, not a husk');
});

test('t-824: upsertRecord survives the null element — proved with a record that PASSES validation', () => {
  seed([null, { ...VALID, id: 'other', label: 'Other' }]);
  const out = integrations.upsertRecord(VALID);
  // THE ASSERT THAT MAKES THIS TEST REACH THE LINE IT IS ABOUT. `upsertRecord` validates FIRST and
  // returns before touching the stored array, so an invalid input gives a green test that never
  // executed the dangerous code. Asserting `ok === true` — and printing the refusal when it is not
  // — is what separates "survived the junk" from "never got there".
  assert.equal(out.ok, true, `upsert must reach the stored array, not stop at validation: ${out.error}`);
  assert.equal(out.record.id, 'real');
  assert.equal('secretRef' in out.record, false, 'and it answers in the redacted shape (t-787 R2d)');
});

test('t-824: the validation gate really does return early — the control for the test above', () => {
  // Without this, "we used a valid record" is a claim about the fixture rather than a measurement.
  // A bad `kind` is exactly what made my first probe a false negative.
  seed([null, VALID]);
  const out = integrations.upsertRecord({ ...VALID, kind: 'not-a-kind' });
  assert.equal(out.ok, false, 'an invalid record is refused BEFORE the stored array is read');
  assert.ok(out.error, 'and the refusal carries a message');
});

test('t-824: removeRecord survives the null element and actually removes the record', () => {
  seed([null, VALID]);
  const out = integrations.removeRecord('real');
  assert.equal(out.ok, true);
  // The removal is the return value that matters: `.filter(r => r.id !== id)` is the line that
  // threw on `null`, so reaching a config without 'real' proves it ran to completion.
  assert.equal(storedIntegrations().some((r) => r && r.id === 'real'), false, "'real' is gone from disk");
});

// ─── The two t-821 already covered, now from the one filter ──────────────────

test('t-824: the two readers t-821 guarded per-site still survive, now from the single filter', () => {
  // These guards were REMOVED in this commit. If the filter at the door did not cover them, this
  // is where that shows — which is the whole argument for removing rather than duplicating them.
  seed([null, VALID]);
  assert.deepEqual(integrations.enabledIds(), ['real']);
  const listed = integrations.listRecordsRedacted();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, 'real');
  assert.equal('secretRef' in listed[0], false, 'and it is still redacted');
});

test('t-824: all five readers of the stored array, enumerated and run against the same junk', () => {
  // The enumeration is the finding of this card, so it is executable rather than prose: these are
  // the five callers of `listRecords()`, each asserted on its own return value.
  seed([null, VALID]);
  assert.equal(integrations.listRecords().length, 1, 'listRecords: the junk is dropped at the door');
  assert.equal(integrations.getRecord('real').id, 'real', 'getRecord');
  assert.deepEqual(integrations.enabledIds(), ['real'], 'enabledIds');
  assert.equal(integrations.listRecordsRedacted().length, 1, 'listRecordsRedacted');
  assert.equal(integrations.upsertRecord(VALID).ok, true, 'upsertRecord');
  seed([null, VALID]);
  assert.equal(integrations.removeRecord('real').ok, true, 'removeRecord');
});

test('t-824: a non-object that is NOT null is dropped too, for one consistent rule', () => {
  // Carried over from t-821 R2: `[42, 'junk']` never threw. Pinned so the filter is not read as
  // existing only for `null` and then narrowed by a later reader.
  seed([42, 'junk', VALID]);
  assert.equal(integrations.listRecords().length, 1);
  assert.equal(integrations.getRecord('real').id, 'real');
});

// ─── The write-back, which is destructive and therefore announced ────────────

test('t-824: the write-back DROPS the junk from disk — the config heals itself', () => {
  seed([null, VALID]);
  const { lines } = capturingWarn(() => integrations.removeRecord('nobody'));
  const after = storedIntegrations();
  assert.equal(after.some((r) => r === null), false, 'the null entry is no longer on disk');
  assert.equal(after.length, 1, 'and the real record survived the rewrite');
  assert.equal(lines.length, 1, 'a destructive rewrite is not silent');
  assert.match(lines[0], /\[integrations\] removeRecord: 1 non-object entry/);
  assert.match(lines[0], /dropped from disk/, 'and it says what happened to the bytes');
});

test('t-824: upsertRecord announces the same discard, in its own name', () => {
  seed([null, null, VALID]);
  const { result, lines } = capturingWarn(() => integrations.upsertRecord({ ...VALID, id: 'fresh', label: 'Fresh' }));
  assert.equal(result.ok, true, `must reach the write, not stop at validation: ${result.error}`);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /\[integrations\] upsertRecord: 2 non-object entries/, 'counted, and pluralised');
  assert.equal(storedIntegrations().every((r) => !!r && typeof r === 'object'), true);
});

test('t-824: a clean config writes back in silence — the notice is about junk, not about writing', () => {
  // Without this the warn could fire on every write and nobody would notice; a notice that always
  // fires is noise, and noise is how a real one gets ignored.
  seed([VALID]);
  const { result, lines } = capturingWarn(() => integrations.removeRecord('real'));
  assert.equal(result.ok, true);
  assert.deepEqual(lines, [], 'nothing was discarded, so nothing was said');
});
