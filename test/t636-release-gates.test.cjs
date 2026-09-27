'use strict';

/**
 * t-636: the release gates fail LOUD instead of drifting silent.
 *  (a) src/shared/releaseDrop.ts DROP_VERSION must equal package.json's version —
 *      the stale drop t-632 had to fix was caught only indirectly, via t590's
 *      SAME set, with a cryptic message (angela's t-632 review note).
 *  (b) tools/check-release-links.cjs must flag an UNVERSIONED wildcard
 *      name that no build produces — the versioned pattern cannot see a
 *      wildcard name, which is how 'Munder-Difflin-*.AppImage' survived the
 *      gate in First launch until t-632's review (kelly's note). MSPC
 *      wildcards (the :339 fix) must stay green. t-901: the names come from
 *      electron-builder.yml, where Munder-Difflin- is the REAL Windows prefix,
 *      not a legacy one — so the Linux AppImage under that prefix is rejected
 *      (it used to be accepted "across the rename"); test/t901 pins the rest.
 *      The gate runs here end-to-end against throwaway trees: the tool reads
 *      paths relative to its own location, so each case gets a tmp dir with a
 *      copy of the real tool and the real electron-builder.yml, plus a
 *      fixture RELEASE.md / package.json.
 *  (c) t-648: RELEASE.md must not send a reader to a digest file we do not
 *      ship. Its "Verify your build" note claimed electron-builder writes a
 *      latest-*.yml beside each artifact carrying its sha512, and told the user
 *      to compare with `shasum -a 512`. We ship neither that file nor a
 *      SHA256SUMS.txt, and every digest we publish is sha256: the only ones are
 *      the three .sha256 sidecars the release kit generates and verifies. An
 *      instruction nobody can follow is a check that can never fail, and
 *      nothing was watching for it — Kelly found it by hand during the t-639
 *      gate, outside her checker's scope. It cannot be fixed by shipping the
 *      file either: `publish: null` in electron-builder.yml is layer 3 of the
 *      no-auto-update invariant, and with no publish target electron-builder
 *      writes no channel file at all.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { DROP_VERSION } = require('./load-ts.cjs')('src/shared/releaseDrop.ts');
const pkg = require('../package.json');

test('(a) DROP_VERSION equals the package.json version — a stale drop fails at bump time', () => {
  assert.equal(
    DROP_VERSION,
    pkg.version,
    `releaseDrop DROP_VERSION (${DROP_VERSION}) drifted from package.json (${pkg.version}) — bump both together, the deck ships what it says`
  );
});

/** Run the REAL gate tool inside a throwaway tree; returns { code, stderr }. */
function runGateIn({ releaseMd, version }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't636-gate-'));
  try {
    fs.mkdirSync(path.join(tmp, 'tools'));
    fs.copyFileSync(
      path.join(ROOT, 'tools', 'check-release-links.cjs'),
      path.join(tmp, 'tools', 'check-release-links.cjs')
    );
    fs.copyFileSync(path.join(ROOT, 'electron-builder.yml'), path.join(tmp, 'electron-builder.yml'));
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ version }));
    fs.writeFileSync(path.join(tmp, 'RELEASE.md'), releaseMd);
    try {
      execFileSync(process.execPath, [path.join(tmp, 'tools', 'check-release-links.cjs')], {
        cwd: tmp,
        stdio: ['ignore', 'ignore', 'pipe'],
        encoding: 'utf8',
      });
      return { code: 0, stderr: '' };
    } catch (e) {
      return { code: e.status, stderr: (e.stderr ?? '').toString() };
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const V = '9.9.9';
const MSPC_ASSET = `| AppImage (x86_64) | \`MSPC-${V}-linux-x86_64.AppImage\` |`;
const LEGACY_VERSIONED_ASSET = `| AppImage (x86_64) | \`Munder-Difflin-${V}-linux-x86_64.AppImage\` |`;

test('(b) an unversioned legacy wildcard reference fails the gate and names it', () => {
  const r = runGateIn({
    version: V,
    releaseMd: `## Downloads\n\n${MSPC_ASSET}\n\n## First launch\n\n- make it executable: \`chmod +x Munder-Difflin-*.AppImage\`\n`,
  });
  assert.notEqual(r.code, 0, 'unversioned legacy reference must fail the gate');
  assert.match(r.stderr, /matches no name electron-builder\.yml builds/);
  assert.match(r.stderr, /Munder-Difflin-\*\.AppImage/);
});

test('(b) the Linux AppImage under the Windows prefix is rejected — no build makes it (t-901)', () => {
  const r = runGateIn({
    version: V,
    releaseMd: `## Downloads\n\n${LEGACY_VERSIONED_ASSET}\n`,
  });
  assert.equal(r.code, 1, 'Munder-Difflin-<ver>-linux-x86_64.AppImage is not an artifactName in electron-builder.yml');
  assert.match(r.stderr, new RegExp(`Munder-Difflin-${V.replace(/\./g, '\\.')}-linux-x86_64\\.AppImage, which is not a name`));
});

test('(b) the MSPC wildcard in First launch (the t-632 :339 fix) stays green', () => {
  const r = runGateIn({
    version: V,
    releaseMd: `## Downloads\n\n${MSPC_ASSET}\n\n## First launch\n\n- make it executable: \`chmod +x MSPC-*.AppImage\`\n`,
  });
  assert.equal(r.code, 0, r.stderr);
});

// Every digest file RELEASE.md must NOT name, with the reason, so a failure
// explains itself instead of just pointing at a string.
//
// NB FOR THE NEXT CUT: do not add a VERSIONED filename to RELEASE.md's prose.
// The cut script asserts EXACTLY 3 occurrences of `MSPC-<OLD>-` — the three
// rows of the download tables — and a fourth one in a sentence breaks the bump.
// That is why the verify note says `<artifact>` and carries no version.
const UNSHIPPED = [
  [/latest-[a-z0-9*.-]*\.yml/i, 'electron-builder writes no channel file under `publish: null` (no-auto-update, layer 3)'],
  [/SHA256SUMS(\.txt)?/i, 'we publish a .sha256 sidecar per artifact, never a combined sums file'],
  [/sha-?512/i, 'every digest we publish is sha256, never sha512'],
];

// t-659 widened the guard from RELEASE.md to every release-time file that can
// send someone after an artifact we do not produce. The checker itself was one:
// its --live mode asked upstream's releases/latest for a combined sums file we
// never ship, and the checklist hard-gated a macOS channel file for a fork with
// no macOS build. A guard that watches only the page, and not the tooling that
// is supposed to police the page, is watching the smaller half.
const NO_UNSHIPPED = ['RELEASE.md', 'RELEASE-CHECKLIST.md', 'tools/check-release-links.cjs'];

test('(c) no release-time file names a digest or channel file we do not ship (t-648, widened t-659)', () => {
  for (const rel of NO_UNSHIPPED) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const [re, why] of UNSHIPPED) {
      const m = re.exec(text);
      assert.equal(
        m,
        null,
        m && `${rel} sends the reader after '${m[0]}', which we do not ship — ${why}. Verification points at the .sha256 sidecars (see docs/UPDATING.md).`
      );
    }
  }
});
