'use strict';

/**
 * t-499 — Knight Rider becomes a usable theme in CHILL mode (the floor: its own
 * cast, on the Office map as a PLACEHOLDER, with borrowed Office sprites), and
 * Nicolás's own art becomes info cards in PRO mode (the ex-focus view).
 *
 * The three the card asks for: the theme is registered and selectable · the cast
 * resolves · the info cards render the portraits for Knight Rider agents and
 * nothing changes for Office agents.
 *
 * WHAT THIS DOES NOT PROVE: that any of it LOOKS right — nobody has seen the card
 * or the portraits rendered in the app (components are rendered to static markup
 * here, with their canvases' paint stubbed); that the placeholder floor plays
 * well with 9 Knight Rider names in every idle routine (the engine's fallback is
 * pinned, not driven); the theme switch flow itself (t-494's test covers it; the
 * new entry only adds a card); the sprite sheets Nicolás has not drawn yet.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
const CN = loadTs('src/renderer/src/scene/office/characterNames.ts');
const ART = loadTs('src/renderer/src/scene/office/knightRiderCardArt.ts');
const FP = loadTs('src/shared/floorPackage.ts');

const CARD_DIR = 'src/renderer/src/assets/cast/knight-rider-cards';
/** sha256 of Nicolás's portraits as Kevin cut them (references/knight-rider/, never modified). */
const ORIGINAL_SHA = {
  'april-portrait.png': 'e0e7c08ddfd771be783f148177a4ae38c576d6f7e60557f8cd4b9f2819c42a0a',
  'bonnie-portrait.png': '5fb4faed19eda06f23f0e8fdf57876dc4b1289821af732d1d9c8c36410e8e69c',
  'chuck-portrait.png': '2c0dda5a1c15ff9ac9cbef5b5424bb461bdc24592ba310236b3af423f64aeec5',
  'devon-portrait.png': '1ed4d0d9c24718eaf386f0c750613a7fc46251ebca2426132b7e0c8cdd9688dc',
  'elliot-portrait.png': '3e9ec3772c646de6c1063466a7130a413584faf64e552098da0013577302b0fb',
  'michael-portrait.png': '80de1ec86cba7c9ae5d4cbe62f6926b7b123f1c59c24a44a1127bd021cb9ab7e',
  'rc3-portrait.png': '2ab97e121cf1c1b12ba69db2075038b7980eb9bd11532df444259a0e5c572aec',
  'wilton-portrait.png': '695fdc910622f2310e7974bc9450e698ac89640a8a4e3c0536b33a5482210c9e'
};
const SHEET = [ // the sheet's order and roles, as god relayed them
  ['devon-miles', 'devon', 'director'], ['michael-knight', 'michael', 'fieldOperative'],
  ['bonnie-barstow', 'bonnie', 'chiefEngineer'], ['rc3', 'rc3', 'fieldSupport'],
  ['april-curtis', 'april', 'technicalSpecialist'], ['wilton-knight', 'wilton', 'founder'],
  ['elliot-sykes', 'elliot', 'engineerOperative'], ['chuck-wallyburton', 'chuck', 'federalAgent']
];

// The roster, read from knightRiderCast.ts (it imports pixi and a Vite glob, so it is read, not loaded).
const KR_SRC = read('src/renderer/src/scene/office/knightRiderCast.ts');
const block = (start) => { const i = KR_SRC.indexOf(start); return KR_SRC.slice(i, KR_SRC.indexOf('];', i)); };
const members = (b) => [...b.matchAll(/name: '([^']+)', displayName: '([^']+)'/g)].map((m) => ({ name: m[1], displayName: m[2] }));
const ALL = [...members(block('export const KNIGHT_RIDER_CAST')), ...members(block('export const KNIGHT_RIDER_BENCH'))];

function loadTsx(rel, stubs, pre = (s) => s) {
  const out = ts.transpileModule(pre(read(rel)), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  }).outputText;
  const mod = { exports: {} };
  const req = (r) => (r in stubs ? stubs[r] : require(r));
  new Function('require', 'module', 'exports', out)(req, mod, mod.exports);
  return mod.exports;
}

