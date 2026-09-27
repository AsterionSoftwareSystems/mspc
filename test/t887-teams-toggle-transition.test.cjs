'use strict';

/**
 * t-887 follow-up (god, after the human added a datum): the black screen happens on BOTH
 * directions of the `teams.enabled` toggle on that Windows machine — turning Teams back ON also
 * blanks it, reproducible every time. That rules out "missing data right after disable" as the
 * whole story: the throw tracks the TRANSITION of `teams.enabled` itself, on a component instance
 * that stays MOUNTED across the flip (an independent fresh-render-per-state test, like
 * t887-teams-disable-no-crash.test.cjs, cannot see a bug that only exists in a second render of
 * the SAME instance — a stale effect, a cleanup that assumed the old shape, etc).
 *
 * This drives the REAL committed TeamsSettings/TeamsSidebarSection through a persistent mount
 * (the t772b "hooks shim" idiom: state cells keyed by call order, survives across re-renders of
 * the same instance — unlike react-dom/server, which only ever does one render), flipping the
 * store's snapshot between enabled/disabled several times on ONE instance and asserting nothing
 * throws at any step.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');
const RealReact = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const ROOT = path.join(__dirname, '..');

/** t772b's own hooks shim, copied verbatim (each test file in this repo owns its harness). */
function mount(render) {
  const cells = [];
  let cursor = 0;
  let tree = null;
  let depth = 0;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = { v: typeof initial === 'function' ? initial() : initial };
      const cell = cells[i];
      return [cell.v, (next) => { cell.v = typeof next === 'function' ? next(cell.v) : next; run(); }];
    },
    useRef(initial) { const i = cursor++; if (!(i in cells)) cells[i] = { v: { current: initial } }; return cells[i].v; },
    useMemo(factory) { const i = cursor++; if (!(i in cells)) cells[i] = { v: factory() }; return cells[i].v; },
    useCallback: (cb) => cb,
    useEffect() { cursor++; },
    createElement: RealReact.createElement,
    Fragment: RealReact.Fragment
  };
  react.useLayoutEffect = react.useEffect;
  react.default = react;
  function run() { if (depth > 0) return; depth += 1; try { cursor = 0; tree = render(react); } finally { depth -= 1; } }
  run();
  return { get: () => tree, rerender: run };
}

/** Compile one .tsx against stubs, with `react` (the fake hooks object above) standing in for the
 *  real module — t772b's `component()` helper, copied. */
