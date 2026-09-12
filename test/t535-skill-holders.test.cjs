'use strict';

/**
 * t-535 stage 1 — the data path for "who has what" on the Pro skills grid.
 * skills:perCwd scans each agent's OWN cwd (no registered repos folded in),
 * only for cwds main already counts as agent roots (t-525), and returns the
 * same fields skills:local does. skillHolders joins that with the roster.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { skillHolders, skillKey } = loadTs('src/shared/skillHolders.ts');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const indexSrc = read('src/main/index.ts');
const preloadSrc = read('src/preload/index.ts');
const skillsSrc = read('src/main/skills.ts');

const sk = (name, provider = 'claude', scope = 'user') => ({ name, provider, scope, path: `/x/${name}`, description: '' });

test('t535: an agent has a skill its own cwd scan finds, for its own provider', () => {
  const agents = [{ id: 'a', cwd: '/w/a', provider: 'claude' }, { id: 'b', cwd: '/w/b', provider: 'claude' }];
  const scans = [
    { cwd: '/w/a', skills: [sk('shared'), sk('only-a', 'claude', 'project')] },
    { cwd: '/w/b', skills: [sk('shared')] }
  ];
  const h = skillHolders(agents, scans);
  assert.deepEqual(h.get('claude:shared'), ['a', 'b']);
  assert.deepEqual(h.get('claude:only-a'), ['a']);
});

test('t535: a skill of another provider is not held (an opencode agent never reads a Claude Code skill)', () => {
  const agents = [{ id: 'oc', cwd: '/w', provider: 'opencode' }, { id: 'cc', cwd: '/w', provider: 'claude' }];
  const h = skillHolders(agents, [{ cwd: '/w', skills: [sk('x', 'claude'), sk('y', 'opencode')] }]);
  assert.deepEqual(h.get('claude:x'), ['cc']);
  assert.deepEqual(h.get('opencode:y'), ['oc']);
});

test('t535: agents sharing a cwd are each listed once, in roster order; an unscanned cwd holds nothing', () => {
  const agents = [{ id: 'z', cwd: '/w', provider: 'claude' }, { id: 'y', cwd: '/w', provider: 'claude' }, { id: 'q', cwd: '/nope', provider: 'claude' }];
  const h = skillHolders(agents, [{ cwd: '/w', skills: [sk('s'), sk('s')] }]);
  assert.deepEqual(h.get('claude:s'), ['z', 'y']);
  assert.equal([...h.values()].flat().includes('q'), false);
});

test('t535: the card key is (provider, lower-cased name), the SAME key listLocalSkills dedupes on', () => {
  assert.equal(skillKey({ provider: 'claude', name: 'AutoPlan' }), 'claude:autoplan');
  assert.ok(skillsSrc.includes('const key = `${s.provider}:${s.name.toLowerCase()}`;'), 'listLocalSkills must still dedupe on this exact key');
});

test('t535: two cwds with the same skill in different case join into ONE card, as the list shows it', () => {
  const agents = [{ id: 'a', cwd: '/a', provider: 'claude' }, { id: 'b', cwd: '/b', provider: 'claude' }];
  const h = skillHolders(agents, [{ cwd: '/a', skills: [sk('Review')] }, { cwd: '/b', skills: [sk('review')] }]);
  assert.deepEqual([...h.keys()], ['claude:review']);
  assert.deepEqual(h.get('claude:review'), ['a', 'b']);
});

test('t535 NEGATIVE CONTROL: the old path (skills:local folds registered repos into every scan) would credit every agent with a repo\'s project skill', () => {
  const agents = [{ id: 'a', cwd: '/w/a', provider: 'claude' }, { id: 'b', cwd: '/w/b', provider: 'claude' }];
  const repoSkill = sk('repo-only', 'claude', 'project');
  const oldStyle = [{ cwd: '/w/a', skills: [repoSkill] }, { cwd: '/w/b', skills: [repoSkill] }];
  const perCwd = [{ cwd: '/w/a', skills: [repoSkill] }, { cwd: '/w/b', skills: [] }];
  assert.deepEqual(skillHolders(agents, oldStyle).get('claude:repo-only'), ['a', 'b']);
  assert.deepEqual(skillHolders(agents, perCwd).get('claude:repo-only'), ['a']);
});

// ── main: skillsPerCwd on a real directory tree ─────────────────────────────

test('t535: skillsPerCwd scans ONLY the given cwd (plus bundled/user), never registered repos', () => {
  const { skillsPerCwd } = loadTs('src/main/skills.ts');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't535-'));
  const mk = (dir, name, desc) => {
    const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\nBODY-SECRET-NOT-RETURNED\n`);
  };
  const a = path.join(tmp, 'a'), b = path.join(tmp, 'b'), bundled = path.join(tmp, 'bundled');
  mk(path.join(a, '.claude', 'skills'), 'proj-a', 'only in a');
  mk(bundled, 'shipped', 'ships');
  const out = skillsPerCwd([a, b, a], bundled);
  assert.deepEqual(out.map((o) => o.cwd), [a, b], 'each distinct cwd once, in order');
  const names = (cwd) => out.find((o) => o.cwd === cwd).skills.map((s) => s.name);
  assert.ok(names(a).includes('proj-a') && names(a).includes('shipped'));
  assert.ok(!names(b).includes('proj-a'), 'b must not see a\'s project skill');
  assert.ok(names(b).includes('shipped'));
  assert.ok(!JSON.stringify(out).includes('BODY-SECRET-NOT-RETURNED'), 'never the file contents');
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ── the IPC boundary (source) ───────────────────────────────────────────────

function handlerBody(src, channel) {
  const start = src.indexOf(`ipcMain.handle('${channel}'`);
  assert.ok(start >= 0, `missing handler ${channel}`);
  const end = src.indexOf('\n});', start);
  return src.slice(start, end + 4);
}

test('t535: skills:perCwd only scans cwds main counts as agent roots (t-525), logs the rest, and caps the list', () => {
  const body = handlerBody(indexSrc, 'skills:perCwd');
  assert.match(body, /const roots = allowedRoots\(fsRootSources\);/);
  assert.match(body, /if \(rootAllowed\(c, roots\)\) ok\.push\(c\);/);
  assert.match(body, /kind: 'fs-root-refused', channel: 'skills:perCwd'/);
  assert.match(body, /cwds\.slice\(0, 64\)/);
  assert.match(body, /skillsPerCwd\(ok, skillsResourceDir\(\)\)/);
  assert.doesNotMatch(body, /registeredRepos/, 'registered repos are exactly what must NOT be folded in');
});

test('t535: skills:perCwd is read-only: no write, delete, open or network in the handler or in skillsPerCwd', () => {
  const body = handlerBody(indexSrc, 'skills:perCwd');
  const fn = skillsSrc.slice(skillsSrc.indexOf('export function skillsPerCwd('), skillsSrc.indexOf('\n}\n', skillsSrc.indexOf('export function skillsPerCwd(')) + 3);
  for (const src of [body, fn]) {
    assert.doesNotMatch(src, /writeFile|rmSync|unlink|shell\.|openExternal|fetch\(|install|uninstall/);
  }
  assert.match(fn, /listLocalSkills\(\{ cwds: \[cwd\], bundledDir \}\)/);
});

test('t535: the preload exposes it as skillsPerCwd, typed with the existing LocalSkill', () => {
  assert.match(preloadSrc, /skillsPerCwd: \(cwds: string\[\]\): Promise<Array<\{ cwd: string; skills: LocalSkill\[\] \}>> =>\s*\n\s*ipcRenderer\.invoke\('skills:perCwd', cwds\)/);
});
