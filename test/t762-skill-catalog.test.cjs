'use strict';

/**
 * t-762 B1 — the curated catalog (resources/skill-catalog.json) and the two things that make it worth shipping:
 * a licence and origin the user can see, and a COMMIT the user can be sure of.
 *
 * The catalog is data we ship and later verify downloads against, so the value of every field is exactly its
 * verifiability. These tests therefore check the file the app will read — not a fixture standing in for it — and
 * check the validator by making it REFUSE each malformed shape on its own, because a validator only ever proved
 * against valid input is a function nobody has seen say no.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const S = loadTs('src/main/skills.ts');
const CATALOG_PATH = path.join(ROOT, 'resources', 'skill-catalog.json');
const RAW = fs.readFileSync(CATALOG_PATH, 'utf8');
const CATALOG = JSON.parse(RAW);
const SKILLS_TS = fs.readFileSync(path.join(ROOT, 'src', 'main', 'skills.ts'), 'utf8');

test('t-762: the catalog we ship is the one the validator accepts', () => {
  const v = S.validateSkillCatalog(CATALOG);
  assert.equal(v.ok, true, v.ok ? '' : `the shipped catalog is invalid:\n  ${v.errors.join('\n  ')}`);
  assert.ok(v.catalog.entries.length > 0, 'a catalog with no entries is a file, not a catalog');
});

test('t-762: every entry names a COMMIT, never a branch — and the installer can already read that URL', () => {
  for (const e of CATALOG.entries) {
    assert.match(e.sha, /^[0-9a-f]{40}$/, `${e.id}: sha must be a full commit SHA`);
    const parsed = S.parseGitHubSourceUrl(e.origin);
    assert.ok(parsed, `${e.id}: parseGitHubSourceUrl cannot read ${e.origin} — the installer would reject this entry`);
    assert.equal(parsed.ref, e.sha, `${e.id}: the URL's ref must BE the pinned sha, or the pin is decorative`);
    assert.equal(parsed.repo, e.repo.split('/')[1]);
  }
});

test('t-762: licence and origin are present and pinned to the same commit, so the UI can show terms that match the bytes', () => {
  for (const e of CATALOG.entries) {
    assert.ok(e.license, `${e.id}: every entry states its licence`);
    // t-762 B5 changed this rule, and the change is a policy decision, not a loosening by accident. R1 demanded a
    // real SPDX id on every entry, which was right while the catalog held only ordinary licences. The operator then
    // decided to carry an unlicensed repo and a bespoke proprietary one, so the rule became: a recognised id, OR one
    // of the two ids that need words (NONE, NOASSERTION) together with the words. Silence is what is still refused.
    if (e.license === 'NONE' || e.license === 'NOASSERTION') {
      assert.ok(e.licenseNote && e.licenseNote.trim(), `${e.id}: ${e.license} ships only with a licenseNote explaining it`);
    }
    if (e.license === 'NONE') {
      assert.equal(e.licenseUrl, undefined, `${e.id}: there is no LICENSE file, so there is no link to give`);
    } else {
      assert.equal(e.licenseUrl, `https://github.com/${e.repo}/blob/${e.sha}/LICENSE`, `${e.id}: licence link must be pinned too`);
    }
    if (e.kind === 'skill') assert.match(e.sha256, /^[0-9a-f]{64}$/, `${e.id}: sha256 of the tree`);
  }
});

test('t-762: offensive-security entries carry the authorization advisory, and non-offensive ones do not carry it by accident', () => {
  const offensive = CATALOG.entries.filter((e) => e.repo === 'usestrix/strix');
  assert.ok(offensive.length > 0, 'the fixture for this rule must exist, or the rule is untested');
  for (const e of offensive) assert.equal(e.advisory, 'authorized-use-only', `${e.id}: must warn that use needs permission`);
  for (const e of CATALOG.entries) {
    if (e.advisory !== undefined) assert.equal(e.advisory, 'authorized-use-only', `${e.id}: unknown advisory ${e.advisory}`);
  }
});

test('t-762 R2: the digest is the same whatever separator the paths arrive with (Ryan M2)', () => {
  // Ryan's exact pair, kept as the fixture because the two names are chosen to sort DIFFERENTLY under the two
  // separators: 'a\\x.md' sorts after 'aZ.md' (0x5C > 0x5A) while 'a/x.md' sorts before it (0x2F < 0x5A). Sorting the
  // raw paths and normalising later therefore fed the hash a different byte stream for the same files.
  const posix = S.skillTreeDigest([{ path: 'a/x.md', content: 'x' }, { path: 'aZ.md', content: 'z' }]);
  const native = S.skillTreeDigest([{ path: 'a\\x.md', content: 'x' }, { path: 'aZ.md', content: 'z' }]);
  assert.equal(native, posix, 'the same tree must hash the same however its separators arrived');
  assert.equal(posix, '00024af7de4fead8394a9a36c37b7bfbc2f97a67b889b5d6d3bbc6a0257d7208',
    'pinned to the value Ryan computed independently in review: if this moves, every shipped sha256 moved with it');
});

test('t-762 R2: the digest refuses the inputs that would make its stream ambiguous, rather than hashing them anyway', () => {
  assert.throws(() => S.skillTreeDigest([{ path: 'a\u0000b.md', content: 'x' }]), /NUL/,
    'NUL is the separator between path and hash: a path containing one could forge a different tree with the same stream');
  assert.throws(() => S.skillTreeDigest([{ path: 'a/x.md', content: 'x' }, { path: 'a\\x.md', content: 'y' }]), /same once canonicalised/,
    'two paths that differ only by separator are one file after canonicalisation, and their contents disagree');
  assert.throws(() => S.skillTreeDigest([{ path: '/', content: 'x' }]), /may not be empty/);
});

test('t-762: the digest is order-independent, and notices an edited file AND a renamed one', () => {
  const tree = [{ path: 'SKILL.md', content: 'a' }, { path: 'refs/one.md', content: 'b' }];
  const base = S.skillTreeDigest(tree);
  assert.equal(S.skillTreeDigest([...tree].reverse()), base, 'the order the files arrive in must not change the digest');
  assert.notEqual(S.skillTreeDigest([{ path: 'SKILL.md', content: 'a' }, { path: 'refs/one.md', content: 'B' }]), base, 'an edited file must change it');
  assert.notEqual(S.skillTreeDigest([{ path: 'SKILL.md', content: 'a' }, { path: 'refs/two.md', content: 'b' }]), base, 'a RENAMED file must change it: hashing content alone would miss this');
  assert.equal(S.skillTreeDigest([{ path: 'SKILL.md', content: Buffer.from('a') }, ...tree.slice(1)]), base, 'a Buffer and its string must hash the same');
});

test('t-762 control: the validator refuses each malformed shape ON ITS OWN, and accepts the untouched one', () => {
  const clone = () => JSON.parse(RAW);
  const reasons = (doc) => {
    const v = S.validateSkillCatalog(doc);
    return v.ok ? null : v.errors.join('\n');
  };
  // A gate that only reports its successful probes is not showing its error rate: the PASS case is a member here.
  assert.equal(reasons(clone()), null, 'PASS case: the real catalog must validate, or every red below proves nothing');
  const members = [
    ['a branch where a commit belongs', (d) => { d.entries[0].sha = 'main'; }, /full 40-hex commit SHA/],
    // Ryan's M1, the one the first version certified green: `repo` carried a path, so origin and licenseUrl were
    // rebuilt consistently from it and every string agreed with every other string — while the REAL parser read
    // ref='main' off that origin. Both halves of the fix get their own member below.
    ['a repo field carrying a path (M1)', (d) => { const e = d.entries[0]; e.repo = 'owner/repo/tree/main'; e.origin = `https://github.com/${e.repo}/tree/${e.sha}`; e.licenseUrl = `https://github.com/${e.repo}/blob/${e.sha}/LICENSE`; e.path = ''; }, /repo must be exactly owner\/repo/],
    ['a path with dot-segments (M1)', (d) => { const e = d.entries[0]; e.path = '../../outside'; e.origin = `https://github.com/${e.repo}/tree/${e.sha}/${e.path}`; }, /path must be a clean relative folder/],
    ['an origin the INSTALLER would read as a branch, with a valid sha beside it (M1)', (d) => { const e = d.entries[0]; e.origin = `https://github.com/${e.repo}/tree/main`; e.path = ''; }, /would fetch ref "main", not the pinned sha/],
    ['an origin the installer reads from another repo (M1)', (d) => { const e = d.entries[0]; e.origin = `https://github.com/someone/else/tree/${e.sha}`; e.path = ''; }, /the installer reads someone\/else from origin/],
    ['an origin decorated with a fragment the parser forgives', (d) => { d.entries[0].origin += '#readme'; }, /origin must be exactly the pinned tree URL/],
    ['a short sha256', (d) => { d.entries[0].sha256 = 'abc'; }, /sha256 must be 64 hex/],
    ['a duplicate id', (d) => { d.entries[1].id = d.entries[0].id; }, /duplicate id/],
    // (R1 had one member here that changed the repo AND the ref at once. It is gone, not weakened: the two members
    // above replace it with one of each, because a member that breaks two rules cannot show which rule caught it.)
    ['a licence link left on a branch', (d) => { d.entries[0].licenseUrl = `https://github.com/${d.entries[0].repo}/blob/main/LICENSE`; }, /licenseUrl must point at the LICENSE at that same pinned sha/],
    ['a delivery mode nobody implements', (d) => { d.entries[0].delivery = 'magic'; }, /delivery must be/],
    ['an advisory nobody renders', (d) => { d.entries[0].advisory = 'scary'; }, /advisory, when present/],
    ['a missing licence', (d) => { delete d.entries[0].license; }, /license must be a non-empty string/],
    ['bytes that are not a count', (d) => { d.entries[0].bytes = -1; }, /bytes must be a positive integer/],
    ['a schemaVersion from the future', (d) => { d.schemaVersion = 2; }, /schemaVersion must be 1/],
    // t-762 B5 members, one per new rule.
    ['an unknown kind', (d) => { d.entries[0].kind = 'plugin'; }, /kind must be 'skill' or 'app'/],
    ['an unlicensed entry with no note', (d) => { const e = d.entries.find((x) => x.license === 'NONE'); delete e.licenseNote; }, /demands a non-empty licenseNote/],
    ['a NOASSERTION entry with no note', (d) => { const e = d.entries.find((x) => x.license === 'NOASSERTION'); delete e.licenseNote; }, /demands a non-empty licenseNote/],
    ['a licensed entry with no licenseUrl', (d) => { delete d.entries[0].licenseUrl; }, /licenseUrl is required unless/],
    ['an unlicensed entry that invents a licenseUrl', (d) => { const e = d.entries.find((x) => x.license === 'NONE'); e.licenseUrl = `https://github.com/${e.repo}/blob/${e.sha}/LICENSE`; }, /no LICENSE file, so there is no licenseUrl/],
    ['an app carrying a digest nobody checks', (d) => { const e = d.entries.find((x) => x.kind === 'app'); e.sha256 = 'a'.repeat(64); }, /must not carry sha256/],
    ['an app promised as vendored', (d) => { const e = d.entries.find((x) => x.kind === 'app'); e.delivery = 'vendored'; }, /must be delivery 'on-demand'/],
    ['a skill with no digest', (d) => { const e = d.entries.find((x) => x.kind === 'skill'); delete e.sha256; }, /sha256 must be 64 hex/],
    ['entries that are not a list', (d) => { d.entries = {}; }, /entries must be an array/],
  ];
  for (const [what, mutate, expected] of members) {
    const doc = clone();
    mutate(doc);
    const got = reasons(doc);
    assert.ok(got, `the validator must refuse ${what}`);
    assert.match(got, expected, `refusing ${what}, it must say WHICH rule broke`);
  }
});

test('t-762 B5: every vendored tree on disk hashes to the sha256 its catalog entry pins', () => {
  // The whole point of the digest. Without this the sha256 column is a number nobody ever checks against the bytes we
  // actually ship, and a vendored copy could drift from the commit it claims with nothing saying so.
  const vendor = path.join(ROOT, 'resources', 'skill-vendor');
  const skills = CATALOG.entries.filter((e) => e.kind === 'skill');
  assert.ok(skills.length > 0, 'the fixture for this rule must exist');
  for (const e of skills) {
    const dir = path.join(vendor, e.id);
    assert.ok(fs.existsSync(dir), `${e.id}: the catalog offers it but resources/skill-vendor has no copy`);
    const files = [];
    (function walk(d, rel) {
      for (const n of fs.readdirSync(d).sort()) {
        const full = path.join(d, n), r = rel ? `${rel}/${n}` : n;
        if (fs.statSync(full).isDirectory()) walk(full, r);
        else files.push({ path: r, content: fs.readFileSync(full) });
      }
    })(dir, '');
    assert.equal(files.length, e.files, `${e.id}: ${files.length} files on disk, catalog says ${e.files}`);
    assert.equal(files.reduce((n, f) => n + f.content.length, 0), e.bytes, `${e.id}: byte count disagrees with the catalog`);
    assert.equal(S.skillTreeDigest(files), e.sha256, `${e.id}: what we ship is NOT the tree this entry pins`);
  }
});

test('t-762 B5: the vendored copies ship INERT — not one of them is under resources/skills, which is copied into every agent', () => {
  // resources/skills is the bundled set: copyBundledSkills() (src/main/hive.ts) copies that whole tree into every
  // agent on every spawn, so anything placed there is ON by default. The catalog promises the opposite.
  const bundled = new Set(fs.readdirSync(path.join(ROOT, 'resources', 'skills')));
  for (const e of CATALOG.entries) {
    assert.equal(bundled.has(e.id), false, `${e.id} must not be in resources/skills: that directory is ON by default`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'resources', 'skill-vendor')), 'the inert directory must exist');
});

test('t-762 B5: an entry with no licence, or a licence nobody recognises, cannot ship without saying so in words', () => {
  for (const e of CATALOG.entries) {
    if (e.license === 'NONE' || e.license === 'NOASSERTION') {
      assert.ok(e.licenseNote && e.licenseNote.trim(), `${e.id}: ${e.license} needs a licenseNote`);
    }
    if (e.license === 'NONE') assert.equal(e.licenseUrl, undefined, `${e.id}: no LICENSE file means no licenseUrl`);
  }
  const karpathy = CATALOG.entries.find((e) => e.repo === 'multica-ai/andrej-karpathy-skills');
  assert.ok(karpathy, 'the unlicensed entry is the fixture for this rule');
  assert.equal(karpathy.license, 'NONE');
  assert.match(karpathy.licenseNote, /all rights are reserved/i, 'the note must say what having no licence means');
  assert.match(karpathy.licenseNote, /decision of the operator/i, 'and that it is here by a decision, not by a licence review');
});

test('t-762 B5: an app is pinned and named but never promised as installable, and its full licence ships with it', () => {
  const apps = CATALOG.entries.filter((e) => e.kind === 'app');
  assert.ok(apps.length > 0, 'the fixture for this rule must exist');
  for (const e of apps) {
    assert.equal(e.delivery, 'on-demand');
    for (const k of ['sha256', 'bytes', 'files']) {
      assert.equal(e[k], undefined, `${e.id}: an app carries no ${k} — nothing installs it, so nothing would verify it`);
    }
    assert.ok(e.licenseNote && e.licenseNote.trim(), `${e.id}: a non-OSI licence must be explained`);
    const lic = path.join(ROOT, 'resources', 'skill-vendor', '_licenses', `${e.id}.LICENSE`);
    assert.ok(fs.existsSync(lic), `${e.id}: its full licence text must ship (${lic})`);
    assert.ok(fs.statSync(lic).size > 1000, `${e.id}: the shipped licence looks truncated`);
  }
});

test('t-762 B5: offensive-security entries all carry the authorization advisory', () => {
  const offensive = CATALOG.entries.filter((e) => e.category === 'security' && /strix|HackGpt/i.test(e.repo));
  assert.ok(offensive.length > 0);
  for (const e of offensive) assert.equal(e.advisory, 'authorized-use-only', `${e.id}: using it against systems needs permission`);
});

test('t-762 B5 R2: the vendored dir is PACKAGED and RESOLVED, not just present in the repo', () => {
  // R1 shipped the files into the repo and stopped there: electron-builder never copied resources/skill-vendor, so in
  // a real AppImage the catalog would have listed 47 skills and shipped none of their bytes. Two halves have to hold,
  // and they fail independently, so they are asserted independently.
  const yml = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
  assert.match(yml, /- from: resources\/skill-vendor\n\s+to: skill-vendor/,
    'electron-builder must copy resources/skill-vendor into the package, or the vendored bytes never leave the repo');
  assert.match(yml, /- from: resources\/skill-catalog\.json\n\s+to: skill-catalog\.json/,
    'and the catalog that names them');

  const index = fs.readFileSync(path.join(ROOT, 'src', 'main', 'index.ts'), 'utf8');
  for (const [fn, packed, dev] of [
    ['skillVendorResourceDir', "join(process.resourcesPath, 'skill-vendor')", "'resources', 'skill-vendor'"],
    ['skillCatalogPath', "join(process.resourcesPath, 'skill-catalog.json')", "'resources', 'skill-catalog.json'"],
  ]) {
    const body = index.slice(index.indexOf(`function ${fn}()`), index.indexOf(`function ${fn}()`) + 400);
    assert.ok(body.includes(packed), `${fn} must resolve to the PACKAGED copy (${packed})`);
    assert.ok(body.includes(dev), `${fn} must resolve to the repo copy in dev (${dev})`);
  }
});

test('t-762 B5 R2: against a real packaged tree, a catalog id is actually there (skipped unless one is given)', (t) => {
  // The two assertions above check the INSTRUCTION and the RESOLVER; only this one checks the RESULT. It needs a
  // packaged resources dir, which a unit run has no business building, so it is opt-in via MSPC_PACKAGED_RESOURCES
  // (the release path and a gate can point it at one). Skipping is honest; pretending the YAML proves the package
  // would not be.
  const res = process.env.MSPC_PACKAGED_RESOURCES;
  if (!res) { t.skip('set MSPC_PACKAGED_RESOURCES=<packaged resources dir> to check the real package'); return; }
  assert.ok(fs.existsSync(path.join(res, 'skill-catalog.json')), 'the package must carry the catalog too');
  // Presence is the weak half. What matters is that the packaged bytes are STILL the tree the catalog pins: packaging
  // copies, and a copy that rewrote a line ending or dropped a file would be invisible to an existence check.
  for (const e of CATALOG.entries.filter((x) => x.kind === 'skill')) {
    const dir = path.join(res, 'skill-vendor', e.id);
    assert.ok(fs.existsSync(dir), `${e.id}: the catalog offers it but the PACKAGE has no ${dir}`);
    const files = [];
    (function walk(d, rel) {
      for (const n of fs.readdirSync(d).sort()) {
        const full = path.join(d, n), r = rel ? `${rel}/${n}` : n;
        if (fs.statSync(full).isDirectory()) walk(full, r);
        else files.push({ path: r, content: fs.readFileSync(full) });
      }
    })(dir, '');
    assert.equal(S.skillTreeDigest(files), e.sha256, `${e.id}: the PACKAGED copy is not the tree this entry pins`);
  }
});

test('t-762: the header of skills.ts no longer claims the file installs nothing (t-677 debt, ratcheted)', () => {
  const header = SKILLS_TS.slice(0, SKILLS_TS.indexOf('*/') + 2);
  assert.doesNotMatch(header, /Nothing here installs anything/,
    'that sentence stopped being true when installSkill landed; it must not come back without the code changing too');
  assert.ok(/export async function installSkill/.test(SKILLS_TS), 'the sentence above is only wrong while installSkill exists — if it is gone, revisit this test');
  assert.match(header, /it does not install/i, 'the header must still say what the catalog does NOT do: offering is not installing');
  assert.match(header, /decision stays with the user/, 'and must keep the rule the old sentence got right');
});