const cardFiles = fs.readdirSync(path.join(ROOT, CARD_DIR)).sort();
globalThis.__KR_CARD_URLS__ = Object.fromEntries(cardFiles.map((f) => [`../assets/cast/knight-rider-cards/${f}`, `url:${f}`]));
const stripGlob = (s) => {
  const out = s.replace(/import\.meta\.glob\([\s\S]*?\}\) as Record<string, string>;/, 'globalThis.__KR_CARD_URLS__;');
  assert.notEqual(out, s, 'the card glob was not found — this test would be reading nothing');
  return out;
};
const i18nStub = { useTranslation: () => ({ t: (k, o) => (o && o.name ? `${k}(${o.name})` : k) }) };
const CARD = loadTsx('src/renderer/src/components/KnightRiderInfoCard.tsx', {
  'react-i18next': i18nStub,
  '@/scene/office/knightRiderCast': { KR_CAST_BY_NAME: Object.fromEntries(ALL.map((m) => [m.name, m])) },
  '@/scene/office/knightRiderCardArt': ART
}, stripGlob);
const SPRITE = loadTsx('src/renderer/src/components/SpritePortrait.tsx', {
  '@/scene/office/cast': { paintCastPortrait: async () => {} },
  '@/scene/office/knightRiderCast': { paintKnightRiderPortrait: async () => {} },
  '@/scene/office/characterNames': CN,
  '@/scene/office/portraitArt': { PORTRAIT_W: 18, PORTRAIT_H: 28 },
  './KnightRiderInfoCard': CARD
});
const html = (C, props) => renderToStaticMarkup(React.createElement(C, props));

// ── registered and selectable ────────────────────────────────────────────────

test('the theme is registered — on the Office map as a PLACEHOLDER, with its own cast', () => {
  const reg = read('src/renderer/src/scene/office/themeRegistry.ts');
  assert.match(reg, /\| 'knightrider';/);
  assert.match(reg, /knightrider: KNIGHT_RIDER_THEME,/);
  const kr = reg.slice(reg.indexOf('export const KNIGHT_RIDER_THEME'), reg.indexOf('export const THEMES'));
  for (const f of ['mapRaw', 'tilesets', 'primarySeatNames', 'cafeSeatNames', 'cafeStands', 'coffee', 'anchors', 'errandSpots', 'monitor', 'palette'])
    assert.match(kr, new RegExp(`\\n  ${f}: OFFICE_THEME\\.${f},`), `${f} is the office's (placeholder)`);
  assert.match(kr, /\n  cast: KNIGHT_RIDER_THEME_CAST,/, 'the one field that is its own');
  assert.match(kr, /PLACEHOLDER MAP/, 'said plainly in the code');
  // Why reusing the seats is clean: the floor resolves an unknown name to a fallback of
  // the theme's own cast (since t-500 through resolveCastCharacter; t500 test drives it).
  assert.match(read('src/renderer/src/scene/office/OfficeFloor.tsx'),
    /const charName = resolveCastCharacter\(theme\.cast, agent\.character, agent\.isGod\);/);
});

test('selectable: the picker offers it as built, with a real blurb; every officeTheme gate accepts it', () => {
  const picker = code('src/renderer/src/components/OfficeThemePicker.tsx');
  // t-590: the blurb lives in i18n now (themeBlurbs.knightrider); t-590n S15: so does the title
  // (themeTitles.knightrider, each market's official title); the table keeps the id + built flag.
  assert.match(picker, /\{ id: 'knightrider',\s+built: true,/);
  assert.equal(require('../src/renderer/src/i18n/locales/en.json').themeTitles.knightrider, 'Knight Rider');
  // t-590 S9: the blurb was a dev note ('FLAG — placeholder map: the office') leaking into the UI; it describes the floor now.
  assert.equal(require('../src/renderer/src/i18n/locales/en.json').themeBlurbs.knightrider, 'FLAG headquarters');
  for (const f of ['src/main/config.ts', 'src/preload/index.ts', 'src/renderer/src/store/config.ts'])
    assert.match(read(f), /officeTheme\?: [^;]*\| 'knightrider';/, f);
  assert.match(read('src/main/realtimeActions.ts'), /officeTheme: \{ tier: 'soft', type: 'string', values: \[[^\]]*'knightrider'\] \}/);
  assert.equal(FP.FLOOR_SETTINGS.officeTheme('knightrider'), true, 'a floor package may carry it');
  assert.equal(FP.FLOOR_SETTINGS.officeTheme('knight-rider'), false);
});

