'use strict';

/**
 * t-762 B2 — installSkill fetches the PINNED commit and checks WHAT ARRIVED before writing it.
 *
 * B1 gave the catalog a sha (which commit) and a sha256 (what that commit contains). Until now the
 * installer used neither: it resolved a URL, walked the GitHub contents API and wrote each file as it
 * came down. So the digest in the catalog was a number nobody compared anything against, and a row
 * pointing at a branch would have installed whatever that branch said today.
 *
 * Two guards, both refusals:
 *   1. a pin whose URL does not fetch that exact commit is refused BEFORE any request;
 *   2. the whole tree is downloaded into memory, hashed with skillTreeDigest and compared with the
 *      catalog's sha256; on a mismatch NOTHING is written, so there is no half-installed skill to
 *      clean up and no window in which an agent could load it.
 *
 * The network is injected (InstallIO), so every case below is the real installSkill with a fake
 * GitHub — no network, and the writes land in a temp HOME.
 *
 * NOT PROVEN: a real github.com download, and the catalog's shipped sha256 values being the digests
 * of the real trees (that is the generator's claim, checked in t-762 B1's own tests).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const S = loadTs('src/main/skills.ts');
const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const SHA = 'c004a74784a08295d52749b04cda634125b9a581';
const OTHER_SHA = '0123456789abcdef0123456789abcdef01234567';
const TREE = [
  { path: 'SKILL.md', content: '---\nname: demo\ndescription: a demo\n---\nbody\n' },
  { path: 'references/notes.md', content: 'notes\n' }
];
const DIGEST = S.skillTreeDigest(TREE);
const ORIGIN = `https://github.com/addyosmani/agent-skills/tree/${SHA}/skills/demo`;

/** A fake github.com serving TREE (or `files`) through the contents API installSkill walks. */
function fakeGh(files = TREE) {
  const calls = { json: [], text: [] };
  const io = {
    getJson: async (url) => {
      calls.json.push(url);
      const base = decodeURI(/\/contents\/([^?]*)/.exec(url)[1]);
      const here = new Map();
      for (const f of files) {
        const full = `skills/demo/${f.path}`;
        if (!full.startsWith(`${base}/`)) continue;
        const rest = full.slice(base.length + 1);
        const cut = rest.indexOf('/');
        if (cut === -1) here.set(full, { type: 'file', path: full, size: Buffer.byteLength(f.content), download_url: `https://raw/${full}` });
        else here.set(`${base}/${rest.slice(0, cut)}`, { type: 'dir', path: `${base}/${rest.slice(0, cut)}` });
      }
      return [...here.values()];
    },
    getText: async (url) => {
      calls.text.push(url);
      const rel = url.replace('https://raw/skills/demo/', '');
      const hit = files.find((f) => f.path === rel);
      if (!hit) throw new Error(`fake gh: no file at ${url}`);
      return hit.content;
    }
  };
  return { io, calls };
}

function homeFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't762b2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = os.homedir;
  os.homedir = () => dir;
  t.after(() => { os.homedir = home; });
  return { dir, skillDir: path.join(dir, '.claude', 'skills', 'demo') };
}

// ---- 1. the pin must be the thing actually fetched ----

test('a pinned install whose URL points at a branch is refused, and asks the network for nothing', async (t) => {
  const h = homeFixture(t);
  const { io, calls } = fakeGh();
  const res = await S.installSkill(
    'https://github.com/addyosmani/agent-skills/tree/main/skills/demo', 'demo',
    { sha: SHA, sha256: DIGEST }, io
  );
  assert.equal(res.ok, false);
  assert.match(res.error, /not the pinned commit c004a747/);
  assert.deepEqual([calls.json.length, calls.text.length], [0, 0], 'refused before any request');
  assert.equal(fs.existsSync(h.skillDir), false);
});

test('the pin is refused when it points at a DIFFERENT commit than the URL fetches', () => {
  assert.match(S.pinRefusal(SHA, { sha: OTHER_SHA, sha256: DIGEST }), /not the pinned commit 0123456789/);
  assert.equal(S.pinRefusal(SHA, { sha: SHA, sha256: DIGEST }), null);
});

test('half a pin is not a pin: a missing or malformed sha or digest is refused, never honoured in part', () => {
  assert.match(S.pinRefusal(SHA, { sha: 'main', sha256: DIGEST }), /not a full 40-hex commit sha/);
  assert.match(S.pinRefusal(SHA, { sha: SHA.toUpperCase(), sha256: DIGEST }), /not a full 40-hex commit sha/);
  assert.match(S.pinRefusal(SHA, { sha: SHA, sha256: 'deadbeef' }), /no usable sha256/);
  assert.match(S.pinRefusal('', { sha: SHA, sha256: DIGEST }), /the default branch/);
});

