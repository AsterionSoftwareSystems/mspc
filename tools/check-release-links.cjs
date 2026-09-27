#!/usr/bin/env node
'use strict';

/**
 * Release gate: every download link we advertise must actually resolve.
 *
 * WHY THIS EXISTS. RELEASE.md is published verbatim as the GitHub release body,
 * and its download table links to
 * `/releases/latest/download/Munder-Difflin-<version>-<platform>.<ext>`. That URL
 * form requires the EXACT filename present in whichever release is currently
 * "latest", and electron-builder bakes ${version} into every artifact name — so a
 * version string left behind in RELEASE.md turns all four download links into
 * hard 404s the moment the next release ships.
 *
 * That is not hypothetical. The table sat pinned at 0.3.2 from v0.3.4 through
 * v0.3.7, and mac DMG downloads fell from 118 and 76 on v0.3.2/v0.3.3 to single
 * digits on every release after. Nothing failed, nothing warned; the release
 * simply stopped being installable for anyone arriving through GitHub, and the
 * page even claimed the opposite ("stays correct across versions").
 *
 * Two modes:
 *   (default)     offline — every advertised version string matches package.json.
 *                 Run this BEFORE building, when the artifacts do not exist yet.
 *   --artifacts D also checks that every name RELEASE.md advertises EXISTS in D
 *                 with a sidecar whose digest is the file's. Run it AFTER the
 *                 build, against dist/ or wherever the release was copied.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const releaseMd = fs.readFileSync(path.join(root, 'RELEASE.md'), 'utf8');

// Two kinds of problem, kept apart because they are fixed in OPPOSITE places.
// `problems` is documentation drift: a version string left behind. `artifactProblems`
// is the build output itself: a file that is not there, or a digest that does not
// match. Telling someone to edit RELEASE.md because an artifact is missing is
// wrong-direction advice, which is the same defect this card exists to remove
// (angela, t-659 review).
const problems = [];
const artifactProblems = [];

// — 1. every pinned artifact name must carry the current version, and be a name we build —
// The names are NOT this file's to decide: electron-builder.yml's `artifactName`
// lines are, so they are read from there. Today Windows is
// Munder-Difflin-<version>-win-x64-{setup,portable}.exe and Linux is
// MSPC-<version>-linux-x86_64.AppImage — two prefixes, no commit hash in either.
// This rule used to be written from memory instead: it said real builds were
// MSPC-<version>-<hash>-<target>, took any prefix on any platform, and called the
// real Windows prefix "legacy" (t-901). A rule that encodes a belief about the
// build goes stale the day the build changes; one that reads the build does not.
const builderYml = path.join(root, 'electron-builder.yml');
const artifactNames = [];
if (!fs.existsSync(builderYml)) {
  problems.push('electron-builder.yml is missing — the artifact names RELEASE.md advertises are checked against its artifactName lines');
} else {
  // ${ext} is expanded to the section's own targets (dmg, zip, AppImage: for
  // these the extension IS the target name). Left as "any extension" it let the
  // mac pattern vouch for 'Munder-Difflin-*.AppImage', a file nobody builds.
  let section = '';
  const targets = {};
  const declared = [];
  for (const line of fs.readFileSync(builderYml, 'utf8').split('\n')) {
    const top = /^([A-Za-z][\w-]*):/.exec(line);
    if (top) section = top[1];
    const t = /^\s*-\s*target:\s*['"]?(\w+)/.exec(line);
    if (t) (targets[section] ||= []).push(t[1]);
    const an = /^\s*artifactName:\s*['"]?([^'"\s#]+)/.exec(line);
    if (an) declared.push({ section, pattern: an[1] });
  }
  for (const { section: sec, pattern } of declared) {
    if (!pattern.includes('${ext}')) artifactNames.push({ section: sec, pattern });
    else for (const ext of targets[sec] || []) artifactNames.push({ section: sec, pattern: pattern.split('${ext}').join(ext) });
  }
  if (artifactNames.length === 0) problems.push('electron-builder.yml declares no artifactName — did the naming move?');
}
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Strict: a concrete name in the download table must BE one of these, byte for byte
// apart from the macros. ${version} is digits only and the other macros take no
// '-', so neither can swallow a commit hash.
const artifactRes = artifactNames.map(({ pattern }) => new RegExp(`^${pattern
  .split(/(\$\{\w+\})/)
  .map((part) => (part === '${version}' ? '\\d+\\.\\d+\\.\\d+' : /^\$\{\w+\}$/.test(part) ? '[A-Za-z0-9_]+' : escapeRe(part)))
  .join('')}$`));
const builtNames = artifactNames.map((a) => `${a.section}: ${a.pattern}`).join(', ');

const assetRe = /(?:MSPC|Munder-Difflin)-(\d+\.\d+\.\d+)-[^\s`)|]+/g;
const assets = new Set();
for (const m of releaseMd.matchAll(assetRe)) {
  if (m[1] !== version) {
    problems.push(`RELEASE.md advertises ${m[0]} but package.json says ${version}`);
  }
  if (artifactNames.length && !artifactRes.some((re) => re.test(m[0]))) {
    problems.push(`RELEASE.md advertises ${m[0]}, which is not a name electron-builder.yml builds (${builtNames}) — no artifact carries a commit hash, and the prefix is per platform (t-901)`);
  }
  assets.add(m[0]);
}
if (assets.size === 0) problems.push('RELEASE.md advertises no download assets at all — did the table move?');

// — 2. source tarball tags too; a stale tag silently ships last release's source —
for (const m of releaseMd.matchAll(/archive\/refs\/tags\/v(\d+\.\d+\.\d+)/g)) {
  if (m[1] !== version) {
    problems.push(`RELEASE.md links source for tag v${m[1]} but package.json says ${version}`);
  }
}

// — 3. the website's fallback version (used when the GitHub API call fails) —
const indexHtml = path.join(root, 'docs/index.html');
if (fs.existsSync(indexHtml)) {
  const m = /var REL = '(\d+\.\d+\.\d+)'/.exec(fs.readFileSync(indexHtml, 'utf8'));
  if (m && m[1] !== version) {
    problems.push(`docs/index.html download fallback is ${m[1]}, package.json says ${version}`);
  }
}

// — 4. llms.txt, which advertises the current version to crawlers and LLMs —
//   Added in 0.4.3: this file sat at 0.4.1 for two releases while the checker
//   stayed green, because nothing was watching it.
const llms = path.join(root, 'docs/llms.txt');
if (fs.existsSync(llms)) {
  const m = /Current version:\s*(\d+\.\d+\.\d+)/.exec(fs.readFileSync(llms, 'utf8'));
  if (!m) problems.push('docs/llms.txt no longer states "Current version: x.y.z" — did the line move?');
  else if (m[1] !== version) {
    problems.push(`docs/llms.txt says current version ${m[1]}, package.json says ${version}`);
  }
}

// — 5. every unversioned name must still name something we build —
// Section 1 sees only names that carry a version; a WILDCARD name sails right
// through it — that is how 'Munder-Difflin-*.AppImage' survived in First launch
// until t-632's review (angela, kelly). So every other MSPC-/Munder-Difflin- name
// is read as a pattern (`*`, `<...>` placeholders and a trailing `…` stand for
// anything; a bare prefix is a prefix) and must be able to name at least one
// artifactName from section 1. That rejects the Linux AppImage under the Windows
// prefix and accepts true prose such as `Munder-Difflin-<version>-…` for Windows,
// which the old blanket "legacy name" rule rejected (t-901).
//
// Glob against glob, so the test is whether the two patterns INTERSECT: `*` on
// either side may absorb any run of the other. A `<hash>` placeholder in prose is
// therefore still accepted here — it is a wildcard, like any other placeholder.
const STAR = Symbol('*');
const globItems = (s, holes) => {
  const items = [];
  for (const part of s.split(holes)) {
    if (!part) continue;
    if (holes.test(part)) { if (items[items.length - 1] !== STAR) items.push(STAR); holes.lastIndex = 0; }
    else items.push(...part);
    holes.lastIndex = 0;
  }
  return items;
};
function intersects(a, b) {
  const memo = new Map();
  const go = (i, j) => {
    const k = i * (b.length + 1) + j;
    if (memo.has(k)) return memo.get(k);
    let r;
    if (i === a.length && j === b.length) r = true;
    else if (i < a.length && a[i] === STAR) r = go(i + 1, j) || (j < b.length && go(i, j + 1));
    else if (j < b.length && b[j] === STAR) r = go(i, j + 1) || (i < a.length && go(i + 1, j));
    else r = i < a.length && j < b.length && a[i] === b[j] && go(i + 1, j + 1);
    memo.set(k, r);
    return r;
  };
  return go(0, 0);
}
const builtGlobs = artifactNames.map(({ pattern }) => globItems(pattern, /(\$\{\w+\})/g));
const withoutVersioned = releaseMd.replace(assetRe, '');
for (const m of withoutVersioned.matchAll(/(?:MSPC|Munder-Difflin)-[^\s`'"()|,;]*/g)) {
  let name = m[0].replace(/(?<!\.)\.$/, '');
  if (name.endsWith('-')) name += '*';
  const want = globItems(name, /(\*|<[^>]*>|…|\.\.\.)/g);
  if (artifactNames.length && !builtGlobs.some((g) => intersects(want, g))) {
    problems.push(`RELEASE.md names '${m[0]}', which matches no name electron-builder.yml builds (${builtNames}) — the prefix is per platform (t-901)`);
  }
}

