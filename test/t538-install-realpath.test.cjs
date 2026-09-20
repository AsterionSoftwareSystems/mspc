'use strict';

/**
 * t-538 (same bug class as t-536/t-537): installSkill's containment. The names in a GitHub listing were
 * checked only LEXICALLY (`target.startsWith(dest + sep)`), and `existsSync(dest)` ran BEFORE the network
 * walk. By write time, dest or a folder inside it could be a symlink pointing elsewhere, and mkdirSync
 * (recursive) + writeFileSync follow it: the files land outside the skills folder. A dangling link at dest
 * also answers false to existsSync.
 *
 * Now dest is created by this call, exclusively; every file is re-checked right before it touches the
 * disk, lexically AND with every ancestor resolved through its symlinks (t-525 F4's realpathLoose +
 * isInside), and is written with flag 'wx'; the failure cleanup removes dest only while it is still the
 * real folder this call created.
 *
 * NO NETWORK: ./fetchText is stubbed with a fake GitHub listing, and node:os's homedir points at a temp
 * dir, so the install lands in <tmp>/.claude/skills. The race is reproduced deterministically by planting
 * the link from inside the install, exactly between the existence check and the write.
 *
 * t-762 B2 moved WHERE that plant has to happen. The installer now downloads the whole tree into memory
 * and checks its sha256 before creating anything, so a download no longer sits between the check and the
 * write — the two plants below fire the moment the installer has resolved dest for itself (./fs is
 * stubbed for that one call). The
 * claim, the attack and the guard are unchanged: dest, or a folder inside it, becomes a link to
 * somewhere else after this call created it and before the file lands.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let HOME = null;
let LISTING = {};
let BODIES = {};
let onDownload = () => {};
/** Fires once, right after the installer has resolved dest for itself (realpathLoose(dest)) and before
 *  the first file is checked — the same instant the original version planted from inside a download. */
let onDestResolved = null;
const API = 'https://api.github.com/repos/o/r/contents/';
function fakeGetText(url) {
  if (url.startsWith(API)) {
    const p = decodeURI(url.slice(API.length).split('?')[0]);
    if (!(p in LISTING)) return Promise.reject(new Error(`HTTP 404 ${p}`));
    return Promise.resolve(JSON.stringify(LISTING[p]));
  }
  if (!(url in BODIES)) return Promise.reject(new Error(`HTTP 404 ${url}`));
  onDownload(url);
  return Promise.resolve(BODIES[url]);
}
const realFs = loadTs('src/main/fs.ts');
// The installer resolves dest once (realDest) and then re-resolves each file's parent. Planting after
// that FIRST resolution reproduces the original timing exactly: dest was checked, is ours, and is
// swapped before anything is written into it.
const fsSpy = {
  ...realFs,
  realpathLoose: (p) => {
    const out = realFs.realpathLoose(p);
    // Keyed on the path, not on a call count, so the plant stays at "dest has just been resolved"
    // however many other resolutions the installer makes around it.
    if (String(p).endsWith(`${path.sep}skills${path.sep}demo`) && onDestResolved) {
      const plant = onDestResolved;
      onDestResolved = null;
      plant();
    }
    return out;
  }
};
const STUBS = {
  './fetchText': { getText: fakeGetText },
  'node:os': { ...os, homedir: () => HOME },
  './fs': fsSpy,
  // t-769: skills.ts now asks shared/vendoredSkills whether a catalog id is a folder name the spawn path
  // can index. The REAL module, not a fake: it is pure and has no IO, so stubbing it would only let this
  // test disagree with the code it is meant to be checking. The throw below is what made this a decision
  // rather than a silent default, which is the point of listing imports here at all.
  '../shared/vendoredSkills': require('./load-ts.cjs')('src/shared/vendoredSkills.ts')
};
function loadSkills() {
  const file = path.join(ROOT, 'src/main/skills.ts');
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (r) => {
    if (Object.prototype.hasOwnProperty.call(STUBS, r)) return STUBS[r];
    if (r.startsWith('.')) throw new Error(`unstubbed import ${r}`);
    return require(r);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}
const { installSkill } = loadSkills();
const SOURCE = 'https://github.com/o/r/tree/main/skills/demo';

const file = (rel, body) => ({ name: path.basename(rel), path: rel, type: 'file', download_url: `https://raw.test/${rel}`, size: body.length });
function setup(t, entries) {
  HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't538-')));
  t.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
  const outside = path.join(HOME, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'precious.txt'), 'the user\'s own work\n');
  LISTING = { 'skills/demo': [], 'skills/demo/ref': [] };
  BODIES = {};
  onDownload = () => {};
  onDestResolved = null;
  for (const [rel, body] of entries) {
    const parent = rel.startsWith('skills/demo/ref/') ? 'skills/demo/ref' : 'skills/demo';
    LISTING[parent].push(file(rel, body));
    BODIES[`https://raw.test/${rel}`] = body;
  }
  if (LISTING['skills/demo/ref'].length) LISTING['skills/demo'].push({ name: 'ref', path: 'skills/demo/ref', type: 'dir' });
  const dest = path.join(HOME, '.claude', 'skills', 'demo');
  return { outside, dest };
}
const NORMAL = [['skills/demo/SKILL.md', '---\nname: demo\n---\n'], ['skills/demo/ref/x.md', 'ref\n']];
const gone = (p) => { try { fs.lstatSync(p); return false; } catch { return true; } };
const outsideUntouched = (outside) => {
  assert.deepEqual(fs.readdirSync(outside), ['precious.txt'], 'nothing was written outside');
  assert.equal(fs.readFileSync(path.join(outside, 'precious.txt'), 'utf8'), 'the user\'s own work\n');
};

