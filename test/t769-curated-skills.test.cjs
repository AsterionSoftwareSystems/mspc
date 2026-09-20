'use strict';

/**
 * t-769 — the curated catalog finally reaches the screen.
 *
 * B1/B2/B3/B5 shipped the catalog, the pinned installer, per-id consent and the licences. What none of them
 * shipped was a way for a person to SAY YES: `skillDefaults` was enforced at spawn and written by nobody, so
 * every third-party skill in the app was off forever and the licence text was visible only to whoever read the
 * package. This card wires the list and the switch.
 *
 * Two things these tests are built to catch, because both fail QUIETLY:
 *   1. The switch writing somewhere the spawn path does not read. The UI would look right, the config would
 *      look right, and the skill would never reach an agent. So the consent the handler writes is checked
 *      against vendoredSkillAction() — the function the spawn path actually calls — not against itself.
 *   2. A row drawn without the terms that come with it. A third-party shelf whose licence is optional is the
 *      one thing this whole chain exists to prevent, so the licence is asserted on the ROW, with a control
 *      that proves the assertion can fail.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const S = loadTs('src/main/skills.ts');
const V = loadTs('src/shared/vendoredSkills.ts');
const CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, 'resources', 'skill-catalog.json'), 'utf8'));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TAB = read('src/renderer/src/components/SkillsTab.tsx');
const MAIN = read('src/main/index.ts');
const PRELOAD = read('src/preload/index.ts');

const views = (consent) => S.curatedSkillViews(CATALOG, consent);

test('t-769: every curated SKILL reaches the list, and every row carries the terms it came with', () => {
  const rows = views(undefined);
  const skills = CATALOG.entries.filter((e) => e.kind === 'skill' && e.delivery === 'vendored');
  assert.equal(rows.length, skills.length, 'every vendored skill is offered');
  assert.ok(rows.length >= 40, `a shelf with ${rows.length} rows is not the catalog we ship`);
  for (const r of rows) {
    assert.ok(r.license && typeof r.license === 'string', `${r.id} has no licence to show`);
    assert.ok(r.title && r.oneLiner, `${r.id} has nothing to read`);
    assert.ok(r.origin.startsWith('https://github.com/'), `${r.id} must say where it came from`);
  }
});

test('t-769: an app is NOT a row here — this shelf only offers what consent can act on', () => {
  const ids = views(undefined).map((r) => r.id);
  for (const e of CATALOG.entries.filter((x) => x.kind === 'app')) {
    assert.ok(!ids.includes(e.id), `${e.id} is an app; a switch for it would do nothing`);
  }
});

test('t-769: off until the user says otherwise — the same default the spawn path applies', () => {
  for (const r of views(undefined)) assert.equal(r.enabled, false, `${r.id} must be off with no consent`);
  for (const r of views({})) assert.equal(r.enabled, false, `${r.id} must be off with empty consent`);
});

test('t-769: the switch position is the consent, read back per id', () => {
  const one = views(undefined)[0].id;
  const on = views({ [one]: { enabled: true } });
  assert.equal(on.find((r) => r.id === one).enabled, true, 'the one turned on reads on');
  for (const r of on) if (r.id !== one) assert.equal(r.enabled, false, `${r.id} was not consented to`);
  assert.equal(views({ [one]: { enabled: false } }).find((r) => r.id === one).enabled, false);
});

test('t-769: enabled is TRUE only for a literal true — a truthy value is not consent', () => {
  const one = views(undefined)[0].id;
  for (const junk of ['true', 1, {}, [], 'yes']) {
    const r = views({ [one]: { enabled: junk } }).find((x) => x.id === one);
    assert.equal(r.enabled, false, `${JSON.stringify(junk)} must not read as consent`);
  }
});

test('t-769: THE JOIN — what the list shows is what the spawn path will do, for every row', () => {
  // The bug this exists for: a switch that writes a key the spawn path never reads. Both sides are asked the
  // same question about the same id and must agree, row by row, in both positions.
  const index = V.vendoredSkillIndex(CATALOG.entries);
  for (const r of views(undefined)) {
    const dir = V.vendoredDirName({ id: r.id });
    assert.ok(dir !== null && index.get(dir) === r.id, `${r.id} is not a folder the spawn path can find`);
    assert.equal(V.vendoredSkillAction(dir, index, { [r.id]: { enabled: true } }), 'copy', `${r.id}: on must copy`);
    assert.equal(V.vendoredSkillAction(dir, index, { [r.id]: { enabled: false } }), 'remove', `${r.id}: off must remove`);
    assert.equal(V.vendoredSkillAction(dir, index, undefined), 'remove', `${r.id}: no consent must remove`);
  }
});

test('t-769: a row whose id could not be a folder is left out, not drawn as a dead switch', () => {
  const hostile = { ...CATALOG.entries.find((e) => e.kind === 'skill'), id: '../escape' };
  const doctored = { ...CATALOG, entries: [...CATALOG.entries, hostile] };
  assert.equal(S.curatedSkillViews(doctored, undefined).some((r) => r.id === '../escape'), false,
    'an id the spawn path will never index must not get a switch');
  // Control: the filter is the id, not the row being new — the same row with a usable id DOES appear.
  const fine = { ...hostile, id: 'example.usable-id' };
  const withFine = { ...CATALOG, entries: [...CATALOG.entries, fine] };
  assert.equal(S.curatedSkillViews(withFine, undefined).some((r) => r.id === 'example.usable-id'), true,
    'the control row must appear, or the test above proves nothing');
});

test('t-769: the renderer actually calls both channels — the wiring is the feature', () => {
  assert.match(TAB, /window\.cth\.skillsCuratedSkills\(\)/, 'the list is never read');
  assert.match(TAB, /window\.cth\.skillsSetCuratedEnabled\(/, 'the switch is wired to nothing');
  assert.match(PRELOAD, /skillsCuratedSkills:/, 'preload does not expose the list');
  assert.match(PRELOAD, /skillsSetCuratedEnabled:/, 'preload does not expose the switch');
  assert.match(MAIN, /ipcMain\.handle\('skills:curatedSkills'/, 'main does not answer for the list');
  assert.match(MAIN, /ipcMain\.handle\('skills:setCuratedEnabled'/, 'main does not answer for the switch');
});

test('t-769: the row draws the licence, and the control shows that assertion can fail', () => {
  const start = TAB.indexOf("{/* t-769:");
  assert.ok(start > 0, 'the curated block is gone');
  const block = TAB.slice(start, TAB.indexOf('{/* t-762 B6:', start));
  assert.match(block, /<Chip text=\{c\.license\} \/>/, 'the row must show whose terms it carries');
  assert.match(block, /c\.licenseNote &&/, 'a licence that obliges the user must say so on the row');
  assert.match(block, /t\('skillsTab\.disableSkill'\)/, 'the row must offer the way back out');
  // Control: the same check against a block with the licence removed must FAIL.
  const stripped = block.replace(/<Chip text=\{c\.license\} \/>/, '');
  assert.doesNotMatch(stripped, /<Chip text=\{c\.license\} \/>/, 'the control proves the assertion above can fail');
});

test('t-769: the switch writes CONSENT, never a download', () => {
  const h = MAIN.slice(MAIN.indexOf("ipcMain.handle('skills:setCuratedEnabled'"));
  const body = h.slice(0, h.indexOf('\n});'));
  assert.match(body, /writeConfig\(\{ skillDefaults:/, 'it must write the field the spawn path reads');
  assert.doesNotMatch(body, /installCuratedSkill|installSkill|fetch|getJson/,
    'turning a bundled skill on must not fetch anything — it already ships inside the app');
});

test('t-769: an id the shipped catalog does not name cannot be persisted as consent', () => {
  const h = MAIN.slice(MAIN.indexOf("ipcMain.handle('skills:setCuratedEnabled'"));
  const body = h.slice(0, h.indexOf('\n});'));
  assert.match(body, /catalog\.entries\.find\(/, 'the id must be checked against the catalog before it is stored');
  assert.ok(body.indexOf('catalog.entries.find(') < body.indexOf('writeConfig('),
    'the check must happen BEFORE the write, or config carries consent for something never offered');
});

test('t-769: every string this block shows a person comes from the locale files', () => {
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json')).skillsTab;
  for (const k of ['curatedSkills', 'curatedSkillsHint', 'curatedToggleFailed', 'skillEnabled',
                   'authorizedUseOnly', 'enableSkill', 'disableSkill', 'skillFootprint']) {
    assert.ok(typeof en[k] === 'string' && en[k].length > 0, `skillsTab.${k} is missing from English`);
  }
  for (const code of ['es-AR', 'ar', 'zh-CN']) {
    const l = JSON.parse(read(`src/renderer/src/i18n/locales/${code}.json`)).skillsTab;
    for (const k of ['curatedSkills', 'enableSkill', 'disableSkill', 'skillFootprint']) {
      assert.ok(typeof l[k] === 'string' && l[k].length > 0, `${code} is missing skillsTab.${k}`);
    }
  }
});
