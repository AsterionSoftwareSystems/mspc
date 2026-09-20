'use strict';

/**
 * t-762 B3 — a vendored third-party skill is given to an agent only when the user turned it ON.
 *
 * copyBundledSkills() copied resources/skills/ WHOLE into every agent's .claude/skills/ on every
 * spawn. While everything in there was ours that was right. The curated catalog (B1) puts
 * third-party skills in the same directory, and a bundled skill cannot be uninstalled — the next
 * spawn copies it back — so without this change shipping one would install it on the whole floor
 * with nobody having chosen it.
 *
 * The two halves that must BOTH hold:
 *   1. off by default: only an explicit `enabled: true` copies a vendored folder, and the app's own
 *      skills keep being copied exactly as before (this card must not change what agents have today);
 *   2. off means GONE: a vendored skill turned off after having been on is removed from the agent,
 *      or "off" would only mean "not refreshed" and the agent would load it forever.
 *
 * The copier is exercised through the real HiveManager.ensureAgent with a temp hive root; no app,
 * no spawn (t-699).
 *
 * NOT PROVEN: the packaged resources layout, and the renderer's switch (that is B4).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const V = loadTs('src/shared/vendoredSkills.ts');
const { HiveManager } = loadTs('src/main/hive.ts');
const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const VENDORED = new Map([['security-audit', 'cloudflare.security-audit'], ['prompt-master', 'nidhinjs.prompt-master']]);

/** A hive root plus a resources/skills dir holding one of ours and two vendored ones. */
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't762b3-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'resources-skills');
  for (const [name, body] of [['hive-protocol', 'ours\n'], ['security-audit', 'cloudflare\n'], ['prompt-master', 'nidhin\n']]) {
    fs.mkdirSync(path.join(src, name, 'references'), { recursive: true });
    fs.writeFileSync(path.join(src, name, 'SKILL.md'), body);
    fs.writeFileSync(path.join(src, name, 'references', 'notes.md'), body);
  }
  const hive = new HiveManager(() => dir); // the hive lives under <home>/hive
  const agentSkills = path.join(dir, 'hive', 'agents', 'stanley', '.claude', 'skills');
  const spawn = (skillConsent) => hive.ensureAgent(
    { id: 'stanley', name: 'Stanley', provider: 'claude', cwd: dir },
    { skillsDir: src, vendoredSkills: VENDORED, skillConsent }
  );
  const have = () => (fs.existsSync(agentSkills) ? fs.readdirSync(agentSkills).sort() : []);
  return { dir, src, hive, agentSkills, spawn, have };
}

// ---- 1. off by default, and ours is untouched ----

test('with no consent at all an agent gets OUR skills and neither vendored one', async (t) => {
  const f = fixture(t);
  await f.spawn(undefined);
  assert.deepEqual(f.have(), ['hive-protocol']);
  assert.equal(fs.readFileSync(path.join(f.agentSkills, 'hive-protocol', 'references', 'notes.md'), 'utf8'), 'ours\n',
    'a skill is copied whole, subfolders included, exactly as before');
});

test('only the vendored item that was turned on is copied, and the folder arrives complete', async (t) => {
  const f = fixture(t);
  await f.spawn({ 'cloudflare.security-audit': { enabled: true } });
  assert.deepEqual(f.have(), ['hive-protocol', 'security-audit']);
  assert.equal(fs.readFileSync(path.join(f.agentSkills, 'security-audit', 'references', 'notes.md'), 'utf8'), 'cloudflare\n');
});

test('nothing but an explicit true arms a vendored skill', () => {
  for (const consent of [undefined, {}, { 'cloudflare.security-audit': { enabled: false } }, { 'cloudflare.security-audit': {} },
    { 'cloudflare.security-audit': { enabled: 'yes' } }, { 'cloudflare.security-audit': { enabled: 1 } }]) {
    assert.equal(V.bundledSkillAction('security-audit', VENDORED, consent), 'skip', JSON.stringify(consent));
  }
  assert.equal(V.bundledSkillAction('security-audit', VENDORED, { 'cloudflare.security-audit': { enabled: true } }), 'copy');
});

test('a consent entry for a DIFFERENT item does not arm this one', () => {
  assert.equal(V.bundledSkillAction('security-audit', VENDORED, { 'nidhinjs.prompt-master': { enabled: true } }), 'skip');
});

test('a folder that is not a vendored item is always ours to copy, whatever the consent map says', () => {
  for (const consent of [undefined, {}, { 'hive-protocol': { enabled: false } }]) {
    assert.equal(V.bundledSkillAction('hive-protocol', VENDORED, consent), 'copy', JSON.stringify(consent));
  }
});

// ---- 2. turning one off takes it out of the agents that have it ----

test('a vendored skill turned OFF after being on is removed from the agent, not merely left unrefreshed', async (t) => {
  const f = fixture(t);
  await f.spawn({ 'cloudflare.security-audit': { enabled: true } });
  assert.ok(f.have().includes('security-audit'));
  await f.spawn({ 'cloudflare.security-audit': { enabled: false } });
  assert.deepEqual(f.have(), ['hive-protocol'], 'the folder is gone on the next spawn');
});

