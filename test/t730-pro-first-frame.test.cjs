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
 * Two independent rules are pinned here, because the bug needed BOTH to be wrong:
 *   1. the SKIN of the first frame (this file's behaviour half). It came from a
 *      hardcoded 'office' fallback, so a Pro profile painted the classic floor
 *      before `config` arrived from main and the effect caught it up.
 *   2. the LAYERS that key on it (the source half). The shell gated on the view
 *      AND the skin; the modal layer gated on the skin alone, so dialogs — the
 *      Teams pairing confirm among them — mounted through the Office branch while
 *      the shell was already Pro.
 *
 * NOT COVERED, and it needs the app: that the Pro starting state LOOKS right, and
 * how long it is actually on screen. Both are measurements for a running build,
 * and t-699 keeps this suite out of one.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// --- 1. the pure rule ------------------------------------------------------

const loadTs = require('./load-ts.cjs');
const { firstFrameSkin, skinForView, prefersFocusModeFrom } =
  loadTs('src/renderer/src/store/focusMode.ts');

test('t730: with no stored skin, the first frame follows the stored VIEW', () => {
  assert.equal(firstFrameSkin(null, '1'), 'professional', 'a Pro profile opens Pro');
  assert.equal(firstFrameSkin(null, '0'), 'office', 'a Chill profile still opens Chill');
});

test('t730: a profile that never chose keeps Office — a fresh install is NOT touched', () => {
  // The asymmetry is deliberate and it is the whole scope of this card. The VIEW
  // defaults to focus mode, so following it unconditionally would paint a fresh
  // install — and the onboarding wizard with it — professional. App.tsx keeps the
  // wizard on Office on purpose (its skin effect returns early until onboarding
  // completes), and skin-office-default.test.cjs pins the same promise. This card
  // fixes a STORED preference being contradicted, not what a new install looks like.
  assert.equal(prefersFocusModeFrom(null), true, 'the view default is still focus mode');
  assert.equal(firstFrameSkin(null, null), 'office', 'a fresh install must still open Office');
  assert.equal(skinForView(prefersFocusModeFrom(null)), 'professional',
    'and that is NOT because the view rule changed — it is that the view is not consulted here');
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

// --- 2. the module, exercised rather than read -----------------------------
// skin.ts decides the first frame at module load, so the storage has to be in
// place BEFORE it is required. This is the regression itself: with the old
// hardcoded fallback this case returned 'office' — the classic floor.

const store = new Map([['cth.prefersFocusMode', '1']]); // works in Pro, no skin ever chosen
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

// --- 3. the layers that key on it ------------------------------------------

const APP = read('src/renderer/src/App.tsx');

test('t730: one predicate names Pro, and the modal layer uses it instead of the skin alone', () => {
  assert.match(APP, /const proView = prefersFocusMode && skin === 'professional';/,
    'the shared predicate is gone; layers can disagree about Pro again');
  assert.match(APP, /\{proView \? \(\(\) => \{/,
    'the modal layer keys on the skin alone again — dialogs mount in the Chill layer during the catch-up window');
  assert.doesNotMatch(APP, /\{skin === 'professional' \? \(\(\) => \{/);
});

test('t730: in Pro without a live terminal the centre is the Pro waiting state, not the classic floor', () => {
  assert.match(APP, /\{proView && !fullscreenAgentId && \(godStatus === 'booting' \|\| agentCount > 0\) \? \(\s*<ProStarting \/>/,
    'the Pro starting state is gone, so the classic floor fills the gap again');
  // OfficeFloor must sit in the OTHER branch: if it is mounted unconditionally the
  // lazy chunk paints Chill underneath regardless of what is layered on top.
  const gate = APP.indexOf('{proView && !fullscreenAgentId');
  const office = APP.indexOf('<OfficeFloor />');
  const elseBranch = APP.indexOf(') : (<>', gate);
  assert.ok(gate >= 0 && elseBranch > gate && office > elseBranch,
    'OfficeFloor is no longer inside the non-Pro branch');
});

test('t730: the empty floor keeps its call to action, so the wait can never hide it', () => {
  // The gate deliberately requires a booting god or at least one agent: an empty
  // floor in Pro shows the add-agent prompt, not a wait that will never end.
  assert.match(APP, /\(godStatus === 'booting' \|\| agentCount > 0\)/);
  assert.match(APP, /\{agentCount === 0 && godStatus !== 'booting' && \(/);
});

test('t730: the Office toasts and the Pro overlay slot share one predicate, so neither state has none', () => {
  // Found while widening the modal gate: with the modals on `proView` and the
  // toasts still on `skin !== 'professional'`, the state {professional skin, Chill
  // view} rendered NO toasts at all — the Office half hidden by the skin, the Pro
  // half never reached because the modal layer had gone down the Office branch.
  assert.match(APP, /\{!proView && \(/, 'the Office toast gate drifted off the shared predicate');
  assert.doesNotMatch(APP, /\{skin !== 'professional' && \(\s*\n\s*<>/);
});

