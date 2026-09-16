// t-590 slice 6c: the agents' status captions ('starting up', 'thinking', 'a fresh
// harness', …) are STORED in English — agentRole.ts matches those strings to keep
// run-state out of the hive `role` — so they are translated only where they are
// SHOWN, through src/renderer/src/i18n/captions.ts.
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
const tFor = (c) => { const L = LOC(c); return (k, o = {}) => String(get(L, k) ?? k).replace(/\{\{(\w+)\}\}/g, (_, v) => (v in o ? String(o[v]) : `{{${v}}}`)); };
const { displayCaption, KNOWN_CAPTIONS } = loadTs('src/renderer/src/i18n/captions.ts');

test('every known caption reads in the UI language; English reads exactly as it is stored', () => {
  const en = tFor('en'), es = tFor('es-AR');
  // t-590 S11: an imported agent without a folder is stored as an id; it reads as the sentence it replaced.
  const RENAMED = { 'waiting on god': 'waiting on {{godName}}', 'standby': 'on standby', 'imported-no-folder': 'imported — pick a folder' };
  for (const c of KNOWN_CAPTIONS) {
    assert.equal(displayCaption(c, en), RENAMED[c] ?? c, `en ${c}`);
    assert.notEqual(displayCaption(c, es), displayCaption(c, en), `es-AR ${c} is still English`);
  }
  assert.equal(displayCaption('using Bash', es), 'usando Bash');
  assert.equal(displayCaption('using Bash', en), 'using Bash');
});

test('anything that is not a stored caption is shown exactly as written', () => {
  const es = tFor('es-AR');
  for (const s of ['edit App.tsx', 'Head of Marketing — owns the control room', '', 'thinking hard']) assert.equal(displayCaption(s, es), s);
  assert.equal(displayCaption(undefined, es), '');
});

test('every stored English caption is still a transient role for agentRole (why they stay English in data)', () => {
  const { isDurableRole } = loadTs('src/shared/agentRole.ts');
  for (const c of ['starting up', 'a fresh harness', 'idle', 'thinking', 'running the floor', 'on standby', 'reconnecting…']) {
    assert.ok(KNOWN_CAPTIONS.includes(c), c);
    assert.equal(isDurableRole(c), false, c);
  }
});

// An agent status update always carries `status` with its `action`; other objects that happen
// to have an `action` field (context-rule types, GPU-recovery plans) are not captions.
test('every status caption the renderer STORES is one the table knows (a new one must be added here)', () => {
  const files = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name) && !/mockEvents\.ts$/.test(p)) files.push(p);
  });
  walk(path.join(ROOT, 'src/renderer/src'));
  const unknown = new Set();
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\baction: (?:[\w.]+ \? )?'([^']+)'(?: : '([^']+)')?/g)) {
      const open = src.lastIndexOf('{', m.index), close = src.indexOf('}', m.index);
      if (!/\bstatus:/.test(src.slice(open, close))) continue;
      for (const cap of [m[1], m[2]].filter(Boolean)) if (!KNOWN_CAPTIONS.includes(cap)) unknown.add(`${cap} (${path.relative(ROOT, f)})`);
    }
  }
  assert.deepEqual([...unknown], []);
});

test('the places that SHOW a caption go through displayCaption', () => {
  const C = 'src/renderer/src/components/';
  assert.match(read(C + 'AgentCard.tsx'), /\? displayCaption\(action, t\) : idleText\)/);
  assert.match(read(C + 'AgentCard.tsx'), /isDerivedProfileCaption\(idleCaption, profile\)/, 't-634: the idle line styles the disk-derived profile via the captions seam');
  assert.match(read(C + 'AgentChip.tsx'), /“\{displayCaption\(agent\.description, t\)\}”/);
  assert.match(read(C + 'AgentStrip.tsx'), /\{displayCaption\(a\.description, t\)\}/);
  const floor = read('src/renderer/src/scene/office/OfficeFloor.tsx');
  assert.match(floor, /function liveActivity\(agent: Agent, t: TFunction, fallback = ''\): string \{/);
  assert.match(floor, /if \(action\) return displayCaption\(action, t\);/);
  assert.doesNotMatch(floor, /liveActivity\(agent\)|liveActivity\(agent, t\('/);
});
