'use strict';

/**
 * t-895 (Ryan's blocker, god's shape) — the offload form has to be ABOVE the detail that hosts it,
 * measured on the COMPOSED root: both real components mounted together by the real host.
 *
 * MEASURED BY RYAN on a2e874ed1: `TaskDetail`'s root is `position: fixed; inset: 0; z-index: 280`
 * and `OffloadDialog`'s was `60`. `TaskDetailOverlay` renders them as SIBLINGS, so the detail and
 * its click-to-close backdrop painted over the form. Choosing a card opened a dialog nobody could
 * reach.
 *
 * WHY THE COMPOSED ROOT AND NOT TWO SEPARATE READINGS: a stacking bug is a RELATION, and neither
 * component is wrong on its own. Reading each file apart would pass the day someone stops
 * rendering them as siblings — and would have passed all along if the host had been the one that
 * moved. So this mounts the actual `TaskDetailOverlay` with the actual `TaskDetail` and the actual
 * `OffloadDialog` inside it, finds the full-screen roots in ONE tree, and compares what it finds
 * there. The numbers are read, never written down here.
 *
 * WHAT MY OWN TESTS COULD NOT SEE, and this is the lesson: t895-derive-button stops at the store
 * seam and its D8 pins the host by source. Both were green with the form buried. MOUNTING IS NOT
 * VISIBILITY.
 *
 * NOT NEW, and the honest version matters: both numbers exist on base 3c21eb96d, so t-798's own
 * door — the "Offload to…" button inside a card's detail — has been opening a covered dialog since
 * it shipped. This card is what made someone look.
 *
 * WHAT THIS FILE DOES NOT CLAIM: a browser hit-test. There is no DOM here, and Ryan's headless
 * Chrome was refused by the sandbox (`setsockopt: Operation not permitted`). It measures the CSS
 * stacking relation between the two real roots, which is the thing that was wrong.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');

const ROOT = path.join(__dirname, '..');
const EN = require('../src/renderer/src/i18n/locales/en.json');
const translate = (key) => {
  const value = key.split('.').reduce((o, k) => (o == null ? o : o[k]), EN);
  return typeof value === 'string' ? value : key;
};

/**
 * The hooks runtime, as in t899/t895's click harness — `renderToStaticMarkup` cannot help here:
 * `useLedgerTasks` goes through `useSyncExternalStore`, which throws on the server without a
 * server snapshot. One render pass is all this file needs, so the shim returns the live one.
 */
function runtime() {
  let frame = null;
  const cell = (init) => {
    const f = frame; const i = f.cursor++;
    if (!(i in f.cells)) f.cells[i] = { v: typeof init === 'function' ? init() : init };
    return f.cells[i];
  };
  const react = {
    useState(initial) { const c = cell(initial); return [c.v, () => { /* one pass, no updates */ }]; },
    useRef(initial) { return cell(() => ({ current: initial })).v; },
    useMemo(factory) { const c = cell(factory); return c.v; },
    useCallback: (cb) => cb,
    useEffect() { frame.cursor += 1; },   // effects do not run: this is one static pass
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    createElement: React.createElement, Fragment: React.Fragment
  };
  react.useLayoutEffect = react.useEffect;
  react.default = react;
  /** Expand function components so the tree under test is host elements with real styles. */
  react.render = function render(node) {
    if (Array.isArray(node)) return node.map(render);
    if (!node || typeof node !== 'object' || node.$$typeof === undefined) return node;
    if (typeof node.type === 'function') {
      frame = { cells: [], cursor: 0 };
      const out = node.type(node.props);
      return render(out);
    }
    const children = node.props && node.props.children;
    if (children === undefined) return node;
    return { ...node, props: { ...node.props, children: render(children) } };
  };
  react.enter = () => { frame = { cells: [], cursor: 0 }; };
  return react;
}

/** A component that renders its children and nothing else — enough for a stacking measurement. */
const passthrough = (react) => (props) => react.createElement('div', null, props && props.children);

