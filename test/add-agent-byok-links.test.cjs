'use strict';

/**
 * t-449 — `addAgent.byokNote` already names both OSS links in prose, and this
 * is true in EVERY shipped locale (en/ar/es-AR/zh-CN) — measured below, not
 * assumed. Before this fix the component rendered that prose as written and
 * then appended the SAME two link labels again as a trailing sentence, so a
 * user reading the note saw each phrase twice — once as plain words, once as
 * a link.
 *
 * withInlineLinks fixes it by finding each label already inside the note text
 * and swapping it for the real link node, in place — with no locale file
 * touched (Oscar owns those, t-437; god's boundary on this card).
 *
 * This unit-tests withInlineLinks directly against the REAL locale strings,
 * not a hand-written fixture — a fixture could keep passing after a
 * translator's edit broke the exact-substring match this fix depends on,
 * which is exactly the kind of drift a fixture cannot catch and a real read
 * of the JSON can.
 *
 * WHAT THIS DOES NOT PROVE: that the note looks right on screen, or that a
 * user can reach it (it renders inside AddAgentModal's "engine" section,
 * behind a tab this harness cannot click without jsdom — same wall t-408
 * hit). What is pinned is that the label text is never duplicated and that
 * a real, clickable <a> still carries it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// AddAgentModal.tsx pulls in a large chunk of the app; withInlineLinks is a
// pure helper defined at module scope, so the module still has to load, but
// nothing here needs those dependencies to behave like the real thing — only
// to exist, so the top-level `require`s the transpiled module makes don't throw.
const STUBS = {
  'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
  './PixelPanel': { PixelPanel: () => null },
  './PixelButton': { PixelButton: () => null },
  './SpritePortrait': { SpritePortrait: () => null },
  './Icon': { Icon: () => null },
  './ProviderLogo': { ProviderLogo: () => null },
  './OlderModelsToggle': { OlderModelsToggle: () => null }, // t-937
  '@/store/store': { useStore: () => undefined },
  '@/scene/office/cast': { OFFICE_CAST: [], DEFAULT_CHARACTER: 'jim' },
  // t-499: the pickers list the ACTIVE theme's cast (themeRegistry pulls in pixi + maps).
  '@/scene/office/pickableCast': { pickableCast: () => [], defaultCharacterFor: () => 'jim' },
  '@/design/tokens': {},
  // t-506: the veil backdrop reads this hook.
  '@/design/skin': { useAppSkin: () => 'office' },
  '@shared/hireQueue': { hireQueueProgress: () => ({}) },
  // t-480: pure, no side effects — the REAL module, not a stand-in.
  '@shared/claudeProfiles': require('./load-ts.cjs')('src/shared/claudeProfiles.ts'),
  '@/i18n/shownAccountLabel': { shownAccountLabel: (p) => p.label, shownAgentAccountLabel: () => null }, // t-590 S16
  '@shared/mcpCatalog': { MCP_CATALOG: [] },
  '@shared/ossModels': {
    OSS_LOCAL_PICKS: [], OSS_PROVIDER_PICKS: [], localSlugFor: () => undefined,
    hasOssQuickPicks: () => false, OSS_BLOG_LINKS: { openModels: 'https://x/open', macMini: 'https://x/mac' }
  },
  '@/store/config': {
    AGENT_PROVIDER_PRESETS: [], buildSpawnCommand: () => '', tokenizeCommand: () => [],
    modelsForProvider: () => [], inferAgentProvider: () => 'claude', providerPreset: () => ({}),
    // t-937: the real fold; this stub's models carry no `legacy`, so it shows them all, as before.
    visibleModels: (all) => ({ shown: [...all], hidden: 0 }),
    foldSummary: () => ({ hidden: 0, hasOlder: false }), // t-937: no legacy in this stub's lists
    isClaudeProvider: () => true, providerCanResume: () => false
  },
  '@/i18n/useDirection': { useRtl: () => false }
};

function loadTsx(relativePath) {
  const file = path.resolve(root, relativePath);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true
    },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (request) => (STUBS[request] ? STUBS[request] : require(request));
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}

const { withInlineLinks } = loadTsx('src/renderer/src/components/AddAgentModal.tsx');
assert.equal(typeof withInlineLinks, 'function', 'withInlineLinks must be exported for this test to reach it');

const LOCALES = ['en', 'ar', 'es-AR', 'zh-CN'];

function renderNote(note, runLabel, macLabel) {
  const node = withInlineLinks(note, [
    { label: runLabel, node: React.createElement('a', { key: 'run', href: '#run' }, runLabel) },
    { label: macLabel, node: React.createElement('a', { key: 'mac', href: '#mac' }, macLabel) }
  ]);
  return renderToStaticMarkup(React.createElement('div', null, node));
}

const countOccurrences = (html, needle) => html.split(needle).length - 1;

for (const locale of LOCALES) {
  const data = JSON.parse(read(`src/renderer/src/i18n/locales/${locale}.json`));
  const note = data.addAgent.byokNote;
  const runLabel = data.addAgent.runOnOpenModels;
  const macLabel = data.addAgent.setUpMacMini;

  test(`${locale}: byokNote already names both links verbatim (why inlining works here)`, () => {
    assert.ok(note.includes(runLabel), `${locale}: byokNote must contain "${runLabel}"`);
    assert.ok(note.includes(macLabel), `${locale}: byokNote must contain "${macLabel}"`);
  });

  test(`${locale}: each link label renders exactly once, not duplicated`, () => {
    const html = renderNote(note, runLabel, macLabel);
    assert.equal(countOccurrences(html, runLabel), 1,
      `${locale}: "${runLabel}" must appear exactly once — the bug this guards against shows it twice`);
    assert.equal(countOccurrences(html, macLabel), 1,
      `${locale}: "${macLabel}" must appear exactly once — the bug this guards against shows it twice`);
    assert.match(html, /<a /, `${locale}: the note must still carry a real, clickable link`);
  });
}

test('a label the note does NOT contain still renders as a trailing link, never silently dropped', () => {
  // Guards the fallback path: if a future locale edit (Oscar, t-437 or later)
  // rewords the note so a label no longer appears verbatim, the link must not
  // vanish — it should just stop being inlined until the wording matches again.
  const html = renderNote('Some unrelated sentence with no link phrases in it.', 'totally-missing-label', 'also-missing');
  assert.ok(html.includes('totally-missing-label'), 'a label absent from the note must still appear');
  assert.ok(html.includes('also-missing'), 'both missing labels must still appear');
  assert.match(html, /<a /, 'the fallback must still be a real link, not lost text');
});

test('control: the OLD append-after pattern really did duplicate the label (so the test above is not vacuous)', () => {
  const note = JSON.parse(read('src/renderer/src/i18n/locales/en.json')).addAgent.byokNote;
  const runLabel = 'run on open models';
  const oldHtml = renderToStaticMarkup(
    React.createElement('div', null,
      note, ' ',
      React.createElement('a', { key: 'run', href: '#' }, runLabel), ' ',
      React.createElement('a', { key: 'mac', href: '#' }, 'set up on a Mac Mini')
    )
  );
  assert.equal(countOccurrences(oldHtml, runLabel), 2,
    'sanity: the pre-fix shape (note as-is + links appended) really did show the label twice');
});
