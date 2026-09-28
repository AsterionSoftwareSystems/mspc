'use strict';

/**
 * t-913 — the Windows black screen: a hook below an early return.
 *
 * Ryan pinned it in the shipped 0.4.658 bundle: `TeamsSidebarSection` declared
 * `useState<Record<string,string>>({})` for the undispatched-offload reasons AFTER
 * `if (!snapshot?.enabled) return null;`. React counts hooks per render, so turning Teams OFF
 * returned before reaching it ("rendered fewer hooks than expected") and turning it back ON reached
 * it again ("rendered more hooks") — React error #300, and the whole app goes black.
 *
 * WHY t-887's CASES COULD NOT SEE IT, which is the lesson worth keeping: they render the component
 * ONCE per case, each with a different snapshot. A hook-count mismatch is not a property of one
 * render — it is a property of two CONSECUTIVE renders of the SAME element. So the bug needs a
 * harness that re-renders the same tree, and this file is that harness.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const { teamsSidebarSectionStubs } = require('./teamsSidebarSectionStubs.cjs');

const ROOT = path.join(__dirname, '..');
const FILE = 'src/renderer/src/components/TeamsSidebarSection.tsx';

/**
 * A hook runtime that COUNTS, the way React does. `render()` replays the component against the
 * cells recorded by the previous render: reading fewer cells than last time, or more, is exactly
 * what React rejects, and here it throws with the same shape instead of blanking a window.
 */
function makeRuntime() {
  let cells = []; let cursor = 0; let previousCount = null;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = { v: typeof initial === 'function' ? initial() : initial };
      const cell = cells[i];
      return [cell.v, (next) => { cell.v = typeof next === 'function' ? next(cell.v) : next; }];
    },
    useRef(initial) { const i = cursor++; if (!(i in cells)) cells[i] = { v: { current: initial } }; return cells[i].v; },
    useMemo(factory, deps) {
      const i = cursor++; const prev = cells[i];
      if (prev && prev.deps && deps && prev.deps.length === deps.length
          && deps.every((d, k) => Object.is(d, prev.deps[k]))) return prev.v;
      const v = factory(); cells[i] = { v, deps }; return v;
    },
    useCallback: (cb) => cb,
    useEffect(effect, deps) { const i = cursor++; cells[i] = cells[i] || { deps }; void effect; void deps; },
    createElement: React.createElement, Fragment: React.Fragment
  };
  react.useLayoutEffect = react.useEffect;
  react.default = react;
  return {
    react,
    /** One render of the SAME element. Throws on a hook-count change, as React does. */
    render(Component) {
      cursor = 0;
      const out = Component();
      const count = cursor;
      if (previousCount !== null && count !== previousCount) {
        throw new Error(count < previousCount
          ? `Rendered fewer hooks than expected (${count} < ${previousCount})`
          : `Rendered more hooks than expected (${count} > ${previousCount})`);
      }
      previousCount = count;
      return out;
    }
  };
}

let snapshot = null;
function loadComponent(react) {
  const file = path.join(ROOT, FILE);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const STUBS = {
    ...teamsSidebarSectionStubs({
      'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
      '@/store/store': { useStore: (sel) => sel({ teamsSnapshot: snapshot }) }
    }),
    react,
    // t-922: React's OWN jsx runtime, never a hand-rolled `jsx: createElement`. The automatic JSX
    // transform passes the key as the THIRD argument (`jsx(type, props, key)`) and createElement
    // reads that position as children — so a hand-rolled alias replaces every keyed subtree with
    // the key string. Measured: a peer row rendered as the literal "peer-1" and the controls inside
    // it did not exist for this harness. The hooks still come from the shim above; only element
    // creation is real, which is the half that has no hooks in it.
    'react/jsx-runtime': require('react/jsx-runtime')
  };
  const mod = { exports: {} };
  const localRequire = (r) => {
    if (STUBS[r]) return STUBS[r];
    if (r.startsWith('.') || r.startsWith('@')) throw new Error(`unstubbed import ${r}`);
    return require(r);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports.TeamsSidebarSection;
}

const ON = { enabled: true, self: { team_id: 't-self', codename: 'blue-otter', fingerprint: 'AA' },
  candidates: [], peers: [], pending: [] };

/** Drive a sequence of snapshots through ONE component instance, as a real toggle does. */
function sequence(snapshots) {
  const runtime = makeRuntime();
  const Component = loadComponent(runtime.react);
  for (const next of snapshots) {
    snapshot = next;
    runtime.render(Component);
  }
}

test('t-913 (1) turning Teams OFF and ON again does not change the hook count', () => {
  // The human's exact path: Teams on, switch it off (the app went black here), switch it on.
  sequence([ON, { ...ON, enabled: false }, ON]);
});

test('t-913 (2) a null snapshot in the middle is the same shape — before the first fetch resolves', () => {
  sequence([ON, null, ON]);
});

test('t-913 (3) the disabled snapshot the backend actually sends (no self/peers) is safe too', () => {
  sequence([ON, { enabled: false }, ON, { enabled: false }]);
});

test('t-913 (4) many toggles in a row stay stable — the count must not drift', () => {
  const steps = [ON];
  for (let i = 0; i < 6; i += 1) steps.push({ ...ON, enabled: false }, ON);
  sequence(steps);
});

test('t-913 (5) the harness itself would CATCH the bug — it is not vacuously green', () => {
  // A component with a hook below an early return, driven the same way, must throw. Without this,
  // a green run above could mean "the runtime does not count" rather than "the component is fixed".
  const runtime = makeRuntime();
  let enabled = true;
  const Bad = () => {
    runtime.react.useState('always');
    if (!enabled) return null;
    runtime.react.useState('only when enabled');
    return null;
  };
  runtime.render(Bad);
  enabled = false;
  assert.throws(() => runtime.render(Bad), /fewer hooks/);
});
