'use strict';

// t-2119: which astral-scm a "real ASTRAL" test measures. Same rule as t-2045
// (god's t-2107 decision): the copy MSPC SHIPS — the vendored build that
// tools/sync-astral-scm.cjs writes with a VENDORED.json stamp — never
// ~/Escritorio/ASTRAL/dist (another team's working tree, and invisible under a
// gate's decoy HOME, where it made t-2036 skip silently).
//
//   MSPC_TEST_ASTRAL_VENDORED_DIR set -> that directory. The tests RUN and
//     requireShipped() FAILS if it is missing or unstamped: an explicit request
//     never degrades to a skip (in a gate, a skip is a MISS).
//   otherwise -> what `astral-scm` resolves to from the repo, as select.ts's
//     import('astral-scm') does. Vendored -> run. The committed stub, or
//     nothing -> skip, saying why and how to vendor.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ENV = 'MSPC_TEST_ASTRAL_VENDORED_DIR';

function naturalAstralDir(repoRoot) {
  try { return path.dirname(require.resolve('astral-scm/package.json', { paths: [repoRoot] })); } catch { return null; }
}

function probeAstral(dir) {
  const stampPath = dir ? path.join(dir, 'VENDORED.json') : null;
  if (!stampPath || !fs.existsSync(stampPath)) return { dir, stamp: null, entry: null };
  const stamp = JSON.parse(fs.readFileSync(stampPath, 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  return { dir, stamp, entry: path.join(dir, pkg.main || 'index.js') };
}

/** { dir, stamp, entry, explicit, skip } — skip is false or a reason string. */
function resolveShippedAstral({ env = process.env, repoRoot, naturalDir = naturalAstralDir } = {}) {
  const explicit = env[ENV] || null;
  const shipped = probeAstral(explicit ? path.resolve(explicit) : naturalDir(repoRoot));
  const skip = shipped.stamp || explicit
    ? false
    : `astral-scm here is ${shipped.dir ? `not a vendored build (${shipped.dir} has no VENDORED.json — the committed stub)` : 'not installed'}; nothing shipped to measure. Run \`npm run vendor:astral\`, or set ${ENV} to a vendored copy (that makes a bad path FAIL, not skip)`;
  return { ...shipped, explicit, skip };
}

/** Asserts the resolved copy is a clean vendored build; returns its entry file. */
function requireShipped(shipped) {
  assert.ok(shipped.stamp, `${ENV}=${shipped.explicit} is not a vendored astral-scm (no VENDORED.json at ${shipped.dir})`);
  assert.equal(shipped.stamp.dirty, false, `the vendored copy was built from a DIRTY ASTRAL tree (${JSON.stringify(shipped.stamp)}) — it measures uncommitted code, not a sha`);
  assert.match(shipped.stamp.astralSha, /^[0-9a-f]{40}$/, 'VENDORED.json must name the ASTRAL commit it was built from');
  assert.ok(fs.existsSync(shipped.entry), `the vendored copy's entry ${shipped.entry} does not exist`);
  return shipped.entry;
}

module.exports = { ENV, resolveShippedAstral, requireShipped };
