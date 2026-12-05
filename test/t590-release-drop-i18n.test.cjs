// t-590 slice 3: the release/update chrome speaks the UI language.
//
// - ReleaseDrop.tsx (the "what's new" modal): its dialog label, frame title, close
//   button and loader go through i18n (`releaseDrop.*`).
// - The default v0.4.4 deck (the simulate payload) has an es-AR translation that
//   is the SAME deck — same pages, ids, labels-for, stylesheet — with only the
//   words changed, and main's simulate path picks it by the UI language.
// - SettingsHeroCard: the "vX is out / download vX" line goes through i18n, and the
//   baked plan copy (LOCAL badge + blurb) is shown translated while the remote
//   payload still carries exactly that default.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const LOCALES = ['en', 'es-AR', 'ar', 'zh-CN'];

const drop = loadTs('src/shared/releaseDrop.ts');
const { DEFAULT_HERO } = loadTs('src/shared/heroPayload.ts');

/** Every tag, in order, with the one translatable attribute (data-label) blanked. */
const skeleton = (html) => (html.match(/<[^>]+>/g) || []).map((t) => t.replace(/data-label="[^"]*"/, 'data-label'));
/** The visible text runs between tags, whitespace-collapsed. */
const texts = (html) => html.replace(/<style>[\s\S]*?<\/style>/, '')
  .split(/<[^>]+>/).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);

test('defaultDropHtml: es-AR gets the translation, every other code the English original', () => {
  assert.equal(drop.defaultDropHtml('es-AR'), drop.DEFAULT_DROP_HTML_ES_AR);
  for (const lng of ['en', 'ar', 'zh-CN', 'xx', '']) assert.equal(drop.defaultDropHtml(lng), drop.DEFAULT_DROP_HTML);
  assert.notEqual(drop.DEFAULT_DROP_HTML_ES_AR, drop.DEFAULT_DROP_HTML);
});

test('the es-AR deck is the same deck: identical stylesheet and tag skeleton', () => {
  const style = (h) => h.match(/^<style>[\s\S]*?<\/style>\n/)[0];
  assert.equal(style(drop.DEFAULT_DROP_HTML_ES_AR), style(drop.DEFAULT_DROP_HTML));
  assert.deepEqual(skeleton(drop.DEFAULT_DROP_HTML_ES_AR), skeleton(drop.DEFAULT_DROP_HTML));
});

test('the es-AR deck carries no English sentence from the original', () => {
  const es = new Set(texts(drop.DEFAULT_DROP_HTML_ES_AR));
  // Runs that are the same in both languages on purpose: the product name,
  // numbers, and product/technical names es-AR keeps (Slack, Webhooks, Windows, …).
  const SAME = new Set(['&larr;', '&rarr;', '0.4.682', '2', '6', '32', 'Bus', 'Michael',
    'Michael Scott Paper Company']); // t-677: the 0.4.650 deck (cover number 0.4.682, t-2138 —
  // it was 0.4.681 for t-2135, 0.4.680 for t-2133, 0.4.679 for t-2131, 0.4.678 for t-2129, 0.4.677 for t-2027, 0.4.676 for t-2023, 0.4.675 for t-2010, 0.4.674 for t-2003, 0.4.673 for t-2000, 0.4.668 for t-952, 0.4.667 for t-949, 0.4.665 for t-943, 0.4.664 for t-939, 0.4.663 for t-935, 0.4.662 for t-930, 0.4.661 for t-925, 0.4.660 for t-920, 0.4.659 for t-918, 0.4.658 for t-881, 0.4.657 for t-862, 0.4.656 for t-842, 0.4.655 for t-818, 0.4.654 for t-811 and 0.4.653
  // before that; the
  // entry tracks
  // DROP_VERSION, which is why it changes once per release and must never be widened to cover a
  // version it is not). Rebuilt, not widened: the
  // product name, the version, the three stat numbers, a person's name, and 'Bus' (the same
  // word in Spanish, and no competing UI translation exists). Nothing else.
  // 'Teams' is deliberately NOT here: the feature's LABEL is translated (es-AR teams.navTitle =
  // 'Equipos'), so the es-AR deck says Equipos. Not to be confused with a team's CODENAME, which
  // never passes through t() — test/t651-codename-not-translated.test.cjs. Label: UI. Codename: data.
  const leftovers = texts(drop.DEFAULT_DROP_HTML).filter((t) => es.has(t) && !SAME.has(t));
  assert.deepEqual(leftovers, [], 'English text runs copied unchanged into the es-AR deck');
  assert.match(drop.DEFAULT_DROP_HTML_ES_AR, /Siguiente &rarr;/);
  assert.match(drop.DEFAULT_DROP_HTML_ES_AR, /&larr; Atrás/);
});

