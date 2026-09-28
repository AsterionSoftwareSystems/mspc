'use strict';

/**
 * t-895 — the peer card's second door to the offload path, driven like a person drives it.
 *
 * THE BUG IN ONE LINE, measured by the human: an agent told them "in the Teams panel pick TP-126
 * and the destination Graceful Chili, then approve the offload" — and that panel had no such
 * thing. The path existed the whole time behind a card's own detail overlay, which is a place
 * nobody looks when they are looking at a machine.
 *
 * `renderToStaticMarkup` cannot click and the controls live inside a collapsed peer row, so this
 * uses the t-774 hooks runtime (same as t899-pair-address-click): expand the row, press the
 * button, pick a card, and read what the component asked the rest of the app to do.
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
const EN = require('../src/renderer/src/i18n/locales/en.json');

function translate(key, vars) {
  const value = key.split('.').reduce((o, k) => (o == null ? o : o[k]), EN);
  if (typeof value !== 'string') return key;
  return value.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(vars?.[name] ?? `{{${name}}}`));
}

/** The t-774 R2 runtime, trimmed to what this file drives. */
function mountRuntime(fn) {
  const cells = []; let cursor = 0; let result; let depth = 0;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = { v: typeof initial === 'function' ? initial() : initial };
      const cell = cells[i];
      return [cell.v, (next) => { cell.v = typeof next === 'function' ? next(cell.v) : next; run(); }];
    },
    useRef(initial) { const i = cursor++; if (!(i in cells)) cells[i] = { v: { current: initial } }; return cells[i].v; },
    useMemo(factory, deps) {
      const i = cursor++; const prev = cells[i];
      if (prev && prev.deps && deps && prev.deps.length === deps.length
          && deps.every((d, k) => Object.is(d, prev.deps[k]))) return prev.v;
      const v = factory(); cells[i] = { v, deps }; return v;
    },
    useCallback: (cb) => cb,
    useEffect(effect, deps) {
      const i = cursor++; const prev = cells[i];
      const changed = !prev || !deps || !prev.deps
        || deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps[k]));
      if (!changed) { cells[i] = prev; return; }
      if (prev && prev.cleanup) prev.cleanup();
      const cleanup = effect();
      cells[i] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : null };
    },
    createElement: React.createElement, Fragment: React.Fragment
  };
  react.useLayoutEffect = react.useEffect;
  react.default = react;
  function run() { if (depth > 0) return; depth += 1; try { cursor = 0; result = fn(react); } finally { depth -= 1; } }
  run();
  return { get: () => result, rerender: run };
}

