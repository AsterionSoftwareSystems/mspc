'use strict';

/**
 * t-786 (fished in t-781 #2, review-usability-kevin.md): IntegrationsRegistry's row "✕" button
 * called `onRemove(r)` directly on click — one misclick and a configured integration (base URL,
 * auth, secret reference) was gone for good, no confirm, no undo. Inconsistent with the app's own
 * pattern for a destructive row action: ClaudeAccountsSettings / CodexAccountsSettings' two-click
 * `pendingRemove` toggle (first click arms it and the button becomes "sure?" + destructive-styled;
 * a second click on the SAME row confirms; any other click disarms it). Reused verbatim, not a
 * DeleteAgentModal-style modal — that one exists for a real second decision (delete the agent's
 * folder too, or not); a saved integration has no such second choice.
 *
 * "removal-red" (per the dispatch): the interaction test below drives REAL clicks through the
 * REAL component (harness idiom from t-520 stage 5 — a fake `react` module whose hooks are actual
 * state, driven by a tiny re-render loop, not react-dom/server's static markup) and asserts the
 * fix's actual behaviour: one click never removes, two clicks on the same row do, a click on a
 * DIFFERENT row's delete disarms the first. The mutant at the bottom reverts to the pre-fix
 * one-click handler and must fail this suite's own removal check with its own message.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');

const root = path.join(__dirname, '..');
const FILE = 'src/renderer/src/components/IntegrationsRegistry.tsx';

// Hooks go to the harness while one is driving a component, else to real React (t-520 idiom).
let H = null;
const hook = (name) => (...a) => (H ? H[name] : React[name])(...a);
const REACT = Object.assign({}, React, { useState: hook('useState'), useEffect: hook('useEffect') });
REACT.default = REACT;

// PixelButton is stubbed as a functional component (below), so JSX for it produces an ELEMENT
// DESCRIPTOR whose `type` is this very function reference — createElement never calls it. findAll
// below matches buttons by that reference, not by a rendered tag name (the stub is never rendered).
const PixelButtonStub = (p) => null;

function makeClient(records) {
  const calls = { remove: [] };
  const client = {
    listTemplates: async () => [{ idSuggestion: 't1', kind: 'http', label: 'Template', labelKey: undefined }],
    list: async () => records.slice(),
    remove: async (id) => { calls.remove.push(id); records = records.filter((r) => r.id !== id); },
    save: async () => ({ ok: true }),
    test: async () => ({ ok: true })
  };
  return { client, calls };
}

function loadRegistry(client, mutate) {
  const file = path.resolve(root, FILE);
  let src = fs.readFileSync(file, 'utf8');
  if (mutate) src = mutate(src);
  const out = ts.transpileModule(src, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const STUBS = {
    react: REACT,
    'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
    '@shared/integrations': { authTypeNeedsSecret: () => false },
    './PixelButton': { PixelButton: PixelButtonStub },
    '@/integrations/registryClient': { integrationsClient: client, slugify: (s) => String(s).toLowerCase() }
  };
  const mod = { exports: {} };
  const localRequire = (request) => (STUBS[request] ? STUBS[request] : require(request));
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports.IntegrationsRegistry;
}

/** Drives real hook state through a real re-render loop, no jsdom: t-520's idiom. `setTimeout`
 *  from `flash()` is unref'd so a pending toast timer never keeps the run alive. */
function mount(Comp) {
  const realSetTimeout = global.setTimeout;
  global.setTimeout = (...a) => { const h = realSetTimeout(...a); if (h && h.unref) h.unref(); return h; };
  const slots = [], effects = [];
  let i = 0, e = 0, dirty = false, tree = null;
  const fake = {
    useState(init) {
      const k = i++;
      if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init;
      return [slots[k], (v) => { const n = typeof v === 'function' ? v(slots[k]) : v; if (!Object.is(n, slots[k])) { slots[k] = n; dirty = true; } }];
    },
    useEffect(fn, deps) {
      const k = e++, prev = effects[k];
      if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) effects[k] = { fn, deps, run: true, cleanup: prev && prev.cleanup };
    }
  };
  const render = () => {
    for (let n = 0; n < 10; n++) {
      dirty = false; i = 0; e = 0;
      H = fake;
      try { tree = Comp({}); } finally { H = null; }
      for (const ef of effects) if (ef && ef.run) { ef.run = false; if (ef.cleanup) ef.cleanup(); ef.cleanup = ef.fn() || undefined; }
      if (!dirty) return tree;
    }
    throw new Error('render loop');
  };
  render();
  return { render, get tree() { return tree; } };
}

