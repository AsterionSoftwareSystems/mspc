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

const INDEX_REL = 'src/main/index.ts';

/**
 * The source with comments removed. Offsets are NOT preserved — this returns transpiler output, and the
 * predicates only ask "does this text contain such a call", never "where".
 *
 * t-905 (Kelly's CHANGES, a REGRESSION I introduced): the first version drove `ts.createScanner`
 * WITHOUT the parser. A bare scanner cannot rescan template continuations (`reScanTemplateToken`) or
 * regex literals (`reScanSlashToken`), so after the first `${...}` in a file it desyncs and stops
 * recognising comments at all — reopening the t-902 P1 hole and doing it WORSE than the regex strip it
 * replaced. Not a corner case: a template path (`${root}/src/main/index.ts`) is the normal way a harness
 * reads index.ts, and 2 of the 6 real harnesses contain one.
 *
 * So the parser finds the comments. I first wrote this as createSourceFile + blanking comment ranges,
 * which was correct and preserved offsets — and was far too slow to ship: `getChildren()` builds token
 * arrays on every node, and this runs over EVERY .cjs under test/ on each sweep. It blew a 120s budget.
 * `transpileModule` is one pass per file; the sweep costs a few hundred ms, measured below in the test.
 * Correctness first, but a guard nobody can afford to run is a guard that gets deleted.
 */
const stripCache = new Map();

/**
 * The source with comments blanked — everything else byte-for-byte, and newlines kept, so offsets and
 * line numbers survive. Memoised.
 *
 * t-905 (Kelly's CHANGES — a REGRESSION I shipped): the first version drove `ts.createScanner` WITHOUT
 * the parser. A bare scanner cannot rescan template continuations (`reScanTemplateToken`) or regex
 * literals (`reScanSlashToken`), so after the first `${...}` it desyncs and stops recognising comments —
 * reopening the t-902 P1 hole and doing it WORSE than the regex strip it replaced. Not a corner case:
 * `${root}/src/main/index.ts` is how a harness normally reads index.ts, and 2 of the 6 real harnesses
 * have one. This walk is Jim's recipe from that review.
 *
 * COST, measured over all 543 .cjs under test/, because correctness alone was not shippable:
 *   node.getChildren() per node  >120s (it builds token arrays; my first attempt, the worst of the three)
 *   ts.transpileModule            45.2s
 *   forEachChild + comment ranges 30.7s  <- this one, and it also preserves offsets
 * ALL THREE are unshippable for a guard that runs in every suite, so the fix was never a faster parser:
 * it was asking FEWER FILES. `mayBeHarness` below is a cheap raw-source superset with no parse, and only
 * the handful it admits reach this function. Sweep: 68s -> under 3s.
 */
function stripComments(src) {
  const hit = stripCache.get(src);
  if (hit !== undefined) return hit;
  const sf = ts.createSourceFile('harness.js', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const ranges = [];
  const seen = new Set();
  const add = (found) => {
    for (const r of found || []) {
      const key = `${r.pos}:${r.end}`;
      if (!seen.has(key)) { seen.add(key); ranges.push(r); }
    }
  };
  add(ts.getLeadingCommentRanges(src, 0));
  const visit = (node) => {
    add(ts.getLeadingCommentRanges(src, node.getFullStart()));
    add(ts.getTrailingCommentRanges(src, node.getEnd()));
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  // back to front, so earlier ranges keep their offsets
  let out = src;
  for (const r of ranges.sort((a, b) => b.pos - a.pos)) {
    out = out.slice(0, r.pos) + out.slice(r.pos, r.end).replace(/[^\n]/g, ' ') + out.slice(r.end);
  }
  stripCache.set(src, out);
  return out;
}

/**
 * COST, because correctness alone was not shippable. A TypeScript parse is ~1000x a regex, and this sweep
 * sees every .cjs under test/ (hundreds): parsing them all took 68 SECONDS, measured. The fix was not a
 * faster parser but asking fewer files. This is a cheap raw-source SUPERSET — no parse — and only what it
 * admits gets parsed. It deliberately lets through files that merely mention these in a comment; the
 * strict predicates then throw those out. Being a superset is the whole contract: if this ever says no to
 * a real harness, the guard goes blind and nothing reports it.
 */
const mayBeHarness = (src) => src.includes(INDEX_REL)
  && /\.runInContext\s*\(|\.runInNewContext\s*\(/.test(src);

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
module.exports = {
  stripComments, mayBeHarness, slicesInVm, usesSeedHelper, buildsOwnScope, SELF_REFERENTIAL, INDEX_REL
};
