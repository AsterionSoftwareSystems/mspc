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
 *
 * HOW IT LOOKS, and this is the part Kelly's gate rewrote: by PARSING, never by scanning text. The
 * first version stripped comments and strings with a hand-rolled quote tracker, and she measured it
 * going blind in 51 of the 570 harnesses — a regex literal containing a quote (`/'/`) or a `${…}`
 * inside a template desynchronised it, and everything after that point was invisible. That is the
 * same defect as t-905 p2, and, for a guard whose whole purpose is to catch what nobody remembers
 * to check, it was the exact false green it exists to prevent. TypeScript's parser already knows
 * what a regex, a template and a comment are, so the detector asks for the SHAPE — a `jsx`/`jsxs`
 * property whose value is a `createElement` — and "inside a string" stops being a state it can be
 * in. `blindByQuoteTracking` below keeps her measurement on the record as a case.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');

// Seeded from the repo root rather than from `__dirname` alone, so the detector behind the t-750
// manifest can SEE that this guard's subject is the whole `test/` tree and hold it to the floor
// rule (t-687) like the other repo-wide guards.
const REPO_ROOT = path.join(__dirname, '..');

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

const parse = (source, fileName = 'harness.cjs') =>
  ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

/**
 * The forbidden SHAPE: a `jsx` or `jsxs` property whose value is a `createElement` — bare, or
 * reached through any object. Asking the parser rather than the text is what makes a comment, a
 * string, a regex and a template literal free: none of them is a PropertyAssignment.
 *
 * An explicit wrapper (`jsx: (type, props, key) => createElement(type, …)`) is NOT this shape and
 * is not meant to be: its initializer is a function, and a function can put the key where it
 * belongs. That distinction is pinned in P5.
 */
