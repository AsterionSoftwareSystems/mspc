'use strict';

/**
 * t-456 — the 8-person Knight Rider cast Nicolás and god settled on, as data
 * ready to plug into a future Knight Rider ThemeConfig. See
 * hive/research/munder-difflin/t456-elenco-knight-rider-kevin.md for the
 * episode-by-episode sourcing this data is transcribed from.
 *
 * SOURCE-READ, not module-loaded, same house pattern as
 * settings-one-save.test.cjs: `knightRiderCast.ts` pulls in cast.ts, which
 * pulls in the real `pixi.js` — and `require('pixi.js')` throws under plain
 * Node here (ERR_REQUIRE_ESM, deep in pixi's earcut dependency; not this
 * card's bug, a pre-existing gap in this harness — no jsdom/bundler in the
 * loop). So this reads the .ts files as text and asserts on them.
 *
 * WHAT THIS DOES NOT PROVE: that `getKnightRiderCastFrames` actually paints
 * anything on screen — that needs a real canvas (jsdom or the running app),
 * same wall t-377/t-408 already declared. What IS pinned: the cast data is
 * correct and complete, the placeholder frame-source map has no gaps, and
 * the ThemeCast type was actually widened to accept a non-Office roster.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const KR_CAST_SRC = read('src/renderer/src/scene/office/knightRiderCast.ts');
const REGISTRY_SRC = read('src/renderer/src/scene/office/themeRegistry.ts');

function rosterBlock() {
  const start = KR_CAST_SRC.indexOf('export const KNIGHT_RIDER_CAST');
  const end = KR_CAST_SRC.indexOf('];', start);
  assert.ok(start > 0 && end > start, 'could not find the KNIGHT_RIDER_CAST array literal');
  return KR_CAST_SRC.slice(start, end);
}

function frameSourceBlock() {
  const start = KR_CAST_SRC.indexOf('const BORROWED_FRAME_SOURCE');
  const end = KR_CAST_SRC.indexOf('};', start);
  assert.ok(start > 0 && end > start, 'could not find BORROWED_FRAME_SOURCE');
  return KR_CAST_SRC.slice(start, end);
}

const EXPECTED = [
  ['devon-miles', 'Devon Miles'],
  ['michael-knight', 'Michael Knight'],
  ['bonnie-barstow', 'Bonnie Barstow'],
  ['rc3', 'RC3'],
  ['april-curtis', 'April Curtis'],
  ['wilton-knight', 'Wilton Knight'],
  ['elliot-sykes', 'Elliot Sykes'],
  ['chuck-wallyburton', 'Chuck Wallyburton']
];

test('all 8 characters are present, in the reported iconicity order, Devon first', () => {
  const block = rosterBlock();
  const found = [...block.matchAll(/name: '([^']+)', displayName: '([^']+)'/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(found, EXPECTED, 'names/order must match the t-456 report exactly');
});

test('Garthe Knight is gone; Elliot Sykes replaced him, as god relayed', () => {
  const block = rosterBlock();
  assert.doesNotMatch(block, /garthe/i, 'Garthe Knight must not be in the roster');
  assert.match(block, /Elliot Sykes/, 'Elliot Sykes must be in the roster');
});

test('David Dalton and Joanna St. John are NOT in the roster — Nicolás has not decided', () => {
  const block = rosterBlock();
  assert.doesNotMatch(block, /dalton/i, 'David Dalton must stay out until Nicolás decides');
  assert.doesNotMatch(block, /st\.? john/i, 'Joanna St. John must stay out until Nicolás decides');
});

test('every member has a hex shirt color, and none are duplicated', () => {
  const block = rosterBlock();
  const colors = [...block.matchAll(/shirt: '(#[0-9a-fA-F]{6})'/g)].map((m) => m[1]);
  assert.equal(colors.length, 8, 'every one of the 8 entries must declare a shirt color');
  assert.equal(new Set(colors.map((c) => c.toLowerCase())).size, 8, 'two characters share the same shirt color');
});

test('the placeholder frame-source map has an entry for every one of the 8 names, no gaps', () => {
  const block = frameSourceBlock();
  for (const [name] of EXPECTED) {
    assert.match(block, new RegExp(`'${name}':\\s*'`),
      `${name} has no borrowed-frame entry — getKnightRiderCastFrames would silently fall through to the default`);
  }
});

test('the default character names a real roster member', () => {
  const m = KR_CAST_SRC.match(/KR_DEFAULT_CHARACTER: KnightRiderCharacterName = '([^']+)'/);
  assert.ok(m, 'KR_DEFAULT_CHARACTER declaration not found');
  assert.ok(EXPECTED.some(([name]) => name === m[1]), `KR_DEFAULT_CHARACTER ('${m[1]}') is not one of the 8`);
});

test('KNIGHT_RIDER_THEME_CAST is shaped like a real ThemeCast (byName, getFrames, defaultCharacter)', () => {
  const i = KR_CAST_SRC.indexOf('export const KNIGHT_RIDER_THEME_CAST: ThemeCast');
  assert.ok(i > 0, 'KNIGHT_RIDER_THEME_CAST must be typed as ThemeCast, ready to assign into a future ThemeConfig.cast');
  const block = KR_CAST_SRC.slice(i, KR_CAST_SRC.indexOf('};', i));
  assert.match(block, /byName: KR_CAST_BY_NAME/);
  assert.match(block, /getFrames: getKnightRiderCastFrames/);
  assert.match(block, /defaultCharacter: KR_DEFAULT_CHARACTER/);
});

// t-499 changed this on purpose: t-456 shipped cast data only; Knight Rider is now
// REGISTERED — on a placeholder map (the office's), with this cast as its one own field.
test('registered in ThemeId/THEMES on a PLACEHOLDER MAP, with this cast (t-499; was cast-only in t-456)', () => {
  assert.match(REGISTRY_SRC, /\| 'knightrider';/, 'ThemeId names it');
  assert.match(REGISTRY_SRC, /knightrider: KNIGHT_RIDER_THEME,/, 'THEMES registers it');
  assert.match(REGISTRY_SRC, /PLACEHOLDER MAP/, 'and says plainly that the map is the office\'s');
  assert.match(REGISTRY_SRC, /cast: KNIGHT_RIDER_THEME_CAST,/, 'its cast is this module\'s');
});

test('ThemeCast was actually widened to accept a non-Office roster (the type-level half of this fix)', () => {
  assert.match(REGISTRY_SRC, /export interface ThemeCastMember \{\s*\n\s*name: string;/,
    'ThemeCastMember.name must be string, not OfficeCharacterName, or a non-Office roster is a type error');
  assert.match(REGISTRY_SRC, /byName: Record<string, ThemeCastMember>;/,
    'ThemeCast.byName must be typed on the generic ThemeCastMember');
  assert.match(REGISTRY_SRC, /byName: CAST_BY_NAME as Record<string, ThemeCastMember>,/,
    "OFFICE_THEME's own cast assignment must use the widened type too");
  assert.doesNotMatch(REGISTRY_SRC, /\btype CastMember\b/,
    "cast.ts's Office-specific CastMember type should no longer be imported here — ThemeCastMember replaced it");
});

test('control: this file would have caught Garthe still being in the roster', () => {
  // Not hypothetical — literally what the roster block looked like this
  // morning, before the swap this card was asked to make.
  const oldEntry = "{ name: 'garthe-knight', displayName: 'Garthe Knight', shirt: '#6a2630', blurb: 'FLAG antagonist' }";
  assert.throws(
    () => assert.doesNotMatch(oldEntry, /garthe/i),
    /AssertionError/,
    'sanity: a roster containing Garthe must fail the "Garthe is gone" assertion above'
  );
});

// --- The swap: Chuck takes Stevie's seat in the core 8, Stevie -> bench ----
// (Nicolás, later same day: his art sheet's 8 are Devon/Michael/Bonnie/RC3/
// April/Wilton/Elliot/Chuck — no Stevie. Client rule "no quitar nada", t-367:
// Stevie is moved, not deleted.)

function benchBlock() {
  const start = KR_CAST_SRC.indexOf('export const KNIGHT_RIDER_BENCH');
  const end = KR_CAST_SRC.indexOf('];', start);
  assert.ok(start > 0 && end > start, 'could not find the KNIGHT_RIDER_BENCH array literal');
  return KR_CAST_SRC.slice(start, end);
}

test('Chuck Wallyburton is CORE now, with his verified source cited inline', () => {
  const block = rosterBlock();
  assert.match(block, /name: 'chuck-wallyburton', displayName: 'Chuck Wallyburton'/, 'Chuck must be one of the 8');
  const i = block.indexOf('// Chuck Wallyburton');
  assert.ok(i >= 0, 'Chuck\'s sourcing comment must live next to his core entry, not just in the old bench comment');
  const note = block.slice(i, block.indexOf('{', i));
  assert.match(note, /Knight in[\s\S]{0,15}Disgrace/, 'the episode title must be cited');
  assert.match(note, /S3E7|Season 3.*7|1984-11-18/, 'season/episode or air date must be cited');
  assert.match(note, /Lee Ryan/, 'the actor must be cited');
});

test('Nicolás\'s persona rule is honored: competent, not stupid — the joke is his ego, not his ability', () => {
  const block = rosterBlock();
  const i = block.indexOf('// Chuck Wallyburton');
  const note = block.slice(i, block.indexOf('{', i));
  // Nicolás's rule is a NEGATIVE instruction ("must NOT be written as stupid or
  // incompetent"), so the correct way to honor it in a doc comment is to STATE
  // that negation — the words legitimately appear as part of "NOT ... stupid or
  // incompetent". What must never appear is Chuck's own player-facing `blurb`
  // calling him that, unqualified — checked separately below.
  assert.match(note, /NOT written as stupid or[\s\S]{0,10}incompetent/,
    'the rule itself must be stated in the source, not just followed implicitly');
  assert.match(note, /competent and legitimately[\s\S]{0,15}qualified/i, 'his competence must be affirmed, not just his incompetence denied');
  // t-590 S10: the blurb's words live in the locales (knightRider.blurbs.*); the source names the key.
  const keyMatch = block.match(/name: 'chuck-wallyburton'[\s\S]{0,120}?blurbKey: '([\w.]+)'/);
  assert.ok(keyMatch, 'could not find Chuck\'s blurbKey field');
  const blurbIn = (c) => keyMatch[1].split('.').reduce((o, k) => o?.[k], require(`../src/renderer/src/i18n/locales/${c}.json`));
  assert.equal(blurbIn('en'), "Federal agent, genuinely capable — thinks he's cooler than he is; KITT can't stand him");
  assert.doesNotMatch(blurbIn('es-AR'), /(estúpido|incompetente|idiota|tonto)/i, 'the rule holds in Spanish too');
  assert.doesNotMatch(blurbIn('en'), /\b(stupid|incompetent|idiot|dumb)\b/i,
    'the player-facing blurb itself must never call Chuck stupid/incompetent — that is the one rule Nicolás was explicit about');
});

test('Stevie is BENCH now — moved, not deleted (client rule "no quitar nada")', () => {
  const core = rosterBlock();
  // Check the DATA (a real `name: 'stevie'` entry), not the whole block —
  // the block legitimately mentions "Stevie" in prose, in the comment
  // explaining Chuck's swap. That is documentation, not a roster entry.
  assert.doesNotMatch(core, /name: 'stevie'/, 'Stevie must not remain as a core 8 entry — she was swapped out for Chuck');
  const bench = benchBlock();
  assert.match(bench, /name: 'stevie', displayName: 'Stevie'/, 'Stevie must still exist, on the bench');
  // t-590 S10: her words moved to knightRider.blurbs.stevie; the partner's name stays data (blurbVars), so no
  // locale spells "Michael" — and the English still reads exactly as before.
  assert.match(bench, /blurbKey: 'knightRider\.blurbs\.stevie', blurbVars: \{ partner: 'Michael' \}/);
  const stevie = require('../src/renderer/src/i18n/locales/en.json').knightRider.blurbs.stevie;
  assert.equal(stevie.replace('{{partner}}', 'Michael'), "Recurring ally, Michael's on-and-off flame", 'her original blurb must survive the move — moved, not rewritten from scratch');
});

test('control: a core roster still containing a Stevie entry (the pre-swap shape) fails the "Stevie is bench" assertion', () => {
  const oldCoreEntry = "{ name: 'stevie', displayName: 'Stevie', shirt: '#8a5a6a' }";
  assert.throws(
    () => assert.doesNotMatch(oldCoreEntry, /name: 'stevie'/),
    /AssertionError/,
    'sanity: Stevie still in core must fail the assertion above, or this test is vacuous'
  );
});

test('KNIGHT_RIDER_ALL_CAST is core + bench (9 total), and that pool feeds the lookup, not the core alone', () => {
  assert.match(KR_CAST_SRC, /KNIGHT_RIDER_ALL_CAST: ThemeCastMember\[\] = \[\.\.\.KNIGHT_RIDER_CAST, \.\.\.KNIGHT_RIDER_BENCH\]/,
    'KNIGHT_RIDER_ALL_CAST must be the spread of both arrays, not a hand-copied list that can drift');
  assert.match(KR_CAST_SRC, /KR_CAST_BY_NAME[\s\S]{0,120}Object\.fromEntries\(KNIGHT_RIDER_ALL_CAST\.map/,
    'the byName lookup must be built from the full pool (core + bench), or Stevie would be unpickable now that she is bench');
});

test('both Chuck (core) and Stevie (bench) have placeholder frame-source entries — no gap either way', () => {
  const block = frameSourceBlock();
  assert.match(block, /'chuck-wallyburton':\s*'/, 'Chuck has no borrowed-frame entry — would silently fall through to the default');
  assert.match(block, /'stevie':\s*'/, 'Stevie has no borrowed-frame entry — would silently fall through to the default');
});
