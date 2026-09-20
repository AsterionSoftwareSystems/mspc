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

/*
 * Ryan's t-769 first pass, MED: a real save failure never reached the user.
 *
 * writeConfig throws when the disk cannot take the write, an ipcMain handler that throws makes invoke()
 * REJECT, and toggleCurated only ever set its error state on a RESOLVED { ok: false }. The click discards
 * the promise, so ENOSPC arrived as a switch that did nothing and said nothing.
 *
 * The tests below run the REAL functions — the handler body lifted out of index.ts and the toggle lifted out
 * of SkillsTab.tsx — rather than matching their text, because the bug was never in the text: every regex
 * assertion in this file passed while the failure path was wide open. A source-level test cannot fail for
 * this reason, so it cannot be the test for it.
 */

const ts = require('typescript');

/** The real `toggleCurated` from SkillsTab.tsx, with the two setters and `window` injected. */
function loadToggle() {
  const start = TAB.indexOf('  const toggleCurated = async');
  assert.ok(start > 0, 'toggleCurated is gone from SkillsTab');
  const end = TAB.indexOf('\n  };', start) + '\n  };'.length;
  const js = ts.transpileModule(TAB.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  }).outputText;
  return (win, setRows, setErr) =>
    new Function('window', 'setCuratedSkills', 'setCuratedError', `${js}; return toggleCurated;`)(win, setRows, setErr);
}

/** The real `skills:setCuratedEnabled` handler from index.ts, with its collaborators injected. */
function loadHandler(deps) {
  const start = MAIN.indexOf("ipcMain.handle('skills:setCuratedEnabled'");
  assert.ok(start > 0, 'the setter handler is gone from index.ts');
  const end = MAIN.indexOf('\n});', start) + '\n});'.length;
  const js = ts.transpileModule(MAIN.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  }).outputText;
  let captured = null;
  const ipcMain = { handle: (_ch, fn) => { captured = fn; } };
  const names = ['ipcMain', 'readCuratedCatalog', 'skillCatalogPath', 'readConfig', 'writeConfig', 'curatedSkillViews'];
  new Function(...names, js)(ipcMain, deps.readCuratedCatalog, deps.skillCatalogPath, deps.readConfig,
    deps.writeConfig, deps.curatedSkillViews);
  assert.ok(captured, 'the handler never registered');
  return captured;
}

const ROWS_BEFORE = [{ id: 'x.y', enabled: false }];

test('t-769 (Ryan MED): a save that FAILS is visible — both as a refusal and as a rejection', async () => {
  const make = loadToggle();
  for (const [label, invoke] of [
    ['a refusal that came back as a value', () => Promise.resolve({ ok: false, error: 'nope' })],
    ['a bridge that rejected outright', () => Promise.reject(new Error('ENOSPC: no space left on device'))]
  ]) {
    let rows = ROWS_BEFORE, err = null;
    const toggle = make({ cth: { skillsSetCuratedEnabled: invoke } }, (v) => { rows = v; }, (v) => { err = v; });
    await toggle('x.y', true); // must NOT throw: the click discards this promise
    assert.equal(err, true, `${label}: the user must be told`);
    assert.equal(rows, ROWS_BEFORE, `${label}: nothing was saved, so nothing may move`);
  }
});

test('t-769 (Ryan MED) control: a save that SUCCEEDS clears the error and moves the rows', async () => {
  const after = [{ id: 'x.y', enabled: true }];
  let rows = ROWS_BEFORE, err = true;
  const toggle = loadToggle()(
    { cth: { skillsSetCuratedEnabled: () => Promise.resolve({ ok: true, skills: after }) } },
    (v) => { rows = v; }, (v) => { err = v; }
  );
  await toggle('x.y', true);
  assert.equal(err, false, 'a success must take the error message away');
  assert.equal(rows, after, 'the rows must become what was PERSISTED');
});

test('t-769 (Ryan MED): the handler turns a failed write into a value, never an exception', async () => {
  const entry = CATALOG.entries.find((e) => e.kind === 'skill' && e.delivery === 'vendored');
  const deps = {
    readCuratedCatalog: () => ({ ok: true, catalog: CATALOG }),
    skillCatalogPath: () => 'catalog.json',
    readConfig: () => ({ skillDefaults: { 'other.id': { enabled: true } } }),
    writeConfig: () => { throw new Error('ENOSPC: no space left on device'); },
    curatedSkillViews: () => []
  };
  const r = await loadHandler(deps)({}, entry.id, true);
  assert.equal(r.ok, false, 'a full disk must come back as a refusal, not as a rejected invoke');
  assert.match(r.error, /ENOSPC/, 'the refusal must carry why, or the log says nothing');
});

test('t-769 (Ryan MED) control: the same handler with a working disk saves and answers ok', async () => {
  const entry = CATALOG.entries.find((e) => e.kind === 'skill' && e.delivery === 'vendored');
  let written = null;
  const deps = {
    readCuratedCatalog: () => ({ ok: true, catalog: CATALOG }),
    skillCatalogPath: () => 'catalog.json',
    readConfig: () => ({ skillDefaults: { 'other.id': { enabled: true } } }),
    writeConfig: (patch) => { written = patch; },
    curatedSkillViews: () => [{ id: entry.id, enabled: true }]
  };
  const r = await loadHandler(deps)({}, entry.id, true);
  assert.equal(r.ok, true);
  assert.equal(written.skillDefaults[entry.id].enabled, true, 'the choice must reach the config');
  assert.equal(written.skillDefaults['other.id'].enabled, true, 'an unrelated consent must survive the write');
});
