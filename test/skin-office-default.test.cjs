'use strict';

/**
 * The skin system adds a SECOND set of values for the same `--cth-*` tokens. The
 * client rule it has to obey is the one that governed the whole adoption: add,
 * adapt, but take NOTHING away. Office is what this app has always looked like
 * and it stays the default and stays intact.
 *
 * Two halves, and both are exercised rather than read:
 *   - the module: skin.ts already wraps every DOM and storage touch in try/catch
 *     "for SSR/tests", so it runs as plain Node. A minimal window/document is
 *     supplied so the STAMPING can be observed too — the claim that both values
 *     are stamped on <html>, not just `professional`, is the one that makes the
 *     current state readable from the DOM.
 *   - tokens.css: declarative config, where the text is not a proxy for the
 *     wiring, it IS the wiring — the browser reads this exact file. The
 *     degradation risk is a token that exists ONLY in a professional block: in
 *     Office it would then evaluate to nothing at all.
 *
 * NOT COVERED, and it needs the app: that either skin actually LOOKS right.
 * Nobody has yet seen this rendered. Contrast ratios, the dark ink ramp, and
 * whether the Pro type scale reads at 13px are measurements for a running build.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const store = new Map();
globalThis.window = {
  localStorage: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); }
  }
};
globalThis.document = { documentElement: { dataset: {} } };

const loadTs = require('./load-ts.cjs');
const { appSkin, setAppSkin } = loadTs('src/renderer/src/design/skin.ts');

const stamped = () => globalThis.document.documentElement.dataset.cthSkin;

test('office is the default, and it is stamped rather than left blank', () => {
  assert.equal(appSkin(), 'office', 'the fork ADDS a skin, it does not replace the one that exists');
  assert.equal(stamped(), 'office', 'both values are stamped, so the live state is readable from the DOM');
  assert.equal(store.get('cth.skin'), undefined, 'and defaulting writes nothing — no silent migration');
});

test('switching skins moves the stamp and persists the choice', () => {
  setAppSkin('professional');
  assert.equal(appSkin(), 'professional');
  assert.equal(stamped(), 'professional');
  assert.equal(store.get('cth.skin'), 'professional');

  setAppSkin('office');
  assert.equal(appSkin(), 'office', 'and Office is reachable again — the switch is not one-way');
  assert.equal(stamped(), 'office');
  assert.equal(store.get('cth.skin'), 'office');
});

test('setting the skin it already has short-circuits before touching storage', () => {
  // The early return in setAppSkin is observable without React: a redundant set
  // never reaches localStorage.setItem. `subscribers` is module-private and the
  // only subscribe surface is the React hook, so the notification half of that
  // early return is NOT covered here — saying so beats asserting a counter
  // nothing ever increments.
  setAppSkin('professional');
  store.delete('cth.skin');
  setAppSkin('professional');
  assert.equal(store.has('cth.skin'), false, 'a redundant set writes nothing');
  setAppSkin('office');
  assert.equal(store.get('cth.skin'), 'office', 'while a real change still persists');
  assert.equal(appSkin(), 'office');
});

// ── tokens.css ───────────────────────────────────────────────────────────────

const css = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/design/tokens.css'), 'utf8');

/** Token names declared inside each top-level `:root…{ }` block, comments out. */
function blocks() {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = new Map();
  const re = /(:root[^{}]*)\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(stripped)) !== null) {
    const selector = m[1].trim();
    const names = new Set([...m[2].matchAll(/(--cth-[a-z0-9-]+)\s*:/g)].map((x) => x[1]));
    out.set(selector, names);
  }
  return out;
}

test('both skins exist as real blocks, and Office is the unqualified one', () => {
  const selectors = [...blocks().keys()];
  assert.ok(selectors.includes(':root'), 'Office is the bare :root — no attribute needed to get it');
  const pro = selectors.filter((s) => s.includes("data-cth-skin='professional'"));
  assert.equal(pro.length, 3, 'professional: base, light and dark');
  assert.ok(
    selectors.every((s) => !s.includes("data-cth-skin='office'")),
    'Office is never gated behind an attribute selector, so it cannot fail to apply'
  );
});

test('OFFICE IS NOT DEGRADED: every token the Pro skin sets also has an Office value', () => {
  const b = blocks();
  const office = b.get(':root');
  const pro = new Set();
  for (const [selector, names] of b) {
    if (selector.includes("data-cth-skin='professional'")) for (const n of names) pro.add(n);
  }
  assert.ok(pro.size > 0, 'the professional blocks must actually define something');
  const orphans = [...pro].filter((n) => !office.has(n));
  assert.deepEqual(orphans, [], 'a token defined ONLY under professional evaluates to nothing in Office');
});

test('the Pro blocks cannot win by source order alone', () => {
  // Office dark is `:root[data-cth-theme='dark']` — specificity (0,2,0). A bare
  // `:root[data-cth-skin='professional']` block would TIE with it, and a tie is
  // decided by where in the file the block happens to sit. The :not() guard
  // takes both Pro blocks to (0,3,0) so they win outright.
  const selectors = [...blocks().keys()];
  assert.ok(
    selectors.includes(":root[data-cth-skin='professional']:not([data-cth-theme='dark'])"),
    'the light Pro block carries the :not() guard'
  );
  assert.ok(
    selectors.includes(":root[data-cth-skin='professional'][data-cth-theme='dark']"),
    'and the dark Pro block is two attributes deep'
  );
});
