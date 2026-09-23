'use strict';

/**
 * t-805 — the guard that makes `commandCenterPanelStubs.cjs` worth having.
 *
 * The defect it closes is not a bug in the product; it is a bug in how this floor finds out about
 * one. `CommandCenterPanel.tsx` is loaded by ~18 harnesses, each resolving its imports through a
 * hand-maintained stub map. A single new VALUE import in the panel breaks all of them at once with
 * `Cannot find module`, and — this is the part that costs — NOTHING says so until the full suite
 * runs at a gate. It has happened four times; t-772's gate measured ~81 reds from exactly this.
 *
 * So this test asks the only question that matters at the moment of the edit: does the shared table
 * still describe the panel? It reads the panel's imports from the REAL source by AST, so it cannot
 * drift from what the panel actually does, and it checks two things:
 *
 *   1. every module the panel imports VALUES from has an entry, and
 *   2. every named binding the panel imports from it EXISTS on that entry.
 *
 * (2) matters as much as (1): a module that is present but missing a newly-imported name hands the
 * panel `undefined`, which is not a load error — it is a crash later, in whichever test happens to
 * render the branch that calls it, with a stack that points anywhere but here.
 *
 * Type-only imports are excluded because they vanish at transpile; `react`/`react-i18next`/`i18next`
 * are excluded because every harness's shim falls back to a real `require` for them, and stubbing
 * real React from a shared table is not something this file should be able to do by accident.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { PANEL_STUBS } = require('./commandCenterPanelStubs.cjs');

const PANEL = path.join(__dirname, '..', 'src/renderer/src/components/CommandCenterPanel.tsx');
/** Resolved by the harnesses' own `require` fallback, never from the shared table. */
const REAL_MODULES = new Set(['react', 'react-i18next', 'i18next', 'react-dom', 'react/jsx-runtime']);

/** What the panel imports as VALUES, straight from its source: { specifier -> [binding, …] }. */
function panelValueImports(source = fs.readFileSync(PANEL, 'utf8')) {
  const sf = ts.createSourceFile('CommandCenterPanel.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out = new Map();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const clause = stmt.importClause;
    if (!clause || clause.isTypeOnly) continue; // `import type …` leaves nothing at runtime
    const names = [];
    if (clause.name) names.push('default');
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const el of clause.namedBindings.elements) if (!el.isTypeOnly) names.push(el.name.text);
    }
    if (!names.length) continue;
    const spec = stmt.moduleSpecifier.text;
    out.set(spec, [...(out.get(spec) ?? []), ...names]);
  }
  return out;
}

test('t-805: the shared table covers every module CommandCenterPanel imports values from', () => {
  const missing = [];
  for (const [spec] of panelValueImports()) {
    if (REAL_MODULES.has(spec)) continue;
    if (!Object.prototype.hasOwnProperty.call(PANEL_STUBS, spec)) missing.push(spec);
  }
  assert.deepEqual(missing, [],
    'CommandCenterPanel imports these and the shared stub table does not cover them — add an entry '
    + 'to test/commandCenterPanelStubs.cjs (one edit) instead of to every harness that loads the panel');
});

test('t-805: and every binding it imports exists on that entry', () => {
  const missing = [];
  for (const [spec, names] of panelValueImports()) {
    if (REAL_MODULES.has(spec)) continue;
    const stub = PANEL_STUBS[spec];
    if (!stub) continue; // reported by the test above; not worth reporting twice
    for (const name of names) {
      if (!Object.prototype.hasOwnProperty.call(stub, name)) missing.push(`${spec} → ${name}`);
    }
  }
  assert.deepEqual(missing, [],
    'the module is stubbed but these names are not on it: the panel would receive `undefined` and '
    + 'crash wherever it calls them, with a stack pointing far away from this table');
});

test('t-805: the table does not shadow a real node module', () => {
  const shadowed = Object.keys(PANEL_STUBS).filter((k) => REAL_MODULES.has(k));
  assert.deepEqual(shadowed, [],
    'these resolve through the harnesses\' real `require`; stubbing them here would replace the '
    + 'genuine implementation everywhere at once');
});