/** The licence text that applies to an entry is a property of the REPO it came from, not of the entry:
 *  25 of these entries are one repo under one commit. Deriving the file name from `repo` is what makes
 *  this rule survive the next entry — a work from a repo nobody has vendored yet has no file, and says so. */
const licenseFileFor = (e) => `${e.repo.replace(/\//g, '.').toLowerCase()}.LICENSE`;
const LICENSE_DIR = path.join(ROOT, 'resources', 'skill-vendor', '_licenses');

/** Pure, so the control below can ask what happens when a given file is NOT there without deleting
 *  anything from the working tree. `has(name)` answers for the directory. */
function worksMissingALicence(entries, has) {
  const missing = new Set();
  for (const e of entries) {
    if (e.license === 'NONE') continue;          // nothing upstream to ship; licenseNote carries it
    if (!has(licenseFileFor(e))) missing.add(e.repo);
  }
  return [...missing].sort();
}

test('t-762 B5 R3: every work we name ships its own licence text, not only the one the card named', () => {
  // The B5 rule above ran over kind:'app' only — one entry, HackGpt, which is the case the instruction
  // named out loud. It was green while the package carried NO licence for any of the 47 vendored skills.
  // A test scoped to the example in the instruction can only ever confirm the example.
  const need = CATALOG.entries.filter((e) => e.license !== 'NONE');
  assert.ok(need.length > 40, 'the fixture for this rule must be the real catalog, not a corner of it');
  const missing = worksMissingALicence(need, (n) => fs.existsSync(path.join(LICENSE_DIR, n)));
  assert.deepEqual(missing, [], `these repos are shipped with no licence text: ${missing.join(', ')}`);
  for (const e of need) {
    const f = path.join(LICENSE_DIR, licenseFileFor(e));
    assert.ok(fs.statSync(f).size > 500, `${e.id}: ${licenseFileFor(e)} looks truncated`);
  }
});

