// t-590 slice 7b: Settings' status notes and "who can add agents", onboarding's
// engine check, the memory graph's empty state and tooltips, and the office-theme
// blurbs speak the UI language. The theme TITLES stay: they are the shows' names.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const get = (tree, key) => key.split('.').reduce((o, p) => (o == null ? undefined : o[p]), tree);
const C = 'src/renderer/src/components/';
const FILES = ['SettingsModal.tsx', 'OnboardingWizard.tsx', 'MemoryGraphPanel.tsx', 'OfficeThemePicker.tsx'].map((f) => C + f);

test('every static t() key the slice-7b files use exists in all four locales', () => {
  const locales = ['en', 'es-AR', 'ar', 'zh-CN'].map((c) => [c, LOC(c)]);
  const missing = [];
  for (const f of FILES) {
    for (const m of read(f).matchAll(/\bt\('((?:settingsNotes|onboarding\.engineCheck|memoryGraph)\.[\w.]+)'/g)) {
      for (const [c, tree] of locales) if (typeof get(tree, m[1]) !== 'string') missing.push(`${c}: ${m[1]} (${f})`);
    }
  }
  assert.deepEqual(missing, []);
});

test('office themes: every theme in the table has a blurb and a title key in every locale; the table keeps neither', () => {
  const src = read(C + 'OfficeThemePicker.tsx');
  const table = src.slice(src.indexOf('const THEME_META'), src.indexOf('];', src.indexOf('const THEME_META')));
  const ids = [...table.matchAll(/\{ id: '(\w+)'/g)].map((m) => m[1]);
  assert.equal(ids.length, 7);
  assert.ok(!table.includes('blurb:'), 'no English blurb left in the table');
  // t-590n S15: the show titles moved to themeTitles.<id> (each market's official title)
  assert.ok(!table.includes('label:'), 'no English title left in the table');
  assert.equal(LOC('en').themeTitles.office, 'The Office');
  assert.ok(src.includes('{t(`themeBlurbs.${theme.id}`)}'));
  for (const c of ['en', 'es-AR', 'ar', 'zh-CN']) {
    for (const id of ids) assert.equal(typeof LOC(c).themeBlurbs[id], 'string', `${c} themeBlurbs.${id}`);
    for (const id of ids) assert.equal(typeof LOC(c).themeTitles[id], 'string', `${c} themeTitles.${id}`);
  }
  assert.equal(LOC('en').themeBlurbs.office, 'Dunder Mifflin — the original floor');
});

test('the English literals are gone from the four files', () => {
  const GONE = {
    'SettingsModal.tsx': ["'started, but tunnel unavailable'", "'failed to start'", "'could not generate a secret'", "'new secret — copy it now'",
      "'Could not change the home folder.'", 'Who can add agents', 'can hire on his own', 'Only you. ${godName}', "'only me'"],
    'OnboardingWizard.tsx': ["'checking...'", "'check again'", 'install instructions\n', 'is not installed. Install it and press'],
    'MemoryGraphPanel.tsx': ['No messages logged yet', 'shared by {node.weight} agents', "'escalations to the human'", "'broadcast to everyone'"],
  };
  for (const [f, list] of Object.entries(GONE)) {
    const src = read(C + f);
    for (const s of list) assert.ok(!src.includes(s), `${f} still has ${JSON.stringify(s)}`);
  }
});

test('es-AR reads Spanish everywhere, and the not-installed error quotes the button as the button says it', () => {
  const en = LOC('en'), es = LOC('es-AR');
  const pairs = [
    ...Object.keys(en.settingsNotes).map((k) => [`settingsNotes.${k}`]),
    ...Object.keys(en.onboarding.engineCheck).map((k) => [`onboarding.engineCheck.${k}`]),
    ...['emptyLog', 'sharedBy', 'humanNode', 'broadcastNode'].map((k) => [`memoryGraph.${k}`]),
    ...Object.keys(en.themeBlurbs).map((k) => [`themeBlurbs.${k}`]),
  ];
  for (const [k] of pairs) assert.notEqual(get(es, k), get(en, k), `es-AR ${k} is still English`);
  assert.ok(es.onboarding.engineCheck.notInstalled.includes(es.onboarding.engineCheck.checkAgain), 'names the real button');
  assert.ok(en.onboarding.engineCheck.notInstalled.includes(en.onboarding.engineCheck.checkAgain));
});