// ── the cast resolves ────────────────────────────────────────────────────────

test('the cast resolves: the id set is the roster, and the pickers offer the ACTIVE theme\'s cast', () => {
  assert.equal(ALL.length, 9, 'the 8 core + Stevie on the bench');
  assert.deepEqual([...CN.KNIGHT_RIDER_IDS].sort(), ALL.map((m) => m.name).sort());
  for (const m of ALL) assert.equal(CN.isKnightRiderCharacter(m.name), true, m.name);
  for (const o of ['jim', 'michael', 'dwight', '']) assert.equal(CN.isKnightRiderCharacter(o), false, o);
  assert.match(code('src/renderer/src/scene/office/pickableCast.ts'), /Object\.values\(getTheme\(theme \?\? 'office'\)\.cast\.byName\)/);
  for (const f of ['src/renderer/src/components/AddAgentModal.tsx', 'src/renderer/src/components/EditAgentModal.tsx']) {
    const c = code(f);
    assert.doesNotMatch(c, /OFFICE_CAST/, `${f} no longer hard-wires the Office cast`);
    assert.match(c, /castList\.map\(\(?c\)? =>/, f);
    assert.match(c, /pickableCast\(/, f);
  }
  assert.match(code('src/renderer/src/store/store.ts'), /character: AgentCharacterName;/);
});

test('the card art resolves for exactly the 8 on the sheet — Stevie and every Office name get none', () => {
  for (const [id, short, role] of SHEET) {
    assert.equal(ART.krCardPortraitFor(id, globalThis.__KR_CARD_URLS__), `url:${short}-portrait.png`, id);
    assert.equal(ART.krCardRole(id), role, id);
  }
  for (const o of ['stevie', 'jim', 'michael', 'constructor', '__proto__'])
    assert.equal(ART.krCardPortraitFor(o, globalThis.__KR_CARD_URLS__), undefined, o);
  assert.deepEqual(Object.keys(ART.KR_CARD_ROLE), SHEET.map((s) => s[0]), 'the sheet\'s order');
});

// ── info cards: Pro only, Knight Rider only ─────────────────────────────────

test('info card: the portrait, the name and the role for each of the 8; nothing for anyone else', () => {
  for (const [id, short, role] of SHEET) {
    const m = ALL.find((x) => x.name === id);
    const out = html(CARD.KnightRiderInfoCard, { character: id });
    assert.match(out, new RegExp(`<img src="url:${short}-portrait\\.png"`), id);
    assert.ok(out.includes(m.displayName.toUpperCase()), `${id}: name`);
    assert.ok(out.includes(`knightRider.roles.${role}`), `${id}: role`);
    assert.ok(out.includes(`knightRider.portraitAlt(${m.displayName})`), `${id}: alt text`);
  }
  for (const o of ['stevie', 'jim', 'michael', 'pam', '']) assert.equal(html(CARD.KnightRiderInfoCard, { character: o }), '', o);
});

test('SpritePortrait: the art ONLY when asked (Pro) and ONLY for a Knight Rider card; chill keeps sprites', () => {
  const art = html(SPRITE.SpritePortrait, { character: 'devon-miles', scale: 2, art: true });
  assert.match(art, /<img src="url:devon-portrait\.png"/);
  assert.match(art, /width:36px;height:56px/, 'in the sprite\'s own box, so no layout moves');
  assert.match(html(SPRITE.SpritePortrait, { character: 'devon-miles', scale: 2 }), /^<canvas/, 'chill: the sprite');
  for (const o of ['jim', 'michael', 'stevie'])
    assert.match(html(SPRITE.SpritePortrait, { character: o, scale: 2, art: true }), /^<canvas/, `${o}: unchanged even with art on`);
});

test('wired only into Pro mode (the focus view): the header card and the roster rows — nowhere else', () => {
  const ft = read('src/renderer/src/components/FullscreenTerminal.tsx');
  const header = ft.slice(ft.indexOf('function Header('));
  assert.match(header, /<KnightRiderInfoCard character=\{agent\.character\} \/>/);
  assert.match(ft, /<SpritePortrait character=\{drawnCharacterFor\(officeTheme, agent\)\} scale=\{scale\.portraitScale\} art \/>/); // t-502
  const dir = path.join(ROOT, 'src/renderer/src');
  const users = { art: [], card: [] };
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.tsx$/.test(e.name)) {
      const s = fs.readFileSync(p, 'utf8');
      if (/<SpritePortrait[^>]*\bart\b[^>]*\/>/.test(s)) users.art.push(e.name);
      if (/<KnightRiderInfoCard\b/.test(s)) users.card.push(e.name);
    }
  } };
  walk(dir);
  // t-502: CommandCenterPanel draws the card too — only as the Pro overlay (`fullscreen`), pinned in t502.
  // t-511 stage 2: AgentChip's popover draws the full card too — Pro only
  // (AgentChip itself only ever mounts under skin==='professional'), never a
  // sprite substitute (see t511-stage2-agent-chip.test.cjs).
  assert.deepEqual({ art: users.art.sort(), card: users.card.sort() }, { art: ['FullscreenTerminal.tsx'], card: ['AgentChip.tsx', 'CommandCenterPanel.tsx', 'FullscreenTerminal.tsx'] },
    'the floor (OfficeFloor), the Office cards and the pickers never draw the art');
});