test('t-762 B5 R3: the rule refuses EACH missing licence on its own, and passes when they are all there', () => {
  const need = CATALOG.entries.filter((e) => e.license !== 'NONE');
  const expected = [...new Set(need.map(licenseFileFor))];
  assert.ok(expected.length >= 5, 'a control over one file would not show the rule is per-repo');
  // Kelly's rule: a set-guard has to fire for each member ALONE, or it is one member's guard wearing a set.
  for (const name of expected) {
    const missing = worksMissingALicence(need, (n) => n !== name);
    assert.equal(missing.length, 1, `removing ${name} alone should name exactly one repo, got ${missing.join(', ')}`);
    assert.equal(licenseFileFor({ repo: missing[0] }), name, `removing ${name} named the wrong repo (${missing[0]})`);
  }
  // …and the PASS case, or a rule that reported everything missing would look identical to a strict one.
  assert.deepEqual(worksMissingALicence(need, () => true), [], 'with every file present the rule must be silent');
});

test('t-762 B5 R3: a NONE entry is the deliberate exception and says so in words', () => {
  const none = CATALOG.entries.filter((e) => e.license === 'NONE');
  assert.equal(none.length, 1, 'the exception is meant to be rare enough to name');
  for (const e of none) {
    assert.ok(e.licenseNote && e.licenseNote.trim(), `${e.id}: no LICENSE upstream means the note IS the disclosure`);
    assert.equal(fs.existsSync(path.join(LICENSE_DIR, licenseFileFor(e))), false,
      `${e.id}: license NONE must not ship a licence we invented for it`);
  }
});

