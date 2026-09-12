'use strict';

/**
 * t-502 — in Pro mode, with the Knight Rider theme active, the god is DRAWN as
 * Devon: the Pro header (CommandCenterPanel as the fullscreen overlay — god never
 * gets FullscreenTerminal's own Header) shows his info card, and his roster row
 * shows his art. Through the floor's own rule (resolveCastCharacter, t-500), not a
 * copy; only for the god; only on a theme that names a god's chair.
 *
 * WHAT THIS DOES NOT PROVE: that it was seen rendered — the helper is driven and
 * the card is rendered to static markup, but the two call sites are pinned by
 * source, not mounted. Chill's docked panel is pinned by source (`drawn` is only
 * computed when `fullscreen`), not rendered.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
const CN = loadTs('src/renderer/src/scene/office/characterNames.ts');

function loadWith(rel, stubs) {
  const out = ts.transpileModule(read(rel), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX }
  }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', out)((r) => (r in stubs ? stubs[r] : require(r)), mod, mod.exports);
  return mod.exports;
}

const CASTS = {
  office: { byName: { michael: {}, jim: {}, pam: {} }, defaultCharacter: 'jim' },
  knightrider: { byName: { 'devon-miles': {}, 'michael-knight': {}, 'bonnie-barstow': {} }, defaultCharacter: 'michael-knight', godCharacter: 'devon-miles' }
};
CASTS.brooklyn99 = CASTS.office; // borrows the office cast, as in themeRegistry
const PC = loadWith('src/renderer/src/scene/office/pickableCast.ts', {
  './themeRegistry': { getTheme: (id) => ({ cast: CASTS[id] ?? CASTS.office }) },
  './characterNames': CN
});
const drawn = (theme, character, isGod) => PC.drawnCharacterFor(theme, Object.freeze({ character, isGod }));

test('Knight Rider: the god with an Office character is drawn as Devon', () => {
  assert.equal(drawn('knightrider', 'michael', true), 'devon-miles');
  assert.equal(drawn('knightrider', 'jim', true), 'devon-miles');
});

test('a hand pick is kept, god included; nothing is written (the agent is frozen)', () => {
  assert.equal(drawn('knightrider', 'bonnie-barstow', true), 'bonnie-barstow');
  assert.equal(drawn('knightrider', 'devon-miles', true), 'devon-miles');
});

test('only the god: every other agent is drawn as exactly the character it has', () => {
  for (const c of ['michael', 'jim', 'bonnie-barstow', 'stevie']) assert.equal(drawn('knightrider', c, false), c);
  assert.equal(drawn('knightrider', 'michael', undefined), 'michael');
});

test('Office and Brooklyn 99 (no godCharacter): nothing changes, god or not, whatever the character', () => {
  for (const th of ['office', 'brooklyn99', undefined])
    for (const c of ['michael', 'jim', 'devon-miles', 'bonnie-barstow'])
      for (const g of [true, false]) assert.equal(drawn(th, c, g), c, `${th} ${c} god=${g}`);
});

test('the rule is resolveCastCharacter\'s — reused, not copied', () => {
  const pc = code('src/renderer/src/scene/office/pickableCast.ts');
  assert.match(pc, /if \(!agent\.isGod \|\| !cast\.godCharacter\) return agent\.character as AgentCharacterName;\s*return resolveCastCharacter\(cast, agent\.character, true\) as AgentCharacterName;/);
  assert.doesNotMatch(pc, /hasOwnProperty|byName\[/, 'no second copy of the in-cast check');
  assert.doesNotMatch(pc, /updateAgent|setState|\.character\s*=/);
});

test('wired where the god is shown in Pro: CommandCenterPanel as the overlay, and the roster row', () => {
  const cc = code('src/renderer/src/components/CommandCenterPanel.tsx');
  assert.match(cc, /const drawn = fullscreen \? drawnCharacterFor\(officeTheme, agent\) : agent\.character;/, 'chill (docked) keeps the own character');
  assert.match(cc, /\{fullscreen && hasKnightRiderCard\(drawn\) \? \(\s*<KnightRiderInfoCard character=\{drawn\} height=\{32\} \/>\s*\) : \(\s*<div style=\{\{\s*width: 32, height: 32,[\s\S]*?<SpritePortrait character=\{agent\.character\} scale=\{1\} \/>\s*<\/div>\s*\)\}/,
    'the card only in Pro, and the original box otherwise — byte for byte');
  const ft = code('src/renderer/src/components/FullscreenTerminal.tsx');
  assert.match(ft, /<SpritePortrait character=\{drawnCharacterFor\(officeTheme, agent\)\} scale=\{scale\.portraitScale\} art \/>/);
  // t-528 (point D) added rosterCollapsed/onToggleRoster to this call site —
  // still the SAME CommandCenterPanel fullscreen overlay this test cares about.
  assert.match(ft, /\{agent\.isGod \? \(\s*<div[^>]*>\s*<CommandCenterPanel agent=\{agent\} fullscreen rosterCollapsed=\{rosterCollapsed\} onToggleRoster=\{toggleRoster\} \/>/, 'god in Pro IS CommandCenterPanel fullscreen — so that is his header');
  // Chill never draws through the rule: the docked panel and the Office surfaces are untouched.
  assert.doesNotMatch(code('src/renderer/src/components/AgentDetailPanel.tsx'), /drawnCharacterFor|KnightRiderInfoCard/);
  assert.doesNotMatch(code('src/renderer/src/scene/office/OfficeFloor.tsx'), /drawnCharacterFor/);
});

test('hasKnightRiderCard: true exactly for the 8 on the sheet', () => {
  const ART = loadTs('src/renderer/src/scene/office/knightRiderCardArt.ts');
  const files = fs.readdirSync(path.join(ROOT, 'src/renderer/src/assets/cast/knight-rider-cards'));
  globalThis.__KR_CARD_URLS__ = Object.fromEntries(files.map((f) => [`../assets/cast/knight-rider-cards/${f}`, `url:${f}`]));
  const src = read('src/renderer/src/components/KnightRiderInfoCard.tsx');
  const pre = src.replace(/import\.meta\.glob\([\s\S]*?\}\) as Record<string, string>;/, 'globalThis.__KR_CARD_URLS__;');
  assert.notEqual(pre, src, 'the glob was found');
  const out = ts.transpileModule(pre, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  const mod = { exports: {} };
  const stubs = { 'react-i18next': { useTranslation: () => ({ t: (k) => k }) }, '@/scene/office/knightRiderCast': { KR_CAST_BY_NAME: {} }, '@/scene/office/knightRiderCardArt': ART };
  new Function('require', 'module', 'exports', out)((r) => (r in stubs ? stubs[r] : require(r)), mod, mod.exports);
  for (const id of Object.keys(ART.KR_CARD_ROLE)) assert.equal(mod.exports.hasKnightRiderCard(id), true, id);
  for (const o of ['stevie', 'michael', 'jim', '']) assert.equal(mod.exports.hasKnightRiderCard(o), false, o);
});