function findAll(node, pred, out = []) {
  if (Array.isArray(node)) { for (const n of node) findAll(n, pred, out); return out; }
  if (!node || typeof node !== 'object' || !node.props) return out;
  if (pred(node)) out.push(node);
  findAll(node.props.children, pred, out);
  return out;
}
const tick = () => new Promise((r) => setImmediate(r));

/** Each row renders exactly 3 buttons (Test, Edit, Delete — in that order); above them, an "Add
 *  integration" button appears ONLY once records.length > 0, so it is not there on the very first
 *  synchronous render (records start empty) but IS there after the load effect resolves. Rather than
 *  track that, take the row buttons from the END of the list: the last `numRows * 3` buttons are
 *  always the rows, whatever else sits above them. */
function deleteButton(tree, numRows, rowIndex = 0) {
  const buttons = findAll(tree, (n) => n.type === PixelButtonStub);
  const rows = buttons.slice(buttons.length - numRows * 3);
  return rows[rowIndex * 3 + 2];
}

const REC = (id, label) => ({ id, label, kind: 'http', baseUrl: 'https://example.invalid', authType: 'bearer', enabled: true, hasSecret: true, createdAt: 1 });

test('t786: one click does NOT remove — the button arms (variant flips) instead', async () => {
  const { client, calls } = makeClient([REC('a', 'Alpha')]);
  const Comp = loadRegistry(client);
  const h = mount(Comp);
  await tick(); h.render(); // let the load effect's list()/listTemplates() resolve
  const before = deleteButton(h.tree, 1);
  assert.equal(before.props.variant, 'ghost', 'starts unarmed');
  before.props.onClick();
  h.render();
  assert.deepEqual(calls.remove, [], 'a single click must not have called remove()');
  const armed = deleteButton(h.tree, 1);
  assert.equal(armed.props.variant, 'destructive', 'the button visibly arms after one click');
});

test('t786: a SECOND click on the same row confirms the removal', async () => {
  const { client, calls } = makeClient([REC('a', 'Alpha')]);
  const Comp = loadRegistry(client);
  const h = mount(Comp);
  await tick(); h.render();
  deleteButton(h.tree, 1).props.onClick(); h.render(); // arm
  deleteButton(h.tree, 1).props.onClick(); h.render(); // confirm
  await tick(); h.render(); // remove() + refresh() are async
  assert.deepEqual(calls.remove, ['a'], 'remove() must run exactly once, after the second click');
});

test('t786: arming one row and then clicking a DIFFERENT row\'s delete disarms the first, removes neither', async () => {
  const { client, calls } = makeClient([REC('a', 'Alpha'), REC('b', 'Bravo')]);
  const Comp = loadRegistry(client);
  const h = mount(Comp);
  await tick(); h.render();
  deleteButton(h.tree, 2, 0).props.onClick(); h.render(); // arm row a
  assert.equal(deleteButton(h.tree, 2, 0).props.variant, 'destructive');
  deleteButton(h.tree, 2, 1).props.onClick(); h.render(); // click row b's delete once
  await tick(); h.render();
  assert.deepEqual(calls.remove, [], 'neither row was removed by a single click each');
  assert.equal(deleteButton(h.tree, 2, 0).props.variant, 'ghost', 'the first row disarmed when a different row was clicked');
  assert.equal(deleteButton(h.tree, 2, 1).props.variant, 'destructive', 'the second row is now the one armed');
});

test('t786 control: the pre-fix one-click handler fails THIS suite\'s own removal check', async () => {
  const mutant = (src) => {
    const anchor = "onClick={() => (pendingRemove === r.id ? void onRemove(r) : setPendingRemove(r.id))}";
    assert.equal(src.split(anchor).length - 1, 1, 'mutation anchor must match exactly once');
    return src.replace(anchor, 'onClick={() => { void onRemove(r); }}');
  };
  const { client, calls } = makeClient([REC('a', 'Alpha')]);
  const Comp = loadRegistry(client, mutant);
  const h = mount(Comp);
  await tick(); h.render();
  deleteButton(h.tree, 1).props.onClick(); // ONE click, on the mutant
  h.render();
  await tick(); h.render();
  assert.throws(
    () => assert.deepEqual(calls.remove, [], 'a single click must not have called remove()'),
    (e) => e instanceof assert.AssertionError,
    'the one-click mutant must fail the "single click does not remove" check'
  );
  assert.deepEqual(calls.remove, ['a'], 'and it really did remove on one click — that is the bug this fix closes');
});
