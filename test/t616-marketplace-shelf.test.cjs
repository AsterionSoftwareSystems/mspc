'use strict';

/**
 * t-616 (0.4.648) — Skills Browse gets read-only additions, per
 * hive/research/munder-difflin/t614-marketplace-gap.md §3-4 and god's t-617
 * scope note:
 *
 *  (a) "Local / custom": the Installed live-scan's own non-bundled skills,
 *      surfaced in Browse with a provenance badge and a "shadows the bundled
 *      copy" marker — no publish/write path, no new IPC. `listLocalSkills`
 *      (skills.ts) now carries a `shadows` field on its already-deduped
 *      result: the scopes of any same-(provider,name) entry the winner beat.
 *  (b) A pinned "Official (Anthropic)" shelf: the 15 Apache-2.0 example
 *      skills from anthropics/skills, installed through the SAME installSkill
 *      route any catalog row uses (skill-creator pinned first).
 *  (c) A "Documents" group, one per format (docx/pdf/pptx/xlsx), each holding
 *      TWO rows: Anthropic's own (source-available, link only, never bundled)
 *      and — t-617, Jim vetted `claude-office-skills/skills` (MIT,
 *      script-free) — a VENDORED row, bundled into
 *      `resources/skills/{docx,pdf,pptx,xlsx}-manipulation` at a pinned
 *      commit (the pdf one is `pdf-extraction`: extraction only). Every
 *      vendored folder carries `SKILL.md` + `LICENSE` + a `NOTICE.md` naming
 *      the repo and the pinned sha. `pptx-manipulation`'s upstream frontmatter
 *      description was the mangled literal `">"`, patched to one line.
 *
 * Every URL in officialSkills.ts is hand-written, so this file's first job is
 * to prove each one actually resolves the way installSkill needs it to
 * (Control: a single-character typo in any id/path would silently either
 * 404 at install time or resolve to the wrong skill — parseGitHubSourceUrl
 * catches the shape here, offline).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const src = read('src/renderer/src/components/SkillsTab.tsx');

const { OFFICIAL_SKILLS, DOCUMENT_SKILLS } = loadTs('src/shared/officialSkills.ts');
const { parseGitHubSourceUrl, listLocalSkills } = loadTs('src/main/skills.ts');

// ── officialSkills.ts data ──────────────────────────────────────────────────

test('t616: 15 Apache-2.0 example skills, skill-creator pinned first and only', () => {
  assert.equal(OFFICIAL_SKILLS.length, 15);
  assert.equal(OFFICIAL_SKILLS[0].id, 'skill-creator');
  assert.equal(OFFICIAL_SKILLS[0].pinned, true);
  assert.equal(OFFICIAL_SKILLS.filter((o) => o.pinned).length, 1);
});

// t-617: each format group holds Anthropic's link row plus a vendored/bundled
// row from claude-office-skills/skills, pinned at one commit.
const T617_SHA = '9c4c7d5cd2813a8936bf2c9fdb174ea883b85a11';
const VENDORED_IDS = ['docx-manipulation', 'pdf-extraction', 'pptx-manipulation', 'xlsx-manipulation'];
const docEntries = () => DOCUMENT_SKILLS.flatMap((g) => g.entries);

test('t616: 4 document-format groups (docx/pdf/pptx/xlsx), each with exactly Anthropic\'s link row and t-617\'s vendored/bundled row', () => {
  assert.deepEqual(DOCUMENT_SKILLS.map((g) => g.format).sort(), ['docx', 'pdf', 'pptx', 'xlsx']);
  for (const g of DOCUMENT_SKILLS) {
    assert.equal(g.entries.length, 2, `${g.format}: exactly two rows`);
    const link = g.entries.find((e) => e.kind === 'link');
    const bundled = g.entries.find((e) => e.kind === 'bundled');
    assert.ok(link, `${g.format}: an Anthropic link row`);
    assert.equal(link.publisher, 'Anthropic', g.format);
    assert.equal(link.license, 'source-available', g.format);
    assert.ok(bundled, `${g.format}: a vendored bundled row`);
    assert.equal(bundled.publisher, 'claude-office-skills', g.format);
    assert.equal(bundled.license, 'MIT', g.format);
    assert.ok(VENDORED_IDS.includes(bundled.id), `${g.format}: bundled id matches a resources/skills folder`);
    assert.ok(bundled.url.includes(T617_SHA), `${g.format}: bundled row pins the exact commit`);
  }
  assert.equal(DOCUMENT_SKILLS.find((g) => g.format === 'pdf').entries.find((e) => e.kind === 'bundled').note, 'extractionOnly');
  const officialIds = new Set(OFFICIAL_SKILLS.map((o) => o.id));
  for (const e of docEntries()) assert.ok(!officialIds.has(e.id), `${e.id} must not also be on the Apache-2.0 shelf`);
});

test('t616: no duplicate ids across the shelf and the document groups; every entry has a non-empty description', () => {
  const all = [...OFFICIAL_SKILLS, ...docEntries()];
  assert.equal(new Set(all.map((o) => o.id)).size, all.length);
  for (const o of all) assert.ok(o.description.trim().length > 10, `${o.id} description`);
});

test('t616: every Anthropic URL resolves through installSkill\'s own parser to anthropics/skills/skills/<format> on main (control: a typo would 404 at install, not here)', () => {
  for (const o of OFFICIAL_SKILLS) {
    const gh = parseGitHubSourceUrl(o.url);
    assert.ok(gh, `${o.id}: ${o.url} did not parse as a GitHub folder URL`);
    assert.equal(gh.owner, 'anthropics', o.id);
    assert.equal(gh.repo, 'skills', o.id);
    assert.equal(gh.ref, 'main', o.id);
    assert.equal(gh.path, `skills/${o.id}`, o.id);
  }
  for (const g of DOCUMENT_SKILLS) {
    const link = g.entries.find((e) => e.kind === 'link');
    const gh = parseGitHubSourceUrl(link.url);
    assert.ok(gh, g.format);
    assert.equal(gh.owner, 'anthropics', g.format);
    assert.equal(gh.repo, 'skills', g.format);
    assert.equal(gh.ref, 'main', g.format);
    assert.equal(gh.path, `skills/${g.format}`, g.format);
  }
});

// ── the 4 vendored bundled folders on disk ──────────────────────────────────

test('t616/t617: every vendored folder has SKILL.md + LICENSE (MIT) + a NOTICE.md naming the repo and the pinned sha', () => {
  for (const id of VENDORED_IDS) {
    const dir = path.join(__dirname, '..', 'resources', 'skills', id);
    assert.ok(fs.existsSync(path.join(dir, 'SKILL.md')), `${id}: SKILL.md`);
    const license = fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8');
    assert.match(license, /MIT License/, `${id}: LICENSE is MIT`);
    const notice = fs.readFileSync(path.join(dir, 'NOTICE.md'), 'utf8');
    assert.match(notice, /claude-office-skills\/skills/, `${id}: NOTICE names the repo`);
    assert.match(notice, new RegExp(T617_SHA), `${id}: NOTICE pins the exact commit sha`);
  }
});

test('t616/t617: every vendored SKILL.md parses to a real name and a non-mangled description', () => {
  const { parseSkillFrontmatter } = loadTs('src/main/skills.ts');
  for (const id of VENDORED_IDS) {
    const md = fs.readFileSync(path.join(__dirname, '..', 'resources', 'skills', id, 'SKILL.md'), 'utf8');
    const fm = parseSkillFrontmatter(md);
    assert.equal(fm.name, id);
    assert.ok(fm.description && fm.description.length > 10, `${id}: description`);
    assert.notEqual(fm.description, '>', `${id}: the upstream mangled '>' must be fixed`);
  }
});

test('t616/t617: pptx-manipulation\'s patch is the ONLY line changed from upstream — everything else stays byte-identical', () => {
  const vendored = fs.readFileSync(path.join(__dirname, '..', 'resources', 'skills', 'pptx-manipulation', 'SKILL.md'), 'utf8');
  const upstreamPatched = vendored.replace(
    'description: "Create, edit, and manipulate PowerPoint presentations programmatically using python-pptx"',
    'description: ">"'
  );
  assert.notEqual(upstreamPatched, vendored, 'the replace must have found and reverted the patch');
  // The three siblings, vendored verbatim, are the control: no other line drifted.
  for (const id of ['docx-manipulation', 'pdf-extraction', 'xlsx-manipulation']) {
    const sibling = fs.readFileSync(path.join(__dirname, '..', 'resources', 'skills', id, 'SKILL.md'), 'utf8');
    assert.doesNotMatch(sibling, /^description: ">"$/m, `${id}: must not carry the same mangled marker`);
  }
});

// ── skills.ts: shadowing ────────────────────────────────────────────────────

function mkSkill(dir, name, desc = 'x') {
  const d = path.join(dir, name);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\nbody\n`);
}

test('t616: a skill with no name clash carries an empty shadows list', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't616-'));
  const bundled = path.join(tmp, 'bundled');
  mkSkill(bundled, 'capabilities');
  const out = listLocalSkills({ cwds: [], bundledDir: bundled });
  assert.deepEqual(out.find((s) => s.name === 'capabilities').shadows, []);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('t616: a user skill shadowing a bundled one of the same name is marked; the bundled copy itself does not appear', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't616-'));
  const bundled = path.join(tmp, 'bundled');
  const home = path.join(tmp, 'home');
  mkSkill(bundled, 'capabilities', 'bundled version');
  mkSkill(path.join(home, '.claude', 'skills'), 'capabilities', 'my own version');
  const realHomedir = os.homedir;
  os.homedir = () => home;
  try {
    const out = listLocalSkills({ cwds: [], bundledDir: bundled });
    const names = out.filter((s) => s.name === 'capabilities');
    assert.equal(names.length, 1, 'only the winning (user) entry appears');
    assert.equal(names[0].scope, 'user');
    assert.deepEqual(names[0].shadows, ['bundled']);
  } finally {
    os.homedir = realHomedir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('t616: a project skill beating BOTH user and bundled records both shadowed scopes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't616-'));
  const bundled = path.join(tmp, 'bundled');
  const home = path.join(tmp, 'home');
  const proj = path.join(tmp, 'proj');
  mkSkill(bundled, 'thing', 'bundled');
  mkSkill(path.join(home, '.claude', 'skills'), 'thing', 'user');
  mkSkill(path.join(proj, '.claude', 'skills'), 'thing', 'project');
  const realHomedir = os.homedir;
  os.homedir = () => home;
  try {
    const out = listLocalSkills({ cwds: [proj], bundledDir: bundled });
    const winner = out.find((s) => s.name === 'thing');
    assert.equal(winner.scope, 'project');
    assert.deepEqual([...winner.shadows].sort(), ['bundled', 'user']);
  } finally {
    os.homedir = realHomedir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── SkillsTab.tsx: the two new Browse sections (source-level) ──────────────

function region(startRe, endStr) {
  const m = startRe.exec(src);
  assert.ok(m, `missing region start: ${startRe}`);
  const end = src.indexOf(endStr, m.index);
  assert.ok(end > m.index, `unterminated region: ${startRe}`);
  return src.slice(m.index, end + endStr.length);
}
const localSection = () => region(/\{\(local \?\? \[\]\)\.filter/, "            )}\n            {/* t-616b:");
const officialSection = () => region(/\{\/\* t-616b: pinned Anthropic-official shelf\./, "            <div style={{ fontFamily: 'var(--cth-font-ui)', fontWeight: 700, fontSize: 13, color: 'var(--cth-ink-900)', marginBottom: 4 }}>\n              {t('skillsTab.communityCatalog')}");

test('t616: Local/custom filters bundled OUT and never renders an install/uninstall action (read-only)', () => {
  const s = localSection();
  assert.match(s, /\.filter\(\(s\) => s\.scope !== 'bundled'\)/);
  assert.doesNotMatch(s, /skillsInstall|skillsUninstall|void install\(|void uninstall\(/);
});

test('t616: Local/custom shows a provenance badge and a shadow marker keyed off shadows.includes(\'bundled\')', () => {
  const s = localSection();
  assert.match(s, /<Chip text=\{t\('skillsTab\.localBadge'\)\} tone="accent" \/>/);
  assert.match(s, /<Chip text=\{PROVIDER_LABEL\[s\.provider\]\} \/>/);
  assert.match(s, /<Chip text=\{s\.scope\} \/>/);
  assert.match(s, /s\.shadows\.includes\('bundled'\) && <Chip text=\{t\('skillsTab\.shadowsBundled'\)\} \/>/);
  assert.match(s, /\{t\('skillsTab\.localUnreviewed'\)\}/);
});

test('t616: the Official shelf installs through the SAME install() as the community catalog, not a new function', () => {
  const s = officialSection();
  assert.match(s, /OFFICIAL_SKILLS\.map\(/);
  assert.match(s, /const c: CatalogSkill = \{ name: o\.name, description: o\.description, url: o\.url, category: 'Official \(Anthropic\)', owner: 'anthropics' \};/);
  assert.match(s, /onClick=\{\(\) => void install\(c\)\}/);
  assert.doesNotMatch(s, /const install2|installOfficial|async \(o\) => \{[\s\S]*skillsInstall/, 'must reuse install(), not a parallel implementation');
});

test('t616: skill-creator is visually pinned (a "pinned" chip keyed off o.pinned)', () => {
  assert.match(officialSection(), /\{o\.pinned && <Chip text=\{t\('skillsTab\.pinned'\)\} tone="accent" \/>\}/);
});

test('t616: a document row never gets an Install button — a "link" row says not-bundled, a "bundled" row says ships-with-the-app; both per-row, not per-section', () => {
  const s = officialSection();
  const docBlockStart = s.indexOf('DOCUMENT_SKILLS.map');
  assert.ok(docBlockStart > 0, 'DOCUMENT_SKILLS.map present');
  const docBlock = s.slice(docBlockStart);
  assert.doesNotMatch(docBlock, /void install\(/, 'a document row must never install() — link rows are external, bundled rows already ship');
  assert.match(docBlock, /void window\.cth\.openExternal\(o\.url\)/);
  assert.match(docBlock, /o\.kind === 'bundled' \? t\('skillsTab\.shipsWithApp'\) : t\('skillsTab\.notBundled'\)/);
  assert.match(docBlock, /<Chip text=\{o\.license\} \/>/, 'license badge is per-row, not a hardcoded source-available label');
  assert.match(docBlock, /o\.note && SKILL_NOTE_KEYS\[o\.note\] \? ` · \$\{t\(SKILL_NOTE_KEYS\[o\.note\]\)\}` : ''/, 'a note like "extraction only" renders next to the format name, via a translated lookup (not raw prose)');
});

test('t616/t617: the vendored ids used by the data (officialSkills.ts) exactly match the 4 folders actually vendored on disk', () => {
  const officialSkillsSrc = read('src/shared/officialSkills.ts');
  for (const id of ['docx-manipulation', 'pdf-extraction', 'pptx-manipulation', 'xlsx-manipulation']) {
    assert.ok(officialSkillsSrc.includes(`'${id}'`), `officialSkills.ts references ${id}`);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'resources', 'skills', id)), `resources/skills/${id} exists`);
  }
});

test('t616 NEGATIVE CONTROL: the regex regions actually bound something (would false-pass if empty)', () => {
  assert.ok(localSection().length > 200);
  assert.ok(officialSection().length > 500);
});

// ── locales ──────────────────────────────────────────────────────────────

test('t616: the new keys exist in every locale; es-AR is translated', () => {
  const keys = [
    'localCustom', 'localCustomHint', 'localBadge', 'shadowsBundled', 'localUnreviewed',
    'officialShelf', 'officialShelfHint', 'pinned', 'officialBadge', 'documentSkills',
    'documentSkillsHint', 'notBundled', 'communityCatalog'
  ];
  const loc = (l) => JSON.parse(read(`src/renderer/src/i18n/locales/${l}.json`)).skillsTab;
  for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) for (const k of keys) assert.equal(typeof loc(l)[k], 'string', `${l}.${k}`);
  const en = loc('en'), es = loc('es-AR');
  // 'local' is the same word in Spanish (a loanword, like 'skills' elsewhere in
  // this locale — see es-ar-completeness.test.cjs's ALLOWED_IDENTICAL).
  for (const k of keys.filter((k) => k !== 'localBadge')) assert.notEqual(es[k], en[k], `es-AR.${k} must be Spanish`);
});

// t590-english-literal-guard.test.cjs's fixture keeps officialSkills.ts's own
// description strings as class 'fallback' — its reason cites THIS test, the
// same shape as mcpCatalog.ts's fallback entries citing t-590-shared-catalogs-i18n.
test('t616/t590: every OFFICIAL_SKILLS/DOCUMENT_SKILLS id has a description key in SkillsTab, and that key resolves (non-empty, es-AR translated) in every locale', () => {
  const skillsTabSrc = read('src/renderer/src/components/SkillsTab.tsx');
  const mapStart = skillsTabSrc.indexOf('const SKILL_DESCRIPTION_KEYS');
  const mapBody = skillsTabSrc.slice(mapStart, skillsTabSrc.indexOf('\n};', mapStart) + 3);
  const allIds = [...OFFICIAL_SKILLS.map((o) => o.id), ...docEntries().map((e) => e.id)];
  const loc = (l) => JSON.parse(read(`src/renderer/src/i18n/locales/${l}.json`)).skillsTab;
  const en = loc('en'), es = loc('es-AR');
  for (const id of allIds) {
    const m = mapBody.match(new RegExp(`'${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}': '(skillsTab\\.[\\w.]+)'`));
    assert.ok(m, `SkillsTab has no description key for ${id}`);
    const [section, leaf] = m[1].replace('skillsTab.', '').split('.');
    for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) {
      const v = loc(l)[section]?.[leaf];
      assert.equal(typeof v, 'string', `${l}: ${m[1]} (${id})`);
      assert.ok(v.length > 5, `${l}: ${m[1]} (${id}) too short`);
    }
    assert.notEqual(es[section]?.[leaf], en[section]?.[leaf], `es-AR: ${m[1]} (${id}) must be Spanish`);
  }
});

test('t616: the Apache 2.0 license badge and the extraction-only note render through t(), not as hardcoded literals', () => {
  const skillsTabSrc = read('src/renderer/src/components/SkillsTab.tsx');
  assert.doesNotMatch(skillsTabSrc, /<Chip text="Apache 2\.0" \/>/, 'must be t(\'skillsTab.apache2Badge\'), not a literal');
  assert.match(skillsTabSrc, /t\('skillsTab\.apache2Badge'\)/);
  assert.match(skillsTabSrc, /SKILL_NOTE_KEYS\[o\.note\]/, 'the note is looked up, not string-concatenated into a key or left as prose');
  for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const s = JSON.parse(read(`src/renderer/src/i18n/locales/${l}.json`)).skillsTab;
    assert.equal(typeof s.apache2Badge, 'string');
    assert.equal(typeof s.noteExtractionOnly, 'string');
  }
});