test('the English deck carries the 0.4.650 page (it is also what a real release body ships)', () => {
  assert.ok(drop.DEFAULT_DROP_HTML.startsWith('<style>\n'));
  assert.match(drop.DEFAULT_DROP_HTML, /two machines find each other/);
  assert.match(drop.DEFAULT_DROP_HTML, /<label class="btn" for="pg1">Start over<\/label>/);
});

test('main\'s simulate path picks the deck by the UI language main was told', () => {
  const src = read('src/main/updater.ts');
  assert.match(src, /import \{ currentMainLanguage \} from '\.\/i18n';/);
  assert.match(src, /<!-- drop -->\\n\$\{defaultDropHtml\(currentMainLanguage\(\)\)\}\\n<!-- \/drop -->/);
  assert.doesNotMatch(src, /\$\{DEFAULT_DROP_HTML\}/);
});

test('ReleaseDrop.tsx: no English chrome literals; every releaseDrop key is used and exists', () => {
  const src = read('src/renderer/src/components/ReleaseDrop.tsx');
  for (const en of ["What's new in", 'Close release notes', 'Close (Esc)']) assert.ok(!src.includes(en), en);
  assert.doesNotMatch(src, />\s*Loading\s*</);
  const used = [...src.matchAll(/t\('releaseDrop\.(\w+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(used, Object.keys(LOC('en').releaseDrop).sort());
  // DropLoader is its own component, so it needs its own hook call.
  assert.match(src, /function DropLoader\(\) \{\n {2}const \{ t \} = useTranslation\(\);/);
});

test('SettingsHeroCard: the update line and the baked plan copy go through i18n', () => {
  const src = read('src/renderer/src/components/SettingsHeroCard.tsx');
  for (const en of ['is out', 'Download the installer and replace the app yourself', 'download v{pending}']) {
    assert.ok(!src.includes(en), en);
  }
  for (const k of ['versionOut', 'downloadVersion', 'downloadTitle']) assert.ok(src.includes(`t('settingsHero.${k}'`), k);
  assert.match(src, /PLAN\.label === DEFAULT_HERO\.plan\.label \? t\('settingsHero\.localLabel'\) : PLAN\.label/);
  assert.match(src, /PLAN\.blurb === DEFAULT_HERO\.plan\.blurb \? t\('settingsHero\.localBlurb'\) : PLAN\.blurb/);
  assert.match(src, /\{planLabel\}/);
  assert.match(src, /\{planBlurb\}/);
});

test('the baked plan copy: en equals DEFAULT_HERO, and the shipped hero.json still equals it', () => {
  const en = LOC('en').settingsHero;
  assert.equal(en.localLabel, DEFAULT_HERO.plan.label);
  assert.equal(en.localBlurb, DEFAULT_HERO.plan.blurb);
  // If upstream edits docs/hero.json, the card shows the edited copy as written
  // (untranslated) — this pin makes that change visible instead of silent.
  const remote = JSON.parse(read('docs/hero.json'));
  assert.deepEqual(remote.plan, DEFAULT_HERO.plan);
});

test('every new key: translated in es-AR (bar the Spanish-identical "Local") and the same {{vars}} in all four locales', () => {
  const vars = (s) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');
  const en = LOC('en');
  const keys = [
    ...Object.keys(en.releaseDrop).map((k) => ['releaseDrop', k]),
    ...['versionOut', 'downloadVersion', 'downloadTitle', 'localLabel', 'localBlurb'].map((k) => ['settingsHero', k]),
  ];
  assert.equal(keys.length, 10);
  for (const c of LOCALES) {
    const l = LOC(c);
    for (const [s, k] of keys) {
      assert.equal(typeof l[s][k], 'string', `${c} ${s}.${k}`);
      assert.equal(vars(l[s][k]), vars(en[s][k]), `${c} ${s}.${k} vars`);
    }
  }
  const es = LOC('es-AR');
  for (const [s, k] of keys) if (k !== 'localLabel') assert.notEqual(es[s][k], en[s][k], `es-AR ${s}.${k} is still English`);
});