/** Pinned so a silent edit to a shipped licence is a red test and not a diff nobody reads. Each hash is the
 *  blob at the commit the catalog pins, taken with `git show <sha>:LICENSE`. */
const LICENSE_SHA256 = {
  'addyosmani.agent-skills.LICENSE':        '6f202f8bd568cd730dbb2b0d1f8e243bc74c2fa1f64dbce9b2c7ea08bd5c9fd7',
  'affaan-m.ecc.LICENSE':                   '326146379f01bb137c0a5d3c54770c1aa31076705c8b88a7f6b26a460f6221b2',
  'cloudflare.security-audit-skill.LICENSE':'e598e694aa506650c7192d5ea3be0e50aca0d356ea00551c53429f0b01eb6391',
  'nidhinjs.prompt-master.LICENSE':         '29e8ba0b54274eaa92b7cb074fe1765ba7b83993e0d2605e5308c6972a47daa7',
  'usestrix.strix.LICENSE':                 '7db9697134251e314bd8d39257fe170c98b3e2ad9b2ed67e97acaf9613e7b9e3'
};

test('t-762 B5 R3: the shipped licence texts are the upstream bytes at the pinned commit', () => {
  const crypto = require('node:crypto');
  for (const [name, want] of Object.entries(LICENSE_SHA256)) {
    const got = crypto.createHash('sha256').update(fs.readFileSync(path.join(LICENSE_DIR, name))).digest('hex');
    assert.equal(got, want, `${name}: not the text upstream published at the commit this catalog pins`);
  }
});