/** The pre-t-538 write step, copied from the 44671d5 installSkill, for the negative control. */
function oldWrite(dest, files) {
  for (const f of files) {
    const target = path.resolve(dest, f.path);
    if (target !== dest && !target.startsWith(dest + path.sep)) throw new Error(`refusing to write outside the skill folder: ${f.path}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.body);
  }
}

test('t538: a normal install still works (every file, subfolders included, lands in the skill folder)', async (t) => {
  const { dest, outside } = setup(t, NORMAL);
  const res = await installSkill(SOURCE, 'demo');
  assert.deepEqual(res, { ok: true, path: dest });
  assert.equal(fs.readFileSync(path.join(dest, 'SKILL.md'), 'utf8'), '---\nname: demo\n---\n');
  assert.equal(fs.readFileSync(path.join(dest, 'ref', 'x.md'), 'utf8'), 'ref\n');
  outsideUntouched(outside);
});

test('t538: a "../" entry in the listing is refused, writes nothing outside, and leaves no folder behind', async (t) => {
  const { dest, outside } = setup(t, [['skills/demo/SKILL.md', 'ok\n'], ['skills/demo/../../../outside/evil.md', 'pwned\n']]);
  const res = await installSkill(SOURCE, 'demo');
  assert.equal(res.ok, false);
  // t-762 B2 R2 (Ryan's M1): the traversal is now refused while the LISTING is walked, before any
  // download and before dest exists, so this says "walks the tree" where it used to say "refusing to
  // write outside the skill folder". Same claim, refused earlier: the write-loop containment below is
  // still there for anything that gets past the boundary, and its own tests still exercise it.
  // Kelly's nit on 79772cee: an alternation accepting BOTH messages also accepts the one this input
  // can no longer produce, so it stayed green with the boundary guard deleted. Pinned to the layer
  // that actually answers here, it goes red if that guard goes.
  assert.match(res.error, /walks the tree/);
  outsideUntouched(outside);
  assert.ok(gone(dest), 'no folder was left behind');
});

test('t538: a link planted AT dest (after the existence check) pointing outside is not followed', async (t) => {
  const { dest, outside } = setup(t, NORMAL);
  onDestResolved = () => {
    fs.rmdirSync(dest);                 // the empty folder this call just made…
    fs.symlinkSync(outside, dest);      // …swapped for a link out, between the check and the write
  };
  const res = await installSkill(SOURCE, 'demo');
  assert.equal(res.ok, false);
  assert.match(res.error, /refusing to write outside the skill folder/);
  outsideUntouched(outside);
  assert.ok(fs.lstatSync(dest).isSymbolicLink(), 'the cleanup leaves a link it did not create alone');
});

test('t538: a link planted as a SUBFOLDER of dest pointing outside is not followed, and the cleanup deletes nothing outside', async (t) => {
  const { dest, outside } = setup(t, NORMAL);
  onDestResolved = () => { fs.symlinkSync(outside, path.join(dest, 'ref')); };
  const res = await installSkill(SOURCE, 'demo');
  assert.equal(res.ok, false);
  assert.match(res.error, /refusing to write outside the skill folder: ref\/x\.md/);
  outsideUntouched(outside);
  assert.ok(gone(dest), 'dest (ours) is removed; the link inside it was unlinked, not followed');
});

test('t538: a DANGLING link already at dest (existsSync says false) is refused, and creates nothing outside', async (t) => {
  const { dest, outside } = setup(t, NORMAL);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.symlinkSync(path.join(outside, 'demo'), dest);
  assert.equal(fs.existsSync(dest), false, 'premise: the old existence check does not see it');
  const res = await installSkill(SOURCE, 'demo');
  assert.equal(res.ok, false);
  assert.match(res.error, /existing entry/);
  outsideUntouched(outside);
  assert.ok(fs.lstatSync(dest).isSymbolicLink(), 'and it is left as it was');
});

test('t538 NEGATIVE CONTROL: with a link at dest, the old write step writes OUTSIDE the skills folder', (t) => {
  const { dest, outside } = setup(t, NORMAL);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.symlinkSync(outside, dest);
  oldWrite(dest, [{ path: 'SKILL.md', body: 'pwned\n' }]);
  assert.equal(fs.readFileSync(path.join(outside, 'SKILL.md'), 'utf8'), 'pwned\n', 'the old lexical check let it through');
});

test('t538: the source creates dest exclusively, re-checks with t-525 F4\'s helpers, writes with wx, and guards the cleanup', () => {
  const src = read('src/main/skills.ts');
  const body = src.slice(src.indexOf('export async function installSkill'), src.indexOf('export function uninstallSkill'));
  assert.ok(body.includes('mkdirSync(dest);'), 'dest is created exclusively (no recursive flag)');
  assert.ok(body.includes('const realEntry = join(realpathLoose(dirname(target)), basename(target));'));
  assert.ok(body.includes('if (realEntry === realDest || !isInside(realDest, realEntry)) {'));
  assert.ok(body.includes("writeFileSync(target, body, { flag: 'wx' });"));
  assert.ok(body.includes('if (lstatSync(dest).isDirectory() && realpathLoose(dest) === realDest) rmSync(dest, { recursive: true, force: true });'));
  assert.ok(body.indexOf('await getText(f.url)') < body.indexOf('const realEntry'), 'the check runs AFTER the download, right before the write');
});
