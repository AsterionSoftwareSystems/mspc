'use strict';

/**
 * t-900 — the stub table for `TeamsSidebarSection.tsx` is DERIVED, so a new import cannot break
 * the harnesses that load it.
 *
 * WHAT WENT WRONG AND COST WHAT. t-889 added one value import to the component
 * (`@/teams/pairAddress`). The two t-887 harnesses each carried their own hand-written stub map, so
 * **ten** cases died at once with `Cannot find module` — and because a P0 guard dying on module
 * resolution reads exactly like the P0 it guards coming back, the first reasonable conclusion was
 * "the black screen is back". It was not. The author of the import never saw the reds; they landed
 * on whoever merged next, which is the worst possible place for them.
 *
 * So these tests do not check that the table is CORRECT — correctness of a stub's behaviour is the
 * harness's business. They check the two properties that make the incident impossible to repeat:
 * the table is derived from the component's real imports, and an override is the only thing a
 * harness has to state.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  teamsSidebarSectionStubs, valueImportSpecifiers, COMPONENT_REL, REAL_MODULES
} = require('./teamsSidebarSectionStubs.cjs');

const ROOT = path.resolve(__dirname, '..');
const source = () => fs.readFileSync(path.join(ROOT, COMPONENT_REL), 'utf8');

test('t-900: the table covers exactly the component\'s non-real value imports, derived', () => {
  const expected = valueImportSpecifiers().filter((s) => !REAL_MODULES.has(s));
  assert.deepEqual(Object.keys(teamsSidebarSectionStubs()).sort(), [...expected].sort(),
    'the derived table and the component\'s value imports have drifted apart — which is the one thing '
    + 'this file exists to make impossible');
  assert.ok(expected.length >= 5,
    `only ${expected.length} value imports found; the derivation has stopped measuring the component`);
});

test('t-900: THE REGRESSION — the import that broke ten cases in t-887 is covered and REAL', () => {
  const table = teamsSidebarSectionStubs();
  assert.ok('@/teams/pairAddress' in table,
    't-889 added this import and two hand-written tables did not have it; that is the incident');
  // Loaded for real, not stubbed: the module is pure, and a hand-written stub for it would have
  // given a P0 guard a way to pass while the component throws.
  assert.equal(typeof table['@/teams/pairAddress'].parsePairAddress, 'function');
  assert.equal(table['@/teams/pairAddress'].pairFailureKind('ECONNREFUSED'), 'refused');
});

test('t-900: a brand-new value import is picked up with NO harness edit', () => {
  // The derivation is asked about a source it has never seen, carrying an import that does not exist
  // anywhere in the repo. This is the t-889 shape: the harnesses do not change, the table does.
  const withNewImport = source().replace(
    "import { useState } from 'react';",
    "import { useState } from 'react';\nimport { somethingNew } from '@/teams/broadcastRoute';"
  );
  assert.notEqual(withNewImport, source(), 'the probe did not apply — the import line moved');
  assert.ok(valueImportSpecifiers(withNewImport).includes('@/teams/broadcastRoute'),
    'a new value import must be derived from the source, not remembered by a table');
});

test('t-900: an override for a REAL module is honoured, not silently dropped', () => {
  // Found by using this helper on the t-887 harnesses: they override `react-i18next` with their own
  // `t`. The first version skipped real modules BEFORE looking at overrides, so that fixture
  // vanished without a word — the table simply had no entry and the harness had to pass it twice.
  const i18n = { useTranslation: () => ({ t: (k) => k }) };
  const table = teamsSidebarSectionStubs({ 'react-i18next': i18n });
  assert.equal(table['react-i18next'], i18n,
    'a supplied value must never be dropped in silence — that is how a harness ends up testing '
    + 'something other than what it configured');
  // and without an override it stays out, because the harness supplies react et al itself
  assert.ok(!('react-i18next' in teamsSidebarSectionStubs()));
});

test('t-900: type-only imports are excluded (they leave nothing at runtime)', () => {
  const specs = valueImportSpecifiers();
  // t-895 repointed the anchor: the same type-only import now also brings TeamPeerView in (the
  // peer handed to `offerablePeers` before an offload is offered). Still one `import type`.
  assert.ok(source().includes("import type { TeamPeerView, TeamReviewView } from '@shared/teamsIpc'"),
    'the component no longer has the type-only import this case is about — repoint it');
  assert.ok(!specs.includes('@shared/teamsIpc'),
    'a type-only specifier got an entry: a stub nothing resolves, and a false sense of coverage');
});

test('t-900: an override wins, and a STALE override is reported instead of ignored', () => {
  const fixture = { useStore: (sel) => sel({ teamsSnapshot: null }) };
  const table = teamsSidebarSectionStubs({ '@/store/store': fixture });
  assert.equal(table['@/store/store'], fixture, 'the override must win — behaviour is the harness\'s call');
  assert.throws(() => teamsSidebarSectionStubs({ '@/teams/goneAway': {} }), /does not\s+import them any more/,
    'an override for an import the component dropped is a harness describing a component that moved on');
});

// ── t-905: the two survivors Kelly declared in t-900's gate ─────────────────────────────────────

const { loadRealModule, sourcePathFor } = require('./teamsSidebarSectionStubs.cjs');

test('t-905 (U5): a module that cannot load for real produces the ACTIONABLE message', () => {
  // Kelly's U5: the error branch had no test, so the only part that helps whoever broke something —
  // the sentence telling them what to do — was unpinned. The failure used here is real, not invented:
  // any sibling .tsx dies as `Unexpected token '<'` because load-ts.cjs transpiles as .ts. That is the
  // same measured reason this table cannot be derived for CommandCenterPanel (26 of its 42 value
  // imports are components).
  let caught = null;
  try { loadRealModule('@/components/PixelPanel'); } catch (err) { caught = err; }
  assert.ok(caught, 'a .tsx component must NOT load silently — that would hand back a broken stub');
  assert.match(caught.message, /'@\/components\/PixelPanel'/,
    'the message must NAME the specifier: without it the author has to guess which import broke');
  assert.match(caught.message, /Pass an override for '@\/components\/PixelPanel'/,
    'and it must say what to DO; a message that only reports is a message that gets re-debugged');
  assert.match(caught.message, /does not load for real/);
  assert.match(caught.message, /Unexpected token/,
    'the underlying cause travels with it, so the reader does not have to reproduce the load');
});

test('t-905 (U3): a RELATIVE specifier resolves against the component\'s own directory', () => {
  // Kelly's U3: this branch is dead TODAY (the component imports nothing relatively) but it is
  // defensive, not dead in principle — one `./TeamsPeerRow` and it is load-bearing. So it is pinned,
  // not deleted. ErrorBoundary.tsx is a real sibling, which is what makes the case honest.
  assert.equal(sourcePathFor('./ErrorBoundary'), 'src/renderer/src/components/ErrorBoundary.tsx',
    'a relative import must resolve next to the component, with the extension the file really has');
  assert.equal(sourcePathFor('@/teams/pairAddress'), 'src/renderer/src/teams/pairAddress.ts',
    'and the alias branch keeps working — the two share the candidate list');
  assert.equal(sourcePathFor('react'), null,
    'a bare node module resolves to nothing: the harness supplies those itself');
});
