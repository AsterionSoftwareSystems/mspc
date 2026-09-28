'use strict';

/**
 * t-922 — the harness defect that produces FALSE GREEN, closed for the whole tree.
 *
 * MEASURED (Ryan, reviewing t-895): the automatic JSX transform emits `jsx(type, props, key)`, and
 * `React.createElement(type, config, children)` reads that third position as CHILDREN. So a
 * harness that aliases `jsx` to `createElement` renders every keyed subtree as the key STRING and
 * everything inside it disappears. Nothing goes red — the tests that use such a harness simply
 * stop measuring the part of the tree they thought they were measuring.
 *
 * It cost t-895 its first attempt (a button that renders fine "could not be found"), and t-772b
 * and t-800d had each written the hazard down in a comment after hitting it. Two harnesses still
 * carried the alias. This file keeps a third from appearing: the point of a repo-wide guard is
 * that a NEW file is inside its subject without anyone remembering to add it.
 *
 * The rule it enforces is not "spell it this way": it is USE REACT'S OWN RUNTIME. The hooks may
 * come from a shim — that is what those harnesses exist for — but element creation has no hooks in
 * it, so there is nothing to gain by hand-rolling it and a whole subtree to lose.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const React = require('react');

// Seeded from the repo root rather than from `__dirname` alone, so the detector behind the t-750
// manifest can SEE that this guard's subject is the whole `test/` tree and hold it to the floor
// rule (t-687) like the other repo-wide guards.
const REPO_ROOT = path.join(__dirname, '..');
const TEST_DIR = path.join(REPO_ROOT, 'test');

/** Every .cjs harness in the tree — a file added tomorrow is inside this without an edit. */
function harnessFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { out.push(...harnessFiles(full)); continue; }
    if (entry.isFile() && entry.name.endsWith('.cjs')) out.push(full);
  }
  return out;
}

/**
 * Code, with comments and string bodies removed.
 *
 * Needed rather than nice: t-772b and t-800d each WROTE THIS SHAPE DOWN in a comment after being
 * bitten by it, and so does the fix in t-899. A guard that cannot tell a warning about a mistake
 * from the mistake would fail on the three files that already got it right, which is how a guard
 * gets deleted instead of obeyed.
 */
function code(source) {
  let out = '';
  let quote = null;
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    const next = source[i + 1];
    if (quote) {
      if (c === '\\') { i += 1; continue; }
      if (c === quote) quote = null;
      continue;                                  // string bodies are not code for this purpose
    }
    if (c === '/' && next === '/') { while (i < source.length && source[i] !== '\n') i += 1; out += '\n'; continue; }
    if (c === '/' && next === '*') { i += 2; while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1; i += 1; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    out += c;
  }
  return out;
}

/**
 * The shape that is wrong: `jsx` (or `jsxs`) bound to a `createElement` — directly, or through any
 * object. Matching the BINDING rather than the module name is deliberate: the damage is done by
 * what the factory is, not by which specifier it is filed under.
 */
const ALIASED = /\bjsxs?\s*:\s*(?:[A-Za-z_$][\w$]*\.)?createElement\b/;

test('t922 (G1) no harness aliases the JSX factory to createElement', () => {
  const offenders = [];
  // The seed is written out at the call so it is visible as `<root>/test` — both to a reader and
  // to the detector behind the t-750 manifest.
  for (const file of harnessFiles(path.join(REPO_ROOT, 'test'))) {
    if (path.basename(file) === path.basename(__filename)) continue;   // this file names the shape
    if (ALIASED.test(code(fs.readFileSync(file, 'utf8')))) offenders.push(path.relative(TEST_DIR, file));
  }
  assert.deepEqual(offenders, [],
    'these harnesses replace every KEYED subtree with the key string, so anything inside a mapped '
    + 'list is invisible to them and their cases pass for the wrong reason. Use React\'s own '
    + "runtime instead: `if (request === 'react/jsx-runtime') return require('react/jsx-runtime');` "
    + '— the hooks can still come from a shim.');
});

test('t922 (G2) the positive control: this is what the forbidden shape actually does', () => {
  // A guard that only greps is a claim nobody can check. Both factories, same call, side by side.
  const key = 'peer-1';
  const child = React.createElement('button', null, 'press me');
  const real = require('react/jsx-runtime').jsx('div', { children: child }, key);
  const aliased = React.createElement('div', { children: child }, key);
  assert.equal(real.key, key);
  assert.equal(real.props.children, child, 'the real runtime keeps the child and takes the key');
  assert.equal(aliased.props.children, key,
    'the alias throws the child away and renders the key — the exact false green this guards');
  assert.equal(aliased.key, null, 'and the element is not even keyed, so React would warn in a browser');
});

test('t922 (G3) the guard can actually fail', () => {
  // Against the text, not against a file: a control that needed a real offender on disk would have
  // to leave one there.
  assert.ok(ALIASED.test("'react/jsx-runtime': { jsx: react.createElement, jsxs: react.createElement }"));
  assert.ok(ALIASED.test('const t = { jsx: createElement };'));
  assert.ok(!ALIASED.test("'react/jsx-runtime': require('react/jsx-runtime')"), 'the fix is not an offender');
  assert.ok(!ALIASED.test('jsx: (type, props, key) => createElement(type, key === undefined ? props : { ...props, key })'),
    'and neither is an explicit wrapper that puts the key where it belongs');
  // And the distinction that keeps this guard alive: naming the mistake is not making it.
  assert.equal(code('// never write jsx: react.createElement here\nconst ok = 1;').includes('jsx'), false);
  assert.equal(code('/* jsx: createElement */ const ok = 1;').trim(), 'const ok = 1;');
  assert.ok(!ALIASED.test(code("const note = 'jsx: react.createElement is wrong';")),
    'a string that quotes the shape is not the shape either');
  assert.ok(ALIASED.test(code('const table = { jsx: react.createElement };')), 'but the real thing still is');
});