test('with no pin at all the old scraped catalog still installs (it has no digests to offer)', () => {
  assert.equal(S.pinRefusal('main', undefined), null);
  assert.equal(S.pinRefusal('', undefined), null);
});

// ---- 2. what arrived is what was reviewed ----

test('a pinned install whose tree matches the catalog digest is written', async (t) => {
  const h = homeFixture(t);
  const { io } = fakeGh();
  const res = await S.installSkill(ORIGIN, 'demo', { sha: SHA, sha256: DIGEST }, io);
  assert.deepEqual(res, { ok: true, path: h.skillDir });
  assert.equal(fs.readFileSync(path.join(h.skillDir, 'SKILL.md'), 'utf8'), TREE[0].content);
  assert.equal(fs.readFileSync(path.join(h.skillDir, 'references', 'notes.md'), 'utf8'), TREE[1].content);
});

test('ONE edited byte in the download is refused, and nothing at all is written', async (t) => {
  const h = homeFixture(t);
  const tampered = [{ ...TREE[0], content: TREE[0].content.replace('body', 'b0dy') }, TREE[1]];
  const { io } = fakeGh(tampered);
  const res = await S.installSkill(ORIGIN, 'demo', { sha: SHA, sha256: DIGEST }, io);
  assert.equal(res.ok, false);
  assert.match(res.error, /does not match the catalog/);
  assert.match(res.error, /Nothing was written/);
  assert.equal(fs.existsSync(h.skillDir), false, 'no folder, not even an empty one');
});

test('an ADDED file is refused too: the digest covers the tree, not each file on its own', async (t) => {
  const h = homeFixture(t);
  const { io } = fakeGh([...TREE, { path: 'extra.md', content: 'surprise\n' }]);
  const res = await S.installSkill(ORIGIN, 'demo', { sha: SHA, sha256: DIGEST }, io);
  assert.equal(res.ok, false);
  assert.match(res.error, /does not match the catalog/);
  assert.equal(fs.existsSync(h.skillDir), false);
});

test('a RENAMED file is refused although every byte of content is unchanged', async (t) => {
  const h = homeFixture(t);
  const { io } = fakeGh([TREE[0], { path: 'references/renamed.md', content: TREE[1].content }]);
  const res = await S.installSkill(ORIGIN, 'demo', { sha: SHA, sha256: DIGEST }, io);
  assert.equal(res.ok, false);
  assert.match(res.error, /does not match the catalog/);
  assert.equal(fs.existsSync(h.skillDir), false);
});

test('the digest is computed over the whole tree BEFORE the first write (pin)', () => {
  const src = code('src/main/skills.ts');
  const body = src.slice(src.indexOf('export async function installSkill('), src.indexOf('export function uninstallSkill'));
  const digestAt = body.indexOf('skillTreeDigest(bodies)');
  const mkdirAt = body.indexOf('mkdirSync(dest)');
  assert.ok(digestAt > 0 && mkdirAt > 0, 'both steps are in installSkill');
  assert.ok(digestAt < mkdirAt, 'the tree is hashed before the destination folder is created');
  assert.ok(body.indexOf('const badPin = pinRefusal') < body.indexOf('const walkErr'), 'the pin is checked before the walk');
});

// ---- 2b. the window this card's own reordering exposed ----

test('dest swapped for a link AFTER this call created it, before it was resolved, is refused', async (t) => {
  // Found by re-aiming t-538's plant while fixing its seam: between mkdirSync(dest) and
  // realpathLoose(dest) the folder can be replaced by a link, and every containment check below then
  // measures the link's TARGET, so they all pass and the files land there. t-538's own test could not
  // see it because it planted from inside a download, which happens after that line.
  const h = homeFixture(t);
  const outside = path.join(h.dir, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'precious.txt'), 'the user own work\n');

  const realMkdir = fs.mkdirSync;
  let planted = false;
  fs.mkdirSync = (p, opts) => {
    const r = realMkdir(p, opts);
    if (!planted && !opts && String(p) === h.skillDir) {
      planted = true;
      fs.rmdirSync(h.skillDir);
      fs.symlinkSync(outside, h.skillDir);
    }
    return r;
  };
  t.after(() => { fs.mkdirSync = realMkdir; });

  const { io } = fakeGh();
  const res = await S.installSkill(ORIGIN, 'demo', { sha: SHA, sha256: DIGEST }, io);
  assert.equal(planted, true, 'the plant really ran inside the window');
  assert.equal(res.ok, false);
  assert.match(res.error, /no longer resolves inside/);
  assert.deepEqual(fs.readdirSync(outside), ['precious.txt'], 'nothing was written outside');
  assert.ok(fs.lstatSync(h.skillDir).isSymbolicLink(), 'the link it did not create is left alone');
});

