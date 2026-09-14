// t-590c: the Office cafeteria's break-room lines go through i18n.
//
// cafeteriaLines.ts keeps its six pools, but they hold i18n KEYS (cafeteria.*),
// written out one by one; the pickers return a key and OfficeFloor resolves it
// with t() at display time. Selection depends only on pool SIZES, ORDER and
// beat PARITY, so those are pinned here, together with a fingerprint of the
// English and of what the pickers choose, both taken from the pre-i18n source.
//
// The 48 identical "that’s what she said." beats share cafeteria.twss.punchline;
// the four lines that named the boss say {{godName}} (an i18next default var).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const CODES = ['en', 'es-AR', 'ar', 'zh-CN'];
const get = (tree, key) => key.split('.').reduce((o, p) => (o == null ? undefined : o[p]), tree);
const vars = (s) => [...String(s).matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');
const sha = (a) => crypto.createHash('sha256').update(a.join('\n')).digest('hex');
const flat = (o, pre = '') => Object.entries(o).flatMap(([k, v]) =>
  (v && typeof v === 'object' ? flat(v, `${pre}${k}.`) : [[`${pre}${k}`, v]]));

const SRC = read('src/renderer/src/scene/office/cafeteriaLines.ts');
const PUNCH = 'cafeteria.twss.punchline';
const BOSS = ['cafeteria.spot.table.5', 'cafeteria.twss.29.2', 'cafeteria.twss.30.2', 'cafeteria.twss.43.1'];
const alias = (who) => (who === 'michael' ? 'boss' : who); // no character name in the key paths

// The pre-i18n shape (6bb05d1): pool sizes, and each exchange's beat count.
const SHAPE = {
  COFFEE: 6, VENDING: 6, SNACK: 5, TABLE: 6,
  BY_CHARACTER: { michael: 4, dwight: 5, jim: 4, pam: 3, kevin: 4, angela: 3, oscar: 3, stanley: 4, phyllis: 2,
    andy: 3, kelly: 3, ryan: 3, toby: 3, creed: 3, meredith: 2 },
  EXCHANGES: '33323332332343333443344344342442333333333243443222',
  TWSS_EXCHANGES: '22222222223424224224433332444444344434443333444565',
  KEYED_EXCHANGES: { michael: 2, dwight: 2, kevin: 2, kelly: 2, oscar: 2, angela: 2, creed: 2, stanley: 3, andy: 3, jim: 3 },
};
// sha256 of all 410 English beats in source order, and of a fixed sweep of picks — both from the old
// English-literal source with "Michael" written as {{godName}}.
const ENGLISH_SHA = 'cc4e362c3eafc9c9a736bf3698557ffc3b30ad37ccdf0e24a518665e65accb29';
const PICKS_SHA = '190f0984041fa3da7cd3c5716dce4e4ded0c89ca780e5da186968a34bc54fd29';

const block = (name) => {
  const m = SRC.match(new RegExp(`const ${name}: [^\\n]*= [\\[{]\\n([\\s\\S]*?)\\n[\\]}];\\n`));
  assert.ok(m, `${name} moved`);
  return m[1];
};
const keysIn = (s) => [...s.matchAll(/'([^'\n]*)'/g)].map((m) => m[1]);
const byLine = (name) => block(name).split('\n').map((l) => {
  const m = l.match(/^\s+(\w+):\s+(\[.*\]),$/);
  assert.ok(m, `${name}: unexpected line ${l}`);
  return [m[1], keysIn(m[2])];
});
const POOLS = {
  spots: ['COFFEE', 'VENDING', 'SNACK', 'TABLE'].map((n) => [n, keysIn(block(n))]),
  byCharacter: byLine('BY_CHARACTER'),
  exchanges: block('EXCHANGES').split('\n').map(keysIn),
  twss: block('TWSS_EXCHANGES').split('\n').map(keysIn),
  keyed: byLine('KEYED_EXCHANGES'),
};
const ALL = [ // every beat, in source order
  ...POOLS.spots.flatMap(([, k]) => k), ...POOLS.byCharacter.flatMap(([, k]) => k),
  ...POOLS.exchanges.flat(), ...POOLS.twss.flat(), ...POOLS.keyed.flatMap(([, k]) => k),
];

test('every pool keeps its size, order and beat count, and each beat is its positional key', () => {
  for (const [n, keys] of POOLS.spots) {
    assert.equal(keys.length, SHAPE[n], `${n} changed size`);
    keys.forEach((k, i) => assert.ok(k === `cafeteria.spot.${n.toLowerCase()}.${i}` || k === PUNCH, `${n}[${i}] is ${k}`));
  }
  const sizes = (rows) => Object.fromEntries(rows.map(([who, k]) => [who, k.length]));
  assert.deepEqual(sizes(POOLS.byCharacter), SHAPE.BY_CHARACTER);
  assert.deepEqual(sizes(POOLS.keyed), SHAPE.KEYED_EXCHANGES);
  assert.equal(POOLS.exchanges.map((e) => e.length).join(''), SHAPE.EXCHANGES);
  assert.equal(POOLS.twss.map((e) => e.length).join(''), SHAPE.TWSS_EXCHANGES);
  const expect = (rows, pre) => rows.forEach(([who, keys]) => keys.forEach((k, i) =>
    assert.ok(k === `cafeteria.${pre}.${alias(who)}.${i}` || k === PUNCH, `${pre} ${who}[${i}] is ${k}`)));
  expect(POOLS.byCharacter, 'character');
  expect(POOLS.keyed, 'keyed');
  for (const [pre, pool] of [['exchange', POOLS.exchanges], ['twss', POOLS.twss]]) {
    pool.forEach((beats, n) => beats.forEach((k, b) =>
      assert.ok(k === `cafeteria.${pre}.${n}.${b}` || k === PUNCH, `${pre}[${n}][${b}] is ${k}`)));
  }
  assert.equal(ALL.length, 410);
  assert.equal(ALL.filter((k) => k === PUNCH).length, 48, 'the punchline is shared by exactly its 48 beats');
});

test('the English reads exactly as before (fingerprint of all 410 beats, in order)', () => {
  const en = LOC('en');
  assert.equal(sha(ALL.map((k) => get(en, k))), ENGLISH_SHA);
  assert.equal(get(en, PUNCH), 'that’s what she said.');
  assert.equal(get(en, 'cafeteria.spot.table.5'), 'do NOT tell {{godName}} I’m in here');
});

test('the pickers return keys and choose exactly what they chose before', () => {
  const out = ts.transpileModule(SRC, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out)(mod, mod.exports, require);
  const { pickSoloLine, pickExchange } = mod.exports;
  const en = LOC('en');
  const word = (k) => { const v = get(en, k); assert.equal(typeof v, 'string', `${k} does not resolve`); return v; };
  const CH = ['michael', 'dwight', 'jim', 'pam', 'kevin', 'angela', 'oscar', 'stanley', 'phyllis', 'andy', 'kelly',
    'ryan', 'toby', 'creed', 'meredith', 'kitt'];
  const seq = [];
  for (const c of CH) for (const s of ['coffee', 'vending', 'snack', 'table']) for (let i = 0; i < 60; i++) {
    const k = pickSoloLine(c, s, i);
    assert.match(k, /^cafeteria\.[\w.]+$/);
    seq.push(word(k));
  }
  for (const c of CH) for (let i = 0; i < 200; i++) seq.push(pickExchange(c, i).map(word).join(' | '));
  assert.equal(sha(seq), PICKS_SHA);
});

test('the keys are written out literally, and no English is left in the source', () => {
  const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /`/, 'no template-built keys');
  const other = keysIn(code).concat([...code.matchAll(/"([^"\n]*)"/g)].map((m) => m[1]))
    .filter((s) => !/^cafeteria\.[\w.]+$/.test(s));
  assert.deepEqual(other.sort(), ['./cast', 'coffee', 'snack', 'table', 'vending']);
});

// the two pause beats are '...' in every locale (the bubble is plain text; a pause needs no translation)
const PAUSES = new Set(['cafeteria.exchange.12.1', 'cafeteria.exchange.26.1']);

test('every locale carries exactly the keys the pools use, in real translations', () => {
  const used = [...new Set(ALL)].sort();
  assert.equal(used.length, 363);
  const en = LOC('en');
  for (const c of CODES) {
    const tree = LOC(c);
    assert.deepEqual(flat(tree.cafeteria, 'cafeteria.').map(([k]) => k).sort(), used, `${c}: cafeteria.* drifted`);
    for (const k of used) {
      const v = get(tree, k);
      assert.ok(typeof v === 'string' && v.trim(), `${c}: ${k} is empty`);
      assert.equal(vars(v), vars(get(en, k)), `${c}: ${k} placeholders drifted`);
      assert.ok(v.replace('{{godName}}', 'Michael').length <= 160, `${c}: ${k} overflows the thought bubble`);
      if (c === 'en') continue;
      if (PAUSES.has(k)) { assert.equal(v, '...', `${c}: ${k} is a pause, '...' in every locale`); continue; }   // S13, god-oscar-pause-001
      assert.notEqual(v, get(en, k), `${c}: ${k} is still English`);
      if (c === 'ar') assert.match(v, /[؀-ۿ]/, `ar: ${k} has no Arabic`);
      if (c === 'zh-CN') assert.match(v, /[一-鿿]/, `zh-CN: ${k} has no Chinese`);
    }
  }
});

test('the boss is {{godName}} — no "michael" in any cafeteria key path or value', () => {
  for (const c of CODES) {
    const leaves = flat(LOC(c).cafeteria, 'cafeteria.');
    assert.deepEqual(leaves.filter(([k, v]) => /michael/i.test(k) || /michael/i.test(v)).map(([k]) => k), [], c);
    assert.deepEqual(leaves.filter(([, v]) => v.includes('{{godName}}')).map(([k]) => k).sort(), [...BOSS].sort(), c);
  }
});

test('OfficeFloor resolves each key at display time', () => {
  const floor = read('src/renderer/src/scene/office/OfficeFloor.tsx');
  assert.ok(floor.includes('showThought(t(pickSoloLine(character, spot.spot, seed)))'), 'the solo quip is not translated');
  assert.ok(floor.includes('showThought(t(b.chat.lines[b.chat.idx]))'), 'the chat beat is not translated as it is played');
  assert.ok(floor.includes('const lines = pickExchange('), 'the chat must store the keys, not resolved text');
});