/**
 * Load a .tsx/.ts for real, resolving its own imports the same way, so the tree under test is the
 * product's. Only leaves whose markup cannot matter here are stubbed, and every one of them is
 * named below rather than matched by a pattern: a silent stub is how a harness ends up measuring
 * itself.
 */
function loader(react) {
  const cache = new Map();
  const jsx = (type, props, key) => react.createElement(type, key === undefined ? props : { ...props, key });
  const leaf = passthrough(react);
  const STUBS = {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: react.Fragment },
    'react-i18next': { useTranslation: () => ({ t: translate }) },
    '@/store/store': null,                                  // filled per mount
    '@/markdown/MarkdownPreview': { MarkdownPreview: leaf },
    '@/i18n/useDirection': { useRtl: () => false },
    '@/design/skin': { useAppSkin: () => 'classic' },
    '@/hooks/whenVisible': { whenVisible: (fn) => fn },
    './PixelPanel': { PixelPanel: leaf },
    './PixelButton': { PixelButton: leaf },
    './PixelBadge': { PixelBadge: leaf },
    './Icon': { Icon: () => null },
    './TasksHeaderRow': { TasksHeaderRow: leaf },
    './TasksBoardPro': { TasksBoardPro: leaf, TasksListPro: leaf, TasksCardsPro: leaf },
    './tasksView': { readTasksView: () => 'board', writeTasksView: () => {}, browserStorage: null }
  };
  const resolve = (spec, fromRel) => {
    const base = spec.startsWith('@shared/') ? path.posix.join('src/shared', spec.slice('@shared/'.length))
      : spec.startsWith('@/') ? path.posix.join('src/renderer/src', spec.slice(2))
        : spec.startsWith('.') ? path.posix.join(path.posix.dirname(fromRel), spec) : null;
    if (base === null) return null;
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.posix.join(base, 'index.ts')]) {
      if (fs.existsSync(path.join(ROOT, candidate)) && fs.statSync(path.join(ROOT, candidate)).isFile()) return candidate;
    }
    throw new Error(`cannot resolve ${spec} from ${fromRel}`);
  };
  const load = (rel) => {
    if (cache.has(rel)) return cache.get(rel);
    const file = path.join(ROOT, rel);
    if (rel.endsWith('.json')) { const j = JSON.parse(fs.readFileSync(file, 'utf8')); cache.set(rel, j); return j; }
    const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: file
    });
    const mod = { exports: {} };
    cache.set(rel, mod.exports);
    const localRequire = (spec) => {
      if (Object.prototype.hasOwnProperty.call(STUBS, spec)) {
        assert.ok(STUBS[spec] !== null, `the harness must supply '${spec}' before mounting`);
        return STUBS[spec];
      }
      if (spec.startsWith('.') || spec.startsWith('@')) return load(resolve(spec, rel));
      return require(spec);
    };
    new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
    cache.set(rel, mod.exports);
    return mod.exports;
  };
  return { load, STUBS };
}

const CARD = { id: 'TP-126', title: 'the card the agent named', status: 'todo', createdAt: new Date().toISOString() };

/**
 * Mount the REAL overlay with the REAL detail and the REAL dialog inside it, in the state the
 * sidebar's button produces: a card open and a machine seeded.
 */
function composedRoot() {
  const react = runtime();
  const { load, STUBS } = loader(react);
  STUBS['@/store/store'] = {
    useStore: (sel) => sel({
      taskDetailId: CARD.id, offloadTo: 'peer-1', agents: [], restorableAgents: [],
      closeTaskDetail: () => {}, clearOffload: () => {}, openTaskDetail: () => {}, requestDispatchSeed: () => {}
    })
  };
  global.window = { cth: {
    hiveTasks: async () => ({ tasks: [CARD] }),
    teamsSnapshot: async () => ({ enabled: true, peers: [] }),
    getConfig: async () => ({ registeredRepos: [] })
  } };
  const kanban = load('src/renderer/src/components/TasksKanban.tsx');
  // The overlay reads the SHARED ledger, so it has to hold the card before the pass; this is the
  // product's own reader, not a fixture standing in for it.
  return kanban.refreshHiveTasks().then(() => {
    const overlay = load('src/renderer/src/components/TaskDetailOverlay.tsx').TaskDetailOverlay;
    react.enter();
    // Expanded, not just instantiated: the roots being compared are inside TaskDetail and
    // OffloadDialog, so a tree of unrendered component elements would find neither.
    return react.render(overlay());
  });
}