function aliasedFactories(source, fileName) {
  const sf = parse(source, fileName);
  const hits = [];
  const visit = (node) => {
    if (ts.isPropertyAssignment(node)) {
      const name = ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : null;
      if (name === 'jsx' || name === 'jsxs') {
        const init = node.initializer;
        const tail = ts.isPropertyAccessExpression(init) ? init.name.text
          : ts.isIdentifier(init) ? init.text : null;
        if (tail === 'createElement') {
          hits.push({ name, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  return { hits, sf };
}

/**
 * Kelly's measurement, kept executable: the quote-tracking scanner this guard used to use, and the
 * question "did it end up believing it was inside a string". A file where this answers true is a
 * file the old guard could not see past.
 */
function blindByQuoteTracking(source) {
  let quote = null;
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    const next = source[i + 1];
    if (quote) {
      if (c === '\\') { i += 1; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '/' && next === '/') { while (i < source.length && source[i] !== '\n') i += 1; continue; }
    if (c === '/' && next === '*') { i += 2; while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1; i += 1; continue; }
    if (c === '"' || c === "'" || c === '`') quote = c;
  }
  return quote !== null;
}

const FILES = harnessFiles(path.join(REPO_ROOT, 'test'));

test('t922 (G1) no harness aliases the JSX factory to createElement', () => {
  const offenders = [];
  for (const file of FILES) {
    if (path.basename(file) === path.basename(__filename)) continue;   // this file names the shape
    const { hits } = aliasedFactories(fs.readFileSync(file, 'utf8'), path.basename(file));
    if (hits.length) offenders.push(`${path.relative(REPO_ROOT, file)}:${hits.map((h) => h.line).join(',')}`);
  }
  assert.deepEqual(offenders, [],
    'these harnesses replace every KEYED subtree with the key string, so anything inside a mapped '
    + 'list is invisible to them and their cases pass for the wrong reason. Use React\'s own '
    + "runtime instead: `if (request === 'react/jsx-runtime') return require('react/jsx-runtime');` "
    + '— the hooks can still come from a shim.');
});

test('t922 (G2) the positive control: this is what the forbidden shape actually does', () => {
  // A guard that only looks for a shape is a claim nobody can check. Both factories, same call.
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

// ── the detector's own controls ──────────────────────────────────────────────────────────────────
const ALIAS = "const table = { jsx: react.createElement, jsxs: react.createElement };";

test('t922 (P1) the shape is found in ordinary code', () => {
  assert.deepEqual(aliasedFactories(ALIAS, 'p1.cjs').hits.map((h) => h.name), ['jsx', 'jsxs']);
  assert.equal(aliasedFactories('const t = { jsx: createElement };', 'p1.cjs').hits.length, 1,
    'bare, not only through an object');
});

test('t922 (P2) naming the mistake is not making it', () => {
  // t-772b, t-800d and the fixed files all WRITE THIS SHAPE DOWN in a comment. A guard that cannot
  // tell a warning about a mistake from the mistake fails on the three files that got it right,
  // which is how a guard gets deleted instead of obeyed.
  assert.equal(aliasedFactories('// never write jsx: react.createElement here\nconst ok = 1;', 'p2.cjs').hits.length, 0);
  assert.equal(aliasedFactories('/* jsx: createElement */ const ok = 1;', 'p2.cjs').hits.length, 0);
  assert.equal(aliasedFactories("const note = 'jsx: react.createElement is wrong';", 'p2.cjs').hits.length, 0,
    'a string that quotes the shape is not the shape');
});

test('t922 (P3) KELLY: a regex literal containing a quote does not blind it', () => {
  // The first version tracked quotes by hand, so `/'/` opened a string that never closed and
  // everything after it was invisible. Measured on the real tree: 51 of 570 files.
  const source = `const quoted = /'/;\nconst dq = /"/;\n${ALIAS}\n`;
  assert.equal(blindByQuoteTracking(source), true, 'the old scanner ends up "inside a string" here');
  assert.deepEqual(aliasedFactories(source, 'p3.cjs').hits.map((h) => h.name), ['jsx', 'jsxs'],
    'and the parser still sees the alias that follows it');
});

test('t922 (P4) KELLY: a template whose substitution holds a backtick does not blind it either', () => {
  // The t-905 p2 defect, again: a hand-rolled scanner losing sync inside `${…}`. Measured against
  // the quote tracker rather than assumed — an apostrophe in template TEXT happens to survive it,
  // and a control that claimed otherwise would be describing a defect that is not there.
  const source = 'const t = `${"`"}`;\n' + ALIAS + '\n';
  assert.equal(blindByQuoteTracking(source), true, 'the old scanner ends up "inside a string" here');
  assert.deepEqual(aliasedFactories(source, 'p4.cjs').hits.map((h) => h.name), ['jsx', 'jsxs'],
    'and the parser still sees the alias that follows it');
  // And the alias INSIDE a substitution is code, so it is found there too.
  const inside = 'const t = `${JSON.stringify({ jsx: React.createElement })}`;';
  assert.equal(aliasedFactories(inside, 'p4b.cjs').hits.length, 1);
});

test('t922 (P5) an explicit wrapper that puts the key where it belongs is allowed', () => {
  const wrapper = 'const t = { jsx: (type, props, key) => createElement(type, key === undefined ? props : { ...props, key }) };';
  assert.equal(aliasedFactories(wrapper, 'p5.cjs').hits.length, 0,
    'the rule is about handing the factory a function that mistakes the key for children, '
    + 'not about the spelling of the property');
});

// ── coverage, because "the guard looks at everything" is itself a claim ──────────────────────────

test('t922 (C1) every harness in the tree is really parsed: no file is skipped', (t) => {
  const unparsed = [];
  for (const file of FILES) {
    const { sf } = aliasedFactories(fs.readFileSync(file, 'utf8'), path.basename(file));
    // TypeScript's own parse result. The positive control in C2 keeps this from being vacuous if
    // the field ever stops being populated.
    const diagnostics = sf.parseDiagnostics ?? [];
    if (diagnostics.length) unparsed.push(`${path.relative(REPO_ROOT, file)}: ${diagnostics[0].messageText}`);
  }
  t.diagnostic(`${FILES.length} harnesses parsed`);
  assert.deepEqual(unparsed, [], 'a file the parser cannot read is a file this guard cannot see');
});

test('t922 (C2) ...and the parse-diagnostic check can actually fail', () => {
  const broken = parse('const a = {;', 'broken.cjs');
  assert.ok((broken.parseDiagnostics ?? []).length > 0,
    'if this is ever empty, C1 is measuring nothing and the two must be fixed together');
});

test('t922 (C3) KELLY, on the record: the files the old scanner went blind in are now inspected', (t) => {
  // Her measurement as a case rather than a number in a report. These files are the ones where a
  // quote tracker ends up believing it is inside a string; with the parser there is no such state,
  // and each of them is parsed cleanly above.
  const blind = FILES.filter((f) => blindByQuoteTracking(fs.readFileSync(f, 'utf8')));
  t.diagnostic(`${blind.length} of ${FILES.length} harnesses would blind a quote-tracking scanner`);
  assert.ok(blind.length > 0,
    'if this is zero the defect can no longer be demonstrated from the tree — keep P3/P4, which do '
    + 'not depend on what happens to be in it');
  for (const file of blind) {
    const { sf } = aliasedFactories(fs.readFileSync(file, 'utf8'), path.basename(file));
    assert.equal((sf.parseDiagnostics ?? []).length, 0, `${path.relative(REPO_ROOT, file)} is read, not skipped`);
    assert.ok(sf.end === fs.readFileSync(file, 'utf8').length, 'and read to the END');
  }
});
