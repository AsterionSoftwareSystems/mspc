'use strict';

/**
 * FLOOR BACKUP, STAGE 1 — THE SETTINGS SURFACE. (t-477)
 *
 * Two buttons in Settings → General and the remap table. The rules are tested in
 * floor-backup.test.cjs; this pins that the surface USES them (and nothing of its
 * own), that every string it shows is a real key in all four locales, and that it
 * sits in General.
 *
 * WHAT THIS DOES NOT PROVE: that it renders or reads well on screen, the native
 * dialogs, or the table's layout at narrow widths — source text is pinned, which
 * is weaker than rendering it; the section is component state + store + IPC, and
 * this harness has no DOM. On-screen check: god with Nicolás.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SECTION = read('src/renderer/src/components/FloorBackupSection.tsx');
const locale = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const vars = (s) => [...String(s).matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();

test('every floorBackup key the section shows exists in all four locales, with the same variables', () => {
  const used = new Set([...SECTION.matchAll(/t\('floorBackup\.(\w+)'/g)].map((m) => m[1]));
  for (const k of SECTION.matchAll(/\['(col\w+)'/g)) used.add(k[1]);
  for (const k of ['colFolder', 'colEngine', 'colAccount']) used.add(k);
  assert.ok(used.size >= 20, `only ${used.size} keys found — the scan is broken`);
  const en = locale('en').floorBackup;
  // t-590 S11: floorBackup.errors is the import refusals' catalog — the section reaches it through FLOOR_ERRORS_NS
  // (codedText), not a t('floorBackup.x') call; t590-s11-i18n checks every code in it.
  assert.ok(SECTION.includes('codedText(t, FLOOR_ERRORS_NS, '), 'the section renders the refusal codes');
  assert.deepEqual([...used].sort(), Object.keys(en).filter((k) => k !== 'errors').sort(), 'every key used is declared, and every declared key is used');
  for (const c of ['es-AR', 'ar', 'zh-CN']) {
    const l = locale(c).floorBackup;
    for (const k of used) assert.deepEqual(vars(l[k]), vars(en[k]), `${c} floorBackup.${k}`);
  }
  const es = locale('es-AR').floorBackup;
  // A value that is only {{placeholders}} (accountMatched: "{{label}}") has no words to translate.
  const words = (v) => String(v).replace(/\{\{\s*\w+\s*\}\}/g, '');
  for (const k of used) if (/[A-Za-z]{4}/.test(words(en[k]))) assert.notEqual(es[k], en[k], `es-AR floorBackup.${k} is still English`);
  assert.match(es.desc, /^Guardá /); assert.match(es.folderMissing, /elegí una/); // voseo
});

test('the surface uses the shared rules, end to end — and builds nothing of its own', () => {
  assert.match(SECTION, /buildFloorPackage\(\{[\s\S]*?agents: \[\.\.\.s\.agents, \.\.\.s\.restorableAgents\][\s\S]*?profiles\s*\}\)/);
  assert.match(SECTION, /window\.cth\.floorSaveFile\(JSON\.stringify\(pkg, null, 2\)/);
  assert.match(SECTION, /const p = parseFloorPackage\(o\.text, cats\);/);
  assert.match(SECTION, /characters: new Set\(Object\.values\(THEMES\)/, 'validated against every registered cast');
  assert.match(SECTION, /window\.cth\.floorCwdCheck\(hints\)/);
  assert.match(SECTION, /classifyEngineAvailability\(tools, prov\)/);
  assert.match(SECTION, /const rows = planFloorMerge\(p\.pkg,/);
  assert.match(SECTION, /const records = applyFloorMerge\(plan\.rows, remap\);/);
  assert.match(SECTION, /importRestorableAgents\(records/);
  assert.match(SECTION, /window\.cth\.chooseFolder\(\)/, 'a missing folder gets a picker');
  assert.doesNotMatch(SECTION, /spawnPty|JSON\.parse|findSecretShapes/, 'no spawn, no parsing or scanning of its own');
});

test('it sits in Settings → General', () => {
  const modal = read('src/renderer/src/components/SettingsModal.tsx');
  assert.match(modal, /import \{ FloorBackupSection \} from '\.\/FloorBackupSection';/);
  const general = modal.slice(modal.indexOf("{activeSection === 'General' && ("));
  assert.ok(general.indexOf('<FloorBackupSection config={config} />') > 0);
  assert.ok(general.indexOf('<FloorBackupSection config={config} />') < general.indexOf("{activeSection === 'Prerequisites'"), 'inside the General block');
});