test('t-762 B5 R3: the licences are in the PACKAGE, not only in the repo', (t) => {
  const res = process.env.MSPC_PACKAGED_RESOURCES;
  if (!res) { t.skip('set MSPC_PACKAGED_RESOURCES=<packaged resources dir> to check the real package'); return; }
  const packaged = path.join(res, 'skill-vendor', '_licenses');
  const need = CATALOG.entries.filter((e) => e.license !== 'NONE');
  const missing = worksMissingALicence(need, (n) => fs.existsSync(path.join(packaged, n)));
  assert.deepEqual(missing, [], `shipped in the repo but not in the PACKAGE: ${missing.join(', ')}`);
  // Presence is the weak half again: a copy is what packaging does, so compare the bytes.
  for (const name of new Set(need.map(licenseFileFor))) {
    assert.deepEqual(fs.readFileSync(path.join(packaged, name)), fs.readFileSync(path.join(LICENSE_DIR, name)),
      `${name}: the packaged licence is not the one in the repo`);
  }
});

/** t-762 B6: olmocr is an APPLICATION with a real cost, disclosed before the user goes and gets it.
 *
 *  This block exists because of a mistake it would have shipped. The first draft of the entry was going to say
 *  16.6 GB, taken from our own Phase A report. Upstream's README at the pinned commit says `30GB of free disk
 *  space` — the earlier figure was the model weights, not the disk the user needs, and a preflight built on it
 *  would have told somebody with 20 GB free that they had room. So the schema refuses a size without a pinned
 *  source, and these tests check the refusal, not just the happy value. */
