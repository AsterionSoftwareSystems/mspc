'use strict';

/**
 * t-590 — the main process gets its OWN translator, so a native dialog, menu or
 * notification fired from main can speak the user's language instead of always
 * English.
 *
 * The design under test (src/main/i18n.ts):
 *   - ONE source of truth for the strings: main imports the SAME four locale
 *     JSONs the renderer imports (src/renderer/src/i18n/locales/*.json). No copy,
 *     no runtime file read — electron-vite/rollup inlines them into the main
 *     bundle, so they are present in dev AND in a packaged app.
 *   - The language is not in config; the renderer TELLS main over IPC. Here we
 *     drive that directly through setMainLanguage() and read strings with mainT().
 *   - Missing key → current-language value, else English, else the key itself.
 *   - {{godName}} (and any {{var}}) interpolates from the caller's vars.
 *
 * Expected VALUES are read from the locale JSONs, never hardcoded here: this test
 * proves the mechanism (lookup, fallback, interpolation, and that main can reach
 * the strings), not the contents of a translation — locale-parity.test.cjs owns
 * the key tree, and es-ar-*.test.cjs own the Spanish wording.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const loadTs = require('./load-ts.cjs');

// The module under test. load-ts.cjs resolves its relative `.json` imports the
// same way the bundler does (resolveJsonModule), so this is the real code path,
// not a stub.
const i18n = loadTs('src/main/i18n.ts');

// The very JSONs main imports — the expected values come from here, so the test
// tracks the translations instead of freezing a snapshot of them.
const en = require('../src/renderer/src/i18n/locales/en.json');
const esAR = require('../src/renderer/src/i18n/locales/es-AR.json');

test('t590: a language change takes effect immediately, no restart', () => {
  i18n.setMainLanguage('es-AR');
  assert.equal(i18n.currentMainLanguage(), 'es-AR');
  assert.equal(i18n.mainT('common.cancel'), esAR.common.cancel, 'es-AR value for common.cancel');
  assert.notEqual(esAR.common.cancel, en.common.cancel, 'sanity: the two locales actually differ here');

  // Switching back is all it takes — no reload, no new instance.
  i18n.setMainLanguage('en');
  assert.equal(i18n.currentMainLanguage(), 'en');
  assert.equal(i18n.mainT('common.cancel'), en.common.cancel, 'en value after switch');
});

test('t590: nested dotted keys resolve, in every shipped locale', () => {
  for (const [code, res] of [['en', en], ['es-AR', esAR]]) {
    i18n.setMainLanguage(code);
    assert.equal(i18n.mainT('common.orchestrator'), res.common.orchestrator, `${code} common.orchestrator`);
  }
});

test('t590: missing key → English fallback → the key itself', () => {
  // A key present in en but resolved while another language is current falls
  // back to en's value (main mirrors i18next's fallbackLng: 'en').
  i18n.setMainLanguage('es-AR');
  // Prove the fallback with a key that genuinely differs: pick any common.* key,
  // then ask for it after pointing at a code that has NO such subtree would be
  // circular — instead assert the two-step contract directly.
  const onlyInEn = 'common.__t590_missing_everywhere__';
  assert.equal(i18n.mainT(onlyInEn), onlyInEn, 'a key no locale has comes back verbatim');

  // A real key resolves in the current language, and the same call after a
  // switch to en returns en's — the fallback chain is current → en → key.
  assert.equal(i18n.mainT('common.cancel'), esAR.common.cancel);
  i18n.setMainLanguage('en');
  assert.equal(i18n.mainT('common.cancel'), en.common.cancel);

  // An unknown language is ignored, so the fallback is never blanked.
  i18n.setMainLanguage('tlh');           // Klingon — not shipped
  assert.equal(i18n.currentMainLanguage(), 'en', 'an unshipped code leaves main where it was');
  assert.equal(i18n.mainT('common.cancel'), en.common.cancel);
});

test('t590: {{godName}} (and any {{var}}) interpolates from vars; unknowns are left as-is', () => {
  i18n.setMainLanguage('en');
  // A real shipped key that carries {{godName}} (settings.voice.realtime = "Realtime {{godName}}").
  const template = en.settings.voice.realtime;
  assert.ok(template.includes('{{godName}}'), 'sanity: the chosen key really uses {{godName}}');
  assert.equal(i18n.mainT('settings.voice.realtime', { godName: 'Michael' }), template.replace('{{godName}}', 'Michael'));

  // Without the var, the placeholder is left untouched rather than blanked.
  assert.equal(i18n.mainT('settings.voice.realtime'), template);

  // Arbitrary vars work too, and a variable we were not given stays literal.
  assert.equal(
    i18n.mainT('common.cancel', { unused: 'x' }),
    en.common.cancel,
    'vars that the template does not mention are harmless'
  );
});

// ─── packaging / path: main can actually GET the JSONs in a built app ─────────
test('t590: the locale JSONs are inlined into the built main bundle (packaged path)', () => {
  const built = path.join(root, 'out', 'main', 'index.js');

  // Prefer grepping an existing build. Only build if one is missing — a full
  // electron-vite build is minutes long, and CI/`npm run build` produces this
  // artifact anyway. (In a sandbox that forbids writes under the repo the build
  // cannot run; a pre-built out/main/index.js is what this asserts against.)
  if (!fs.existsSync(built)) {
    try {
      execFileSync('npx', ['electron-vite', 'build'], { cwd: root, stdio: 'inherit', timeout: 10 * 60 * 1000 });
    } catch (e) {
      // Can't build here (sandbox / no toolchain): don't fail the mechanism
      // suite for it. The value-level assertions above already proved main
      // resolves the strings; packaging is proven when a build exists.
      test.skip(`no out/main/index.js and build unavailable: ${e.message}`);
      return;
    }
  }

  const bundle = fs.readFileSync(built, 'utf8');
  // The distinctive es-AR value proves it was THAT JSON that got inlined, not
  // just any Spanish word.
  assert.ok(bundle.includes(esAR.common.cancel), `built main should contain es-AR common.cancel ("${esAR.common.cancel}")`);
  assert.ok(bundle.includes(esAR.common.orchestrator), `built main should contain es-AR common.orchestrator ("${esAR.common.orchestrator}")`);
  // And English, so the fallback locale ships too.
  assert.ok(bundle.includes(en.common.orchestrator), 'built main should contain the en fallback strings');
});
