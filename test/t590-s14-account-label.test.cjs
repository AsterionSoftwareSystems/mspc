// t-590 S14 (Kelly's S12 nit): a Claude account's DEFAULT label speaks the UI language.
//
// Main words a new account's default label once, when it is added (mainUi.accountN in
// the language active at that moment, src/main/claudeProfiles.ts), and the config keeps
// that text. So 'Cuenta 3' stayed Spanish in every locale, and a label added in English
// stayed English after a switch. The Accounts list now shows a DEFAULT label through
// t('mainUi.accountN', { n }) in the current language; a label the user typed is shown
// exactly as written. No config rewrite, no new key: the id `cuenta-N` carries the number,
// and a label is 'default' when it equals any locale's mainUi.accountN for that number
// (the legacy 'Cuenta N' is exactly es-AR's).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const CODES = ['en', 'es-AR', 'ar', 'zh-CN'];
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const get = (tree, key) => key.split('.').reduce((o, p) => (o == null ? undefined : o[p]), tree);
const tFor = (c) => { const L = LOC(c); return (k, o = {}) => String(get(L, k) ?? k).replace(/\{\{(\w+)\}\}/g, (_, v) => (v in o ? String(o[v]) : `{{${v}}}`)); };
const variants = (n) => CODES.map((c) => tFor(c)('mainUi.accountN', { n }));
const { accountLabel } = loadTs('src/renderer/src/i18n/accountLabel.ts');

test('a default label is shown in the UI language, whatever language it was stored in', () => {
  for (const stored of CODES) {
    const label = tFor(stored)('mainUi.accountN', { n: 3 });
    for (const ui of CODES) {
      assert.equal(accountLabel({ id: 'cuenta-3', label }, tFor(ui), variants), tFor(ui)('mainUi.accountN', { n: 3 }),
        `stored in ${stored}, shown in ${ui}`);
    }
  }
  // the pre-S12 default, 'Cuenta N', is es-AR's own wording: it follows the UI too
  assert.equal(accountLabel({ id: 'cuenta-2', label: 'Cuenta 2' }, tFor('en'), variants), tFor('en')('mainUi.accountN', { n: 2 }));
});

test('a label the user typed, or one that does not match its own number, is shown exactly as written', () => {
  const en = tFor('en');
  assert.equal(accountLabel({ id: 'cuenta-3', label: 'Trabajo' }, en, variants), 'Trabajo');
  assert.equal(accountLabel({ id: 'cuenta-4', label: tFor('es-AR')('mainUi.accountN', { n: 3 }) }, en, variants),
    tFor('es-AR')('mainUi.accountN', { n: 3 }), 'a default wording for ANOTHER number is not this account’s default');
  assert.equal(accountLabel({ id: 'work', label: 'Cuenta 2' }, en, variants), 'Cuenta 2', 'an id that is not cuenta-N carries no number');
  assert.equal(accountLabel({ id: 'cuenta-5', label: '' }, en, variants), en('mainUi.accountN', { n: 5 }), 'an empty label shows the default');
});

test('the Accounts list shows every Claude account label through accountLabel', () => {
  const src = read('src/renderer/src/components/ClaudeAccountsSettings.tsx');
  assert.equal((src.match(/shownLabel\(/g) ?? []).length, 4, 'the helper and its 3 uses: the row, and the two login starts');
  assert.doesNotMatch(src, /\{p\.label\}/, 'a row renders the stored label raw');
  assert.doesNotMatch(src, /startLogin\([^)]*\.label\)/, 'a login starts with the stored label raw');
  assert.ok(src.includes("i18n.getFixedT(l.code)('mainUi.accountN', { n })"), 'every locale’s default wording is known');
});
