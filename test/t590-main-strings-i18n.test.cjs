// t-590 slice 2b: the main process's own words — the app menu, the native
// dialogs, the OS notifications, the hook and degraded-spawn notices — go through
// main's translator (mainT), and the menu is rebuilt when the language changes
// (it is built at startup, before the renderer has told main the language).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const MAIN = ['src/main/index.ts', 'src/main/hooks.ts', 'src/main/hive.ts'];

test('every mainT key used by index.ts, hooks.ts and hive.ts exists in all four locales', () => {
  const locales = ['en', 'es-AR', 'ar', 'zh-CN'].map((c) => [c, LOC(c)]);
  const missing = [];
  let used = 0;
  for (const f of MAIN) {
    for (const m of read(f).matchAll(/\bmainT\('([\w.]+)'/g)) {
      used++;
      for (const [c, tree] of locales) {
        const v = m[1].split('.').reduce((o, k) => (o == null ? undefined : o[k]), tree);
        if (typeof v !== 'string') missing.push(`${c}: ${m[1]} (${f})`);
      }
    }
  }
  assert.ok(used >= 30, `expected the slice's ~30 mainT sites, found ${used}`);
  assert.deepEqual(missing, []);
});

test('the English literals are gone from the native surfaces', () => {
  const idx = read('src/main/index.ts');
  for (const s of ["'Out of memory'", "'Import hire manifests'", "'Close floor'", "'Other floors keep running.'",
    "label: 'New Floor'", "label: 'File'", "label: 'Edit'", "'Agent running degraded'", "title: 'Pick a folder'",
    "'Add documents to the Knowledge Graph'", "'Attach images or files'", "name: 'Images'", "name: 'All Files'",
    "'Agents need a restart'", "'Reload the window'", "'Reopen the window'", "'The window keeps closing on its own.'",
    'stopped by circuit breaker`', 'constrained`']) {
    assert.ok(!idx.includes(s), `index.ts still has ${s}`);
  }
  assert.ok(!read('src/main/hooks.ts').includes("'finished — idle'"));
  const hive = read('src/main/hive.ts');
  for (const s of ['WITHOUT its hook bridge', 'is running without hive events', 'started WITHOUT the hive protocol']) {
    assert.ok(!hive.includes(s), `hive.ts still has ${s}`);
  }
});

test('singular and plural are separate keys (no English "s" glue left)', () => {
  const idx = read('src/main/index.ts');
  assert.match(idx, /owned === 1 \? mainT\('mainUi\.closeFloorOne'\) : mainT\('mainUi\.closeFloorMany', \{ n: owned \}\)/);
  assert.match(idx, /dead\.length === 1 \? mainT\('mainUi\.restartBodyOne'\) : mainT\('mainUi\.restartBodyMany', \{ n: dead\.length \}\)/);
  assert.match(idx, /n === 1 \? mainT\('mainUi\.quitStopOne'\) : mainT\('mainUi\.quitStopMany', \{ n \}\)/);
  assert.doesNotMatch(idx, /\$\{owned === 1 \? '' : 's'\}|\$\{n === 1 \? '' : 's'\}/);
});

test('the app menu is rebuilt when the UI language actually changes (multi-window only)', () => {
  const idx = read('src/main/index.ts');
  assert.match(idx, /ipcMain\.on\('app:setLanguage', \(_evt, lng\) => \{\n {2}const before = currentMainLanguage\(\);\n {2}setMainLanguage\(lng\);/);
  assert.match(idx, /if \(currentMainLanguage\(\) !== before && readConfig\(\)\.multiWindow\) installAppMenu\(\);/);
  const menu = idx.slice(idx.indexOf('function installAppMenu()'), idx.indexOf('Menu.setApplicationMenu(Menu.buildFromTemplate(template));'));
  for (const k of ['menuNewFloor', 'menuFile', 'menuEdit']) assert.ok(menu.includes(`mainT('mainUi.${k}')`), k);
});

test('behaviour: main answers in es-AR once told, and falls back to English for everything else', () => {
  const i18n = loadTs('src/main/i18n.ts');
  try {
    i18n.setMainLanguage('es-AR');
    assert.equal(i18n.mainT('mainUi.closeFloorMany', { n: 3 }), LOC('es-AR').mainUi.closeFloorMany.replace('{{n}}', '3'));
    assert.equal(i18n.mainT('mainUi.menuFile'), 'Archivo');
    i18n.setMainLanguage('en');
    assert.equal(i18n.mainT('mainUi.closeFloorOne'), 'Close this floor? 1 running terminal on it will be stopped.');
  } finally {
    i18n.setMainLanguage('en');
  }
});

test('the built-in standup label is translated where it is SHOWN, only while it is the untouched default', () => {
  for (const f of ['src/renderer/src/components/triggers/SchedulesSection.tsx', 'src/renderer/src/components/triggers/AutomationsScreen.tsx']) {
    assert.match(read(f), /\.id === 'ops-standup' && \w+\.label === 'Hourly ops standup' \? t\('schedulesSection\.opsStandupLabel'\) : \w+\.label/, f);
  }
  // …and the stored default is still the English one (config seeds it; a rename is the user's text).
  assert.match(read('src/main/config.ts'), /id: 'ops-standup',\n {2}label: 'Hourly ops standup',/);
  assert.equal(LOC('en').schedulesSection.opsStandupLabel, 'Hourly ops standup');
});