let snapshot = null;
let store = {};
function loadComponent(react) {
  const file = path.join(ROOT, FILE);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  // t-900: derived from the component's own imports; only the modules whose BEHAVIOUR this file
  // controls are listed. `@/teams/derivableCards` is deliberately NOT overridden — the point of
  // half these cases is which cards the real reader lets through.
  const STUBS = {
    ...teamsSidebarSectionStubs({
      'react-i18next': { useTranslation: () => ({ t: translate }) },
      '@/store/store': { useStore: (sel) => sel(store) }
    }),
    react,
    // The automatic JSX runtime passes the KEY as the third argument: `jsx(type, props, key)`.
    // Handing that straight to `createElement(type, config, children)` makes the key the element's
    // only child, so every keyed subtree — every peer row — renders as the literal string
    // "peer-1" and the controls inside it are simply not there. Measured here: the first version
    // of this file could not find a button that renders.
    'react/jsx-runtime': {
      jsx: (type, props, key) => react.createElement(type, key === undefined ? props : { ...props, key }),
      jsxs: (type, props, key) => react.createElement(type, key === undefined ? props : { ...props, key }),
      Fragment: react.Fragment
    }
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

function walk(node, visit) {
  if (Array.isArray(node)) { for (const n of node) walk(n, visit); return; }
  if (!node || typeof node !== 'object') return;
  visit(node);
  if (node.props && node.props.children !== undefined) walk(node.props.children, visit);
}
const findAll = (tree, pred) => { const out = []; walk(tree, (n) => { if (pred(n)) out.push(n); }); return out; };
const marker = (tree, attr) => findAll(tree, (n) => n.props && attr in n.props)[0];

const PEER = {
  team_id: 'peer-1', host_name: 'otherbox', codename: 'Graceful Chili', fingerprint: 'BB',
  role: 'normal', last_seen: Date.now() - 1_000, orchestrationConsent: true,
  codeTransferConsent: false, orchestratorConfirmed: false,
  shareCapabilities: false, shareResources: false
};
const LEDGER = { tasks: [
  { id: 'TP-126', title: 'the card the agent named', status: 'todo' },
  { id: 'TP-7', title: 'already shipped', status: 'done' }
] };

function mountSidebar({ peer = {}, tasks = LEDGER, gates = { peerComm: true, emergencyStop: false } } = {}) {
  const started = [];
  const asked = [];
  snapshot = { enabled: true, self: { team_id: 't-self', codename: 'blue-otter', fingerprint: 'AA' },
    peers: [{ ...PEER, ...peer }], gates };
  store = { teamsSnapshot: snapshot, startOffload: (cardId, peerId) => started.push([cardId, peerId]) };
  global.window = { cth: { hiveTasks: async () => { asked.push(1); return tasks; } } };
  let Component;
  const handle = mountRuntime((react) => {
    if (!Component) Component = loadComponent(react);
    return Component();
  });
  return { handle, started, asked };
}

test.afterEach(() => { delete global.window; });

/** Expand the peer row the way a person does: by clicking it. */
function expand(handle) {
  const row = findAll(handle.get(), (n) => n.props && typeof n.props.onClick === 'function'
    && n.props.style && n.props.style.cursor === 'pointer')[0];
  assert.ok(row, 'precondition: the peer row is clickable');
  row.props.onClick();
  handle.rerender();
}

/** Press "Offload a task…" and let the ledger read settle. */
async function pressDerive(handle) {
  const button = marker(handle.get(), 'data-team-derive-open');
  assert.ok(button, 'precondition: the button is on the peer card');
  await button.props.onClick();
  handle.rerender();
}

test('t895 (D1) THE GAP: the peer card offers the offload, with the machine in hand', async () => {
  // This is the assertion that was false: the Teams panel had no way to hand work to a machine.
  const { handle } = mountSidebar();
  assert.equal(marker(handle.get(), 'data-team-derive-open'), undefined, 'not before the row is opened');
  expand(handle);
  const button = marker(handle.get(), 'data-team-derive-open');
  assert.ok(button, 'the button exists on the expanded peer card');
  assert.equal(button.props['data-team-derive-open'], 'peer-1', 'and it is bound to THAT machine');
});

test('t895 (D2) it offers the open cards of this floor, and not the finished ones', async () => {
  const { handle, asked } = mountSidebar();
  expand(handle);
  await pressDerive(handle);
  assert.equal(asked.length, 1, 'the ledger is read once, when the picker opens');
  const options = findAll(marker(handle.get(), 'data-team-derive-card'), (n) => n.type === 'option');
  const values = options.map((o) => o.props.value).filter(Boolean);
  assert.deepEqual(values, ['TP-126'], 'the done card is not offerable work');
  assert.match(String(options.find((o) => o.props.value === 'TP-126').props.children.join('')), /TP-126/,
    'the id is shown: the operator\'s agent names cards by id, not by title');
});

test('t895 (D3) picking a card hands the card AND the machine to the one dialog', async () => {
  // The seam that matters: the sidebar does not mount a second offload form (that would drag a
  // .tsx into this component and break every derived-stub harness). It asks the store, and
  // TaskDetailOverlay — which already hosts the dialog — opens it seeded.
  const { handle, started } = mountSidebar();
  expand(handle);
  await pressDerive(handle);
  marker(handle.get(), 'data-team-derive-card').props.onChange({ target: { value: 'TP-126' } });
  handle.rerender();
  assert.deepEqual(started, [['TP-126', 'peer-1']]);
  assert.equal(marker(handle.get(), 'data-team-derive-card'), undefined, 'and the picker closes behind it');
});

test('t895 (D4) a machine that has not consented gets the REASON, not an empty picker', async () => {
  const { handle, asked } = mountSidebar({ peer: { orchestrationConsent: false } });
  expand(handle);
  await pressDerive(handle);
  assert.equal(marker(handle.get(), 'data-team-derive-card'), undefined, 'no picker for a dead end');
  const note = marker(handle.get(), 'data-team-derive-note');
  assert.ok(note, 'a reason is shown instead');
  assert.equal(note.props.children, translate('teams.linkNoConsent'),
    'and it is the same sentence the indicator on this row already uses');
  assert.equal(asked.length, 0, 'the ledger is not even read: nothing on it could be sent there');
});

test('t895 (D5) an empty board says so rather than showing an empty list', async () => {
  const { handle } = mountSidebar({ tasks: { tasks: [{ id: 'TP-7', title: 'shipped', status: 'done' }] } });
  expand(handle);
  await pressDerive(handle);
  assert.equal(marker(handle.get(), 'data-team-derive-card'), undefined);
  assert.equal(marker(handle.get(), 'data-team-derive-note').props.children,
    translate('teams.offload.noCards'));
});

test('t895 (D6) pressing it again closes it, and a refused ledger read is not a crash', async () => {
  const { handle } = mountSidebar();
  expand(handle);
  await pressDerive(handle);
  assert.ok(marker(handle.get(), 'data-team-derive-card'));
  await pressDerive(handle);
  assert.equal(marker(handle.get(), 'data-team-derive'), undefined, 'the second press closes it');
  global.window.cth.hiveTasks = async () => { throw new Error('ledger unreadable'); };
  await pressDerive(handle);
  assert.equal(marker(handle.get(), 'data-team-derive-note').props.children,
    translate('teams.offload.noCards'), 'an unreadable ledger reads as "nothing to offer"');
});

/**
 * The store slice, for real. The sidebar's button is only worth anything because something else
 * opens the dialog, and these two lines are the whole contract between them.
 */
test('t895 (D7) the store carries the card and the machine, and forgets both on close', () => {
  const { useStore } = require('./load-ts.cjs')('src/renderer/src/store/store.ts');
  useStore.getState().startOffload('TP-126', 'peer-1');
  assert.equal(useStore.getState().taskDetailId, 'TP-126');
  assert.equal(useStore.getState().offloadTo, 'peer-1');
  useStore.getState().closeTaskDetail();
  assert.equal(useStore.getState().offloadTo, null,
    'a peer id left behind would reopen the dialog on the NEXT card anyone opens, seeded with a '
    + 'machine nobody chose');
});

/**
 * The host. This file stubs the overlay away, so the wiring that makes the button do anything at
 * all is pinned against the source instead of trusted — the t916i(8) lesson: a harness that stubs
 * step X proves nothing about X.
 */
test('t895 (D8) TaskDetailOverlay still opens the dialog for a store-started offload', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/TaskDetailOverlay.tsx'), 'utf8');
  assert.match(source, /\{\(offloading \|\| offloadTo\) && \(/,
    'the overlay must open the dialog for the sidebar-started offload as well as its own button');
  assert.match(source, /initialPeerId=\{offloadTo \?\? undefined\}/, 'seeded with the machine');
  assert.match(source, /onClose=\{\(\) => \{ setOffloading\(false\); clearOffload\(\); \}\}/,
    'and closing it clears the store, or the next card opens the dialog again');
  const dialog = fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/OffloadDialog.tsx'), 'utf8');
  assert.match(dialog, /const selectedPeer = peers\.some\(\(p\) => p\.team_id === peerId\) \? peerId : '';/,
    'a seeded machine the dialog cannot offer is dropped rather than shown as chosen');
});
