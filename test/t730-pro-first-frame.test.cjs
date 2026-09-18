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

test('t730: the real call site is unaffected by the stricter guard', () => {
  // App.tsx already passes `config?.onboardingComplete === true`, a real boolean,
  // so tightening the rule changes nothing for the shipped path. Measured rather
  // than reasoned: the same expression is still what the single caller passes.
  assert.match(code('src/renderer/src/App.tsx'),
    /materializeViewPreference\(config\?\.onboardingComplete === true\)/);
});

test('t730: the write is gated on onboarding, which is the only fresh-install signal', () => {
  const APPC = code('src/renderer/src/App.tsx');
  const STOREC = code('src/renderer/src/store/store.ts');
  assert.match(STOREC, /materializeViewPreference: \(onboardingComplete\) => \{/,
    'the store no longer owns the write, or it stopped taking the onboarding fact as an argument');
  assert.match(STOREC, /viewPreferenceToPersist\(\s*window\.localStorage\.getItem\(LS_FOCUS_MODE\),\s*get\(\)\.prefersFocusMode,\s*onboardingComplete\)/);
  // Whitespace-tolerant on purpose: these pins read COMPILED output, and the
  // compiler picks its own formatting (it puts this `return;` on its own line).
  // A pin written against the source's layout would fail for a reason that has
  // nothing to do with the behaviour it guards.
  assert.match(APPC, /materializeViewPreference\(config\?\.onboardingComplete === true\)/,
    'the call stopped reporting the real onboarding state — a literal here re-opens the hole');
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

