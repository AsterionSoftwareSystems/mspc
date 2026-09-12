'use strict';

/**
 * t-537 (follow-up to t-536): uninstallSkill is an rm, and its root check was LEXICAL only
 * (`target.startsWith(root + sep)`). A path running THROUGH a symlink inside a skills root —
 * root/link/sub, the link pointing elsewhere — passed it; statSync followed the link, found a
 * SKILL.md, and rmSync deleted a folder outside the root.
 *
 * Now the check is lexical AND after resolving every ancestor through its symlinks (t-525 F4's
 * realpathLoose + isInside). The last component is deliberately NOT resolved: when the target is
 * itself a link, only the LINK is removed (unlinkSync), never what it points at.
 *
 * Real symlinks in a real temp dir: the claim is about what the filesystem deletes, so after every
 * refusal the test checks the files are still on disk, and after every removal what is gone.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { uninstallSkill } = loadTs('src/main/skills.ts');

function fixture(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't537-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, '.claude', 'skills');
  const outside = path.join(tmp, 'outside', 'linked');
  const skill = (dir) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: x\n---\n'); };
  skill(path.join(root, 'demo'));
  skill(outside);
  skill(path.join(outside, 'sub'));
  fs.symlinkSync(outside, path.join(root, 'evil'));                     // a link in the root pointing out
  fs.symlinkSync(path.join(root, 'demo'), path.join(root, 'alias'));    // a link that stays inside
  return { tmp, root, outside };
}
const gone = (p) => { try { fs.lstatSync(p); return false; } catch { return true; } };

/** The pre-t-537 guard + inspection, copied from the d50b43a uninstallSkill, for the negative control. */
function oldWouldDelete(target, cwds) {
  const t = path.resolve(target);
  const roots = cwds.map((c) => path.resolve(path.join(c, '.claude', 'skills')));
  const root = roots.find((r) => t.startsWith(r + path.sep));
  if (!root || t === root || !fs.existsSync(t)) return false;
  const st = fs.statSync(t);
  return st.isDirectory() ? fs.existsSync(path.join(t, 'SKILL.md')) : st.isFile();
}

test('t537: a link inside the root pointing outside — only the LINK is removed, the external target still exists', (t) => {
  const { tmp, root, outside } = fixture(t);
  assert.equal(uninstallSkill(path.join(root, 'evil'), { cwds: [tmp] }).ok, true);
  assert.ok(gone(path.join(root, 'evil')), 'the link itself is gone');
  assert.ok(fs.existsSync(path.join(outside, 'SKILL.md')), 'what it pointed at is untouched');
  assert.ok(fs.existsSync(path.join(outside, 'sub', 'SKILL.md')));
  assert.equal(uninstallSkill(path.join(root, 'alias'), { cwds: [tmp] }).ok, true);
  assert.ok(gone(path.join(root, 'alias')));
  assert.ok(fs.existsSync(path.join(root, 'demo', 'SKILL.md')), 'an in-root link goes too, its target stays');
});

test('t537: a path running THROUGH that link is refused, and nothing is deleted', (t) => {
  const { tmp, root, outside } = fixture(t);
  const res = uninstallSkill(path.join(root, 'evil', 'sub'), { cwds: [tmp] });
  assert.equal(res.ok, false);
  assert.match(res.error, /not inside a skills directory/i);
  assert.ok(fs.existsSync(path.join(outside, 'sub', 'SKILL.md')), 'the outside folder must still be there');
  assert.ok(fs.lstatSync(path.join(root, 'evil')).isSymbolicLink(), 'and the link is left alone');
});

test('t537 NEGATIVE CONTROL: the old check accepts that path, and its rmSync really deletes outside the root', (t) => {
  const { tmp, root, outside } = fixture(t);
  const victim = path.join(root, 'evil', 'sub');
  assert.equal(oldWouldDelete(victim, [tmp]), true, 'the old guard + inspection let it through to rmSync');
  fs.rmSync(path.resolve(victim), { recursive: true, force: true }); // the old code's own next step
  assert.equal(fs.existsSync(path.join(outside, 'sub')), false, 'which removed a folder OUTSIDE the root');
});

test('t537: a ".." that climbs out is refused without deleting anything', (t) => {
  const { tmp, root, outside } = fixture(t);
  for (const p of [`${root}/demo/../../../outside/linked`, `${root}/demo/../..`, `${root}/demo/..`]) {
    assert.equal(uninstallSkill(p, { cwds: [tmp] }).ok, false, p);
  }
  assert.ok(fs.existsSync(path.join(outside, 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(root, 'demo', 'SKILL.md')));
  assert.ok(fs.existsSync(root));
});

test('t537: a normal skill is still uninstalled, and the root itself is still refused', (t) => {
  const { tmp, root } = fixture(t);
  assert.equal(uninstallSkill(root, { cwds: [tmp] }).ok, false);
  assert.equal(uninstallSkill(path.join(root, 'demo'), { cwds: [tmp] }).ok, true);
  assert.ok(gone(path.join(root, 'demo')));
  assert.ok(fs.existsSync(root));
});

test('t537: a skills root that is itself a symlink (a dotfiles setup) keeps working, and is not deletable', (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't537-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const real = path.join(tmp, 'dotfiles', 'skills');
  fs.mkdirSync(path.join(real, 'mine'), { recursive: true });
  fs.writeFileSync(path.join(real, 'mine', 'SKILL.md'), '---\nname: mine\n---\n');
  fs.mkdirSync(path.join(tmp, '.claude'));
  fs.symlinkSync(real, path.join(tmp, '.claude', 'skills'));
  assert.equal(uninstallSkill(path.join(tmp, '.claude', 'skills'), { cwds: [tmp] }).ok, false);
  assert.equal(uninstallSkill(path.join(tmp, '.claude', 'skills', 'mine'), { cwds: [tmp] }).ok, true);
  assert.ok(gone(path.join(real, 'mine')));
  assert.ok(fs.existsSync(real), 'the real root survives');
});

test('t537: the source reuses t-525 F4\'s helpers, and a link is unlinked, never recursed into', () => {
  const src = read('src/main/skills.ts');
  assert.ok(src.includes("import { isInside, realpathLoose } from './fs';"));
  assert.ok(src.includes('const realEntry = join(realpathLoose(dirname(target)), basename(target));'));
  assert.ok(src.includes('if (realEntry === realRoot || !isInside(realRoot, realEntry)) {'));
  assert.ok(src.includes('if (lstatSync(target).isSymbolicLink()) unlinkSync(target);'));
  assert.equal(src.split('rmSync(target').length - 1, 1, 'one rmSync on the target, behind the symlink branch');
});
