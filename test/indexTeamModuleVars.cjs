'use strict';

/**
 * t-805 (second half, god + Jim) — ONE source for the module-level Teams variables that
 * `src/main/index.ts` owns, derived from the file itself.
 *
 * THE PROBLEM THIS EXISTS FOR, measured three times in two days: several harnesses evaluate a
 * SLICE of index.ts in a `vm` (or a `new Function`) and have to build the module scope that slice
 * expects. They did it by hand — a literal `'let teamLink=null, teamPairing=null, …'`. Every time
 * the layer grew one more handle, the slice read an identifier nobody had declared and threw
 * `ReferenceError`. `teamsStopFailure` cost t-772 a gate, `teamTeardown` cost the next one, and
 * `teamReviewDesk` cost t-800's.
 *
 * Jim's precision on why it kept reaching a gate rather than the author: nobody runs t704/t706/
 * t709b/t711 in their own focused set — those files only execute in the full suite, so the author
 * sees green and the gate sees red. Deriving the list from the source removes the drift entirely:
 * there is no hand-written list left to fall behind.
 *
 * WHAT THIS DOES NOT COVER, stated rather than left to be discovered at a gate: index.ts also
 * reads top-level IMPORTS, and a slice that calls one needs the real binding, not a declaration.
 * Deriving `let sessionForTransportRestart = null` would turn a call into 'not a function' — so
 * imports stay the harness's job, supplied through the vm context (t704 loads the real ones).
 * A static 'every import the slice mentions must be stubbed' rule was tried and rejected: most
 * are type positions the transpile erases or branches the fixture never runs, so it would demand
 * ~60 stubs to measure nothing. The module-handle class below IS closed completely — that is the
 * class that cost three gates.
 *
 * A declaration is included when it is a TOP-LEVEL `let`/`const` whose name starts with `team` or
 * `currentTeam` — the naming the layer has used since t-629c. Anything a harness would rather
 * supply itself (a real object, a counter with a meaningful start) is passed in `values`, or left
 * out with `skip` when the harness injects it through the vm context instead.
 */

const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');

const INDEX = path.join(__dirname, '..', 'src/main/index.ts');

/** Every module-level Teams handle index.ts declares, in source order. */
function teamModuleVarNames(source = fs.readFileSync(INDEX, 'utf8')) {
  const sf = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true);
  const names = [];
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name)) continue;
      const name = decl.name.text;
      if (/^(team|currentTeam)/.test(name)) names.push(name);
    }
  }
  return names;
}

/**
 * The prelude to evaluate before a slice of index.ts: `let <name> = <value>;` for every handle
 * above. Declared with `let` regardless of how index.ts declares it, because a slice may assign to
 * one (stopTeamLink nulls most of them) and a `const` would throw where production does not.
 *
 * @param values  per-name initialiser SOURCE (e.g. `{ currentTeamPort: '53318' }`); default `null`
 * @param skip    names the harness injects through the vm context instead of declaring
 */
function teamModuleVarPrelude({ values = {}, skip = [] } = {}) {
  const skipped = new Set(skip);
  const decls = teamModuleVarNames()
    .filter((name) => !skipped.has(name))
    .map((name) => `let ${name} = ${Object.prototype.hasOwnProperty.call(values, name) ? values[name] : 'null'};`);
  return decls.join('\n') + '\n';
}

/**
 * t-778: the same derivation as a vm CONTEXT rather than a declaration prelude, and the reason it
 * lives here instead of in one test file.
 *
 * Audited across the harnesses that evaluate a slice of index.ts in a vm: five such contexts, and
 * only two were covered — t704 through the prelude above, and ONE of t706's two through a one-line
 * `teamModuleVarSeed` it had defined privately. The other three (t799b x2, t836, t806) and t706's
 * second context hand-build their scope, and are safe today only because their slices happen not to
 * reach an unprovided handle. That is the same latent state the prelude was written to end: nothing
 * is wrong until the layer grows one more `team*` variable, and then the red lands in a file the
 * author of that variable never runs (Jim's point: these files only execute in the full suite).
 *
 * So the seeded context stops being something each harness remembers to assemble. `values` wins over
 * the seed, so a harness that supplies a real object keeps it; everything it does not name is
 * declared null, which is "nothing went wrong" — the state these fixtures are actually about.
 */
function createIndexContext(values = {}) {
  return vm.createContext({ ...teamModuleVarSeed(), ...values });
}

/** The derived names as a context object, every one null. Promoted out of t706, where it was a
 *  private one-liner: a convenience only one harness had is a convenience the next one re-invents. */
function teamModuleVarSeed() {
  return Object.fromEntries(teamModuleVarNames().map((name) => [name, null]));
}

module.exports = { teamModuleVarNames, teamModuleVarPrelude, teamModuleVarSeed, createIndexContext, INDEX };
