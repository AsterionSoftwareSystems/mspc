'use strict';

/**
 * t-793, follow-up to t-786: Kelly's gate (research/munder-difflin/t786-gate-kelly.md §4) measured
 * that M4 — the `setPendingRemove(null)` inside onRemove's `finally`
 * (IntegrationsRegistry.tsx ~215) — had NO test: deleting it survives t-786's whole suite (4/4).
 *
 * Why it matters: if `integrationsClient.remove()` rejects, `refresh()` never runs (it sits after
 * the `await remove()` that just threw), so WITHOUT the `finally` guard the row stays ARMED
 * (`pendingRemove === r.id`). The very next click — which the user experiences as a single,
 * ordinary click, having no idea the row is still "armed" from the failed attempt — reads as a
 * CONFIRM and calls `remove()` again with no second warning. That is the exact defect t-786 closed,
 * reopened by a failure path nothing was watching.
 *
 * Harness: t-520's fake-`react`-hooks idiom (real state, a tiny re-render loop, no jsdom), same as
 * t786's own test — this drives REAL clicks through the REAL component with a `remove()` that
 * really rejects, not a description of what SHOULD happen.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');

const root = path.join(__dirname, '..');
const FILE = 'src/renderer/src/components/IntegrationsRegistry.tsx';

let H = null;
const hook = (name) => (...a) => (H ? H[name] : React[name])(...a);
const REACT = Object.assign({}, React, { useState: hook('useState'), useEffect: hook('useEffect') });
REACT.default = REACT;

// See t786's test for why matching by reference, not by a rendered tag name, is required: PixelButton
// is stubbed as a functional component, so createElement never invokes it — `type` stays this function.
const PixelButtonStub = (p) => null;

function makeClient(records, { removeRejects = false } = {}) {
  const calls = { remove: [] };
  const client = {
    listTemplates: async () => [{ idSuggestion: 't1', kind: 'http', label: 'Template', labelKey: undefined }],
    list: async () => records.slice(),
    remove: async (id) => {
      calls.remove.push(id);
      if (removeRejects) throw new Error('network says no');
      records = records.filter((r) => r.id !== id);
    },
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

/** t-520's idiom: real hook state through a real re-render loop, no jsdom. `setTimeout` from
 *  `flash()` is unref'd so a pending toast timer never keeps the run alive. */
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

/** Same shape as t786's: last `numRows * 3` buttons are always the rows (Test, Edit, Delete). */
function deleteButton(tree, numRows, rowIndex = 0) {
  const buttons = findAll(tree, (n) => n.type === PixelButtonStub);
  const rows = buttons.slice(buttons.length - numRows * 3);
  return rows[rowIndex * 3 + 2];
}

const REC = (id, label) => ({ id, label, kind: 'http', baseUrl: 'https://example.invalid', authType: 'bearer', enabled: true, hasSecret: true, createdAt: 1 });

/** Arms the row (click 1), confirms (click 2 — remove() runs and, in this test, rejects), and lets
 *  the rejection's catch/finally settle. Returns the tree post-settle. */
async function armConfirmAndSettle(h) {
  deleteButton(h.tree, 1).props.onClick(); h.render(); // arm
  deleteButton(h.tree, 1).props.onClick(); h.render(); // confirm -> remove() rejects
  await tick(); await tick(); h.render(); // the rejection's catch + finally run as microtasks
  return h.tree;
}

test('t793 (M4): after remove() rejects, the row is DISARMED — a following single click only re-arms it, it does not remove', async () => {
  const { client, calls } = makeClient([REC('a', 'Alpha')], { removeRejects: true });
  const Comp = loadRegistry(client);
  const h = mount(Comp);
  await tick(); h.render();

  await armConfirmAndSettle(h);
  assert.deepEqual(calls.remove, ['a'], 'the confirm click did call remove() once (and it failed)');
  assert.equal(deleteButton(h.tree, 1).props.variant, 'ghost', 'the failed remove must leave the row DISARMED, not stuck armed');

  // The next click is, from the user's point of view, an ordinary FIRST click on a row that looks
  // unarmed. It must only arm — never remove.
  deleteButton(h.tree, 1).props.onClick(); h.render();
  assert.deepEqual(calls.remove, ['a'], 'a single click after the failure must NOT call remove() again');
  assert.equal(deleteButton(h.tree, 1).props.variant, 'destructive', 'that single click armed the row, as a first click should');
});

test('t793 (M4) sanity: a SUCCESSFUL remove needs no guard help — the row is gone, there is nothing left to disarm', async () => {
  const { client, calls } = makeClient([REC('a', 'Alpha')], { removeRejects: false });
  const Comp = loadRegistry(client);
  const h = mount(Comp);
  await tick(); h.render();
  deleteButton(h.tree, 1).props.onClick(); h.render();
  deleteButton(h.tree, 1).props.onClick(); h.render();
  await tick(); await tick(); h.render();
  assert.deepEqual(calls.remove, ['a']);
  // The empty-state view keeps ONE button ("+ add your first integration"); zero ROW buttons is
  // what "nothing left to disarm" means here.
  assert.equal(findAll(h.tree, (n) => n.type === PixelButtonStub).length, 1, 'the empty-state view keeps its own "add first" button, but no row (Test/Edit/Delete) buttons');
});

test('t793 control: deleting M4 (the finally guard) survives every OTHER t-786 check but fails THIS suite\'s own — removal-red', async () => {
  const anchor = 'finally { setBusy(false); setPendingRemove(null); }';
  const mutate = (src) => {
    assert.equal(src.split(anchor).length - 1, 1, 'mutation anchor must match exactly once');
    return src.replace(anchor, 'finally { setBusy(false); }');
  };

  const { client, calls } = makeClient([REC('a', 'Alpha')], { removeRejects: true });
  const Comp = loadRegistry(client, mutate);
  const h = mount(Comp);
  await tick(); h.render();
  await armConfirmAndSettle(h);

  // Reproduce Kelly's finding first: without M4, the row is stuck ARMED after the failure.
  assert.equal(deleteButton(h.tree, 1).props.variant, 'destructive', 'the premise: with M4 gone, the row stays armed after the failed remove');

  // Now show this suite's own disarm-check catching exactly that.
  assert.throws(
    () => assert.equal(deleteButton(h.tree, 1).props.variant, 'ghost', 'the failed remove must leave the row DISARMED, not stuck armed'),
    (e) => e instanceof assert.AssertionError,
    'without M4, the disarm check must fail with its own message'
  );

  // And show the reopened bug itself: the very next single click removes with no second confirm.
  deleteButton(h.tree, 1).props.onClick(); h.render();
  await tick(); h.render();
  assert.deepEqual(calls.remove, ['a', 'a'], 'without M4, a single click after the failure silently re-confirms and removes again — the t-786 bug, reopened');
});
