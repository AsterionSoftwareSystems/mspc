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

test('the agent card shows a default account label in the UI language (t-590q)', () => {
  // The agent card's label is shownAgentAccountLabel(a, config, t) (AgentStrip -> AgentCard's info line).
  // Run the real module: @/i18n answers with each locale's own wording, the shared lookup and accountLabel are real.
  const tsc = require('typescript');
  const js = tsc.transpileModule(read('src/renderer/src/i18n/shownAccountLabel.ts'), {
    compilerOptions: { module: tsc.ModuleKind.CommonJS, target: tsc.ScriptTarget.ES2022, esModuleInterop: true }
  }).outputText;
  const deps = {
    '@/i18n': { __esModule: true, default: { getFixedT: (c) => tFor(c) }, LANGUAGES: CODES.map((code) => ({ code })) },
    '@shared/claudeProfiles': loadTs('src/shared/claudeProfiles.ts'),
    './accountLabel': loadTs('src/renderer/src/i18n/accountLabel.ts')
  };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', js)(mod, mod.exports, (r) => {
    if (!(r in deps)) throw new Error(`unexpected import ${r}`);
    return deps[r];
  });
  const { shownAgentAccountLabel } = mod.exports;
  const cfg = { claudeProfiles: [
    { id: 'cuenta-2', label: 'Cuenta 2', configDir: '/home/u/.claude-alt' },
    { id: 'cuenta-3', label: 'Trabajo', configDir: '/home/u/.claude-3' }
  ] };
  assert.notEqual(tFor('en')('mainUi.accountN', { n: 2 }), 'Cuenta 2', 'control: the English default differs from the stored one');
  for (const ui of CODES) {
    assert.equal(shownAgentAccountLabel({ account: 'cuenta-2' }, cfg, tFor(ui)), tFor(ui)('mainUi.accountN', { n: 2 }), `UI in ${ui}`);
  }
  assert.equal(shownAgentAccountLabel({ account: 'cuenta-3' }, cfg, tFor('en')), 'Trabajo', 'a typed label is shown as written');
  for (const [agent, c] of [[{}, cfg], [{ account: 'gone' }, cfg], [{ account: 'cuenta-2' }, null]]) {
    assert.equal(shownAgentAccountLabel(agent, c, tFor('en')), undefined, 'nothing to show stays nothing');
  }
});

test('every surface that shows a Claude account label goes through the renderer helper (t-590 S16)', () => {
  // Kelly's review of S14: the agent cards (AgentStrip -> AgentCard's info line), focus mode's roster
  // (FullscreenTerminal's SidebarRow, twice) and the Add/Edit Agent pickers showed the frozen stored label too.
  const helper = read('src/renderer/src/i18n/shownAccountLabel.ts');
  assert.ok(helper.includes("i18n.getFixedT(l.code)('mainUi.accountN', { n })"), 'every locale’s default wording is known');
  assert.match(helper, /agentAccountLabel\(agent, cfg\)/, 'the agent surfaces reuse the shared lookup, not a copy of it');
  assert.doesNotMatch(read('src/shared/claudeProfiles.ts'), /i18n/, 'src/shared stays free of i18n');
  const C = (f) => read(`src/renderer/src/components/${f}.tsx`);
  const cas = C('ClaudeAccountsSettings');
  assert.equal((cas.match(/shownAccountLabel\(/g) ?? []).length, 3, 'the row and the two login starts');
  // t-948: the name field EDITS the stored label, so it is the one place that hands it over raw
  // (`initial={p.label}`); every place that SHOWS a label still goes through the helper.
  assert.equal((cas.match(/initial=\{p\.label\}/g) ?? []).length, 1, 'the row name field edits the stored label');
  assert.doesNotMatch(cas.replace(/initial=\{p\.label\}/g, ''), /\{p\.label\}/, 'a row renders the stored label raw');
  assert.doesNotMatch(cas, /startLogin\([^)]*\.label\)/, 'a login starts with the stored label raw');
  for (const [f, n] of [['AgentStrip', 1], ['FullscreenTerminal', 2]]) {
    assert.equal((C(f).match(/accountLabel=\{shownAgentAccountLabel\(a, config, t\)\}/g) ?? []).length, n, f);
    assert.doesNotMatch(C(f), /agentAccountLabel\(a, config\)/, `${f} shows the stored label raw`);
  }
  for (const [f, tn] of [['AddAgentModal', 'tr'], ['EditAgentModal', 't']]) {
    const src = C(f);
    const i = src.indexOf(`${tn}('addAgent.accountDefault')`);
    assert.ok(i >= 0, f);
    const row = src.slice(i, src.indexOf('</Row>', i));
    assert.ok(row.includes(`{shownAccountLabel(p, ${tn})}`), `${f}: the account picker shows the label in the UI language`);
    assert.ok(!row.includes('{p.label}'), `${f}: the account picker renders a stored label raw`);
  }
});
