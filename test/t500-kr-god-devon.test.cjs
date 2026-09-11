'use strict';

/**
 * t-500 — on the Knight Rider theme, GOD falls back to Devon Miles (the boss's
 * chair, where Nicolás put him) instead of to the cast's default, Michael Knight.
 * A new, optional per-theme `godCharacter`; Office and Brooklyn 99 do not set it,
 * so nothing changes for them. It is only a FALLBACK: a character the user gave an
 * agent by hand — god included — is kept. Plus the knightRider section in ar/zh-CN.
 *
 * WHAT THIS DOES NOT PROVE: that it was seen on the floor (the resolver the floor
 * calls is exercised; the Pixi scene is not run). Pro mode's header and roster
 * still draw god's OWN character (an Office one, unless picked otherwise): this
 * changes the floor's fallback, not what the agent is. The ar/zh-CN wording has
 * not been reviewed by a native speaker.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const { resolveCastCharacter } = loadTs('src/renderer/src/scene/office/characterNames.ts');

const OFFICE = { byName: { michael: {}, jim: {}, pam: {} }, defaultCharacter: 'jim' };
const KR = { byName: { 'devon-miles': {}, 'michael-knight': {}, 'bonnie-barstow': {} }, defaultCharacter: 'michael-knight', godCharacter: 'devon-miles' };

test('Knight Rider: god with an Office character falls back to Devon; everyone else to the default', () => {
  assert.equal(resolveCastCharacter(KR, 'michael', true), 'devon-miles');
  assert.equal(resolveCastCharacter(KR, 'michael', false), 'michael-knight');
  assert.equal(resolveCastCharacter(KR, 'jim', undefined), 'michael-knight');
});

test('a character picked by hand is never replaced — god included', () => {
  assert.equal(resolveCastCharacter(KR, 'bonnie-barstow', true), 'bonnie-barstow');
  assert.equal(resolveCastCharacter(KR, 'bonnie-barstow', false), 'bonnie-barstow');
  assert.equal(resolveCastCharacter(OFFICE, 'pam', true), 'pam');
});

test('no godCharacter (Office, Brooklyn 99): exactly the old rule, god or not', () => {
  const old = (cast, c) => (cast.byName[c] ? c : cast.defaultCharacter);
  for (const c of ['michael', 'jim', 'devon-miles', 'stevie'])
    for (const god of [true, false]) assert.equal(resolveCastCharacter(OFFICE, c, god), old(OFFICE, c), `${c} god=${god}`);
});

test('defensive: a godCharacter the cast lacks, or a prototype key, fall to the default', () => {
  assert.equal(resolveCastCharacter({ ...KR, godCharacter: 'garthe-knight' }, 'michael', true), 'michael-knight');
  for (const k of ['__proto__', 'constructor', 'toString']) assert.equal(resolveCastCharacter(KR, k, false), 'michael-knight', k);
});

test('wiring: the floor calls the resolver; only Knight Rider sets godCharacter, to Devon', () => {
  const floor = read('src/renderer/src/scene/office/OfficeFloor.tsx');
  assert.match(floor, /const charName = resolveCastCharacter\(theme\.cast, agent\.character, agent\.isGod\);/);
  assert.doesNotMatch(floor, /theme\.cast\.byName\[agent\.character\] \? agent\.character : theme\.cast\.defaultCharacter/);
  const reg = read('src/renderer/src/scene/office/themeRegistry.ts');
  assert.match(reg, /\n  godCharacter\?: string;\n\}/, 'ThemeCast gains the optional field');
  const officeCast = reg.slice(reg.indexOf('export const OFFICE_THEME'), reg.indexOf('export const BROOKLYN99_THEME'));
  assert.doesNotMatch(officeCast, /godCharacter/, 'Office does not set it');
  assert.match(reg.slice(reg.indexOf('export const BROOKLYN99_THEME')), /cast: OFFICE_THEME\.cast,/, 'Brooklyn 99 borrows the office cast, so neither');
  const kr = read('src/renderer/src/scene/office/knightRiderCast.ts');
  assert.match(kr, /export const KR_GOD_CHARACTER: KnightRiderCharacterName = 'devon-miles';/);
  assert.match(kr, /export const KR_DEFAULT_CHARACTER: KnightRiderCharacterName = 'michael-knight';/, 'the default is unchanged');
  assert.match(kr, /defaultCharacter: KR_DEFAULT_CHARACTER,\s*godCharacter: KR_GOD_CHARACTER\s*\};/);
  // The resolver only chooses a sprite; it writes nothing back to the agent.
  assert.doesNotMatch(read('src/renderer/src/scene/office/characterNames.ts'), /updateAgent|setState|\.character\s*=/);
});

test('i18n: knightRider in ar and zh-CN is translated, same tree and variables, off the pending lists', () => {
  const loc = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`)).knightRider;
  const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? flat(v, `${p}${k}.`) : [[`${p}${k}`, v]]));
  const en = new Map(flat(loc('en')));
  for (const [code, script] of [['ar', /[؀-ۿ]/], ['zh-CN', /[一-鿿]/]]) {
    const l = new Map(flat(loc(code)));
    assert.deepEqual([...l.keys()].sort(), [...en.keys()].sort(), code);
    for (const [k, v] of l) {
      assert.notEqual(v, en.get(k), `${code} ${k} is still English`);
      assert.match(v, script, `${code} ${k} is in its script`);
      assert.deepEqual(v.match(/\{\{\w+\}\}/g) ?? [], en.get(k).match(/\{\{\w+\}\}/g) ?? [], `${code} ${k} keeps its variables`);
    }
  }
  for (const t of ['test/arabic-ui.test.cjs', 'test/zh-cn-ui.test.cjs']) assert.doesNotMatch(read(t), /knightRider\./, `${t} no longer lists them as pending`);
});