test('t-805 control: a panel that imports something uncovered is CAUGHT (removal-red)', () => {
  // The whole point is that this fails at the moment of the edit rather than at a gate. Drive the
  // real extractor over a panel source that gained an import, exactly as an author would leave it.
  const withNewImport = "import { somethingNew } from './SomethingNew';\n" + fs.readFileSync(PANEL, 'utf8');
  const specs = [...panelValueImports(withNewImport).keys()].filter((s) => !REAL_MODULES.has(s));
  const missing = specs.filter((s) => !Object.prototype.hasOwnProperty.call(PANEL_STUBS, s));
  assert.deepEqual(missing, ['./SomethingNew'],
    'a new value import must be reported by name — this is the notice the floor did not have');
});

test('t-805 control: a NEW BINDING on an already-stubbed module is caught too', () => {
  // The quieter half: the module resolves, so nothing fails to load, and the panel gets undefined.
  const source = fs.readFileSync(PANEL, 'utf8')
    .replace("import { Icon } from './Icon';", "import { Icon, IconThatIsNotStubbed } from './Icon';");
  assert.ok(source.includes('IconThatIsNotStubbed'), 'the control must actually have edited the source');
  const names = panelValueImports(source).get('./Icon');
  const missing = names.filter((n) => !Object.prototype.hasOwnProperty.call(PANEL_STUBS['./Icon'], n));
  assert.deepEqual(missing, ['IconThatIsNotStubbed']);
});

// ─── the same defect one floor down: vm slices of index.ts ────────────────────────────────────
//
// god and Jim asked for this half after `teamReviewDesk` stopped t-800's gate — the third time in
// two days that a hand-written list of index.ts's module variables fell behind the module. Jim's
// precision on why it always reached a gate instead of the author: nobody runs t704/t706/t709b/
// t711 in their own focused set, so the author sees green and the gate sees the ReferenceError.

const { teamModuleVarNames, teamModuleVarPrelude } = require('./indexTeamModuleVars.cjs');

test('t-805: the module-variable list is derived from index.ts, and covers the three that cost gates', () => {
  const names = teamModuleVarNames();
  assert.ok(names.length > 10, `expected the layer's handles, got ${names.length}`);
  // Not a spot-check for its own sake: these are the exact three that each stopped a gate, so a
  // derivation that stopped finding them would have reopened the defect this file closes.
  for (const name of ['teamsStopFailure', 'teamTeardown', 'teamLinkGeneration']) {
    assert.ok(names.includes(name), `${name} must be derived from index.ts, not remembered`);
  }
});

test('t-805: a NEW module variable appears in the prelude without anyone editing a test', () => {
  // The whole point: the next `let teamSomethingNew = null` in index.ts must reach the slices by
  // itself. Drive the real derivation over a source that just gained one.
  const source = require('node:fs').readFileSync(require('./indexTeamModuleVars.cjs').INDEX, 'utf8')
    .replace('let teamLink', 'let teamSomethingNew: unknown = null;\nlet teamLink');
  assert.ok(teamModuleVarNames(source).includes('teamSomethingNew'),
    'a handle added to index.ts must be derived, not waited for');
});

test('t-805 control: no harness hand-writes the module-variable prelude any more (removal-red)', () => {
  // The guard that keeps the fix from rotting: a file that goes back to a literal list is exactly
  // how this defect returns, and it would pass its own focused run while doing so.
  const dir = __dirname;
  const offenders = [];
  for (const file of require('node:fs').readdirSync(dir).filter((f) => f.endsWith('.test.cjs'))) {
    const text = require('node:fs').readFileSync(path.join(dir, file), 'utf8');
    // A literal prelude declaring two or more of the layer's handles in one string.
    if (/'let team[A-Za-z]+\s*=\s*null,\s*team/.test(text)) offenders.push(file);
  }
  assert.deepEqual(offenders, [],
    'these declare index.ts module variables by hand — use teamModuleVarPrelude()/teamModuleVarNames() '
    + 'from indexTeamModuleVars.cjs so the list cannot fall behind the module again');
});

test('t-805: the prelude honours per-name values and skips what the harness injects itself', () => {
  const prelude = teamModuleVarPrelude({ values: { teamLinkGeneration: '7' }, skip: ['teamTeardown'] });
  assert.match(prelude, /let teamLinkGeneration = 7;/, 'a harness must be able to start a counter somewhere real');
  assert.doesNotMatch(prelude, /let teamTeardown/, 'a skipped name is the harness\'s to provide, usually as the REAL object');
  assert.match(prelude, /let teamLink = null;/, 'and everything else still arrives declared');
});
