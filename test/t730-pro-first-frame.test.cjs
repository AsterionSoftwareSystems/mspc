'use strict';

/**
 * t-730 — a profile that works in Pro must not open in Chill.
 *
 * Nicolás, measured on his machine: "se abre en modo chill, unos segundos y pasa
 * solo al modo pro". The preference was never lost — the first frames simply had
 * nothing to paint Pro with, so they painted the other view. He asked why the two
 * depend on each other at all, and the answer is that they should not: the wait
 * for a terminal is legitimate, showing Chill during it is not.
 *
 * THREE rules are pinned, because the bug needed all three to be wrong:
 *   1. the SKIN of the first frame. It fell back to a hardcoded 'office', so a
 *      Pro profile painted the classic floor until `config` arrived from main.
 *   2. the STORED VIEW. Pro is the default, so "never touched the toggle" and
 *      "works in Pro" are one state held as an EMPTY KEY — and an empty key also
 *      means "fresh install, keep the wizard on Office". Rule 1 alone therefore
 *      does nothing for the profile that never chose, which may well be Nicolás's
 *      (he said he works in Pro, not that he clicked a button). It is closed by
 *      writing the de-facto choice down once `config` proves onboarding is done.
 *   3. the LAYERS that key on the skin. The shell gated on the view AND the skin;
 *      the modal layer gated on the skin alone, so dialogs — the Teams pairing
 *      confirm among them — mounted through the Office branch while the shell was
 *      already Pro.
 *
 * THE SOURCE PINS READ COMPILED CODE, NOT TEXT. The first version matched raw
 * source, and Oscar defeated it by COMMENTING OUT the real line and writing the
 * defect underneath: 9/9 green with the bug live. Same defect as the t-719
 * scanner that read prose as code. Every pin below runs the source through
 * `ts.transpileModule({ removeComments: true })` first, and Oscar's mutation is
 * kept as a POSITIVE CONTROL that must fail to match.
 *
 * NOT COVERED, and it needs the app: that the Pro starting state LOOKS right, and
 * how long it is on screen. Both are measurements for a running build (t-699).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

/** Source with every comment removed, so a pin cannot be satisfied by prose. */
function stripComments(source, fileName) {
  return ts.transpileModule(source, {
    compilerOptions: {
      removeComments: true,
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.Preserve
    },
    fileName
  }).outputText;
}
const code = (p) => stripComments(read(p), path.basename(p));

/** The single `materializeViewPreference(...)` argument, as compiled source.
 *  Non-greedy to the statement's `);`, so a wrapped form such as
 *  `Boolean(config?.onboardingComplete)` is captured whole rather than clipped. */
function callArg(compiled) {
  const m = compiled.match(/materializeViewPreference\((.*?)\);/);
  assert.ok(m, 'no materializeViewPreference(...) call found at all');
  return m[1];
}

/**
 * t-733: does that argument REPORT the onboarding state, or merely mention it?
 *
 * Matching the argument's text cannot tell those apart, in either direction. The
 * exact-text version cried over `!!config?.onboardingComplete`, which is the same
 * value; the loosened "must mention onboardingComplete" version accepted
 * `config?.onboardingComplete || true`, `?? true`, `!== false` and — worst —
 * `!config?.onboardingComplete`, a single stray `!` that reports the OPPOSITE of
 * the fact. Mentioning a name is not reporting its value.
 *
 * So the argument is EVALUATED instead, as the pure expression over `config` that
 * it is, and held to the only table that matters.
 *
 * A form that is not a pure expression over `config` — one reaching for another
 * variable — throws here and is reported as failing. That is deliberate and it is
 * the safe side: this pin would rather refuse an argument it cannot evaluate than
 * pass one it cannot understand.
 */
function reportsOnboarding(arg) {
  const evalWith = (config) => new Function('config', `return (${arg});`)(config);
  try {
    return evalWith({ onboardingComplete: true }) === true
      && evalWith({ onboardingComplete: false }) !== true
      // Present but falsy WITHOUT being `false`. The first version of this table
      // asked only about true / false / missing-field / missing-config, so a
      // two-clause spelling could satisfy all four and still report true for a
      // value that is not a completed onboarding. Nothing produces these today —
      // the field is a boolean — which is exactly why the table has to say so:
      // the guarantee is about what the ARGUMENT does, not about what the field
      // currently happens to hold.
      && evalWith({ onboardingComplete: 0 }) !== true
      && evalWith({ onboardingComplete: '' }) !== true
      && evalWith({ onboardingComplete: null }) !== true
      && evalWith({}) !== true
      && evalWith(undefined) !== true;
  } catch {
    return false; // unevaluatable: refused, never waved through
  }
}

