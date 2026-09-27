'use strict';

/**
 * t-778: A HARNESS THAT EVALUATES A SLICE OF index.ts CANNOT QUIETLY FALL BEHIND IT.
 *
 * The failure this guards has cost three gates (t-772, the one after it, t-800), and it always
 * arrives the same way: a harness extracts a function out of `src/main/index.ts` with the AST and
 * hand-builds the module scope that slice expects. The layer then grows one more `team*` handle, the
 * slice reads an identifier nobody declared, and `ReferenceError` lands — never for the author of
 * the new handle, because these files only execute in a FULL suite (Jim's point on t-805), always
 * for whoever is holding the next gate, in a file about something else entirely.
 *
 * t-805 derived the handle list from the source, which removed the drift where it was applied. The
 * audit for this card found it was applied at two of six such contexts: t704 through the prelude,
 * and ONE of t706's two through a private one-liner. The other four were correct only by luck —
 * their slices happened not to reach an unprovided handle. So the seeding now lives in
 * `createIndexContext`, and this test keeps the cheap path from coming back.
 *
 * The rule is deliberately about the FILE, not the call: a file that slices index.ts and still
 * reaches for `vm.createContext` is one context away from the same bug, and t706 is the proof —
 * it had a seeded context and an unseeded one, and nothing said so.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const INDEX_REL = 'src/main/index.ts';

/**
 * t-902 — the two predicates, NOT bound to how the vm module was named, and exported so a synthetic
 * source can be fed to them without writing a probe file into test/.
 *
 * Jim's review of t-778 found this guard deciding on TEXT when the question is syntactic, and three
 * evasions were then measured:
 *   1. `vm2.createContext(` — an ALIAS escaped `/vm\.createContext/`, so the offender check went blind;
 *   2. the same alias escaped the POPULATION filter too, so the file never even became a candidate —
 *      one rename, invisible twice;
 *   3. `!src.includes('teamModuleVarPrelude')` exempted any file that merely MENTIONED the helper, so
 *      a file explaining in a comment why it does NOT use it exempted itself. No bad faith needed.
 *
 * The prefix is dropped and the exemption now requires a CALL. Widening was measured before it was
 * written: the only other `.createContext(` under test/ is `_GlContextSystem.createContext(` in
 * office-gl-recovery.test.cjs, which neither slices index.ts nor runs a vm — so it cannot become a
 * false positive through this door.
 */
/**
 * t-902 (Kelly's CHANGES) — the predicates read CODE, not prose.
 *
 * Requiring a call was not enough. `usesSeedHelper` ran on the raw source, so a comment saying
 * `createIndexContext()` — WITH the parentheses — still exempted a hand-built scope. And that is not
 * a contrived string: it is the sentence THIS GUARD'S OWN failure message tells the author to use
 * ("Use createIndexContext() from ./indexTeamModuleVars.cjs"), i.e. exactly what somebody pastes into
 * a comment while justifying an exception. The fix I shipped first only looked fixed because my
 * fixture wrote the name without parentheses — my test's NAME was false in the general case.
 */
/**
 * Files whose SUBJECT is this guard. They necessarily contain every string it searches for — this one
 * quotes them in regexes, and t-902's cases quote them in template-literal FIXTURES — so both land in
 * the population on text alone. Stripping comments does not help: a fixture is a string, not a
 * comment. t-902's own file was exempt only because one fixture says `createIndexContext(`, which is
 * the very accident this card exists to remove, one level further out. Excluded by NAME, with the
 * reason, rather than left to an exemption that happens to hold.
 */
const SELF_REFERENTIAL = new Set([
  't778-vm-context-seeding.test.cjs',
  't902-guard-is-syntactic.test.cjs'
]);

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