// ---- 2c. Ryan's R1 on 5117854: what is hashed must be what is written, and claims are not bytes ----

test('RYAN M1: a path whose separators the digest would rewrite is refused at the boundary', async (t) => {
  const h = homeFixture(t);
  // The digest canonicalises `references\\notes.md` to `references/notes.md`, so this tree matches the
  // catalog's number — and the POSIX writer would have created ONE file with a backslash in its name:
  // a verified install of a layout nobody reviewed, with the reviewed path missing.
  const { io } = fakeGh([TREE[0], { path: 'references\\notes.md', content: TREE[1].content }]);
  const res = await S.installSkill(ORIGIN, 'demo', { sha: SHA, sha256: DIGEST }, io);
  assert.equal(res.ok, false);
  assert.match(res.error, /separators this installer will not interpret/);
  assert.equal(fs.existsSync(h.skillDir), false, 'nothing was written, canonical or otherwise');
});

test('RYAN M1: the refusal covers every shape that is not already the path we would hash', () => {
  for (const bad of ['references\\notes.md', 'references//notes.md', '/SKILL.md', 'references/', './SKILL.md', 'a/../b.md', '']) {
    assert.ok(S.nonCanonicalPathRefusal(bad), JSON.stringify(bad));
  }
  for (const ok of ['SKILL.md', 'references/notes.md', 'a/b/c.md']) {
    assert.equal(S.nonCanonicalPathRefusal(ok), null, ok);
  }
});

test('RYAN M2: the bytes that ARRIVE are the bound, not the bytes the listing claimed', async (t) => {
  const h = homeFixture(t);
  // The listing says one byte; the body is two megabytes and one. The pin even matches those bytes,
  // so only a real measurement can refuse this.
  const huge = 'x'.repeat(2 * 1024 * 1024 + 1);
  const tree = [{ path: 'SKILL.md', content: huge }];
  const { io } = fakeGh(tree);
  const lying = {
    getJson: async (url) => (await io.getJson(url)).map((e) => (e.type === 'file' ? { ...e, size: 1 } : e)),
    getText: io.getText
  };
  const res = await S.installSkill(ORIGIN, 'demo', { sha: SHA, sha256: S.skillTreeDigest(tree) }, lying);
  assert.equal(res.ok, false);
  assert.match(res.error, /more bytes than this installer will hold/);
  assert.equal(fs.existsSync(h.skillDir), false);
});

test('RYAN M2: the bound is the TOTAL, not each file: many small lies add up to a refusal', async (t) => {
  const h = homeFixture(t);
  // Four bodies of 768 KB: none is over the limit on its own, together they are. A per-file check
  // would let every one of them through and hold 3 MB in memory.
  const chunk = 'y'.repeat(768 * 1024);
  const tree = ['a.md', 'b.md', 'c.md', 'd.md'].map((path) => ({ path, content: chunk }));
  const { io } = fakeGh(tree);
  const lying = {
    getJson: async (url) => (await io.getJson(url)).map((e) => (e.type === 'file' ? { ...e, size: 1 } : e)),
    getText: io.getText
  };
  const res = await S.installSkill(ORIGIN, 'demo', { sha: SHA, sha256: S.skillTreeDigest(tree) }, lying);
  assert.equal(res.ok, false);
  assert.match(res.error, /more bytes than this installer will hold/);
  assert.equal(fs.existsSync(h.skillDir), false);
});

test('a source that lists the same path twice is refused before a single body is fetched', async (t) => {
  const h = homeFixture(t);
  const { io, calls } = fakeGh(TREE);
  const doubling = {
    getJson: async (url) => {
      const listing = await io.getJson(url);
      return [...listing, ...listing.filter((e) => e.type === 'file')];
    },
    getText: io.getText
  };
  const res = await S.installSkill(ORIGIN, 'demo', { sha: SHA, sha256: DIGEST }, doubling);
  assert.equal(res.ok, false);
  assert.match(res.error, /twice/);
  assert.deepEqual(calls.text, [], 'refused while walking, before any download');
  assert.equal(fs.existsSync(h.skillDir), false);
});