// --- 1. the first frame's skin --------------------------------------------

const loadTs = require('./load-ts.cjs');
const { firstFrameSkin, viewPreferenceToPersist, skinForView, prefersFocusModeFrom } =
  loadTs('src/renderer/src/store/focusMode.ts');

test('t730: with no stored skin, the first frame follows the stored VIEW', () => {
  assert.equal(firstFrameSkin(null, '1'), 'professional', 'a Pro profile opens Pro');
  assert.equal(firstFrameSkin(null, '0'), 'office', 'a Chill profile still opens Chill');
});

test('t730: an EXPLICIT stored skin still wins over the view', () => {
  assert.equal(firstFrameSkin('office', '1'), 'office');
  assert.equal(firstFrameSkin('professional', '0'), 'professional');
});

test('t730: an unreadable or junk skin value falls through to the view, not to the floor', () => {
  for (const junk of ['', 'OFFICE', 'pro', 'null', 'undefined']) {
    assert.equal(firstFrameSkin(junk, '1'), 'professional', `junk skin ${JSON.stringify(junk)}`);
  }
});

test('t730: with NO stored view the first frame is Office — and that is a gap, not the fix', () => {
  // Said plainly because the first version of this file said the opposite. The
  // first frame cannot tell a fresh install from an onboarded profile that never
  // chose: `config` has not arrived. Office is correct for the wizard and WRONG
  // for the onboarded profile, and these two lines together ARE the jump.
  assert.equal(firstFrameSkin(null, null), 'office');
  assert.equal(skinForView(prefersFocusModeFrom(null)), 'professional',
    'the effect wants Pro, the first frame painted Office: that difference is the flash');
  // Which is why rule 2 exists — see below.
});

// --- 2. the stored view: the gap above is closed by writing it down ---------

test('t730: an onboarded profile that never chose gets its de-facto Pro written down', () => {
  assert.equal(viewPreferenceToPersist(null, true, true), '1',
    'the profile that "works in Pro" without ever clicking keeps flashing Office forever');
});

test('t730: an explicit choice is NEVER overwritten, including an explicit Chill', () => {
  assert.equal(viewPreferenceToPersist('0', false, true), null);
  assert.equal(viewPreferenceToPersist('1', true, true), null);
  assert.equal(viewPreferenceToPersist('0', true, true), null,
    'even when the store disagrees with it, a written choice is the user speaking');
});

test('t730: mid-onboarding the rule itself refuses, whatever the caller thinks', () => {
  // The condition lives in the RULE, not in the call site. The earlier shape put
  // it in an effect's early return, which protected the single call that existed
  // and nothing else: a second, ungated call runs before the wizard's own early
  // return and writes '1' mid-onboarding, leaving a fresh install in Pro.
  assert.equal(viewPreferenceToPersist(null, true, false), null,
    'a fresh install gets a preference it never made — the wizard opens in Pro');
  assert.equal(viewPreferenceToPersist(null, false, false), null);
});

test('t730: only the boolean true writes — a truthy STRING must not pass for consent', () => {
  // The guard was `!onboardingComplete`, so the string "false" — truthy in JS —
  // wrote '1'. That is not a caller lying: "false" DENIES the fact and the rule
  // read it as consent, which is the opposite of what it says. It needs no bad
  // faith either; it is what comes off an untyped edge (IPC, an old JSON, a
  // setting that used to be a string). `!== true` closes the whole category.
  for (const truthy of ['false', 'no', 1, {}, [], 'true']) {
    assert.equal(viewPreferenceToPersist(null, true, truthy), null,
      `${JSON.stringify(truthy)} was accepted as onboarding-complete`);
  }
  for (const falsy of [undefined, null, false, 0, '', NaN]) {
    assert.equal(viewPreferenceToPersist(null, true, falsy), null, `${String(falsy)} must stay closed`);
  }
  assert.equal(viewPreferenceToPersist(null, true, true), '1', 'and the real boolean still writes');
});

