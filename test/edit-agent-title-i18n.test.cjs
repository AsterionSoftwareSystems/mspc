'use strict';

/**
 * t-472 addendum (from Dwight, t-470 #9): EditAgentModal titled itself with a
 * hard-coded "EDIT AGENT" while its twin, AddAgentModal, reads `addAgent.title`.
 * The title now reads `editAgent.title`, mirroring the twin.
 *
 * TITLE ONLY, on purpose. The rest of the modal (~17 strings: section and row
 * labels, hints, placeholders, cancel / save changes) is still English. Most have
 * an identical `addAgent.*` twin to reuse; that is its own card.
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
const SRC = read('src/renderer/src/components/EditAgentModal.tsx');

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
