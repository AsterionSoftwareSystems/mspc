'use strict';

/**
 * t-472 addendum + t-475: EditAgentModal speaks every locale, and it says the
 * same things as its twin in the same words.
 *
 * Add and Edit are "the two halves of one job" (EditAgentModal's own comment),
 * so every label that means the same thing reads AddAgentModal's own `addAgent.*`
 * key: one concept, one word (docs/ES-AR-VOICE.md). Only what Edit says
 * differently has an `editAgent.*` key: the title, the engine hint, the restart
 * note, its own description placeholder, "save changes" and the "(current)"
 * model. "cancel" is `common.cancel`. The name placeholder follows Add's
 * pattern (`addAgent.namePlaceholder`) instead of a hard-coded "Stanley".
 *
 * ar and zh-CN carry the English, declared on arabic-ui / zh-cn-ui PENDING_HUMAN.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const locale = (code) => JSON.parse(read(`src/renderer/src/i18n/locales/${code}.json`));
const strip = (s) => s.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const SRC = read('src/renderer/src/components/EditAgentModal.tsx');
const EDIT = strip(SRC);
const ADD = strip(read('src/renderer/src/components/AddAgentModal.tsx'));
const at = (o, k) => k.split('.').reduce((x, p) => (x == null ? x : x[p]), o);

/** The keys Edit borrows from Add: the same concept on both dialogs. */
const SHARED = [
  'addAgent.sections.identity.label', 'addAgent.sections.identity.hint',
  'addAgent.sections.engine.label',
  'addAgent.sections.briefing.label', 'addAgent.sections.briefing.hint',
  'addAgent.name', 'addAgent.namePlaceholder', 'addAgent.character', 'addAgent.color',
  'addAgent.provider', 'addAgent.model', 'addAgent.cliDefaultModel',
  'addAgent.description', 'addAgent.goal', 'addAgent.goalPlaceholder'
];

test('EditAgentModal titles itself from editAgent.title, like its Add twin', () => {
  assert.match(SRC, /import \{ useTranslation \} from 'react-i18next';/);
  assert.match(SRC, /<PixelPanel variant="dialog" title=\{t\('editAgent\.title'\)\}/);
  assert.ok(!SRC.includes('title="EDIT AGENT"'), 'the title is still hard-coded');
});

test('the title mirrors addAgent.title in en, and es-AR translates it', () => {
  const en = locale('en');
  assert.equal(en.editAgent.title, 'EDIT AGENT');
  assert.equal(en.addAgent.title, 'ADD AGENT');
  const es = locale('es-AR');
  assert.notEqual(es.editAgent.title, en.editAgent.title, 'es-AR editAgent.title is still English');
  assert.equal(es.editAgent.title, es.editAgent.title.toUpperCase(), 'a shouting title stays shouting (ES-AR-VOICE)');
});

test('no hard-coded English is left in EditAgentModal (t-475)', () => {
  for (const phrase of [
    'label="', 'hint="', 'placeholder="', 'Stanley', '>cancel<', '>save changes<',
    'Engine changes are saved', ' (current)`', "'CLI default model'"
  ]) {
    assert.ok(!EDIT.includes(phrase), `EditAgentModal still hard-codes ${phrase}`);
  }
});

test('Edit says the shared things with Add\'s own keys, and Add still uses them (t-475)', () => {
  const en = locale('en');
  for (const k of SHARED) {
    assert.equal(typeof at(en, k), 'string', `${k} is missing from en.json`);
    assert.ok(EDIT.includes(`t('${k}')`), `EditAgentModal does not use ${k}`);
    assert.ok(ADD.includes(`'${k}'`), `AddAgentModal no longer uses ${k}: the twins drifted`);
  }
  assert.ok(EDIT.includes("t('common.cancel')"), 'cancel is common.cancel, one word everywhere');
});

test('every editAgent key is used, and every key used exists (t-475)', () => {
  const defined = Object.keys(locale('en').editAgent);
  const used = new Set([...EDIT.matchAll(/t\('editAgent\.(\w+)'/g)].map((m) => m[1]));
  assert.deepEqual(defined.filter((k) => !used.has(k)), [], 'editAgent keys nothing renders');
  assert.deepEqual([...used].filter((k) => !defined.includes(k)), [], 'editAgent keys missing from en.json');
  assert.ok(locale('en').editAgent.modelCurrent.includes('{{model}}'), 'modelCurrent must interpolate {{model}}');
});

// ar and zh-CN are pinned by their own PENDING_HUMAN lists, not twice here.
test('es-AR translates every editAgent string (t-475)', () => {
  const en = locale('en').editAgent;
  const es = locale('es-AR').editAgent;
  assert.deepEqual(Object.keys(en).filter((k) => es[k] === en[k]), [], 'es-AR editAgent strings still in English');
});