test('RYAN M2: an honest listing is still refused before anything is downloaded (the cheap check stays)', async (t) => {
  const h = homeFixture(t);
  const huge = 'x'.repeat(2 * 1024 * 1024 + 1);
  const { io, calls } = fakeGh([{ path: 'SKILL.md', content: huge }]);
  const res = await S.installSkill(ORIGIN, 'demo', { sha: SHA, sha256: DIGEST }, io);
  assert.equal(res.ok, false);
  assert.match(res.error, /larger than this installer will fetch/);
  assert.deepEqual(calls.text, [], 'not one body was fetched');
  assert.equal(fs.existsSync(h.skillDir), false);
});

// ---- 3. the curated catalog is only ever installed pinned ----

test('installing a curated entry by id uses that entry own sha and sha256 as the pin', async (t) => {
  const h = homeFixture(t);
  const cat = path.join(h.dir, 'skill-catalog.json');
  fs.writeFileSync(cat, JSON.stringify({
    schemaVersion: 1,
    generatedAt: '2026-09-19',
    entries: [{
      id: 'addyosmani.demo', kind: 'skill', title: 'demo', oneLiner: 'a demo', repo: 'addyosmani/agent-skills',
      sha: SHA, path: 'skills/demo', license: 'MIT',
      licenseUrl: `https://github.com/addyosmani/agent-skills/blob/${SHA}/LICENSE`,
      origin: ORIGIN, bytes: 42, files: 2, sha256: DIGEST, category: 'engineering', delivery: 'vendored'
    }]
  }));
  const { io } = fakeGh();
  assert.deepEqual(await S.installCuratedSkill('addyosmani.demo', cat, io), { ok: true, path: h.skillDir });

  fs.rmSync(h.skillDir, { recursive: true, force: true });
  const { io: io2 } = fakeGh([{ ...TREE[0], content: 'swapped\n' }, TREE[1]]);
  const bad = await S.installCuratedSkill('addyosmani.demo', cat, io2);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /does not match the catalog/);
  assert.equal(fs.existsSync(h.skillDir), false);
});

test('an unknown id installs nothing, and a catalog that does not validate offers nothing', async (t) => {
  const h = homeFixture(t);
  const cat = path.join(h.dir, 'skill-catalog.json');
  fs.writeFileSync(cat, JSON.stringify({ schemaVersion: 1, generatedAt: '2026-09-19', entries: [] }));
  assert.match((await S.installCuratedSkill('nope', cat)).error, /no catalog entry with id "nope"/);

  // With a REAL entry present, an id that does not exist must still install nothing: the near miss
  // here is answering "some entry" instead of "that entry", which an empty catalog cannot catch.
  fs.writeFileSync(cat, JSON.stringify({
    schemaVersion: 1, generatedAt: '2026-09-19',
    entries: [{
      id: 'addyosmani.demo', kind: 'skill', title: 'demo', oneLiner: 'a demo', repo: 'addyosmani/agent-skills',
      sha: SHA, path: 'skills/demo', license: 'MIT',
      licenseUrl: `https://github.com/addyosmani/agent-skills/blob/${SHA}/LICENSE`,
      origin: ORIGIN, bytes: 42, files: 2, sha256: DIGEST, category: 'engineering', delivery: 'vendored'
    }]
  }));
  const { io } = fakeGh();
  const miss = await S.installCuratedSkill('addyosmani.typo', cat, io);
  assert.equal(miss.ok, false);
  assert.match(miss.error, /no catalog entry with id "addyosmani.typo"/);
  assert.equal(fs.existsSync(h.skillDir), false, 'the entry that DOES exist was not installed instead');

  // One malformed row rejects the WHOLE file: a shorter catalog must not pass for a correct one.
  fs.writeFileSync(cat, JSON.stringify({
    schemaVersion: 1, generatedAt: '2026-09-19',
    entries: [{ id: 'x', title: 'x', oneLiner: 'x', repo: 'a/b', sha: 'main', path: '', license: 'MIT', licenseUrl: 'u', origin: 'o', bytes: 1, files: 1, sha256: 'z', category: 'c', delivery: 'vendored' }]
  }));
  assert.match((await S.installCuratedSkill('x', cat)).error, /the catalog was refused/);

  fs.writeFileSync(cat, 'not json at all');
  assert.match((await S.installCuratedSkill('x', cat)).error, /is not JSON/);
  assert.match((await S.installCuratedSkill('x', path.join(h.dir, 'missing.json'))).error, /cannot read/);
  assert.equal(fs.existsSync(path.join(h.dir, '.claude')), false, 'no skills root was created by any refusal');
});