// ── the art itself ───────────────────────────────────────────────────────────

test('the 8 portraits are Nicolás\'s, copied byte for byte, credited, and outside the sprite loader\'s reach', () => {
  assert.deepEqual(cardFiles, Object.keys(ORIGINAL_SHA).sort(), 'exactly the 8 used, nothing else');
  for (const f of cardFiles) {
    const buf = fs.readFileSync(path.join(ROOT, CARD_DIR, f));
    assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), ORIGINAL_SHA[f], `${f} differs from the original`);
    assert.equal(buf.readUInt32BE(16) >= 140 && buf.readUInt32BE(16) <= 170 && buf.readUInt32BE(20) === 176, true, `${f} is a card portrait, not an 18x28 sprite`);
  }
  const attr = read('src/renderer/src/assets/ATTRIBUTION.md');
  assert.match(attr, /## Knight Rider info-card art — Nicolás \(own art\)/);
  assert.match(attr, /`cast\/knight-rider-cards\/\*-portrait\.png`[\s\S]*?\*\*original art by Nicolás\*\*/);
  assert.match(attr, /They are not LimeZu art/);
  // The sprite glob is one folder, non-recursive; the cards live in its sibling.
  assert.match(KR_SRC, /import\.meta\.glob\('\.\.\/\.\.\/assets\/cast\/knight-rider\/\*\.png'/);
  assert.equal(path.basename(CARD_DIR), 'knight-rider-cards');
});

test('i18n: the 8 roles and the alt text in all four locales; es-AR translated', () => {
  const loc = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`)).knightRider;
  const en = loc('en');
  assert.deepEqual(Object.keys(en.roles).sort(), SHEET.map((s) => s[2]).sort());
  for (const c of ['es-AR', 'ar', 'zh-CN']) {
    assert.deepEqual(Object.keys(loc(c).roles).sort(), Object.keys(en.roles).sort(), c);
    assert.match(loc(c).portraitAlt, /\{\{name\}\}/, c);
  }
  const es = loc('es-AR');
  const same = Object.keys(en.roles).filter((k) => es.roles[k] === en.roles[k]);
  assert.deepEqual(same, ['director'], 'only "Director" is the same word in both');
  assert.match(es.portraitAlt, /arte de Nicolás/);
});
