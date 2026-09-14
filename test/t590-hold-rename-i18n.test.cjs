// t-590 slice 6b: the 1:1 hold button and the rename editor speak the UI language,
// and so does the store's own "could not rename" fallback. The bare "1:1" badge
// stays as it is: it reads the same in every language.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const get = (tree, key) => key.split('.').reduce((o, p) => (o == null ? undefined : o[p]), tree);
const FILES = ['src/renderer/src/components/AgentHoldButton.tsx', 'src/renderer/src/components/AgentNameEditor.tsx', 'src/renderer/src/store/store.ts'];

test('every agentHold / agentName key the three files use exists in all four locales, with the same {{vars}}', () => {
  const vars = (s) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');
  const en = LOC('en');
  const missing = [];
  for (const f of FILES) {
    for (const m of read(f).matchAll(/\b(?:i18n\.)?t\('((?:agentHold|agentName)\.\w+)'/g)) {
      for (const c of ['en', 'es-AR', 'ar', 'zh-CN']) {
        const v = get(LOC(c), m[1]);
        if (typeof v !== 'string') missing.push(`${c}: ${m[1]}`);
        else if (vars(v) !== vars(get(en, m[1]))) missing.push(`${c}: ${m[1]} vars differ`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test('the English literals are gone; the hold tooltips name both the orchestrator and the agent', () => {
  const hold = read(FILES[0]);
  for (const s of ['End the 1:1.', 'Take ${agent.name} aside', 'Take this agent aside for a 1:1', "'could not set the hold'", "'1:1 failed'", "'in 1:1'", 'preload predates']) {
    assert.ok(!hold.includes(s), `AgentHoldButton still has ${s}`);
  }
  assert.ok(hold.includes("t('agentHold.endTip', { godName, name: agent.name })"));
  assert.ok(hold.includes("t('agentHold.takeTip', { godName, name: agent.name })"));
  assert.ok(hold.includes(": '1:1'}"), 'the bare 1:1 badge stays');
  const ed = read(FILES[1]);
  for (const s of ["'Name is required'", "'Could not rename agent'", 'double-click to rename', 'Rename ${name}']) assert.ok(!ed.includes(s), `AgentNameEditor still has ${s}`);
  const store = read(FILES[2]);
  assert.match(store, /^import i18n from '@\/i18n';$/m);
  assert.ok(!store.includes("'Could not rename agent'"));
});

test('es-AR reads Spanish for every new key', () => {
  const en = LOC('en'), es = LOC('es-AR');
  for (const s of ['agentHold', 'agentName']) {
    for (const k of Object.keys(en[s])) assert.notEqual(es[s][k], en[s][k], `es-AR ${s}.${k} is still English`);
  }
});
