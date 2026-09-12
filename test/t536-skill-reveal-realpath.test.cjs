'use strict';

/**
 * t-536: `skills:reveal` (the skills tab's "Open folder") checks its path against the skills roots
 * after realpath on BOTH sides, reusing t-525 F4's helpers (fs.ts realpathLoose + isInside), instead of
 * a lexical startsWith alone. Real symlinks on a real disk, in a temp dir: the claim is about what the
 * filesystem resolves, so it is not mocked.
 *
 * The lexical check is kept against the same root, so the change can only REFUSE more, never accept
 * more: the roots are the same three, a root itself is still not revealable, and a path outside every
 * root that links into one stays refused.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { skillRevealTarget } = loadTs('src/main/skillReveal.ts');

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't536-')));
const root = path.join(base, 'skills');
const outside = path.join(base, 'outside');
fs.mkdirSync(path.join(root, 'good'), { recursive: true });
fs.writeFileSync(path.join(root, 'good', 'SKILL.md'), '# good\n');
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(path.join(outside, 'secret.txt'), 'not a skill\n');
fs.symlinkSync(outside, path.join(root, 'evil'));                                   // dir link out
fs.symlinkSync(path.join(outside, 'notyet'), path.join(root, 'dangling'));          // dangling link out
fs.symlinkSync(path.join(root, 'good'), path.join(root, 'alias'));                  // link that stays in
fs.symlinkSync(path.join(root, 'good'), path.join(base, 'link-in'));                // outside, links in
fs.symlinkSync(root, path.join(base, 'skills-link'));                               // a root that is a link
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

/** The pre-t-536 check, copied from the 12eb11b handler (index.ts `inRoot`), for the negative control. */
const oldInRoot = (p, roots) => { const t = path.resolve(p); return roots.some((r) => t.startsWith(path.resolve(r) + path.sep)); };

test('t536: a normal skill still opens (the caller\'s resolved path comes back unchanged)', () => {
  assert.equal(skillRevealTarget(path.join(root, 'good'), [root]), path.join(root, 'good'));
  assert.equal(skillRevealTarget(path.join(root, 'good', 'SKILL.md'), [root]), path.join(root, 'good', 'SKILL.md'));
  assert.equal(skillRevealTarget(path.join(root, 'alias'), [root]), path.join(root, 'alias'), 'a link that stays inside is fine');
});

test('t536: a symlink inside the root that points outside is REJECTED (and so is anything beneath it)', () => {
  assert.equal(skillRevealTarget(path.join(root, 'evil'), [root]), null);
  assert.equal(skillRevealTarget(path.join(root, 'evil', 'secret.txt'), [root]), null);
  assert.equal(skillRevealTarget(path.join(root, 'dangling'), [root]), null, 'a dangling link out is followed too');
});

test('t536 NEGATIVE CONTROL: the old startsWith check lets that same symlink through', () => {
  assert.equal(oldInRoot(path.join(root, 'evil'), [root]), true);
  assert.equal(oldInRoot(path.join(root, 'evil', 'secret.txt'), [root]), true);
  assert.match(read('src/main/skillReveal.ts'), /realpathLoose\(target\)/, 'the new check resolves the path');
});

test('t536: a ".." that climbs out of the root is rejected', () => {
  assert.equal(skillRevealTarget(`${root}/good/../../outside/secret.txt`, [root]), null);
  assert.equal(skillRevealTarget(`${root}/..`, [root]), null);
  assert.equal(skillRevealTarget(`${root}/good/..`, [root]), null, 'lands on the root itself, which was never revealable');
});

test('t536: nothing is widened — the root itself, a link INTO a root from outside, and bad input stay refused', () => {
  assert.equal(oldInRoot(root, [root]), false);
  assert.equal(skillRevealTarget(root, [root]), null);
  assert.equal(oldInRoot(path.join(base, 'link-in'), [root]), false);
  assert.equal(skillRevealTarget(path.join(base, 'link-in'), [root]), null);
  for (const bad of [undefined, null, 42, '', '   ']) assert.equal(skillRevealTarget(bad, [root]), null);
  assert.equal(skillRevealTarget(path.join(root, 'good'), ['', '  ']), null, 'an empty root is not the filesystem root');
});

test('t536: a skills root that is itself a symlink (a dotfiles setup) keeps working', () => {
  const link = path.join(base, 'skills-link');
  assert.equal(skillRevealTarget(path.join(link, 'good'), [link]), path.join(link, 'good'));
  assert.equal(skillRevealTarget(path.join(link, 'evil'), [link]), null);
});

test('t536: the handler routes through skillRevealTarget with the same three roots, and no lexical check of its own', () => {
  const src = read('src/main/index.ts');
  assert.ok(src.includes("import { skillRevealTarget } from './skillReveal';"));
  const at = src.indexOf("ipcMain.handle('skills:reveal'");
  const body = src.slice(at, src.indexOf('\n});', at));
  assert.ok(body.includes("const skillRoots = [join(homedir(), '.claude', 'skills'), join(homedir(), '.config', 'opencode'), ...(readConfig().registeredRepos ?? [])];"),
    'same roots as before: ~/.claude/skills, ~/.config/opencode, registered repos');
  assert.ok(body.includes('const target = skillRevealTarget(path, skillRoots);'));
  assert.ok(body.includes("if (!target) return { ok: false, error: 'outside a managed skills directory' };"));
  assert.ok(!body.includes('.startsWith('), 'the lexical-only check is gone from the handler');
  assert.ok(body.indexOf('skillRevealTarget(') < body.indexOf('shell.showItemInFolder(target)'), 'checked before revealing');
});
