'use strict';

/**
 * t-762 B3 — a third-party skill reaches an agent only when the user turned it on.
 *
 * copyBundledSkills() copied resources/skills/ WHOLE into every agent's .claude/skills/ on every
 * spawn. Right while everything in there was ours; wrong the moment the curated catalog (B1) adds
 * third-party skills, because a bundled skill cannot be uninstalled — the next spawn copies it back.
 *
 * RYAN'S FIRST PASS on fa7bc2c found the first version of this failed OPEN, and the fix changed the
 * design rather than patching the symptom:
 *
 *   HIGH 1 — consent depended on the catalog. A folder the catalog named was third-party and anything
 *     else was ours, so a catalog that was missing, unreadable or malformed made every vendored folder
 *     read as ours and the app copied it with no consent at all. The data that answers "may this be
 *     installed without asking" must not be the data that can go missing. Now WHERE a skill ships is
 *     what makes it third-party: resources/skills is ours, resources/skills-vendored is not, and an
 *     unreadable catalog copies NOTHING out of the vendored dir (no id, no consent, no install).
 *
 *   HIGH 2 — the removal followed a symlinked ANCESTOR. lstat checked only the last component, so an
 *     agent's .claude/skills that was itself a link to the user's work had that work deleted when a
 *     skill was turned off. Removal is now anchored: the skills dir must resolve inside the agent's
 *     own directory, each entry must be a real directory inside that resolved root, and a link is
 *     unlinked instead of followed.
 *
 * Exercised through the real HiveManager.ensureAgent with a temp hive root. No app, no spawn (t-699).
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

const INDEX = new Map([['security-audit', 'cloudflare.security-audit'], ['prompt-master', 'nidhinjs.prompt-master']]);
const ON = (...ids) => Object.fromEntries(ids.map((id) => [id, { enabled: true }]));

/** A hive root, one skill of OURS, and two third-party ones in the separate vendored dir. */
function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't762b3-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ours = path.join(dir, 'resources-skills');
  const vendored = path.join(dir, 'resources-skills-vendored');
  const plant = (root, name, body) => {
    fs.mkdirSync(path.join(root, name, 'references'), { recursive: true });
    fs.writeFileSync(path.join(root, name, 'SKILL.md'), body);
    fs.writeFileSync(path.join(root, name, 'references', 'notes.md'), body);
  };
  plant(ours, 'hive-protocol', 'ours\n');
  plant(vendored, 'security-audit', 'cloudflare\n');
  plant(vendored, 'prompt-master', 'nidhin\n');

  const hive = new HiveManager(() => dir); // the hive lives under <home>/hive
  const agentDir = path.join(dir, 'hive', 'agents', 'stanley');
  const agentSkills = path.join(agentDir, '.claude', 'skills');
  const spawn = (skillConsent, index = INDEX) => hive.ensureAgent(
    { id: 'stanley', name: 'Stanley', provider: 'claude', cwd: dir },
    { skillsDir: ours, vendoredSkillsDir: vendored, vendoredSkills: index, skillConsent }
  );
  const have = () => (fs.existsSync(agentSkills) ? fs.readdirSync(agentSkills).sort() : []);
  return { dir, ours, vendored, hive, agentDir, agentSkills, spawn, have };
}

// ---- 1. off by default; ours is untouched ----

test('with no consent an agent gets OUR skills and neither third-party one', async (t) => {
  const f = fixture(t);
  await f.spawn(undefined);
  assert.deepEqual(f.have(), ['hive-protocol']);
  assert.equal(fs.readFileSync(path.join(f.agentSkills, 'hive-protocol', 'references', 'notes.md'), 'utf8'), 'ours\n',
    'a skill is copied whole, subfolders included, exactly as before');
});

test('only the item that was turned on is copied, and its folder arrives complete', async (t) => {
  const f = fixture(t);
  await f.spawn(ON('cloudflare.security-audit'));
  assert.deepEqual(f.have(), ['hive-protocol', 'security-audit']);
  assert.equal(fs.readFileSync(path.join(f.agentSkills, 'security-audit', 'references', 'notes.md'), 'utf8'), 'cloudflare\n');
});

