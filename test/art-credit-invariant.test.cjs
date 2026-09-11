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
 * THE URL IS NOW IN THE MARKUP, and this test guards that. It used to be the
 * opposite: the link was a <span onClick> calling window.cth.openExternal, so the
 * URL appeared nowhere in the rendered HTML and was reachable only by clicking —
 * not copyable, not openable in a new tab, invisible to anything reading the DOM
 * for links. This file documented that limitation with a `doesNotMatch(/href=/)`.
 * t-407 turned both credit links into real <a href> elements whose click is
 * cancelled and handed to the OS browser, so the assertion below was flipped: it
 * now REQUIRES the href. A test that pinned a limitation became one that
 * guarantees the improvement, which is the only honest way to leave it.
 *
 * The cancellation is not decoration. Main registers a `setWindowOpenHandler`
 * (ctrl/middle-click → OS browser, window denied) but NO `will-navigate`, so a
 * plain click allowed to run its default would navigate the renderer away from
 * the app. The preventDefault in the component is what stops that.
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

test('the source URL is observable in the rendered markup, not only on click', () => {
  assert.match(ART_CREDIT.url, /^https:\/\/limezu\.itch\.io\//, 'the credit points at the author, not at a mirror');
  // The point of the whole change: a reader of the DOM can see where the credit
  // leads. A <span onClick> satisfied the eye and nothing else.
  assert.ok(
    html.includes(`href="${ART_CREDIT.url}"`),
    "the author's URL must be a real href, reachable without clicking"
  );
  assert.ok(
    html.includes(`href="${UPSTREAM.repo}"`),
    'and so must upstream — the same span/anchor defect covered both links'
  );
  assert.match(html, /<a /, 'the credit must contain a real anchor element');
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