const slicesInVm = (src) => /\.runInContext\s*\(|\.runInNewContext\s*\(/.test(stripComments(src));
const usesSeedHelper = (src) => /\b(?:teamModuleVarPrelude|createIndexContext)\s*\(/.test(stripComments(src));
const buildsOwnScope = (src) => /\.createContext\s*\(/.test(stripComments(src)) && !usesSeedHelper(src);

module.exports = { slicesInVm, usesSeedHelper, buildsOwnScope, harnesses, stripComments, SELF_REFERENTIAL };

function harnesses() {
  // `__dirname` straight into readdirSync, not through an alias: this sweep IS a repo-wide guard
  // (a harness added anywhere under test/ is inside its subject), so it belongs in
  // test/fixtures/repo-wide-string-guards.json — and t-816 found that the detector could not follow
  // a seed held in an alias, which is how two existing sweeps came to be missing from that file.
  // Written in the form the detector resolves today, so this guard is listed correctly whether or
  // not t-816's fix has landed. The fix is still right; this just does not lean on it.
  return fs.readdirSync(__dirname)
    .filter((f) => f.endsWith('.cjs'))
    .map((f) => ({ name: f, src: fs.readFileSync(path.join(__dirname, f), 'utf8') }))
    // THIS file is excluded by name, not by an exemption. Its source necessarily contains every
    // string it searches for — including `src/main/index.ts` and a `.runInContext(` — so it lands in
    // its own population and then exempts itself because its ERROR MESSAGE says
    // `teamModuleVarPrelude()`. t-902: a guard that passes because of its own prose is not measuring
    // anything. A guard is not a harness of index.ts; say so once, here.
    .filter((h) => !SELF_REFERENTIAL.has(h.name))
    // Slices index.ts AND runs code in a vm: the two halves that make the drift possible.
    // INDEX_REL is checked on stripped source for the same reason: a file that merely NAMES
    // src/main/index.ts in a comment is not slicing it.
    .filter((h) => stripComments(h.src).includes(INDEX_REL) && slicesInVm(h.src));
}

test('t778: every index.ts-slicing harness seeds the derived module handles', () => {
  const found = harnesses();
  // If this drops to nothing the guard has stopped measuring, which is the failure mode of a
  // guard written against a moving population — say so instead of passing quietly.
  assert.ok(found.length >= 4,
    `only ${found.length} index.ts-slicing vm harnesses found; this guard is looking in the wrong `
    + 'place or the detection stopped matching. A guard that measures nothing passes.');

  const offenders = found
    .filter((h) => buildsOwnScope(h.src))
    .map((h) => h.name);
  assert.deepEqual(offenders, [],
    'these harnesses evaluate a slice of src/main/index.ts but build the vm scope themselves:\n  '
    + offenders.join('\n  ')
    + '\nUse createIndexContext() from ./indexTeamModuleVars.cjs (it seeds every module handle the '
    + 'source declares, and your own values still win), or declare them in the code with '
    + 'teamModuleVarPrelude(). Hand-building the scope is correct only until the layer grows one '
    + 'more handle, and then it fails in someone else\'s gate.');
});

test('t778: the seeding is DERIVED from the source, and a supplied value still wins', () => {
  const vm = require('node:vm');
  const { createIndexContext, teamModuleVarNames } = require('./indexTeamModuleVars.cjs');
  const names = teamModuleVarNames();
  assert.ok(names.length >= 10,
    `only ${names.length} module handles derived from ${INDEX_REL}; the derivation is the whole `
    + 'point, so a near-empty list means it stopped reading the source.');

  const ctx = createIndexContext({ teamLink: { real: true } });
  const unsupplied = names.find((n) => n !== 'teamLink');
  assert.equal(vm.runInContext(unsupplied, ctx), null,
    `${unsupplied} must be declared null, so a slice that reads it gets "nothing went wrong" `
    + 'instead of a ReferenceError');
  assert.deepEqual(vm.runInContext('teamLink', ctx), { real: true },
    'a value the harness supplies must beat the seed, or seeding would destroy the fixtures');
  // And it is NOT a blanket global bag: an unknown name must still be a loud ReferenceError,
  // because that is what catches a slice reaching for something nobody has thought about.
  // Matched by NAME, not by constructor: a vm context is its own realm, so the error it throws has
  // an identical name and a different prototype, and `assert.throws(fn, ReferenceError)` fails with
  // "identical name but a different prototype". Fitting for this card — the harness's environment
  // is not the code's environment, which is the whole class of bug being guarded here.
  assert.throws(() => vm.runInContext('somethingNobodyDeclared', ctx),
    (e) => e.name === 'ReferenceError' && /somethingNobodyDeclared/.test(e.message));
});