test('nothing but an explicit true arms a third-party skill', () => {
  for (const consent of [undefined, {}, { 'cloudflare.security-audit': { enabled: false } }, { 'cloudflare.security-audit': {} },
    { 'cloudflare.security-audit': { enabled: 'yes' } }, { 'cloudflare.security-audit': { enabled: 1 } },
    { 'nidhinjs.prompt-master': { enabled: true } }]) {
    assert.equal(V.vendoredSkillAction('security-audit', INDEX, consent), 'remove', JSON.stringify(consent));
  }
  assert.equal(V.vendoredSkillAction('security-audit', INDEX, ON('cloudflare.security-audit')), 'copy');
});

// ---- 2. HIGH 1: the catalog can go missing; consent may not depend on it ----

test('RYAN HIGH 1: with an unreadable catalog NOTHING third-party is copied, even with consent on', async (t) => {
  const f = fixture(t);
  // An empty index is exactly what main builds from a missing/unparseable/invalid catalog.
  await f.spawn(ON('cloudflare.security-audit', 'nidhinjs.prompt-master'), new Map());
  assert.deepEqual(f.have(), ['hive-protocol'], 'ours still ships; no third-party folder rode in');
});

test('RYAN HIGH 1: a skill the catalog stops naming is taken back, not silently kept', async (t) => {
  const f = fixture(t);
  await f.spawn(ON('cloudflare.security-audit'));
  assert.ok(f.have().includes('security-audit'));
  await f.spawn(ON('cloudflare.security-audit'), new Map()); // the catalog broke between spawns
  assert.deepEqual(f.have(), ['hive-protocol']);
});

test('RYAN HIGH 1: unknown never enables — a vendored folder with no catalog row is not copied', () => {
  assert.equal(V.vendoredSkillAction('not-in-the-catalog', INDEX, ON('not-in-the-catalog')), 'remove');
  assert.equal(V.vendoredSkillAction('security-audit', new Map(), ON('cloudflare.security-audit')), 'remove');
});

