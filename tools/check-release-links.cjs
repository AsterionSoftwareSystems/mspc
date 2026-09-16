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

// — 1. every pinned artifact name must carry the current version —
// This fork's real builds are named MSPC-<version>-<hash>-<target> (built
// locally; <hash> is the build commit's short sha, shown in RELEASE.md as the
// literal `<hash>` placeholder). Legacy Munder-Difflin-<version>-<target>
// names are still accepted so the gate holds on either side of the rename.
const assetRe = /(?:MSPC|Munder-Difflin)-(\d+\.\d+\.\d+)-(?:<hash>|[0-9a-f]{6,40}-)?([^\s`)]+)/g;
const assets = new Set();
for (const m of releaseMd.matchAll(assetRe)) {
  if (m[1] !== version) {
    problems.push(`RELEASE.md advertises ${m[0]} but package.json says ${version}`);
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

// — 5. no unversioned legacy-brand references —
// Section 1's pattern can only see Munder-Difflin names that carry a version;
// a WILDCARD legacy name sails right through it — that is exactly how
// 'Munder-Difflin-*.AppImage' survived in First launch until t-632's review
// (angela, kelly). Strip every versioned name first, then flag any remaining
// Munder-Difflin- prefix. Versioned legacy names stay accepted on purpose.
const withoutVersioned = releaseMd.replace(assetRe, '');
for (const m of withoutVersioned.matchAll(/Munder-Difflin-\S*/g)) {
  problems.push(`RELEASE.md still references the legacy name '${m[0]}' — this fork ships MSPC artifacts; rename or drop it (t-636)`);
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
// name carries a literal `<hash>` placeholder, so it is matched as a pattern; every
// match must have a `.sha256` sidecar beside it whose digest is the file's. That is
// the same verification RELEASE.md tells a user to run (t-648), so the gate and the
// published instruction now check the same thing.
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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