const OLMOCR = CATALOG.entries.find((e) => e.id === 'allenai.olmocr');

test('t-762 B6: olmocr is pinned as an app, and nothing in this product installs it', () => {
  assert.ok(OLMOCR, 'the catalog must carry the entry these rules are about');
  assert.equal(OLMOCR.kind, 'app');
  assert.equal(OLMOCR.delivery, 'on-demand');
  for (const k of ['sha256', 'bytes', 'files']) {
    assert.equal(OLMOCR[k], undefined, `${k} would promise a verification nothing performs`);
  }
  assert.match(OLMOCR.licenseNote, /you install and run it yourself/i, 'the note must say who does the installing');
});

test('t-762 B6: the footprint states the cost WITH the place it came from, pinned', () => {
  const f = OLMOCR.footprint;
  assert.ok(f, 'an on-demand app with a 30 GB requirement must declare it');
  assert.equal(f.diskBytes, 30 * 1024 ** 3, 'upstream says 30GB of free disk space');
  assert.equal(f.gpuBytes, 12 * 1024 ** 3, 'upstream says at least 12 GB of GPU RAM');
  // The citation is a permalink: a source on a branch would keep resolving after upstream edits the number.
  assert.ok(f.source.includes(OLMOCR.sha), 'the source must be pinned to this entry’s own commit');
  assert.match(f.quote, /30GB of free disk space/, 'the quote carries upstream’s own words, not a paraphrase');
  // The figure we show and the words we quote have to agree, or one of them is decoration.
  assert.match(f.quote, /12 GB of GPU RAM/);
  assert.ok(Array.isArray(f.requires) && f.requires.some((r) => /NVIDIA/i.test(r)),
    'a GPU nobody has is a bigger barrier than a size, so it is disclosed too');
});

test('t-762 B6: the validator REFUSES a figure without a pinned source — each way, on its own', () => {
  const base = JSON.parse(JSON.stringify(CATALOG));
  const at = base.entries.findIndex((e) => e.id === 'allenai.olmocr');
  const withFootprint = (patch) => {
    const c = JSON.parse(JSON.stringify(base));
    if (patch === null) delete c.entries[at].footprint;
    else Object.assign(c.entries[at].footprint, patch);
    return S.validateSkillCatalog(c);
  };
  const refuses = (patch, re, why) => {
    const v = withFootprint(patch);
    assert.equal(v.ok, false, `should have been refused: ${why}`);
    assert.ok(v.errors.some((e) => re.test(e)), `${why} — got:\n  ${v.errors.join('\n  ')}`);
  };
  refuses({ source: undefined }, /footprint\.source is required/, 'a size the user cannot check');
  refuses({ source: 'https://github.com/allenai/olmocr/blob/main/README.md' }, /must be pinned to this entry's commit/, 'a source on a branch drifts');
  refuses({ quote: '' }, /footprint\.quote is required/, 'a paraphrase can drift from its source');
  refuses({ diskBytes: 0 }, /diskBytes must be a positive integer/, 'a zero cost is not a cost');
  refuses({ diskBytes: 1.5 }, /diskBytes must be a positive integer/, 'bytes are whole');
  refuses({ gpuBytes: -1 }, /gpuBytes, when present/, 'negative GPU memory');
  refuses({ requires: ['  '] }, /requires, when present/, 'a blank requirement says nothing');
  // …and the PASS case: the shipped entry, untouched, is accepted. Without it a validator that refused
  // everything would look exactly like one that refuses the right things.
  const ok = S.validateSkillCatalog(base);
  assert.equal(ok.ok, true, ok.ok ? '' : `the shipped catalog must pass:\n  ${ok.errors.join('\n  ')}`);
});

test('t-762 B6: a footprint on a vendored SKILL is refused (its cost is measured, not declared)', () => {
  const c = JSON.parse(JSON.stringify(CATALOG));
  const skill = c.entries.find((e) => e.kind === 'skill');
  skill.footprint = { diskBytes: 1024, source: `x${skill.sha}x`, quote: 'q' };
  const v = S.validateSkillCatalog(c);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => /only an app entry carries a footprint/.test(e)), v.errors.join('; '));
});

