'use strict';

/**
 * t-877 (t875-console-gap-jim.md 3b/M1): `PixelMenu` factors out the click-outside +
 * Escape + aria-haspopup/aria-expanded pattern that was hand-rolled independently in
 * RealtimeMichaelToggle.tsx and MessageQueueComposer.tsx.
 *
 * Harness: t-520/t786/t793's fake-`react`-hooks idiom (real state through a manual
 * re-render loop, no jsdom — this repo has no jsdom dependency, see
 * test/task-id-visible.test.cjs). `Comp({})` never goes through a real renderer, so a
 * `ref={...}` on a rendered element never gets its `.current` populated — there is no
 * commit phase to attach it. That means this harness CANNOT exercise "a click INSIDE the
 * menu does not close it" (`ref.current?.contains(...)` always sees `ref.current` as
 * `null` here, so every mousedown looks like "outside"). What IS exercised for real:
 * open/close by clicking the trigger, selecting an item (closes + calls onSelect),
 * that the effect registers/unregisters real `document` listeners only while open, and
 * that the captured Escape handler closes the menu (Escape's own branch never touches
 * `ref.current`, so it is not subject to the same gap). The `ref.current?.contains`
 * guard itself is pinned at the SOURCE level below, not proven behaviorally.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');

const root = path.join(__dirname, '..');
const FILE = 'src/renderer/src/components/PixelMenu.tsx';

let H = null;
const hook = (name) => (...a) => (H ? H[name] : React[name])(...a);
const REACT = Object.assign({}, React, { useState: hook('useState'), useEffect: hook('useEffect'), useRef: hook('useRef') });
REACT.default = REACT;

function loadPixelMenu() {
  const file = path.resolve(root, FILE);
  const src = fs.readFileSync(file, 'utf8');
  const out = ts.transpileModule(src, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const STUBS = { react: REACT };
  const mod = { exports: {} };
  const localRequire = (request) => (STUBS[request] ? STUBS[request] : require(request));
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports.PixelMenu;
}

/** t-520's idiom: real hook state through a real re-render loop, no jsdom. */
function mount(Comp, props) {
  const slots = [], effects = [], refs = [];
  let i = 0, e = 0, r = 0, dirty = false, tree = null;
  const fake = {
    useState(init) {
      const k = i++;
      if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init;
      return [slots[k], (v) => { const n = typeof v === 'function' ? v(slots[k]) : v; if (!Object.is(n, slots[k])) { slots[k] = n; dirty = true; } }];
    },
    useEffect(fn, deps) {
      const k = e++, prev = effects[k];
      if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) effects[k] = { fn, deps, run: true, cleanup: prev && prev.cleanup };
    },
    useRef(init) {
      const k = r++;
      if (!(k in refs)) refs[k] = { current: init };
      return refs[k];
    }
  };
  const render = () => {
    for (let n = 0; n < 10; n++) {
      dirty = false; i = 0; e = 0; r = 0;
      H = fake;
      try { tree = Comp(props); } finally { H = null; }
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

/** A minimal, LOCAL stand-in for the global `document` — not jsdom, just enough surface
 *  (`addEventListener`/`removeEventListener`) for the effect to run without a real DOM,
 *  with the registered handlers captured so a test can invoke them directly. */
function fakeDocument() {
  const handlers = {};
  return {
    handlers,
    addEventListener: (type, fn) => { (handlers[type] ??= []).push(fn); },
    removeEventListener: (type, fn) => { handlers[type] = (handlers[type] || []).filter((h) => h !== fn); }
  };
}

function withFakeDocument(fn) {
  const real = global.document;
  const fake = fakeDocument();
  global.document = fake;
  try { return fn(fake); } finally { global.document = real; }
}

test('t-877: closed by default, trigger carries aria-haspopup="menu" and aria-expanded=false', () => {
  withFakeDocument(() => {
    const PixelMenu = loadPixelMenu();
    const h = mount(PixelMenu, {
      trigger: (bind) => React.createElement('button', { 'data-trigger': true, ...bind }, 'X'),
      items: [{ key: 'a', label: 'A', onSelect: () => {} }]
    });
    const trigger = findAll(h.tree, (n) => n.props['data-trigger'])[0];
    assert.equal(trigger.props['aria-haspopup'], 'menu');
    assert.equal(trigger.props['aria-expanded'], false);
    assert.deepEqual(findAll(h.tree, (n) => n.props.role === 'menu'), [], 'no menu in the tree while closed');
  });
});

test('t-877: clicking the trigger opens the menu (aria-expanded flips, items render as menuitems)', () => {
  withFakeDocument(() => {
    const PixelMenu = loadPixelMenu();
    const h = mount(PixelMenu, {
      trigger: (bind) => React.createElement('button', { 'data-trigger': true, ...bind }, 'X'),
      items: [
        { key: 'close', label: 'cerrar', onSelect: () => {} },
        { key: 'delete', label: 'borrar', onSelect: () => {} }
      ]
    });
    findAll(h.tree, (n) => n.props['data-trigger'])[0].props.onClick();
    h.render();

    const trigger = findAll(h.tree, (n) => n.props['data-trigger'])[0];
    assert.equal(trigger.props['aria-expanded'], true);
    const menu = findAll(h.tree, (n) => n.props.role === 'menu');
    assert.equal(menu.length, 1);
    const menuItems = findAll(menu[0], (n) => n.props.role === 'menuitem');
    assert.deepEqual(menuItems.map((it) => it.props.children), ['cerrar', 'borrar'], 'cerrar first, matching M1\'s recommendation');
  });
});

test('t-877: selecting an item calls onSelect exactly once and closes the menu', () => {
  withFakeDocument(() => {
    const PixelMenu = loadPixelMenu();
    let calls = 0;
    const h = mount(PixelMenu, {
      trigger: (bind) => React.createElement('button', { 'data-trigger': true, ...bind }, 'X'),
      items: [{ key: 'delete', label: 'borrar', onSelect: () => { calls++; } }]
    });
    findAll(h.tree, (n) => n.props['data-trigger'])[0].props.onClick(); h.render(); // open
    const item = findAll(h.tree, (n) => n.props.role === 'menuitem')[0];
    item.props.onClick();
    h.render();

    assert.equal(calls, 1);
    assert.deepEqual(findAll(h.tree, (n) => n.props.role === 'menu'), [], 'closes on selection');
    const trigger = findAll(h.tree, (n) => n.props['data-trigger'])[0];
    assert.equal(trigger.props['aria-expanded'], false);
  });
});

test('t-877: toggling the trigger twice closes it again without selecting anything', () => {
  withFakeDocument(() => {
    const PixelMenu = loadPixelMenu();
    const h = mount(PixelMenu, {
      trigger: (bind) => React.createElement('button', { 'data-trigger': true, ...bind }, 'X'),
      items: [{ key: 'a', label: 'A', onSelect: () => {} }]
    });
    const click = () => { findAll(h.tree, (n) => n.props['data-trigger'])[0].props.onClick(); h.render(); };
    click(); // open
    assert.equal(findAll(h.tree, (n) => n.props.role === 'menu').length, 1);
    click(); // close
    assert.equal(findAll(h.tree, (n) => n.props.role === 'menu').length, 0);
  });
});

test('t-877: the dismiss effect registers document mousedown+keydown ONLY while open, and unregisters on close', () => {
  withFakeDocument((doc) => {
    const PixelMenu = loadPixelMenu();
    const h = mount(PixelMenu, {
      trigger: (bind) => React.createElement('button', { 'data-trigger': true, ...bind }, 'X'),
      items: [{ key: 'a', label: 'A', onSelect: () => {} }]
    });
    assert.deepEqual(doc.handlers.mousedown ?? [], [], 'no listener while closed');
    assert.deepEqual(doc.handlers.keydown ?? [], [], 'no listener while closed');

    findAll(h.tree, (n) => n.props['data-trigger'])[0].props.onClick(); h.render(); // open
    assert.equal((doc.handlers.mousedown ?? []).length, 1, 'exactly one mousedown listener while open');
    assert.equal((doc.handlers.keydown ?? []).length, 1, 'exactly one keydown listener while open');

    findAll(h.tree, (n) => n.props['data-trigger'])[0].props.onClick(); h.render(); // close
    assert.deepEqual(doc.handlers.mousedown, [], 'listener removed on close');
    assert.deepEqual(doc.handlers.keydown, [], 'listener removed on close');
  });
});

test('t-877: Escape closes the menu (this branch never touches ref.current, so it IS exercised for real here)', () => {
  withFakeDocument((doc) => {
    const PixelMenu = loadPixelMenu();
    const h = mount(PixelMenu, {
      trigger: (bind) => React.createElement('button', { 'data-trigger': true, ...bind }, 'X'),
      items: [{ key: 'a', label: 'A', onSelect: () => {} }]
    });
    findAll(h.tree, (n) => n.props['data-trigger'])[0].props.onClick(); h.render(); // open
    assert.equal(findAll(h.tree, (n) => n.props.role === 'menu').length, 1);

    for (const fn of doc.handlers.keydown) fn({ key: 'Escape' });
    h.render();
    assert.equal(findAll(h.tree, (n) => n.props.role === 'menu').length, 0, 'Escape must close an open menu');
  });
});

test('t-877: an unrelated key does nothing', () => {
  withFakeDocument((doc) => {
    const PixelMenu = loadPixelMenu();
    const h = mount(PixelMenu, {
      trigger: (bind) => React.createElement('button', { 'data-trigger': true, ...bind }, 'X'),
      items: [{ key: 'a', label: 'A', onSelect: () => {} }]
    });
    findAll(h.tree, (n) => n.props['data-trigger'])[0].props.onClick(); h.render(); // open
    for (const fn of doc.handlers.keydown) fn({ key: 'Enter' });
    h.render();
    assert.equal(findAll(h.tree, (n) => n.props.role === 'menu').length, 1, 'only Escape dismisses');
  });
});

test('t-877 (source pin — NOT exercised behaviorally above, see file header): the mousedown handler gates on ref.current.contains, not on every outside click alone', () => {
  const src = fs.readFileSync(path.resolve(root, FILE), 'utf8');
  assert.match(src, /if \(!ref\.current\?\.contains\(ev\.target as Node\)\) setOpen\(false\);/,
    'a click truly inside the menu/trigger span must NOT close it — this harness has no real DOM to prove it, so the source shape itself is pinned');
});
