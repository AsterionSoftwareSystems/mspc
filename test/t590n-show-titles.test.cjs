// t-590n S15 (Kelly's probe on S13): the office-theme picker shows each show's OFFICIAL title for the market.
// The titles were verified per locale (scratchpad show-titles.json, with evidence); English stays where the show is
// released under its English title or no official localized title could be verified.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const TITLES = {
  "office": {
    "en": "The Office",
    "es-AR": "La oficina",
    "ar": "المكتب",
    "zh-CN": "办公室"
  },
  "friends": {
    "en": "Friends",
    "es-AR": "Friends",
    "ar": "أصدقاء",
    "zh-CN": "老友记"
  },
  "brooklyn99": {
    "en": "Brooklyn Nine-Nine",
    "es-AR": "Brooklyn Nine-Nine",
    "ar": "بروكلين ناين-ناين",
    "zh-CN": "神烦警探"
  },
  "siliconvalley": {
    "en": "Silicon Valley",
    "es-AR": "Silicon Valley",
    "ar": "وادي السيليكون",
    "zh-CN": "硅谷"
  },
  "got": {
    "en": "Game of Thrones",
    "es-AR": "El juego de tronos",
    "ar": "صراع العروش",
    "zh-CN": "权力的游戏"
  },
  "hogwarts": {
    "en": "Harry Potter",
    "es-AR": "Harry Potter",
    "ar": "هاري بوتر",
    "zh-CN": "哈利·波特"
  },
  "knightrider": {
    "en": "Knight Rider",
    "es-AR": "El auto fantástico",
    "ar": "السائق نايت",
    "zh-CN": "霹雳游侠"
  }
};

test('every theme has its title in all four locales, exactly the verified one', () => {
  for (const c of ['en', 'es-AR', 'ar', 'zh-CN']) {
    assert.deepEqual(Object.keys(LOC(c).themeTitles).sort(), Object.keys(TITLES).sort(), `${c}: themeTitles drifted`);
    for (const [id, t] of Object.entries(TITLES)) assert.equal(LOC(c).themeTitles[id], t[c], `${c}: themeTitles.${id}`);
  }
});

test('the picker shows the title through t() everywhere and keeps no English label of its own', () => {
  const src = read('src/renderer/src/components/OfficeThemePicker.tsx');
  assert.doesNotMatch(src, /\blabel: '/, 'a THEMES row still carries an English label');
  assert.equal((src.match(/t\(`themeTitles\.\$\{/g) ?? []).length, 3, 'the tile, the not-built note and the confirm dialog');
  for (const id of Object.keys(TITLES)) assert.match(src, new RegExp(`id: '${id}'`), `THEMES lost ${id}`);
});
