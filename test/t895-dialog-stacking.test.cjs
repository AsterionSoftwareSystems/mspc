'use strict';

/**
 * t-895 (Ryan's blocker) — the offload form has to be ABOVE the thing that hosts it.
 *
 * MEASURED BY RYAN on a2e874ed1: `TaskDetail`'s root is `position: fixed; inset: 0; z-index: 280`
 * and `OffloadDialog`'s was `60`. They are SIBLINGS — the overlay renders the detail and then the
 * dialog — so the detail and its click-to-close backdrop painted over the form. Choosing a card
 * opened a dialog nobody could reach.
 *
 * WHAT MY OWN TESTS COULD NOT SEE, and this is the lesson worth keeping: t895-derive-button stops
 * at the store seam and t895 (D8) pins the host by source. Both were green with the form buried.
 * Mounting is not visibility.
 *
 * NOT NEW, and the honest version matters: both numbers exist on base 3c21eb96d, so the ORIGINAL
 * door (t-798's "Offload to…" inside the card detail) has been opening a covered dialog since it
 * shipped. This card is what made someone look.
 *
 * WHAT THIS FILE DOES NOT CLAIM: a browser hit-test. There is no DOM here and Ryan's headless
 * Chrome was refused by the sandbox (`setsockopt: Operation not permitted`). It measures the CSS
 * stacking RELATION between the two real roots, which is the thing that was wrong.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const EN = require('../src/renderer/src/i18n/locales/en.json');
const translate = (key) => {
  const value = key.split('.').reduce((o, k) => (o == null ? o : o[k]), EN);
  return typeof value === 'string' ? value : key;
};

/** The REAL dialog, rendered. Its three value imports load for real; only i18n is a fixture. */
function renderDialog(props = {}) {
  const file = path.join(ROOT, 'src/renderer/src/components/OffloadDialog.tsx');
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const stubs = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: translate }) },
    '@/teams/offloadForm': loadTs('src/renderer/src/teams/offloadForm.ts')
  };
  const mod = { exports: {} };
  const localRequire = (r) => {
    if (stubs[r]) return stubs[r];
    if (r.startsWith('.') || r.startsWith('@')) throw new Error(`unstubbed import ${r}`);
    return require(r);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  global.window = { cth: { teamsSnapshot: async () => null, getConfig: async () => ({}) } };
  try {
    return renderToStaticMarkup(React.createElement(mod.exports.OffloadDialog,
      { cardId: 'TP-126', cardTitle: 'a card', onClose: () => {}, ...props }));
  } finally { delete global.window; }
}

/** The z-index of a component's own full-screen fixed root, from its source. */
function fixedRootZ(relPath) {
  const source = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  const found = [...source.matchAll(/position: 'fixed', inset: 0, zIndex: (\d+)/g)].map((m) => Number(m[1]));
  assert.equal(found.length, 1,
    `${relPath}: expected exactly one full-screen fixed root; found ${found.length} (${found}) — `
    + 'this reader is anchored on that shape, so repoint it rather than trusting a silent zero');
  return found[0];
}

const DETAIL = 'src/renderer/src/components/TasksKanban.tsx';

test('t895 (S1) THE BLOCKER: the offload form outranks the detail that hosts it', () => {
  const markup = renderDialog();
  const z = Number(/z-index:(\d+)/.exec(markup)?.[1]);
  assert.ok(Number.isInteger(z), 'the dialog root must carry a z-index at all');
  const detail = fixedRootZ(DETAIL);
  assert.ok(z > detail,
    `the dialog paints at ${z} and the task detail it is a SIBLING of paints at ${detail}: `
    + 'the form ends up under the detail and under its click-to-close backdrop, which is exactly '
    + 'what Ryan measured on a2e874ed1');
});

test('t895 (S2) positive control: the value it shipped with WOULD fail this', () => {
  // Without this, S1 passes for any number at all and says nothing about the defect it guards.
  assert.ok(!(60 > fixedRootZ(DETAIL)), 'the old 60 must be a failing value, or S1 is decorative');
});

test('t895 (S3) and it stays below the layer that is meant to be on top', () => {
  // 290 is IdePanel and the Suspense fallback that mirrors its shell. Climbing over those would
  // trade one covered surface for another, so the fix is bounded on both sides.
  const markup = renderDialog();
  const z = Number(/z-index:(\d+)/.exec(markup)?.[1]);
  const top = [...fs.readFileSync(path.join(ROOT, 'src/renderer/src/ide/IdePanel.tsx'), 'utf8')
    .matchAll(/zIndex: (\d+)/g)].map((m) => Number(m[1]));
  assert.ok(top.length > 0, 'IdePanel must still declare a stacking level');
  assert.ok(z < Math.max(...top), `the dialog at ${z} must stay under the top layer (${Math.max(...top)})`);
});

test('t895 (S4) the dialog is still a full-screen root with its own backdrop', () => {
  // The number only means anything while the element it is on covers the viewport: a z-index on a
  // box that no longer spans the screen would pass S1 and still leave the form half-covered.
  const markup = renderDialog();
  assert.match(markup, /position:fixed/, 'still fixed');
  assert.match(markup, /inset:0/, 'still covering the viewport');
  assert.match(markup, /data-offload-dialog="TP-126"/, 'and still the same root the flow opens');
});
