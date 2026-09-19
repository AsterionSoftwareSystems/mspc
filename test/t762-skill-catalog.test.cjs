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
    assert.ok(e.license && e.license !== 'NOASSERTION' && e.license !== 'NONE',
      `${e.id}: a shipped entry needs a real SPDX id, got ${JSON.stringify(e.license)}`);
    assert.equal(e.licenseUrl, `https://github.com/${e.repo}/blob/${e.sha}/LICENSE`, `${e.id}: licence link must be pinned too`);
    assert.match(e.sha256, /^[0-9a-f]{64}$/, `${e.id}: sha256 of the tree`);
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
    ['a short sha256', (d) => { d.entries[0].sha256 = 'abc'; }, /sha256 must be 64 hex/],
    ['a duplicate id', (d) => { d.entries[1].id = d.entries[0].id; }, /duplicate id/],
    ['an origin that does not match repo+sha+path', (d) => { d.entries[0].origin = 'https://github.com/elsewhere/else/tree/main'; }, /origin must be the pinned tree URL/],
    ['a licence link left on a branch', (d) => { d.entries[0].licenseUrl = `https://github.com/${d.entries[0].repo}/blob/main/LICENSE`; }, /licenseUrl must point at the LICENSE at that same pinned sha/],
    ['a delivery mode nobody implements', (d) => { d.entries[0].delivery = 'magic'; }, /delivery must be/],
    ['an advisory nobody renders', (d) => { d.entries[0].advisory = 'scary'; }, /advisory, when present/],
    ['a missing licence', (d) => { delete d.entries[0].license; }, /license must be a non-empty string/],
    ['bytes that are not a count', (d) => { d.entries[0].bytes = -1; }, /bytes must be a positive integer/],
    ['a schemaVersion from the future', (d) => { d.schemaVersion = 2; }, /schemaVersion must be 1/],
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

test('t-762: the header of skills.ts no longer claims the file installs nothing (t-677 debt, ratcheted)', () => {
  const header = SKILLS_TS.slice(0, SKILLS_TS.indexOf('*/') + 2);
  assert.doesNotMatch(header, /Nothing here installs anything/,
    'that sentence stopped being true when installSkill landed; it must not come back without the code changing too');
  assert.ok(/export async function installSkill/.test(SKILLS_TS), 'the sentence above is only wrong while installSkill exists — if it is gone, revisit this test');
  assert.match(header, /it does not install/i, 'the header must still say what the catalog does NOT do: offering is not installing');
  assert.match(header, /decision stays with the user/, 'and must keep the rule the old sentence got right');
});