// — --artifacts <dir>: what we advertise must exist where we actually ship it —
//
// This replaced a --live mode that HEADed every advertised name, plus a combined
// sums file, against upstream's releases/latest. Two faults, and they compounded.
// The fork ships no combined sums file, so the checker built to catch
// advertised-but-undownloadable files advertised one itself (t-659). And the base
// URL was UPSTREAM's repository: this fork publishes no GitHub release and
// upstream never carries this fork's version numbers, so every request was either
// a 404 or — worse — a 200 for somebody ELSE's artifact, which is the exact defect
// RELEASE.md's Downloads section was rewritten to remove. A check that cannot pass
// honestly is not a check; it is a step people learn to skip.
//
// What this fork can actually verify is what it actually produces. Each advertised
// name must exist in the directory (names once carried a `<hash>` placeholder, still
// matched as a pattern below; section 1 now rejects it, since no build carries a
// hash — t-901), and every match must have a `.sha256` sidecar beside it whose
// digest is the file's. That is
// the same verification RELEASE.md tells a user to run (t-648), so the gate and the
// published instruction now check the same thing.
function checkArtifacts(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    artifactProblems.push(`--artifacts ${dir} is not a directory — point it at the build output (dist/, or wherever the release was copied)`);
    return;
  }
  const names = fs.readdirSync(dir);
  for (const advertised of assets) {
    const re = new RegExp(`^${advertised.split('<hash>').map(escapeRe).join('[0-9a-f]{7,40}')}$`);
    const found = names.filter((n) => re.test(n));
    if (found.length === 0) {
      artifactProblems.push(`${advertised} — advertised in RELEASE.md, but no file matching it in ${dir}`);
      continue;
    }
    for (const f of found) {
      const sidecar = path.join(dir, `${f}.sha256`);
      if (!fs.existsSync(sidecar)) {
        artifactProblems.push(`${f} — no .sha256 sidecar beside it in ${dir}, and RELEASE.md tells users to verify against one`);
        continue;
      }
      const want = (fs.readFileSync(sidecar, 'utf8').trim().split(/\s+/)[0] || '').toLowerCase();
      const got = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex');
      if (want !== got) artifactProblems.push(`${f} — its sidecar says ${want || '(empty)'}, the file hashes to ${got}`);
      else console.log(`  ok  ${f} (sha256 verified against its sidecar)`);
    }
  }
}