function walk(node, visit) {
  if (Array.isArray(node)) { for (const n of node) walk(n, visit); return; }
  if (!node || typeof node !== 'object') return;
  visit(node);
  if (node.props && node.props.children !== undefined) walk(node.props.children, visit);
}

/** Every full-screen fixed root in one tree, in the order the host renders them. */
function fullScreenRoots(tree) {
  const out = [];
  walk(tree, (n) => {
    const s = n.props && n.props.style;
    if (s && s.position === 'fixed' && s.inset === 0 && typeof s.zIndex === 'number') {
      out.push({ z: s.zIndex, dialog: !!(n.props && n.props['data-offload-dialog']) });
    }
  });
  return out;
}

test.afterEach(() => { delete global.window; });

test('t895 (S1) THE BLOCKER, on the composed root: the form outranks the detail hosting it', async () => {
  const roots = fullScreenRoots(await composedRoot());
  assert.equal(roots.length, 2,
    `expected the detail and the dialog as the two full-screen roots, found ${roots.length} — `
    + 'if the host stopped rendering them as siblings this comparison is measuring the wrong thing');
  const dialog = roots.find((r) => r.dialog);
  const detail = roots.find((r) => !r.dialog);
  assert.ok(dialog && detail, 'one of the two roots must be the offload dialog');
  assert.ok(dialog.z > detail.z,
    `the dialog paints at ${dialog.z} and the detail it is a SIBLING of paints at ${detail.z}: the `
    + 'form ends up under the detail and under its click-to-close backdrop, which is exactly what '
    + 'Ryan measured on a2e874ed1');
});

test('t895 (S2) positive control: the value it shipped with WOULD fail this', async () => {
  // Without this, S1 passes for any number at all and says nothing about the defect it guards.
  const detail = fullScreenRoots(await composedRoot()).find((r) => !r.dialog);
  assert.ok(!(60 > detail.z), 'the old 60 must be a failing value here, or S1 is decorative');
});

test('t895 (S3) and it stays below the layer that is meant to be on top', async () => {
  // 290 is IdePanel and the Suspense fallback that mirrors its shell. Climbing over those would
  // trade one covered surface for another, so the fix is bounded on both sides.
  const dialog = fullScreenRoots(await composedRoot()).find((r) => r.dialog);
  const top = [...fs.readFileSync(path.join(ROOT, 'src/renderer/src/ide/IdePanel.tsx'), 'utf8')
    .matchAll(/zIndex: (\d+)/g)].map((m) => Number(m[1]));
  assert.ok(top.length > 0, 'IdePanel must still declare a stacking level');
  assert.ok(dialog.z < Math.max(...top),
    `the dialog at ${dialog.z} must stay under the top layer (${Math.max(...top)})`);
});

test('t895 (S4) the dialog root is the one the flow opens, and still covers the viewport', async () => {
  // The number only means anything while the element carrying it spans the screen: a z-index on a
  // box that no longer does would pass S1 and still leave the form half-covered.
  let found = null;
  walk(await composedRoot(), (n) => {
    if (n.props && n.props['data-offload-dialog'] === CARD.id) found = n.props.style;
  });
  assert.ok(found, 'the dialog is mounted for the card the sidebar seeded');
  assert.equal(found.position, 'fixed');
  assert.equal(found.inset, 0);
});
