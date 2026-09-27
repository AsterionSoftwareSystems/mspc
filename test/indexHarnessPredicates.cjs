'use strict';

/**
 * t-905 — the predicates that decide whether a file is an index.ts-slicing harness, and whether it
 * builds its own vm scope. They live here, in a plain helper, for one measured reason: t-902's cases
 * used to `require` the t-778 TEST file to reach them, which registered that test file twice and
 * counted its cases twice (Kelly's nit). **No test should be another test's API.**
 *
 * WHY THE SCANNER AND NOT A REGEX. The first version stripped comments with
 * `.replace(/\/\/.*$/gm, '')`, and Kelly found the hole: a string containing `//` — `'file://x'` — made
 * that regex eat the REST OF THE LINE, so a `vm.createContext(` after it on the same line became
 * invisible. I had announced exactly this risk ("a `//` inside a string, e.g. a URL") in the plan and
 * then measured only that the population stayed at 6, which is a weaker check than the one I promised.
 * TypeScript's scanner is already a dependency and it is the thing that actually knows a string from a
 * comment, so the question is asked of it instead of a regex.
 */

const ts = require('typescript');

/** Comments blanked, everything else byte-for-byte; newlines kept so line numbers still mean something. */
function stripComments(src) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, /* skipTrivia */ false,
    ts.LanguageVariant.Standard, src);
  let out = '';
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    const text = scanner.getTokenText();
    out += (token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia)
      ? text.replace(/[^\n]/g, ' ')
      : text;
  }
  return out;
}

/**
 * Files whose SUBJECT is this guard. They necessarily contain every string it searches for — the guard
 * quotes them in regexes, t-902's cases quote them in template-literal FIXTURES — so both land in the
 * population on text alone, and stripping comments cannot help because a fixture is a string. Excluded
 * by NAME, with the reason, rather than left to an exemption that happens to hold.
 */
const SELF_REFERENTIAL = new Set([
  't778-vm-context-seeding.test.cjs',
  't902-guard-is-syntactic.test.cjs'
]);

/** Not bound to how the vm module was named: `vm2.runInContext(` is the same harness with a rename. */
const slicesInVm = (src) => /\.runInContext\s*\(|\.runInNewContext\s*\(/.test(stripComments(src));
const usesSeedHelper = (src) => /\b(?:teamModuleVarPrelude|createIndexContext)\s*\(/.test(stripComments(src));
const buildsOwnScope = (src) => /\.createContext\s*\(/.test(stripComments(src)) && !usesSeedHelper(src);


// NOTE: the SWEEP deliberately stays in t778-vm-context-seeding.test.cjs, not here. Moving it made
// t-750 red with "listed as tree-scan, now indexed against nothing": that manifest only indexes
// *.test.cjs, so a plain .cjs helper can never BE a listed repo-wide guard, however honestly it
// scans. Widening t-750's file set is its own card, not a thing to smuggle into this one. Measured
// with the detector's own basesFor(): it attributes tree-scan to whichever file holds the readdirSync.
module.exports = { stripComments, slicesInVm, usesSeedHelper, buildsOwnScope, SELF_REFERENTIAL };