function component(relative, stubs, react) {
  const file = path.join(ROOT, relative);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (request) => {
    if (request === 'react') return react;
    if (request === 'react/jsx-runtime') return require('react/jsx-runtime');
    if (request in stubs) return stubs[request];
    return require(request);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}

const t = (key) => key;
const passthrough = (tag) => (p) => RealReact.createElement(tag, null, p.children ?? p.label ?? null);
global.window = global.window ?? { cth: {}, addEventListener() {}, removeEventListener() {} };

const FULL_SELF = { team_id: 'self-1', codename: 'This Machine', team_name: 'My Team', fingerprint: 'd'.repeat(64), host_name: 'here' };
const PARTIAL_SELF_NO_FINGERPRINT = { team_id: 'self-1', codename: 'This Machine' };
const FULL_PEER = {
  team_id: 'peer-1', team_name: 'Stamford', codename: 'Quiet Stapler', host_name: 'inspiron',
  fingerprint: 'a'.repeat(64), role: 'normal', pairedAt: 1000, last_seen: Date.now(),
  orchestrationConsent: true, codeTransferConsent: false, shareCapabilities: true, shareResources: false,
  orchestratorConfirmed: false
};
const FULL_PENDING = { team_id: 'pend-1', codename: 'Loud Stapler', fingerprint: 'c'.repeat(64), os: 'win', confirmedByMe: false, hasPeerRecord: true };
const FULL_CANDIDATE = { team_id: 'cand-1', display: 'Someone New', fingerprint: 'b'.repeat(64), os: 'linux' };

const OFF = { enabled: false };
const ON_FRESH = { enabled: true, discovery: true }; // right after flipping on: backend hasn't answered with self/peers yet
const ON_SETTLED = { enabled: true, discovery: true, self: FULL_SELF, peers: [FULL_PEER], candidates: [FULL_CANDIDATE], pending: [FULL_PENDING] };
const ON_PARTIAL_SELF = { enabled: true, discovery: true, self: PARTIAL_SELF_NO_FINGERPRINT, peers: [], candidates: [], pending: [] };

/** Every sequence a human clicking the switch back and forth could produce, off first (matching
 *  the original report) and on first (matching the new datum that ON also blanks the screen). */
const SEQUENCES = {
  'off -> on(fresh) -> on(settled) -> off': [OFF, ON_FRESH, ON_SETTLED, OFF],
  'on(settled) -> off -> on(fresh) -> on(settled)': [ON_SETTLED, OFF, ON_FRESH, ON_SETTLED],
  'settled -> off -> settled -> off (rapid double toggle)': [ON_SETTLED, OFF, ON_SETTLED, OFF],
  'off -> on with a self missing its fingerprint (mid-generation)': [OFF, ON_PARTIAL_SELF, ON_SETTLED]
};

for (const [label, sequence] of Object.entries(SEQUENCES)) {
  test(`t-887: TeamsSettings survives the toggle sequence — ${label}`, () => {
    let snapshot = sequence[0];
    // component() is re-run on every toggle with the SAME fake `react` object mount() drives —
    // the module's top-level statements are cheap and pure, so re-requiring it each render costs
    // nothing and keeps state living where it belongs: in mount()'s cells, not the module.
    const harness = mount((react) => {
      const Comp = component('src/renderer/src/components/TeamsSettings.tsx', {
        'react-i18next': { useTranslation: () => ({ t }) },
        './PixelButton': { PixelButton: passthrough('button') },
        '@/store/store': { useStore: (sel) => sel({ teamsSnapshot: snapshot, setTeamsSnapshot: () => {} }) },
        '@/teams/teamsFormat': { shortFingerprint: (fp) => (fp ? fp.slice(0, 8) : '') },
        '@/teams/applyChange': { applyTeamsAction: async () => ({ ok: true }) }
      }, react).TeamsSettings;
      return Comp({ config: { teams: { enabled: snapshot?.enabled ?? false, discovery: snapshot?.discovery ?? false } } });
    });
    assert.doesNotThrow(() => renderToStaticMarkup(harness.get()), 'initial mount');
    for (let i = 1; i < sequence.length; i++) {
      snapshot = sequence[i];
      assert.doesNotThrow(() => harness.rerender(), `toggle step ${i}: -> ${JSON.stringify(snapshot)}`);
      assert.doesNotThrow(() => renderToStaticMarkup(harness.get()), `render after toggle step ${i}`);
    }
  });

  test(`t-887: TeamsSidebarSection survives the toggle sequence — ${label}`, () => {
    let snapshot = sequence[0];
    const harness = mount((react) => {
      const Comp = component('src/renderer/src/components/TeamsSidebarSection.tsx', {
        'react-i18next': { useTranslation: () => ({ t }) },
        '@/store/store': { useStore: (sel) => sel({ teamsSnapshot: snapshot }) },
        '@/teams/teamsFormat': { withDuplicateSuffix: (list) => list, shortFingerprint: (fp) => (fp ? fp.slice(0, 8) : '') },
        '@/teams/applyChange': { applyTeamsAction: async () => ({ ok: true }) },
        '@/teams/commandLine': { splitCommandLine: () => [] },
        '@/teams/pairAction': { runPairAction: async () => true },
      // t-881 (merging t-889 into main): t-889 gave TeamsSidebarSection a new import, and this
      // harness re-creates the module environment itself, so it went stale the moment the
      // component grew a dependency -- MODULE_NOT_FOUND, not a throw. The REAL module is loaded
      // rather than stubbed: it is pure (no imports, three functions), so a hand-written stub
      // would add a way for this P0 guard to pass while the component throws.
      '@/teams/pairAddress': loadTs('src/renderer/src/teams/pairAddress.ts')
      }, react).TeamsSidebarSection;
      return Comp();
    });
    assert.doesNotThrow(() => renderToStaticMarkup(harness.get()), 'initial mount');
    for (let i = 1; i < sequence.length; i++) {
      snapshot = sequence[i];
      assert.doesNotThrow(() => harness.rerender(), `toggle step ${i}: -> ${JSON.stringify(snapshot)}`);
      assert.doesNotThrow(() => renderToStaticMarkup(harness.get()), `render after toggle step ${i}`);
    }
  });
}