(() => {
  const argv = process.argv.slice(2);
  if (argv.includes('--live')) {
    console.error(
      '✗ --live is gone (t-659). It asked upstream\'s releases/latest for this fork\'s filenames, which it\n' +
      '  never carries, and for a combined checksum file we do not ship — so it could not pass honestly.\n' +
      '  Use:  npm run check:links -- --artifacts <dir>   (dist/, or wherever the build was copied)'
    );
    process.exit(2);
  }
  const i = argv.indexOf('--artifacts');
  if (i !== -1) {
    const arg = argv[i + 1];
    const dir = arg && !arg.startsWith('--') ? arg : 'dist';
    console.log(`Checking the artifacts RELEASE.md advertises for v${version} in ${dir}…`);
    checkArtifacts(path.resolve(root, dir));
  }
  const all = [...problems, ...artifactProblems];
  if (all.length) {
    console.error(`\n✗ ${all.length} problem(s): ${problems.length} in the docs, ${artifactProblems.length} in the build output`);
    for (const p of all) console.error(`  - ${p}`);
    if (problems.length) {
      console.error('\nFix RELEASE.md / docs/index.html / docs/llms.txt to match package.json before releasing.');
    }
    if (artifactProblems.length) {
      console.error('\nThe build-output problems are NOT fixed by editing RELEASE.md: rebuild, or point --artifacts at the directory that actually holds the release and its .sha256 sidecars.');
    }
    process.exit(1);
  }
  console.log(`✓ release links consistent at v${version}`);
})();
