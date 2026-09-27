'use strict';

/**
 * t-902 — the t-778 guard decided on TEXT, and three renames or one comment walked past it.
 *
 * Jim found two of these reviewing t-778; measuring them produced a third. Each case below is one
 * evasion, written as the source a harness author would plausibly write — not as an adversarial
 * string. That matters: the comment case in particular needs no bad faith at all, only a file that
 * explains why it does NOT use the helper.
 *
 * The OLD pattern is asserted alongside the new one in each case. Without that, a future
 * simplification could quietly restore the prefix-bound regex and these tests would still pass,
 * which is exactly the failure mode the t-778 guard itself had.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  slicesInVm, usesSeedHelper, buildsOwnScope, SELF_REFERENTIAL, mayBeHarness
} = require('./indexHarnessPredicates.cjs');
// The sweep still comes from the guard: t-750 only indexes *.test.cjs, so the readdirSync cannot move
// to the helper without widening that manifest — a separate card. So this one require stays.
const { harnesses } = require('./t778-vm-context-seeding.test.cjs');

// What the guard used to ask, kept here as the thing that must NOT come back.
const OLD_POPULATION = (src) => /vm\.runInContext|vm\.runInNewContext/.test(src);
const OLD_OFFENDER = (src) => /vm\.createContext\s*\(/.test(src) && !src.includes('teamModuleVarPrelude');

const ALIASED = `
const vm2 = require('node:vm');
const src = fs.readFileSync('src/main/index.ts', 'utf8');
const context = vm2.createContext({ readConfig: () => ({}) });
vm2.runInContext(slice, context);
`;

const MENTIONS_IN_A_COMMENT = `
const vm = require('node:vm');
const src = fs.readFileSync('src/main/index.ts', 'utf8');
// This file deliberately does not use teamModuleVarPrelude: the slice it evaluates touches one
// handle and seeding the rest would hide which one the case is about.
const context = vm.createContext({ readConfig: () => ({}) });
vm.runInContext(slice, context);
`;

const CALLS_THE_HELPER = `
const vm = require('node:vm');
const { teamModuleVarPrelude } = require('./indexTeamModuleVars.cjs');
const src = fs.readFileSync('src/main/index.ts', 'utf8');
const context = vm.createContext({});
vm.runInContext(teamModuleVarPrelude() + slice, context);
`;

// The sentence THIS GUARD's failure message tells the author to use. Kelly's find: requiring a call
// was not enough while the predicates read raw source, and my first fixture only looked like it
// covered this because it wrote the name WITHOUT parentheses.
const MENTIONS_WITH_PARENS = `
const vm = require('node:vm');
const src = fs.readFileSync('src/main/index.ts', 'utf8');
// Use createIndexContext() from ./indexTeamModuleVars.cjs — not here: this case is about one handle
// and seeding the rest would hide which one it is about.
const context = vm.createContext({ readConfig: () => ({}) });
vm.runInContext(slice, context);
`;

test('t-902: a comment saying createIndexContext() WITH parentheses no longer exempts', () => {
  // The old rule required a call and still lost, because it matched the comment. This is the exact
  // failure Kelly reproduced, and the string is the guard's own advice — the likeliest comment there is.
  const OLD_CALL_RULE = (src) => /\b(?:teamModuleVarPrelude|createIndexContext)\s*\(/.test(src);
  assert.equal(OLD_CALL_RULE(MENTIONS_WITH_PARENS), true,
    'premise: matching the raw source, the comment reads as a call and exempts the file');
  assert.equal(usesSeedHelper(MENTIONS_WITH_PARENS), false,
    'a call inside a comment is not a call — the predicates must read code, not prose');
  assert.equal(buildsOwnScope(MENTIONS_WITH_PARENS), true,
    'it hand-builds the scope and never calls the helper, so it must be NAMED');
});

test('t-902: an ALIASED vm no longer escapes the POPULATION filter', () => {
  assert.equal(OLD_POPULATION(ALIASED), false,
    'premise: the old filter was bound to the literal `vm.`, so an alias was never a candidate');
  assert.equal(slicesInVm(ALIASED), true,
    'a harness that renames the vm import must still be measured — escaping the population is worse '
    + 'than escaping the check, because nothing reports it at all');
});

test('t-902: an ALIASED vm no longer escapes the OFFENDER check either', () => {
  assert.equal(OLD_OFFENDER(ALIASED), false, 'premise: `/vm\\.createContext/` went blind on the alias');
  assert.equal(buildsOwnScope(ALIASED), true, 'it builds its own scope and does not call the helper');
});

test('t-902: MENTIONING the helper in a comment no longer exempts a file', () => {
  assert.equal(OLD_OFFENDER(MENTIONS_IN_A_COMMENT), false,
    'premise: `!src.includes(...)` let a file exempt itself by naming the helper in prose');
  assert.equal(usesSeedHelper(MENTIONS_IN_A_COMMENT), false, 'a mention is not a call');
  assert.equal(buildsOwnScope(MENTIONS_IN_A_COMMENT), true,
    'this is the case that needs no bad faith: the comment is honest and the exemption was an accident');
});

test('t-902: actually CALLING the helper still exempts — the documented escape keeps working', () => {
  assert.equal(usesSeedHelper(CALLS_THE_HELPER), true);
  assert.equal(buildsOwnScope(CALLS_THE_HELPER), false,
    'a file that seeds through the helper is not an offender; tightening must not break the way out');
});

test('t-902: the guard is excluded from its own population by NAME, not by an exemption', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const guard = fs.readFileSync(path.join(__dirname, 't778-vm-context-seeding.test.cjs'), 'utf8');
  // Its source necessarily contains every string it searches for.
  assert.ok(guard.includes('src/main/index.ts') && slicesInVm(guard),
    'the guard does land in its own population on text alone — which is why the exclusion is by name');
  assert.ok(/teamModuleVarPrelude\s*\(/.test(guard),
    'and its ERROR MESSAGE says teamModuleVarPrelude(), so a call-requiring exemption would STILL '
    + 'exempt it: a guard passing because of its own prose measures nothing');
});

// Kelly's P2. The regex strip ate the rest of any line containing `//` inside a STRING, so a
// `vm.createContext(` sitting after a URL on the same line went invisible. This is the case I promised
// to measure and then did not: I checked that the population stayed at 6 and never checked the string.
const URL_BEFORE_SCOPE = `
const vm = require('node:vm');
const src = fs.readFileSync('src/main/index.ts', 'utf8');
const where = 'file://x'; const context = vm.createContext({ readConfig: () => ({}) });
vm.runInContext(slice, context);
`;

test('t-905 (P2): a string containing // does not hide the code after it on that line', () => {
  const NAIVE_STRIP = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(NAIVE_STRIP(URL_BEFORE_SCOPE), /\.createContext\s*\(/,
    'premise: the regex strip swallowed the createContext call that follows the URL');
  assert.equal(slicesInVm(URL_BEFORE_SCOPE), true, 'it must still count as a vm harness');
  assert.equal(buildsOwnScope(URL_BEFORE_SCOPE), true,
    'the scanner knows a string from a comment, so the hand-built scope is NAMED');
});

// Kelly's two CHANGES cases for t-905. The bare scanner desynced after a template continuation, so a
// comment AFTER a `${...}` stopped being stripped — reopening P1 and doing it worse than the regex on
// main. A template path is how a harness normally reads index.ts: 2 of the 6 real ones have one.
const COMMENT_AFTER_TEMPLATE = `
const vm = require('node:vm');
const file = \`\${root}/src/main/index.ts\`;
// the usual way is createIndexContext() from ./indexTeamModuleVars.cjs
const context = vm.createContext({ readConfig: () => ({}) });
vm.runInContext(slice, context);
`;

const REGEX_LITERAL_BEFORE_SCOPE = `
const vm = require('node:vm');
const src = fs.readFileSync('src/main/index.ts', 'utf8');
const rx = /https?:\\/\\//; const context = vm.createContext({ readConfig: () => ({}) });
vm.runInContext(slice, context);
`;

test('t-905: a comment AFTER a template continuation is still stripped', () => {
  assert.equal(usesSeedHelper(COMMENT_AFTER_TEMPLATE), false,
    'the bare scanner desynced after ${...} and read this comment as code, exempting the file — worse '
    + 'than the regex it replaced, because template paths are how harnesses read index.ts');
  assert.equal(buildsOwnScope(COMMENT_AFTER_TEMPLATE), true, 'so the hand-built scope must be NAMED');
  assert.equal(slicesInVm(COMMENT_AFTER_TEMPLATE), true);
});

test('t-905: a regex literal containing // does not hide the call after it', () => {
  assert.equal(buildsOwnScope(REGEX_LITERAL_BEFORE_SCOPE), true,
    'a regex literal is not a comment; the scope declared after it on the same line must still be seen');
});

test('t-905: the prefilter ADMITS every harness shape — the superset contract, pinned', () => {
  // Kelly's M1, and the failure is described word for word in mayBeHarness's own docstring: "if it
  // ever says NO to a real harness the guard is blind and nothing reports it". I wrote that sentence in
  // the commit that introduced the prefilter and did not pin it. Narrowing the prefilter to a literal
  // `vm.` receiver left every case green, because the alias cases above call slicesInVm/buildsOwnScope
  // DIRECTLY and never pass through the prefilter — while a real aliased harness escaped the guard.
  // The population floor does not help: all six real harnesses say `vm.`, so they hold the floor up
  // and hide the hole. The floor catches a prefilter that rejects EVERYTHING; this catches one that
  // rejects a SUBSET, which is the failure the contract actually describes.
  const shapes = {
    ALIASED, MENTIONS_IN_A_COMMENT, CALLS_THE_HELPER, MENTIONS_WITH_PARENS,
    URL_BEFORE_SCOPE, COMMENT_AFTER_TEMPLATE, REGEX_LITERAL_BEFORE_SCOPE
  };
  const refused = Object.entries(shapes).filter(([, src]) => !mayBeHarness(src)).map(([name]) => name);
  assert.deepEqual(refused, [],
    `the prefilter refused ${refused.join(', ')} — those files would never reach the strict predicates, so `
    + 'a hand-built scope in them would go unreported. The prefilter may admit too much (the strict '
    + 'predicates throw that out); it must never admit too little.');
});

test('t-902: the exclusion is IN EFFECT — the guard is absent from the population it sweeps', () => {
  // Jim's nit, and he is right: the case above pins the PREMISE (the guard does land in its own
  // population on text alone) and never pinned the EXCLUSION. Deleting the exclusion left every case
  // green, because the guard's own error message contains `createIndexContext()` — so without the
  // exclusion it is counted as a SEEDED harness (population 7) and nothing goes red. A card about
  // guards that pass on their own prose shipping an unpinned exclusion would have been the joke
  // writing itself.
  const names = harnesses().map((h) => h.name);
  for (const self of SELF_REFERENTIAL) {
    assert.ok(!names.includes(self),
      `${self} is being swept: a file whose subject is this guard quotes every string it searches for `
      + '(regexes here, template-literal fixtures in t-902), so it lands in the population on text alone');
  }
  assert.ok(!names.includes('t778-vm-context-seeding.test.cjs'),
    'the guard is sweeping itself: it would be counted as a harness of index.ts because its source '
    + 'quotes the strings it searches for, and exempted because its message quotes the helper');
  assert.ok(names.length >= 4,
    `population is ${names.length}; the exclusion must remove exactly the guard, not shrink the sweep`);
});