test('turning one off leaves the OTHER enabled one, and our own, alone', async (t) => {
  const f = fixture(t);
  await f.spawn({ 'cloudflare.security-audit': { enabled: true }, 'nidhinjs.prompt-master': { enabled: true } });
  assert.deepEqual(f.have(), ['hive-protocol', 'prompt-master', 'security-audit']);
  await f.spawn({ 'nidhinjs.prompt-master': { enabled: true } });
  assert.deepEqual(f.have(), ['hive-protocol', 'prompt-master']);
});

test('a folder the app does not ship as vendored is never removed, whatever it is called', async (t) => {
  const f = fixture(t);
  await f.spawn(undefined);
  const mine = path.join(f.agentSkills, 'my-own-skill');
  fs.mkdirSync(mine, { recursive: true });
  fs.writeFileSync(path.join(mine, 'SKILL.md'), 'the user wrote this\n');
  await f.spawn(undefined);
  assert.equal(fs.readFileSync(path.join(mine, 'SKILL.md'), 'utf8'), 'the user wrote this\n');
});

test('the INDEX, not the folder name, decides what may be removed: an empty index removes nothing', async (t) => {
  const f = fixture(t);
  await f.spawn(undefined);
  assert.deepEqual(f.have(), ['hive-protocol'], 'the vendored ones were skipped while the index knew them');
  // Same disk, same names, but nothing is declared vendored any more (an unreadable catalog yields
  // exactly this empty map). Every folder is then ours: copied as before and never deleted.
  await f.hive.ensureAgent(
    { id: 'stanley', name: 'Stanley', provider: 'claude', cwd: f.dir },
    { skillsDir: f.src, vendoredSkills: new Map(), skillConsent: undefined }
  );
  assert.deepEqual(f.have(), ['hive-protocol', 'prompt-master', 'security-audit']);
});

test('refreshing OUR skills merges, as it always did: only a disabled vendored folder is ever deleted', async (t) => {
  const f = fixture(t);
  await f.spawn({ 'cloudflare.security-audit': { enabled: true } });
  // A file the user (or the agent) left inside a skill folder. The copier overwrites what it ships
  // and leaves the rest alone; deleting the folder first to "refresh" it would take this with it.
  const extra = path.join(f.agentSkills, 'hive-protocol', 'scratch.md');
  fs.writeFileSync(extra, 'notes the agent kept\n');
  const extraInVendored = path.join(f.agentSkills, 'security-audit', 'scratch.md');
  fs.writeFileSync(extraInVendored, 'notes inside an enabled vendored skill\n');
  await f.spawn({ 'cloudflare.security-audit': { enabled: true } });
  assert.equal(fs.readFileSync(extra, 'utf8'), 'notes the agent kept\n');
  assert.equal(fs.readFileSync(extraInVendored, 'utf8'), 'notes inside an enabled vendored skill\n');
});

// ---- 3. the catalog side: which folder an entry owns ----

test('an entry folder name comes from its path, or its title when the repo root IS the skill', () => {
  assert.equal(V.vendoredDirName({ path: 'skills/security-audit', title: 'security-audit' }), 'security-audit');
  assert.equal(V.vendoredDirName({ path: '', title: 'prompt-master' }), 'prompt-master');
  for (const bad of [{ path: '', title: '..' }, { path: '', title: '.hidden' }, { path: '', title: 'two words' }, { path: '', title: '' }]) {
    assert.equal(V.vendoredDirName(bad), null, JSON.stringify(bad));
  }
});

test('only vendored entries are indexed: an on-demand one owns no bundled folder', () => {
  const idx = V.vendoredSkillIndex([
    { id: 'cloudflare.security-audit', path: 'skills/security-audit', title: 'security-audit', delivery: 'vendored' },
    { id: 'allenai.olmocr', path: 'skills/olmocr', title: 'olmocr', delivery: 'on-demand' },
    { id: 'bad.name', path: '', title: 'two words', delivery: 'vendored' }
  ]);
  assert.deepEqual([...idx], [['security-audit', 'cloudflare.security-audit']]);
});

test('an unreadable or invalid catalog offers NOTHING, and can never arm a skill by accident (pin)', () => {
  const idx = code('src/main/index.ts');
  const fn = idx.slice(idx.indexOf('function vendoredSkillsIndex()'), idx.indexOf('function slackReplyConfigPath'));
  assert.match(fn, /if \(!parsed\.ok\) \{[\s\S]{0,300}return new Map\(\);/, 'a refused catalog yields an empty index');
  assert.match(fn, /catch \(e\) \{[\s\S]{0,200}return new Map\(\);/, 'so does an unreadable one');
  assert.match(idx, /vendoredSkills: vendoredSkillsIndex\(\),\s*skillConsent: readConfig\(\)\.skillDefaults,/);
  const cfg = code('src/main/config.ts');
  assert.match(cfg, /skillDefaults\?: \{ \[id: string\]: \{ enabled: boolean \} \};/);
  assert.doesNotMatch(cfg, /skillDefaults: \{/, 'nothing is seeded on: the map starts absent, which means all off');
});
