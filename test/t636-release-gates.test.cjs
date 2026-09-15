'use strict';

/**
 * t-636: the release gates fail LOUD instead of drifting silent.
 *  (a) src/shared/releaseDrop.ts DROP_VERSION must equal package.json's version —
 *      the stale drop t-632 had to fix was caught only indirectly, via t590's
 *      SAME set, with a cryptic message (angela's t-632 review note).
 *  (b) tools/check-release-links.cjs must flag UNVERSIONED legacy
 *      'Munder-Difflin-*' references — the versioned pattern cannot see a
 *      wildcard name, which is how 'Munder-Difflin-*.AppImage' survived the
 *      gate in First launch until t-632's review (kelly's note). Versioned
 *      legacy names stay accepted on purpose: the gate holds on either side
 *      of the rename, and MSPC wildcards (the :339 fix) must stay green.
 *      The gate runs here end-to-end against throwaway trees: the tool reads
 *      paths relative to its own location, so each case gets a tmp dir with a
 *      copy of the real tool plus a fixture RELEASE.md / package.json.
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
const MSPC_ASSET = `| AppImage (x86_64) | \`MSPC-${V}-<hash>-linux-x86_64.AppImage\` |`;
const LEGACY_VERSIONED_ASSET = `| AppImage (x86_64) | \`Munder-Difflin-${V}-linux-x86_64.AppImage\` |`;

test('(b) an unversioned legacy wildcard reference fails the gate and names it', () => {
  const r = runGateIn({
    version: V,
    releaseMd: `## Downloads\n\n${MSPC_ASSET}\n\n## First launch\n\n- make it executable: \`chmod +x Munder-Difflin-*.AppImage\`\n`,
  });
  assert.notEqual(r.code, 0, 'unversioned legacy reference must fail the gate');
  assert.match(r.stderr, /legacy name/);
  assert.match(r.stderr, /Munder-Difflin-\*\.AppImage/);
});

test('(b) a versioned legacy artifact name stays accepted (gate holds across the rename)', () => {
  const r = runGateIn({
    version: V,
    releaseMd: `## Downloads\n\n${LEGACY_VERSIONED_ASSET}\n`,
  });
  assert.equal(r.code, 0, r.stderr);
});

test('(b) the MSPC wildcard in First launch (the t-632 :339 fix) stays green', () => {
  const r = runGateIn({
    version: V,
    releaseMd: `## Downloads\n\n${MSPC_ASSET}\n\n## First launch\n\n- make it executable: \`chmod +x MSPC-*.AppImage\`\n`,
  });
  assert.equal(r.code, 0, r.stderr);
});
