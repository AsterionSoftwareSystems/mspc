// t-590 slice 6a: the agent flows (recover, restore, delete, theme switch, new
// task, team restore) report their failures in the UI language.
//
// These are plain modules, outside React, so they read the app's i18next
// instance directly. What they must NOT translate are the status captions they
// STORE ('starting up', 'a fresh harness', …): agentRole.ts matches those
// English sentinels to keep run-state out of the hive `role`, so they stay
// English in data and are translated only where they are shown.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const get = (tree, key) => key.split('.').reduce((o, p) => (o == null ? undefined : o[p]), tree);

const FLOWS = [
  'src/renderer/src/components/recoverAgentFlow.ts',
  'src/renderer/src/components/restoreArchivedAgent.ts',
  'src/renderer/src/components/deleteAgentFlow.ts',
  'src/renderer/src/components/officeThemeSwitch.ts',
  'src/renderer/src/components/newTask.ts',
  'src/renderer/src/hooks/useRestoreTeam.ts',
];
const COMPONENTS = [
  'src/renderer/src/components/RecoverAgentModal.tsx',
  'src/renderer/src/components/AddAgentModal.tsx',
];

test('every i18n.t / t / tr key the slice-6a files ask for exists in all four locales', () => {
  const locales = ['en', 'es-AR', 'ar', 'zh-CN'].map((c) => [c, LOC(c)]);
  const missing = [];
  for (const f of [...FLOWS, ...COMPONENTS]) {
    for (const m of read(f).matchAll(/\b(?:i18n\.t|tr|t)\('((?:agentFlow|addAgent)\.[\w.]+)'/g)) {
      for (const [c, tree] of locales) if (typeof get(tree, m[1]) !== 'string') missing.push(`${c}: ${m[1]} (${f})`);
    }
  }
  assert.deepEqual(missing, []);
});

test('the flows import the app i18n and no longer carry the English error literals', () => {
  const GONE = ["'no folder'", 'folder not found: ${', "'cannot check the session'", "'the agent could not be stopped'",
    "'spawn failed'", "'no saved command'", "'the orchestrator and the prep assistant cannot be deleted'",
    "'no answer from the terminal'", "'no answer from the hive'", "'empty title'", "'not sent'", "'card not written'",
    'no folder assigned yet', '} already live', "'nothing to restore'"];
  for (const f of FLOWS) {
    const src = read(f);
    assert.match(src, /^import i18n from '@\/i18n';$/m, `${f} imports the app i18n`);
    for (const g of GONE) assert.ok(!src.includes(g), `${f} still has ${g}`);
  }
});

test('the stored status sentinels stay English (agentRole matches them) — this slice does not touch them', () => {
  const restoreTeam = read('src/renderer/src/hooks/useRestoreTeam.ts');
  assert.ok(restoreTeam.includes("action: worktreeGone ? 'worktree gone — using base repo' : 'starting up',"));
  assert.ok(read('src/renderer/src/components/restoreArchivedAgent.ts').includes("action: 'starting up',"));
  // t-620 S3: an untouched description field is no longer seeded with the
  // "a fresh harness" placeholder — it stays empty (the ghost-text
  // `descriptionPlaceholder` shows the hint instead), so nothing persists a
  // caption as if it were the durable role.
  const add = read('src/renderer/src/components/AddAgentModal.tsx');
  assert.ok(add.includes('description: description.trim(),'));
  assert.ok(!add.includes("'a fresh harness'"));
  const { isDurableRole } = loadTs('src/shared/agentRole.ts');
  for (const s of ['starting up', 'a fresh harness']) assert.equal(isDurableRole(s), false, s);
});

test('English wording is unchanged, so the English UI reads exactly as before', () => {
  const en = LOC('en').agentFlow;
  assert.equal(en.protectedDelete, 'the orchestrator and the prep assistant cannot be deleted');
  assert.equal(en.noSavedCommand, 'no saved command');
  assert.equal(en.spawnFailed, 'spawn failed');
  assert.equal(en.folderNotFound.replace('{{path}}', '/x'), 'folder not found: /x');
});

test('behaviour: the same flow answers in Spanish once the app language is es-AR', async () => {
  const i18next = require('i18next');
  const { deleteAgentFlow } = loadTs('src/renderer/src/components/deleteAgentFlow.ts');
  const protectedGod = { id: 'g', isGod: true };
  const deps = { killPty: async () => ({ ok: true }), disposeTerminal() {}, deleteRecord: async () => ({ ok: true }), removeFromStore() {} };
  const before = i18next.language;
  try {
    await i18next.changeLanguage('en');
    assert.equal((await deleteAgentFlow(protectedGod, { deleteFolder: false }, deps)).error, LOC('en').agentFlow.protectedDelete);
    await i18next.changeLanguage('es-AR');
    assert.equal((await deleteAgentFlow(protectedGod, { deleteFolder: false }, deps)).error, LOC('es-AR').agentFlow.protectedDelete);
  } finally {
    await i18next.changeLanguage(before || 'en');
  }
});

test('AddAgentModal: one skipped hire file and several read differently (no English "file(s)" glue)', () => {
  const src = read('src/renderer/src/components/AddAgentModal.tsx');
  assert.match(src, /res\.errors\.length === 1\n\s+\? tr\('addAgent\.skippedInvalidOne', \{ list \}\)\n\s+: tr\('addAgent\.skippedInvalidMany', \{ n: res\.errors\.length, list \}\)/);
  assert.ok(!src.includes("? 'file' : 'files'"));
});