test('t-762 B6: the disk preflight answers ok / short / unknown, and never invents a pass', () => {
  const need = 30 * 1024 ** 3;
  assert.deepEqual(S.diskPreflight(need, need), { state: 'ok', free: need }, 'exactly enough is enough');
  assert.deepEqual(S.diskPreflight(need, need + 1), { state: 'ok', free: need + 1 });
  const short = S.diskPreflight(need, 20 * 1024 ** 3);
  assert.equal(short.state, 'short');
  assert.equal(short.shortfall, 10 * 1024 ** 3, 'the shortfall is what to free, not a yes/no');
  // A machine that cannot answer is NOT a machine with room. This is the case the card is about: the 16.6 GB
  // figure would have made 20 GB free look sufficient, and a preflight that guesses is worse than none.
  for (const bad of [null, NaN, Infinity, -1]) {
    assert.deepEqual(S.diskPreflight(need, bad), { state: 'unknown' }, `${String(bad)} must not read as room`);
  }
});

test('t-762 B6: humanBytes prints what upstream and the disk both mean', () => {
  assert.equal(S.humanBytes(30 * 1024 ** 3), '30 GB');
  assert.equal(S.humanBytes(12 * 1024 ** 3), '12 GB');
  assert.equal(S.humanBytes(1536 * 1024 ** 2), '1.5 GB');
  assert.equal(S.humanBytes(512 * 1024), '512 KB');
  assert.equal(S.humanBytes(0), '0 B');
  assert.equal(S.humanBytes(-1), '', 'a negative size is not a size');
});

test('t-762 B6: installing an app is refused by NAME, not by a missing digest', async () => {
  const r = await S.installCuratedSkill('allenai.olmocr', CATALOG_PATH, {
    getText: async () => { throw new Error('the refusal must come BEFORE anything is fetched'); },
    getBuffer: async () => { throw new Error('the refusal must come BEFORE anything is fetched'); }
  });
  assert.equal(r.ok, false);
  assert.equal(r.unsupported, true, 'not installable is a different answer from install failed');
  assert.match(r.error, /is an application, not an installable skill/);
  assert.doesNotMatch(r.error, /sha256/, 'the old message named a missing digest, which is not why this is refused');
});

test('t-762 B6 R2 (Ryan): a source is a PERMALINK, not a string that happens to contain the sha', () => {
  const E = OLMOCR, R = E.repo, SHA = E.sha;
  // R1 asked `source.includes(sha)`. These three passed it, and the second is the one that matters: a BRANCH url
  // wearing the sha as a fragment keeps resolving after upstream edits the number, which is the whole thing the
  // rule exists to refuse. Each shape is refused on its own, with a message that names what is wrong with IT.
  const bad = [
    [SHA, /must be a URL/, 'a bare sha is not a citation'],
    [`https://github.com/allenai/olmocr/blob/main/README.md#${SHA}`, /must be pinned to this entry's commit/, 'a branch url with the sha as a fragment'],
    [`https://example.invalid/${SHA}`, /must live on github\.com/, 'any host at all'],
    [`http://github.com/allenai/olmocr/blob/${SHA}/README.md`, /must be https/, 'plaintext http'],
    [`https://github.com/allenai/OTHER/blob/${SHA}/README.md`, /must point at allenai\/olmocr/, 'the right commit in the wrong repo'],
    [`https://github.com/allenai/olmocr/tree/${SHA}/README.md`, /must be a \/blob\/ link/, 'a tree link names no file'],
    [`https://github.com/allenai/olmocr/blob/${SHA}`, /must name the file/, 'the commit without the file'],
    [`https://github.com/allenai/olmocr/blob/${SHA.slice(0, 7)}/README.md`, /must be pinned to this entry's commit/, 'a short sha is not the pin']
  ];
  for (const [src, re, why] of bad) {
    const r = S.pinnedSourceRefusal(R, SHA, src);
    assert.ok(r, `should have been refused (${why}): ${src}`);
    assert.match(r, re, `${why} — the refusal must name its own cause, got: ${r}`);
  }
  // The PASS case, without which a function that refused everything would look identical to a correct one.
  assert.equal(S.pinnedSourceRefusal(R, SHA, E.footprint.source), null, 'the shipped source must be accepted');
  // …and a fragment is fine when the PATH pins: it points at the line the quote came from.
  assert.equal(S.pinnedSourceRefusal(R, SHA, `${E.footprint.source}#L221`), null, 'a line anchor is not a defect');
});

test('t-762 B6 R2: the validator uses that rule, so a branch-with-fragment cannot reach the catalog', () => {
  const c = JSON.parse(JSON.stringify(CATALOG));
  const e = c.entries.find((x) => x.id === 'allenai.olmocr');
  e.footprint.source = `https://github.com/allenai/olmocr/blob/main/README.md#${e.sha}`;
  const v = S.validateSkillCatalog(c);
  assert.equal(v.ok, false, 'R1 accepted exactly this');
  assert.ok(v.errors.some((m) => /footprint\.source must be pinned to this entry's commit/.test(m)), v.errors.join('; '));
});

test('t-762 B6 R2 (Ryan, LOW): the GB in the quote is upstream’s word, the unit is OUR declared choice', () => {
  // Upstream writes "30GB" and never says which. Reading it as binary asks for MORE room than decimal
  // (32,212,254,720 vs 30,000,000,000), which is the safe direction for a preflight, and it is what the disk
  // reports — so the number we show matches the words we quote instead of differing by 2.2 GB in silence.
  assert.equal(OLMOCR.footprint.diskBytes, 30 * 1024 ** 3);
  assert.ok(OLMOCR.footprint.diskBytes > 30e9, 'the binary reading must be the larger one, or it is not conservative');
  assert.equal(S.humanBytes(OLMOCR.footprint.diskBytes), '30 GB', 'what we display has to read like what upstream wrote');
  assert.match(OLMOCR.footprint.quote, /30GB/, 'and the exact words stay, so the unit is visibly our call');
});

/** t-762 B6 (god's scope ruling): the disclosure has to REACH the user. A footprint with no consumer discloses
 *  nothing, so these check the view the UI draws from and the places the component must not quietly drop. */
const SKILLS_TAB = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'src', 'components', 'SkillsTab.tsx'), 'utf8');
const EN = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'src', 'i18n', 'locales', 'en.json'), 'utf8'));

