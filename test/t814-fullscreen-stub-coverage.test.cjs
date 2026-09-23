'use strict';

/**
 * t-814 — the shared FullscreenTerminal stub table stays true, and nobody goes back to a copy.
 *
 * Same shape as t805-panel-stub-coverage, for the other component harnesses keep executing:
 *   1. every module AND every name FullscreenTerminal imports by value is covered;
 *   2. the table carries nothing the component no longer imports (it claims to be the one place
 *      that knows, and a stale entry is how the old copies rotted);
 *   3. no harness hand-maintains FullscreenTerminal's stubs without the shared table;
 *   4. the flat by-name view covers every name too;
 *   5. the defaults RENDER the component, not merely resolve it — a default of the wrong shape
 *      resolves fine and then throws inside render, which is a green coverage check measuring nothing.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const FT_FILE = 'src/renderer/src/components/FullscreenTerminal.tsx';
const { FT_STUBS, ftBindings } = require('./fullscreenTerminalStubs.cjs');
const { PANEL_STUBS } = require('./commandCenterPanelStubs.cjs');

// Real node modules the harness shims resolve for real; everything else must be in the table.
const REAL = new Set(['react', 'react-i18next']);

/** FullscreenTerminal's VALUE imports, straight from its AST: Map<specifier, names[]>. */
function valueImports(source = fs.readFileSync(path.join(ROOT, FT_FILE), 'utf8')) {
  const sf = ts.createSourceFile(FT_FILE, source, ts.ScriptTarget.Latest, true);
  const out = new Map();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause || st.importClause.isTypeOnly) continue;
    const names = [];
    if (st.importClause.name) names.push('default');
    const nb = st.importClause.namedBindings;
    if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) if (!el.isTypeOnly) names.push((el.propertyName || el.name).text);
    if (nb && ts.isNamespaceImport(nb)) names.push('*');
    if (names.length) out.set(st.moduleSpecifier.text, names);
  }
  return out;
}

test('t-814: every module and every NAME FullscreenTerminal imports is in the shared table', () => {
  const missing = [];
  for (const [spec, names] of valueImports()) {
    if (REAL.has(spec)) continue;
    if (!Object.prototype.hasOwnProperty.call(FT_STUBS, spec)) { missing.push(`${spec} (module)`); continue; }
    for (const name of names) if (!Object.prototype.hasOwnProperty.call(FT_STUBS[spec], name)) missing.push(`${spec} → ${name}`);
  }
  assert.deepEqual(missing, [],
    'FullscreenTerminal imports something test/fullscreenTerminalStubs.cjs does not cover. Add it THERE — '
    + 'one edit — instead of to every harness that renders the fullscreen shell');
});

test('t-814: the table carries nothing FullscreenTerminal no longer imports', () => {
  const imports = valueImports();
  const stale = [];
  for (const [spec, mod] of Object.entries(FT_STUBS)) {
    if (!imports.has(spec)) { stale.push(`${spec} (module)`); continue; }
    for (const name of Object.keys(mod)) if (!imports.get(spec).includes(name)) stale.push(`${spec} → ${name}`);
  }
  assert.deepEqual(stale, [], 'a stale stub is how the hand-kept copies rotted: delete it here');
});

// The modules only FullscreenTerminal imports — not the panel. A file that writes MORE THAN HALF of
// these as stub keys by hand is keeping its own copy of this table. Why a majority and not "a few":
// other components share some of them (AgentDetailPanel also imports AgentControlStrip, EditAgentModal,
// CommandCenterPanel and the theme hook), so t557 legitimately carries four while rendering a
// DIFFERENT component. Every real copy carried all twelve. Panel harnesses never trip it.
function ftOnlySpecifiers() {
  return [...valueImports().keys()].filter((s) => !REAL.has(s) && s !== 'react-dom' && !(s in PANEL_STUBS));
}
const OWN = new Set(['fullscreenTerminalStubs.cjs', 't814-fullscreen-stub-coverage.test.cjs']);

function handKeptCopies(files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.cjs') && !OWN.has(f))) {
  const only = ftOnlySpecifiers();
  const offenders = [];
  for (const file of files) {
    const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
    // No exemption for requiring the table: a file that spreads it AND keeps its own copies is
    // still keeping copies, and those are exactly what rots. Overrides are fine; a copy is not.
    const keyed = only.filter((spec) => src.includes(`'${spec}':`) || src.includes(`"${spec}":`));
    if (keyed.length > only.length / 2) offenders.push(`${file} (${keyed.length} hand-written: ${keyed.slice(0, 3).join(', ')}…)`);
  }
  return offenders;
}

test('t-814: no harness keeps its own copy of FullscreenTerminal\'s stubs', () => {
  assert.ok(ftOnlySpecifiers().length >= 8, 'sanity: FullscreenTerminal still has its own imports to guard');
  assert.deepEqual(handKeptCopies(), [],
    'these files stub FullscreenTerminal by hand. Spread FT_STUBS first (keep your overrides after) so '
    + 'its next import is one edit, not one per harness');
});

test('t-814: the flat by-name view covers every name, so t704-style shims cannot fall behind', () => {
  const flat = ftBindings();
  const missing = [];
  for (const [spec, names] of valueImports()) {
    if (REAL.has(spec) || spec === 'react-dom') continue;
    for (const name of names) if (!(name in flat)) missing.push(`${spec} → ${name}`);
  }
  assert.deepEqual(missing, []);
});

test('t-814: the defaults RENDER FullscreenTerminal, not merely resolve it', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  // The ONE thing a harness must supply: which agent is fullscreen. With the default "no agents"
  // store the shell correctly renders nothing, which would make this case prove nothing.
  const state = { agents: [{ id: 'god-fixture', isGod: true, ptyId: 'p0', cwd: '/fixture', name: 'Michael' }],
    restorableAgents: [], fullscreenAgentId: 'god-fixture', addAgentOpen: false };
  const store = new Proxy(state, { get: (target, key) => (key in target ? target[key] : () => {}) });
  const useStore = (sel) => (typeof sel === 'function' ? sel(store) : store);
  useStore.getState = () => store;
  const STUBS = { ...FT_STUBS, 'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
    '@/store/store': { ...FT_STUBS['@/store/store'], useStore } };
  const file = path.join(ROOT, FT_FILE);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file, compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
  const mod = { exports: {} };
  const unresolved = [];
  const localRequire = (r) => {
    if (Object.prototype.hasOwnProperty.call(STUBS, r)) return STUBS[r];
    if (r.startsWith('.') || r.startsWith('@')) { unresolved.push(r); throw new Error(`unstubbed import ${r}`); }
    return require(r);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  assert.deepEqual(unresolved, []);
  const html = renderToStaticMarkup(React.createElement(mod.exports.FullscreenTerminal, { config: null }));
  assert.equal(typeof html, 'string');
  assert.ok(html.length > 0, 'the shell rendered markup from the defaults alone');
});

module.exports = { handKeptCopies };