test('t730: the write is gated on onboarding, which is the only fresh-install signal', () => {
  const APPC = code('src/renderer/src/App.tsx');
  const STOREC = code('src/renderer/src/store/store.ts');
  assert.match(STOREC, /materializeViewPreference: \(onboardingComplete\) => \{/,
    'the store no longer owns the write, or it stopped taking the onboarding fact as an argument');
  assert.match(STOREC, /viewPreferenceToPersist\(\s*window\.localStorage\.getItem\(LS_FOCUS_MODE\),\s*get\(\)\.prefersFocusMode,\s*onboardingComplete\)/);
  // t-733: what this guards is that the caller REPORTS the real onboarding state
  // rather than asserting one, so it pins what the argument MENTIONS, not how it
  // is spelled. The literal text was pinned twice (here and in a test of its own),
  // and rewriting the caller to the exactly-equivalent `!!config?.onboardingComplete`
  // turned both red — a pin failing for something unrelated to what it guards,
  // which is the thing this file criticises elsewhere. Worse doubled: loosening
  // one copy still leaves the other's red, so the fix reads as not having worked.
  // One copy, and the only spelling actually rejected is the dangerous one.
  assert.equal(reportsOnboarding(callArg(APPC)), true,
    'the call no longer reports the real onboarding state (a literal, an inverted test, or a default that forces true)');
  // UNIQUENESS, not just presence. The previous version asserted that the gated
  // call EXISTED and never that it was the only one, so a second ungated call
  // added elsewhere in the file left the suite green while a fresh install
  // onboarded into Pro. Counting is the difference between "a safe call exists"
  // and "every call is safe".
  const calls = APPC.match(/materializeViewPreference\(/g) ?? [];
  assert.equal(calls.length, 1, `expected exactly one caller, found ${calls.length}`);
});

// --- 3. the module, exercised rather than read -----------------------------

const store = new Map([['cth.prefersFocusMode', '1']]);
globalThis.window = {
  localStorage: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); }
  }
};
globalThis.document = { documentElement: { dataset: {} } };

test('t730: a Pro profile with no stored skin paints the FIRST frame in Pro', () => {
  const { appSkin } = loadTs('src/renderer/src/design/skin.ts');
  assert.equal(appSkin(), 'professional',
    'the first frame is the classic floor again — a Pro profile opens in Chill');
  assert.equal(globalThis.document.documentElement.dataset.cthSkin, 'professional',
    'and <html> says so, so the state is readable from the DOM');
});

// --- 4. the layers, pinned on COMPILED code --------------------------------

const APP = code('src/renderer/src/App.tsx');
const PRO_VIEW = /const proView = prefersFocusMode && skin === 'professional';/;