test('RYAN HIGH 1: the two kinds ship in two directories, and main reads them from there (pin)', () => {
  const idx = code('src/main/index.ts');
  assert.match(idx, /function vendoredSkillsResourceDir\(\)[\s\S]{0,300}'skills-vendored'/);
  assert.match(idx, /vendoredSkillsDir: vendoredSkillsResourceDir\(\),\s*vendoredSkills: vendoredSkillsIndex\(\),\s*skillConsent: readConfig\(\)\.skillDefaults,/);
  const fn = idx.slice(idx.indexOf('function vendoredSkillsIndex()'), idx.indexOf('function slackReplyConfigPath'));
  assert.match(fn, /if \(!parsed\.ok\) \{[\s\S]{0,300}return new Map\(\);/, 'a refused catalog yields an empty index');
  assert.match(fn, /catch \(e\) \{[\s\S]{0,200}return new Map\(\);/, 'so does an unreadable one');
  const hive = code('src/main/hive.ts');
  assert.doesNotMatch(hive, /copyBundledSkills\([^)]*consent/, 'OUR skills are copied with no consent logic at all');
  const cfg = code('src/main/config.ts');
  assert.match(cfg, /skillDefaults\?: \{ \[id: string\]: \{ enabled: boolean \} \};/);
  assert.doesNotMatch(cfg, /skillDefaults: \{/, 'nothing is seeded on: the map starts absent, which means all off');
});

// ---- 3. HIGH 2: turning one off must not delete through a link ----

test('RYAN HIGH 2: a skills dir that is a LINK out has its target left completely alone', async (t) => {
  const f = fixture(t);
  await f.spawn(ON('cloudflare.security-audit'));
  // The user's own folder, with the agent's skills dir pointing at it.
  const outside = path.join(f.dir, 'the-users-work');
  fs.mkdirSync(path.join(outside, 'security-audit'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'security-audit', 'KEEP.md'), 'the user own work\n');
  fs.rmSync(f.agentSkills, { recursive: true, force: true });
  fs.symlinkSync(outside, f.agentSkills);

  await f.spawn({ 'cloudflare.security-audit': { enabled: false } }); // turn it off
  assert.equal(fs.readFileSync(path.join(outside, 'security-audit', 'KEEP.md'), 'utf8'), 'the user own work\n',
    'the delete did not follow the link out');
  assert.ok(fs.lstatSync(f.agentSkills).isSymbolicLink(), 'the link itself is left where it was');
});

test('RYAN HIGH 2: a skill entry that is itself a link is unlinked, never followed', async (t) => {
  const f = fixture(t);
  await f.spawn(undefined);
  const outside = path.join(f.dir, 'elsewhere');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'KEEP.md'), 'not ours to delete\n');
  fs.symlinkSync(outside, path.join(f.agentSkills, 'security-audit'));

  await f.spawn(undefined);
  assert.equal(fs.readFileSync(path.join(outside, 'KEEP.md'), 'utf8'), 'not ours to delete\n', 'the target survives');
  assert.deepEqual(f.have(), ['hive-protocol'], 'the link itself is gone');
});

test('off means GONE: a third-party skill turned off is removed from the agent on the next spawn', async (t) => {
  const f = fixture(t);
  await f.spawn(ON('cloudflare.security-audit', 'nidhinjs.prompt-master'));
  assert.deepEqual(f.have(), ['hive-protocol', 'prompt-master', 'security-audit']);
  await f.spawn(ON('nidhinjs.prompt-master'));
  assert.deepEqual(f.have(), ['hive-protocol', 'prompt-master'], 'only the one turned off left');
});

test('a folder the app does not ship at all is never touched, whatever it is called', async (t) => {
  const f = fixture(t);
  await f.spawn(undefined);
  const mine = path.join(f.agentSkills, 'my-own-skill');
  fs.mkdirSync(mine, { recursive: true });
  fs.writeFileSync(path.join(mine, 'SKILL.md'), 'the user wrote this\n');
  await f.spawn(ON('cloudflare.security-audit'));
  assert.equal(fs.readFileSync(path.join(mine, 'SKILL.md'), 'utf8'), 'the user wrote this\n');
});

test('refreshing MERGES, as it always did: what the agent kept inside a skill folder survives', async (t) => {
  const f = fixture(t);
  await f.spawn(ON('cloudflare.security-audit'));
  const inOurs = path.join(f.agentSkills, 'hive-protocol', 'scratch.md');
  const inTheirs = path.join(f.agentSkills, 'security-audit', 'scratch.md');
  fs.writeFileSync(inOurs, 'notes\n');
  fs.writeFileSync(inTheirs, 'more notes\n');
  await f.spawn(ON('cloudflare.security-audit'));
  assert.equal(fs.readFileSync(inOurs, 'utf8'), 'notes\n');
  assert.equal(fs.readFileSync(inTheirs, 'utf8'), 'more notes\n');
});

// ---- 4. the catalog side: which folder an entry owns ----

test('an entry folder name comes from its path, or its title when the repo root IS the skill', () => {
  assert.equal(V.vendoredDirName({ path: 'skills/security-audit', title: 'security-audit' }), 'security-audit');
  assert.equal(V.vendoredDirName({ path: '', title: 'prompt-master' }), 'prompt-master');
  for (const bad of [{ path: '', title: '..' }, { path: '', title: '.hidden' }, { path: '', title: 'two words' }, { path: '', title: '' }]) {
    assert.equal(V.vendoredDirName(bad), null, JSON.stringify(bad));
  }
});

test('only vendored entries are indexed: an on-demand one owns no shipped folder', () => {
  const idx = V.vendoredSkillIndex([
    { id: 'cloudflare.security-audit', path: 'skills/security-audit', title: 'security-audit', delivery: 'vendored' },
    { id: 'allenai.olmocr', path: 'skills/olmocr', title: 'olmocr', delivery: 'on-demand' },
    { id: 'bad.name', path: '', title: 'two words', delivery: 'vendored' }
  ]);
  assert.deepEqual([...idx], [['security-audit', 'cloudflare.security-audit']]);
});
