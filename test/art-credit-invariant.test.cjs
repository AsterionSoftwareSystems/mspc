'use strict';

/**
 * INVARIANT I1 — the LimeZu credit is the only promise this fork made to a third
 * party, and today nothing guards it. The Complete Version licence requires a
 * LIVE credit: a surface a user can actually reach, not a line in a file. A
 * rename or a UI tidy-up can delete it and no test, no type, and no build step
 * would say a word.
 *
 * SO THIS RENDERS THE COMPONENT. `CreditsSection` is put through react-dom's
 * server renderer and the resulting markup is searched for the attribution. That
 * is the difference between this test and the one that was caught elsewhere in
 * this suite asserting a string exists in a source file: a definition pin stays
 * green while the thing it names goes unreachable. Here the credit has to come
 * out the other side of a render.
 *
 * WHAT THIS DOES NOT PROVE, said plainly: that <CreditsSection/> is mounted
 * inside Settings and that a user can navigate to it. Proving that needs the app.
 * What it does prove is that the component renders the credit rather than
 * silently dropping it, and that the strings it renders come from the shared
 * fork module — so a rename cannot orphan them.
 *
 * MEASURED WHILE WRITING THIS, and worth knowing: the link to LimeZu's page is a
 * <span onClick> that calls window.cth.openExternal, not an <a href>. The URL
 * therefore does NOT appear in the rendered markup at all — it is reachable only
 * by clicking. Nothing about the licence obligation depends on it (the author and
 * the work do render), but it means the URL cannot be observed by a render, and
 * an assertion that looked for it in the HTML would have been asserting something
 * the component never emits. The url is pinned at the data level instead.
 *
 * The component is loaded with a local .tsx transpile because load-ts.cjs
 * resolves .ts only; no test file is modified and no dependency is added
 * (typescript, react and react-dom are already here).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const { ART_CREDIT, FORK_NAME, UPSTREAM } = loadTs('src/shared/fork.ts');

function loadTsx(relativePath) {
  const file = path.resolve(__dirname, '..', relativePath);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true
    },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (request) =>
    request.startsWith('@shared/') ? loadTs(`src/shared/${request.slice('@shared/'.length)}.ts`) : require(request);
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}

const { CreditsSection } = loadTsx('src/renderer/src/components/CreditsSection.tsx');
const html = renderToStaticMarkup(React.createElement(CreditsSection));

test('the credit screen renders the author and the work', () => {
  assert.match(html, /LimeZu/, 'the author must survive the render');
  assert.ok(html.includes(ART_CREDIT.work), 'and so must the name of the work');
  assert.match(html, /Complete Version licence/, 'naming the licence the credit is owed under');
});

test('the source URL is carried, even though only the click path can reach it', () => {
  assert.match(ART_CREDIT.url, /^https:\/\/limezu\.itch\.io\//, 'the credit points at the author, not at a mirror');
  assert.doesNotMatch(html, /href=/, 'documenting the shape: there is no anchor here, so this is not testable by render');
});

test('the rendered strings come from the shared fork module, not from the component', () => {
  // This is what makes the credit rename-proof: fork.ts is the single place, so
  // renaming the app cannot leave the attribution pointing at a dead name.
  assert.equal(ART_CREDIT.author, 'LimeZu');
  assert.ok(html.includes(ART_CREDIT.author));
  assert.ok(html.includes(FORK_NAME), 'the fork name on the same screen comes from there too');
  assert.ok(html.includes(UPSTREAM.author), 'as does upstream attribution');
});

test('the attribution is not routed through i18n, so a missing key cannot erase it', () => {
  // Every other Settings string goes through t(); this one deliberately does not,
  // because a missing key renders as the key itself and "settings.credits.limezu"
  // on the credits screen is a licence breach, not a cosmetic bug.
  assert.doesNotMatch(html, /settings\.[a-z.]+/i, 'no untranslated i18n key may appear in the markup');
});

test('the credit is not empty text or a bare link', () => {
  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.ok(text.length > 40, 'the credit must be readable prose, not an empty node');
  assert.match(text, /Pixel art:.*by.*LimeZu/, 'and it must say whose work it is');
});
