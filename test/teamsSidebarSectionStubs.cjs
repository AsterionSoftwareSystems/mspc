'use strict';

/**
 * t-900 — ONE place that knows what `TeamsSidebarSection.tsx` imports, and it DERIVES that list
 * instead of restating it.
 *
 * THE PROBLEM THIS EXISTS FOR, measured: t-889 gave the component one new value import
 * (`@/teams/pairAddress`) and **ten** cases in the two t-887 harnesses died at once with
 * `Cannot find module '@/teams/pairAddress'` — not with a throw, which is worse, because a P0
 * guard that dies on module resolution looks like the P0 coming back. The author of the import
 * never saw it: the reds landed on whoever merged next. t890-peer-indicator was about to be the
 * fourth hand-written copy of the same table.
 *
 * WHY THIS IS NOT t-805's TABLE. `commandCenterPanelStubs.cjs` centralises a HAND-WRITTEN map and
 * pairs it with a coverage test that fails when the panel gains an import — one place, but still
 * one edit per import. Here every module the component imports values from **loads for real**
 * through `load-ts.cjs` (measured: all six, including `@/store/store`), so the table can be
 * derived and a new import needs **no edit at all**. Coverage stops being something anyone
 * maintains.
 *
 * WHAT THIS DOES NOT SOLVE, deliberately: behaviour. A harness that needs the store to answer a
 * fixture still overrides `@/store/store` — deriving the table makes the module graph resolvable,
 * it does not guess what a test means. Overrides are passed in and always win.
 *
 *     const STUBS = teamsSidebarSectionStubs({
 *       '@/store/store': { useStore: (sel) => sel({ teamsSnapshot: snapshot }) }
 *     });
 *
 * If a module ever stops loading for real, this throws ONE error naming that specifier and saying
 * to pass an override — one failure in one place, instead of MODULE_NOT_FOUND in every harness.
 */

const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.resolve(__dirname, '..');
const COMPONENT_REL = 'src/renderer/src/components/TeamsSidebarSection.tsx';

/** Real node modules: a harness supplies these itself (react et al), they are not stubbed here. */
const REAL_MODULES = new Set(['react', 'react-i18next', 'i18next', 'react-dom', 'react/jsx-runtime']);

/** The two path aliases the app's tsconfigs declare, mapped to where load-ts.cjs can find them. */
const ALIASES = [['@shared/', 'src/shared'], ['@/', 'src/renderer/src']];

/**
 * Every module the component imports VALUES from, straight from its source by AST.
 * `import type …` is excluded because it leaves nothing at runtime — the same rule t-805 uses, and
 * for the same reason: a type-only specifier that got an entry would be a stub nothing resolves.
 */
function valueImportSpecifiers(source = fs.readFileSync(path.join(ROOT, COMPONENT_REL), 'utf8')) {
  const sf = ts.createSourceFile('TeamsSidebarSection.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out = [];
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    const clause = stmt.importClause;
    if (!clause || clause.isTypeOnly) continue;
    // `import { type Foo }` inside a value clause still leaves nothing if EVERY binding is a type.
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)
        && !clause.name && clause.namedBindings.elements.every((e) => e.isTypeOnly)) continue;
    out.push(stmt.moduleSpecifier.text);
  }
  return out;
}

/**
 * Resolve an aliased/relative specifier to the repo-relative FILE load-ts.cjs should load. The
 * candidate list mirrors load-ts.cjs's own (`x`, `x.ts`, `x.tsx`, `x/index.ts`) so a component that
 * imports a directory or a .tsx keeps working; returning a bare path without the extension is what
 * made the first version of this throw its own "does not load for real" error at a module that
 * loads fine.
 */
function sourcePathFor(spec) {
  const alias = ALIASES.find(([prefix]) => spec.startsWith(prefix));
  const base = alias
    ? path.posix.join(alias[1], spec.slice(alias[0].length))
    : spec.startsWith('.') ? path.posix.join(path.posix.dirname(COMPONENT_REL), spec) : null;
  if (base === null) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.posix.join(base, 'index.ts')]) {
    const abs = path.join(ROOT, candidate);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) return candidate;
  }
  return base; // let load-ts.cjs report what it could not find, with its own message
}

/**
 * Load one specifier's REAL module, or throw the message the author needs.
 *
 * t-905: this used to be inline in the loop, which meant the actionable message — the only part that
 * helps whoever broke something — had no test. Kelly's U5. It is a function now so a case can hand it
 * a specifier that genuinely fails: any sibling `.tsx` component does, because load-ts.cjs transpiles
 * as .ts and JSX dies with `Unexpected token '<'`. That is not a hypothetical failure invented for the
 * test; it is the measured reason this table cannot be derived for CommandCenterPanel, where 26 of 42
 * value imports are components.
 */
function loadRealModule(spec, rel = sourcePathFor(spec)) {
  try {
    return loadTs(rel);
  } catch (err) {
    throw new Error(
      `t-900: TeamsSidebarSection imports '${spec}' and it does not load for real (${rel}): `
      + `${err && err.message}. Pass an override for '${spec}' — do not hand-write the whole table.`
    );
  }
}

/**
 * The stub table, derived. `overrides` win over anything derived here, and an override for a
 * specifier the component does NOT import is reported rather than ignored: a stale override is a
 * harness describing a component that moved on.
 */
function teamsSidebarSectionStubs(overrides = {}) {
  const specs = valueImportSpecifiers();
  const table = {};
  for (const spec of specs) {
    // Overrides are consulted BEFORE the real-module skip on purpose: the first version checked the
    // skip first, so an override for `react-i18next` was SILENTLY DROPPED and the harness got a
    // table without its own i18n fixture. A supplied value being ignored without a word is worse
    // than not supporting it at all.
    if (Object.prototype.hasOwnProperty.call(overrides, spec)) { table[spec] = overrides[spec]; continue; }
    if (REAL_MODULES.has(spec)) continue;
    const rel = sourcePathFor(spec);
    if (rel === null) continue; // a bare node module the harness supplies itself
    table[spec] = loadRealModule(spec, rel);
  }
  const stale = Object.keys(overrides).filter((k) => !specs.includes(k));
  if (stale.length) {
    throw new Error(
      `t-900: override(s) for ${stale.map((s) => `'${s}'`).join(', ')} but TeamsSidebarSection does not `
      + 'import them any more — drop the override, it is describing a component that changed.'
    );
  }
  return table;
}

module.exports = {
  teamsSidebarSectionStubs, valueImportSpecifiers, COMPONENT_REL, REAL_MODULES,
  loadRealModule, sourcePathFor
};