test('t730: one predicate names Pro, and the modal layer uses it instead of the skin alone', () => {
  assert.match(APP, PRO_VIEW, 'the shared predicate is gone; layers can disagree about Pro again');
  assert.match(APP, /\{proView \? \(\(\) => \{/,
    'the modal layer keys on the skin alone again — dialogs mount in the Chill layer');
  assert.doesNotMatch(APP, /\{skin === 'professional' \? \(\(\) => \{/);
});

test("t730: POSITIVE CONTROL — Oscar's comment-out mutation must not satisfy the pin", () => {
  // He commented the real line and wrote the defect below it. Against raw text
  // that read as a match and the suite went green with the bug live. Against
  // compiled code the commented line is not there at all.
  const real = "  const proView = prefersFocusMode && skin === 'professional';\n";
  const raw = read('src/renderer/src/App.tsx');
  assert.ok(raw.includes(real), 'the mutation target moved; this control is no longer testing anything');
  const mutant = raw.replace(real, `  // ${real.trim()}\n  const proView = skin === 'professional';\n`);
  assert.notEqual(mutant, raw);

  assert.match(mutant, PRO_VIEW, 'the raw text still "contains" the line — this is what fooled the old pin');
  assert.doesNotMatch(stripComments(mutant, 'App.tsx'), PRO_VIEW,
    'a comment can satisfy this pin again: strip comments before matching');
});

test('t730: in Pro without a live terminal the centre is the Pro waiting state, not the classic floor', () => {
  assert.match(APP, /\{proView && !fullscreenAgentId && \(godStatus === 'booting' \|\| agentCount > 0\) \? \(\s*<ProStarting \/>/,
    'the Pro starting state is gone, so the classic floor fills the gap again');
  const gate = APP.indexOf('{proView && !fullscreenAgentId');
  const office = APP.indexOf('<OfficeFloor />');
  const elseBranch = APP.indexOf(') : (<>', gate);
  assert.ok(gate >= 0 && elseBranch > gate && office > elseBranch,
    'OfficeFloor is no longer inside the non-Pro branch');
});

test('t730: the empty floor keeps its call to action, so the wait can never hide it', () => {
  assert.match(APP, /\(godStatus === 'booting' \|\| agentCount > 0\)/);
  assert.match(APP, /\{agentCount === 0 && godStatus !== 'booting' && \(/);
});

test('t730: the Office toasts and the Pro overlay slot share one predicate, so neither state has none', () => {
  // Found while widening the modal gate: with the modals on `proView` and the
  // toasts still on `skin !== 'professional'`, the state {professional skin, Chill
  // view} rendered NO toasts at all — the Office half hidden by the skin, the Pro
  // half never reached because the modal layer had gone down the Office branch.
  assert.match(APP, /\{!proView && \(/, 'the Office toast gate drifted off the shared predicate');
});

test("t730: POSITIVE CONTROL — a second, ungated caller must not stay green", () => {
  // Oscar's second mutation. It type-checks and it is plausible-looking, and the
  // presence-only pin accepted it: 13/13 with a fresh install landing in Pro,
  // because that effect runs BEFORE the wizard's own early return. Two things
  // now stop it — the rule refuses without onboarding, and this count is 1.
  const raw = read('src/renderer/src/App.tsx');
  const anchor = '  }, [config?.onboardingComplete, prefersFocusMode]);\n';
  assert.ok(raw.includes(anchor), 'the mutation target moved; this control tests nothing');
  const mutant = raw.replace(
    anchor,
    anchor + '\n  useEffect(() => {\n    useStore.getState().materializeViewPreference();\n  }, []);\n'
  );
  assert.notEqual(mutant, raw);
  const mutantCode = stripComments(mutant, 'App.tsx');
  const calls = mutantCode.match(/materializeViewPreference\(/g) ?? [];
  assert.equal(calls.length, 2, 'the mutation did not land where this control expects it');
  assert.notEqual(calls.length, 1,
    'a second ungated caller satisfies the pin again — assert uniqueness, not presence');
});

test('t733: an EQUIVALENT rewrite of the caller stays green, a LITERAL does not', () => {
  // The defect this replaces: the assertion matched the argument's exact text, so
  // `!!config?.onboardingComplete` — the same value, the same type, the same
  // behaviour — read as a regression. It errs safe (false red, never false green),
  // which is why it did not block, but a pin that cries over an equivalent
  // refactor teaches people to ignore it, and an ignored pin guards nothing.
  const raw = read('src/renderer/src/App.tsx');
  // Substitute whatever argument is there NOW rather than a literal snippet: this
  // control must not itself break when the caller is legitimately respelled, which
  // is the defect it exists to prevent.
  const CALL = /materializeViewPreference\([^;]*\);/;
  assert.match(raw, CALL, 'the mutation target moved; this control tests nothing');

  const accepts = (arg) => {
    const compiled = stripComments(
      raw.replace(CALL, `materializeViewPreference(${arg});`), 'App.tsx');
    return reportsOnboarding(callArg(compiled));
  };

  // Equivalent spellings: all report the real state, all must pass.
  for (const arg of [
    'config?.onboardingComplete === true',
    '!!config?.onboardingComplete',
    'Boolean(config?.onboardingComplete)',
    'config?.onboardingComplete ?? false'
  ]) assert.equal(accepts(arg), true, `an equivalent caller went red: ${arg}`);

  // Dangerous spellings, every one of which MENTIONS the field. A text pin that
  // asks for the mention waves the first four through, and the fourth is an
  // inverted report — one stray `!`, the commonest typo there is.
  for (const arg of [
    'true',
    '1',
    'config?.onboardingComplete || true',
    'config?.onboardingComplete ?? true',
    'config?.onboardingComplete !== false',
    '!config?.onboardingComplete',
    // Two-clause spellings that satisfy the true/false/missing rows and still
    // report true for a present-but-falsy value. These are the reason the three
    // rows above exist; without them both of these pass.
    'config?.onboardingComplete !== false && config?.onboardingComplete !== undefined',
    'config?.onboardingComplete == null ? false : config?.onboardingComplete !== false'
  ]) assert.equal(accepts(arg), false, `a caller that does not report the fact was accepted: ${arg}`);

  // And the safe side of "cannot evaluate": an argument reaching for something
  // that is not `config` is refused rather than assumed innocent.
  assert.equal(accepts('somethingElse.onboardingComplete'), false,
    'an unevaluatable argument was waved through instead of refused');
});