test('t-762 B6: the view carries only apps, each with its own verdict about THIS machine', () => {
  const free = 40 * 1024 ** 3;
  const views = S.onDemandAppViews(CATALOG, free);
  assert.ok(views.length >= 2, 'HackGpt and olmocr are both apps');
  assert.deepEqual(views.map((v) => v.id).sort(), CATALOG.entries.filter((e) => e.kind === 'app').map((e) => e.id).sort());
  const olmo = views.find((v) => v.id === 'allenai.olmocr');
  assert.equal(olmo.disk.state, 'ok', '40 GB free holds a 30 GB requirement');
  assert.equal(olmo.footprint.diskBytes, 30 * 1024 ** 3);
  // An app with no declared footprint has NO verdict — not a passing one. There is no figure to check against.
  const hack = views.find((v) => v.id === 'yashab-cyber.hackgpt');
  assert.equal(hack.footprint, undefined, 'the fixture for "no figure" must exist');
  assert.equal(hack.disk, null, 'no figure means no verdict, not a silent pass');
});

test('t-762 B6: short and unknown are different answers, and neither reads as room', () => {
  const short = S.onDemandAppViews(CATALOG, 20 * 1024 ** 3).find((v) => v.id === 'allenai.olmocr');
  assert.equal(short.disk.state, 'short');
  assert.equal(short.disk.shortfall, 10 * 1024 ** 3, 'the user is told what to free, not just "no"');
  const unknown = S.onDemandAppViews(CATALOG, null).find((v) => v.id === 'allenai.olmocr');
  assert.equal(unknown.disk.state, 'unknown', 'a machine that cannot answer is not a machine with room');
  assert.notEqual(unknown.disk.state, 'ok');
});

test('t-762 B6: the component draws all THREE states, not just the happy one', () => {
  for (const [state, key] of [['ok', 'youHaveFree'], ['short', 'notEnoughSpace'], ['unknown', 'spaceUnknown']]) {
    assert.ok(SKILLS_TAB.includes(`a.disk?.state === '${state}'`), `the UI must handle disk state ${state}`);
    assert.ok(SKILLS_TAB.includes(`skillsTab.${key}`), `state ${state} must say something: skillsTab.${key}`);
  }
  // The shortfall must be SHOWN, or "not enough" leaves the person with nothing to act on.
  assert.match(SKILLS_TAB, /notEnoughSpace',\s*\{\s*short:/, 'the short state must pass the shortfall to the string');
});

test('t-762 B6: the size is never shown bare — its source and upstream’s words travel with it', () => {
  assert.ok(SKILLS_TAB.includes('skillsTab.needsDisk'), 'the size is shown');
  assert.ok(SKILLS_TAB.includes('a.footprint!.source'), 'and the pinned source is one click away');
  assert.ok(SKILLS_TAB.includes('a.footprint.quote'), "and upstream's own words are on screen");
  assert.ok(SKILLS_TAB.includes('skillsTab.requiresLabel'), 'the GPU requirement no size captures is shown too');
  // The row must say who installs it: this product pins and describes, it does not fetch.
  assert.ok(SKILLS_TAB.includes('skillsTab.installedByYou'));
  assert.ok(SKILLS_TAB.includes('skillsTab.onDemandAppsHint'));
});

test('t-762 B6: every string the block draws exists in English', () => {
  const used = [...SKILLS_TAB.matchAll(/t\('skillsTab\.(onDemandApps|onDemandAppsHint|needsDisk|youHaveFree|notEnoughSpace|spaceUnknown|requiresLabel|sizeSource|installedByYou)'/g)]
    .map((m) => m[1]);
  assert.equal(new Set(used).size, 9, `the block must use all nine keys, saw ${new Set(used).size}`);
  for (const k of new Set(used)) {
    assert.ok(EN.skillsTab[k] && EN.skillsTab[k].trim(), `skillsTab.${k} is missing from en.json`);
  }
});

test('t-762 B6 control: a block that shows the size without its source fails the rule above', () => {
  // Without this, the check "the source is one click away" would pass on any file that merely mentioned it.
  const stripped = SKILLS_TAB.replace(/a\.footprint!\.source/g, 'NOTHING').replace(/a\.footprint\.quote/g, 'NOTHING');
  assert.ok(stripped.includes('skillsTab.needsDisk'), 'the mutant still shows a size');
  assert.equal(stripped.includes('a.footprint!.source'), false, 'and the mutant lost its citation');
  assert.equal(stripped.includes('a.footprint.quote'), false, 'and lost the quote');
});