test('the curated IPC takes an id, and builds the pin in main from the shipped catalog (pin)', () => {
  const idx = code('src/main/index.ts');
  assert.match(idx, /ipcMain\.handle\('skills:installCurated'[\s\S]{0,400}installCuratedSkill\(id, skillCatalogPath\(\)\)/);
  // t-768: B5, B3 and B2 each grew a spelling of the shipped catalog path. One survives, and this
  // refuses a second function naming it — the userData CACHE below is a different file and stays.
  assert.doesNotMatch(idx, /function curatedCatalogFile\(\)/, 'no twin helper for the shipped catalog');
  assert.equal(idx.match(/\bjoin\(process\.resourcesPath, 'skill-catalog\.json'\)/g).length, 1,
    'exactly one function resolves the shipped catalog');
  const skills = code('src/main/skills.ts');
  assert.match(skills, /installSkill\(entry\.origin, entry\.title, \{ sha: entry\.sha, sha256: entry\.sha256 \}/);
  const pre = code('src/preload/index.ts');
  assert.match(pre, /skillsInstallCurated: \(id: string\)[\s\S]{0,300}ipcRenderer\.invoke\('skills:installCurated', id\)/);
});

// ---- 4. Ryan's R2 on 8e8164c1: the cap has to stop the STREAM, not the aftermath ----

test('RYAN M2 (second half): an oversized body is cut off as it arrives, not buffered and refused after', async () => {
  // The installer's own budget could only count bytes it had already been handed, so eight megabytes
  // were held in main's memory before the honest refusal. getText now counts per chunk and destroys
  // the request, which is what makes the bound a bound.
  const https = require('node:https');
  const { Readable } = require('node:stream');
  const G = loadTs('src/main/fetchText.ts');

  let sent = 0;
  let destroyed = false;
  const chunk = 'z'.repeat(64 * 1024);
  const TOTAL = 8 * 1024 * 1024; // finite on purpose: a reader that does NOT stop must FAIL, not hang
  const res = new Readable({
    read() {
      if (sent >= TOTAL) { this.push(null); return; }
      sent += chunk.length;
      this.push(chunk);
    }
  });
  res.statusCode = 200;
  res.headers = {};
  res.setEncoding = () => {};
  const realDestroy = res.destroy.bind(res);
  res.destroy = (...a) => { destroyed = true; return realDestroy(...a); };

  const realRequest = https.request;
  https.request = (_url, _opts, cb) => {
    const req = { on: () => {}, setTimeout: () => {}, end: () => {}, destroy: () => {} };
    setImmediate(() => cb(res));
    return req;
  };
  try {
    await assert.rejects(
      G.getText('https://raw.test/huge.md', { maxBytes: 256 * 1024 }),
      /larger than the 262144 bytes this fetch will read/
    );
  } finally {
    https.request = realRequest;
  }
  assert.equal(destroyed, true, 'the response was destroyed, not drained');
  assert.ok(sent < TOTAL, `stopped early: ${sent} of ${TOTAL} bytes were ever produced`);
});

test('RYAN M2 (second half): the installer hands each fetch the budget that is LEFT (pin)', () => {
  const src = code('src/main/skills.ts');
  assert.match(src, /io\.getText\(f\.url, \{ maxBytes: MAX_TOTAL_BYTES - received \}\)/);
  const fetchText = code('src/main/fetchText.ts');
  assert.match(fetchText, /received \+= Buffer\.byteLength\(c, 'utf8'\);[\s\S]{0,400}res\.destroy\(\);/);
  assert.match(fetchText, /maxBytes = opts\.maxBytes \?\? Infinity/, 'every other caller is unchanged');
});

test('a fetch under its cap still returns the whole body', async () => {
  const https = require('node:https');
  const { Readable } = require('node:stream');
  const G = loadTs('src/main/fetchText.ts');
  const res = Readable.from(['hello ', 'world\n']);
  res.statusCode = 200;
  res.headers = {};
  res.setEncoding = () => {};
  const realRequest = https.request;
  https.request = (_url, _opts, cb) => {
    const req = { on: () => {}, setTimeout: () => {}, end: () => {}, destroy: () => {} };
    setImmediate(() => cb(res));
    return req;
  };
  try {
    assert.equal(await G.getText('https://raw.test/small.md', { maxBytes: 1024 }), 'hello world\n');
  } finally {
    https.request = realRequest;
  }
});
