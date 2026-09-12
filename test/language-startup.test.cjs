'use strict';

/**
 * Which language the app opens in, with nothing saved.
 *
 * This file used to refuse to read the OS locale at all, and the reason was
 * written down: turning an existing user's UI into a PARTIAL translation they
 * never asked for is a regression. The fork's owner asked for Spanish to be
 * followed, so exactly ONE language now arrives on its own — Spanish. A Chinese
 * or Arabic machine still opens in English, as before.
 *
 * A SAVED CHOICE ALWAYS WINS, including a saved 'en' on a Spanish machine: the
 * OS is a default, never an override. That is the half most likely to be broken
 * by a later "improvement", so it gets its own cases.
 *
 * Each scenario runs in its OWN process: the module reads the locale once, at
 * import, and the test loader caches modules — two scenarios in one process
 * would measure the first one twice.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

/** Boot i18n in a fresh process with a stubbed OS locale + saved choice. */
function startupLanguage({ osLanguage, saved }) {
  // t-527 (Electron 43 / Node 22 probe): Node >=21 ships its own built-in
  // global `navigator` (the experimental Navigator API). A plain
  // `globalThis.navigator = {...}` silently no-ops against it (assignment to
  // a non-writable global fails quietly in non-strict eval), so every
  // scenario here started reading Node's OWN navigator.language (which
  // resolves from the real OS locale) instead of the stub, once run under
  // Node 22 — not an Electron 43 issue, and not a real regression: the
  // renderer's actual `navigator` is always Chromium's native one, never
  // Node's. `Object.defineProperty` with `configurable: true` overrides it
  // (or removes it, via `delete`, for the "no navigator" case) under BOTH
  // Node 20 (which has no built-in navigator to begin with) and Node 22.
  const script = `
    ${osLanguage === undefined
      ? 'delete globalThis.navigator;'
      : `Object.defineProperty(globalThis, 'navigator', { value: { language: ${JSON.stringify(osLanguage)} }, configurable: true });`}
    globalThis.window = { localStorage: {
      getItem: () => ${saved === undefined ? 'null' : JSON.stringify(saved)},
      setItem: () => {}
    } };
    const mod = require('./test/load-ts.cjs')('src/renderer/src/i18n/index.ts');
    process.stdout.write((mod.default ?? mod).language);
  `;
  return execFileSync(process.execPath, ['-e', script], { cwd: ROOT, encoding: 'utf8' }).trim();
}

test('a Spanish machine opens in Spanish', () => {
  for (const osLanguage of ['es', 'es-AR', 'es-ES', 'es-419', 'es-MX']) {
    assert.equal(startupLanguage({ osLanguage }), 'es-AR',
      `${osLanguage}: the fork ships ONE Spanish, so every Spanish machine gets it`);
  }
});

test('every other machine still opens in English, exactly as before', () => {
  for (const osLanguage of ['en-US', 'zh-CN', 'ar-EG', 'pt-BR', 'fr', '']) {
    assert.equal(startupLanguage({ osLanguage }), 'en',
      `${osLanguage}: only Spanish is auto-detected — nobody else's UI moves`);
  }
});

test('a saved choice beats the OS, in both directions', () => {
  assert.equal(startupLanguage({ osLanguage: 'es-ES', saved: 'en' }), 'en',
    'someone on a Spanish machine who chose English must keep English');
  assert.equal(startupLanguage({ osLanguage: 'es-ES', saved: 'ar' }), 'ar');
  assert.equal(startupLanguage({ osLanguage: 'en-US', saved: 'es-AR' }), 'es-AR');
});

test('a saved value that is not a supported language is ignored, not trusted', () => {
  assert.equal(startupLanguage({ osLanguage: 'en-US', saved: 'kl-GL' }), 'en');
  assert.equal(startupLanguage({ osLanguage: 'es-ES', saved: 'kl-GL' }), 'es-AR',
    'an unusable saved value falls through to the OS, not past it');
});

test('no navigator at all does not throw — it just means English', () => {
  assert.equal(startupLanguage({ osLanguage: undefined }), 'en');
});

test('a language that merely STARTS with "es" is not Spanish', () => {
  // `et` (Estonian) and `eu` (Basque) are the near misses a sloppy prefix test
  // catches. The match is on the subtag boundary, not `startsWith('es')`.
  for (const osLanguage of ['et-EE', 'eu-ES', 'esperanto']) {
    assert.equal(startupLanguage({ osLanguage }), 'en', `${osLanguage} is not Spanish`);
  }
});
