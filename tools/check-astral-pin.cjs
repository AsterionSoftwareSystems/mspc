#!/usr/bin/env node
'use strict';
/**
 * t-2111 P2-1 (Jim's first pass, god's decision): make the committed pin BIND at packaging time.
 *
 * The pin alone obliges nothing. `vendor/astral-scm.pin` + sync-astral-scm's gate only decide what
 * a VENDOR may produce — and no release path runs the vendor: `release.yml` has no vendor step,
 * `dist`/`dist:*` are build + electron-builder, and `tools/publish-build.sh` neither calls
 * sync-astral-scm nor sets MSPC_RELEASE_BUILD. So a release honoured the pin only if a human
 * remembered to run `MSPC_RELEASE_BUILD=1 npm run vendor:astral` first; otherwise it packaged
 * whatever `node_modules/astral-scm` happened to hold — the checked-in stub, or a vendor from
 * another sha — and nothing objected. A pin nothing checks is a comment.
 *
 * This check is the other half, and it is deliberately the CHEAP half: it reads two files and
 * compares strings. No ASTRAL checkout, no git, no network, no build. It can therefore run on
 * every release path, including a CI runner that has never heard of ASTRAL, which is exactly where
 * the silent stub release happened.
 *
 * It refuses when: there is no VENDORED.json, or releaseBuild is not true, or dirty is not false,
 * or astralSha is not the pinned sha, or the stamp's own `pinned` field disagrees with the pin
 * (that one means the copy was measured against a DIFFERENT pin, which is a stale vendor wearing a
 * fresh-looking stamp).
 *
 * MSPC_ALLOW_NO_ASTRAL=1 is the one escape, and it only covers a MISSING vendor — never a wrong
 * one. MSPC genuinely ships without astral-scm (mode:'git' is unaffected and mode:'auto' falls
 * back), so that configuration has to stay buildable; what it must not be is the SILENT default.
 * With the flag the build says, loudly, that it is shipping no astral-scm. A mismatched or
 * unverified vendor is refused whatever the flags say: there is no combination of switches that
 * means "ship an astral-scm main does not record."
 */
const fs = require('node:fs');
const path = require('node:path');
const { readAstralPin } = require('./sync-astral-scm.cjs');

const ROOT = path.join(__dirname, '..');
const DEST = process.env.ASTRAL_VENDOR_DEST_DIR
  ? path.resolve(process.env.ASTRAL_VENDOR_DEST_DIR)
  : path.join(ROOT, 'node_modules', 'astral-scm');

/** Read the vendored copy's stamp. `{ stamp, problem }` — exactly one set, same posture as the
 *  pin reader: a stamp that cannot be read is never a stamp that passes. */
function readVendoredStamp(dest = DEST) {
  const file = path.join(dest, 'VENDORED.json');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { stamp: null, problem: `no vendored astral-scm at ${dest} (no VENDORED.json)` };
  }
  try {
    const stamp = JSON.parse(text);
    if (!stamp || typeof stamp !== 'object') return { stamp: null, problem: `${file} is not a JSON object` };
    return { stamp, problem: null };
  } catch (e) {
    return { stamp: null, problem: `${file} is not readable JSON (${e.message})` };
  }
}

/**
 * The whole decision, pure, so every release path gets the same answer and a test can ask for any
 * combination without a build. `{ ok, reason }`.
 */
/**
 * `requireRelease` (default true) is the packaging half. A gate measuring the SHIPPED copy asks a
 * narrower question — "is this the commit main pins?" — and a dev or gate vendor run without
 * MSPC_RELEASE_BUILD=1 is still the right copy to measure. Demanding releaseBuild there would make
 * the gate fail for a reason that has nothing to do with what it measures, so t2045 passes false.
 * Packaging keeps the strict answer: there, releaseBuild:true is the only thing that proves the
 * ancestor-of-main gate and the pin were ever enforced on that copy.
 */
function checkVendoredStamp({ pin, stamp, problem, allowNoAstral = false, requireRelease = true }) {
  if (pin.problem) {
    return { ok: false, reason: `${pin.problem}. A release cannot be packaged against a pin that cannot be read.` };
  }
  if (!stamp) {
    return {
      ok: !!allowNoAstral,
      reason: allowNoAstral
        ? `SHIPPING WITHOUT astral-scm on purpose (MSPC_ALLOW_NO_ASTRAL=1): ${problem}. mode:'git' is unaffected and mode:'auto' falls back, but this build carries no ASTRAL backend.`
        : `${problem}. Run \`MSPC_RELEASE_BUILD=1 npm run vendor:astral\` before packaging, or set MSPC_ALLOW_NO_ASTRAL=1 to ship deliberately without the ASTRAL backend.`
    };
  }
  if (requireRelease && stamp.releaseBuild !== true) {
    return { ok: false, reason: `the vendored astral-scm was NOT produced by a release build (releaseBuild: ${JSON.stringify(stamp.releaseBuild)}) — only MSPC_RELEASE_BUILD=1 enforces the ancestor-of-main gate and the pin, so this copy was never checked against either.` };
  }
  if (stamp.dirty !== false) {
    return { ok: false, reason: `the vendored astral-scm came from a DIRTY ASTRAL checkout (dirty: ${JSON.stringify(stamp.dirty)}) — its provenance is not reproducible from any commit.` };
  }
  if (String(stamp.astralSha).toLowerCase() !== pin.sha) {
    return { ok: false, reason: `the vendored astral-scm is ASTRAL ${stamp.astralSha}, but vendor/astral-scm.pin pins ${pin.sha}. Re-vendor at the pinned commit, or bump the pin in the same commit as the vendor.` };
  }
  if (stamp.pinned !== undefined && stamp.pinned !== null && String(stamp.pinned).toLowerCase() !== pin.sha) {
    return { ok: false, reason: `the vendored copy was checked against pin ${stamp.pinned}, but the pin is now ${pin.sha} — the pin moved after this vendor, so this is a stale copy with a fresh-looking stamp. Re-vendor.` };
  }
  return { ok: true, reason: null };
}

function main() {
  const pin = readAstralPin();
  const { stamp, problem } = readVendoredStamp();
  const allowNoAstral = process.env.MSPC_ALLOW_NO_ASTRAL === '1';
  const r = checkVendoredStamp({ pin, stamp, problem, allowNoAstral });
  if (!r.ok) {
    console.error(`[check-astral-pin] REFUSING TO PACKAGE: ${r.reason}`);
    process.exit(1);
  }
  if (r.reason) console.warn(`[check-astral-pin] WARNING: ${r.reason}`);
  else console.log(`[check-astral-pin] ok: vendored astral-scm is the pinned ASTRAL ${pin.sha}, from a clean release vendor`);
}

if (require.main === module) main();
else module.exports = { readVendoredStamp, checkVendoredStamp, main, DEST };
