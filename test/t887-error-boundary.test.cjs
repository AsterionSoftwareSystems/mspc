'use strict';

/**
 * t-887 (P0, 0.4.658) — the missing safety net, then the diagnostic surface. Before this card
 * `git grep -E 'componentDidCatch|ErrorBoundary|getDerivedStateFromError' src/renderer` was
 * empty: one render-phase throw anywhere in the tree unmounted the WHOLE app with nothing on
 * screen. god's follow-up ask, once the boundary landed: the human can reproduce this at will on
 * their Windows machine, so the fallback should show the caught error's message + component
 * stack (with a copy button) instead of hiding the same information the black screen already did.
 *
 * These render the COMMITTED ErrorBoundary.tsx for real (react-dom/server, no jsdom — this repo
 * has none), with only its two leaf UI deps (PixelPanel/PixelButton) and react-i18next stubbed.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'src/renderer/src/components/ErrorBoundary.tsx');

const STUBS = {
  'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
  './PixelPanel': { PixelPanel: (p) => React.createElement('div', { 'data-stub': 'PixelPanel', 'data-title': p.title }, p.children) },
  './PixelButton': { PixelButton: (p) => React.createElement('button', { 'data-stub': 'PixelButton', onClick: p.onClick }, p.children) }
};

// Node >=21 ships its own getter-only global `navigator` (t-527's finding, test/language-startup.test.cjs
// has the full writeup) — a plain assignment throws "Cannot set property navigator ... which has only a
// getter" under 'use strict' on Node 22 (the floor's heavy node), even though it silently worked on Node 20.
// `Object.defineProperty` with `configurable: true` overrides it on both.
Object.defineProperty(globalThis, 'navigator', {
  value: { clipboard: { writeText: () => Promise.resolve() } },
  configurable: true,
  writable: true
});

/** Compile the committed ErrorBoundary.tsx exactly as it ships, only its two leaf deps stubbed. */
function load() {
  const out = ts.transpileModule(fs.readFileSync(FILE, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: FILE
  });
  const mod = { exports: {} };
  const localRequire = (request) => {
    if (request === 'react') return React;
    if (request === 'react/jsx-runtime') return require('react/jsx-runtime');
    if (request in STUBS) return STUBS[request];
    return require(request);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}

const { ErrorBoundary, AppErrorFallback } = load();

function Boom() {
  throw new Error('simulated render crash (t-887 repro shape)');
}
function Calm() {
  return React.createElement('div', { 'data-stub': 'calm-child' }, 'still here');
}
const fallback = (caught) => React.createElement(AppErrorFallback, caught);

/** `new ErrorBoundary(props)` with no real mount has no `updater`, so React's base
 *  `Component.prototype.setState` silently no-ops (a dev warning, no state change) — a test
 *  harness limitation, not a production one (componentDidCatch is only ever invoked by React
 *  itself, always post-mount). This gives the instance a working setState that merges exactly the
 *  way React's own does, so the COMMITTED componentDidCatch's `this.setState({...})` call still
 *  does real work here. */
function withWorkingSetState(inst) {
  inst.setState = (partial) => Object.assign(inst.state, typeof partial === 'function' ? partial(inst.state) : partial);
  return inst;
}

// ── removal-red: prove the failure mode this card fixes, on the bare child ──

test('t-887 REMOVAL-RED: a throwing component with NO boundary crashes the whole render', () => {
  assert.throws(() => renderToStaticMarkup(React.createElement(Boom)), /simulated render crash/,
    'this is the exact bug: nothing catches it, so the whole tree — titlebar included, were it a sibling — goes with it');
});

// ── the fix ──

// React's legacy synchronous server renderer (renderToStaticMarkup/renderToString) never invokes
// getDerivedStateFromError at all — a class boundary only recovers on the CLIENT reconciler (a
// real DOM commit), confirmed by hand: `renderToStaticMarkup(<EB><Boom/></EB>)` with a textbook
// getDerivedStateFromError boundary still throws straight through, uncaught. This repo has no
// jsdom (t-520/t786/t793's own header), so there is no way to drive the real client reconciler
// here. Rather than fake that with a hand-rolled hooks shim (which only models FUNCTION
// components' hooks, not a class's lifecycle methods), these call the class's own committed
// methods directly — the same "pin what a DOM-free harness cannot exercise" idiom PixelMenu's
// own test file already documents for its click-inside case.

test('t-887: getDerivedStateFromError flips the boundary into its error state and records the message', () => {
  assert.deepEqual(ErrorBoundary.getDerivedStateFromError(new Error('boom message')), { hasError: true, message: 'boom message' });
  assert.deepEqual(ErrorBoundary.getDerivedStateFromError('a bare string throw'), { hasError: true, message: 'a bare string throw' },
    'a non-Error throw still gets a readable message, not [object Object]');
});

test('t-887: render() shows the real children until an error is recorded', () => {
  const inst = new ErrorBoundary({ fallback, children: React.createElement(Calm) });
  assert.equal(inst.state.hasError, false, 'starts clean');
  const html = renderToStaticMarkup(inst.render());
  assert.ok(html.includes('data-stub="calm-child"'), 'the real child renders through untouched');
  assert.ok(!html.includes('appShell.errorBoundary.title'), 'the fallback never shows when nothing failed');
});

test('t-887: render() swaps to the fallback once state says an error was caught, message included', () => {
  const inst = new ErrorBoundary({ fallback, children: React.createElement(Boom) });
  // What React itself does after calling getDerivedStateFromError: merge the returned partial
  // state, re-render. componentDidCatch has not run yet at this point (it runs a beat later, once
  // committed) — the message is already there, the component stack is not.
  Object.assign(inst.state, ErrorBoundary.getDerivedStateFromError(new Error('simulated render crash')));
  const html = renderToStaticMarkup(inst.render());
  assert.ok(!html.includes('data-stub="calm-child"'), 'the crashed child is never asked to render again');
  assert.ok(html.includes('appShell.errorBoundary.title'), 'the fallback title is on screen (i18n key, t() stubbed to identity)');
  assert.ok(html.includes('appShell.errorBoundary.body'), 'and its explanation');
  assert.ok(html.includes('simulated render crash'), 'and the actual error message — the diagnostic surface god asked for');
  assert.ok(html.includes('appShell.errorBoundary.reload'), 'and a way out');
});

test('t-887: componentDidCatch records the component stack and never throws itself', () => {
  const inst = withWorkingSetState(new ErrorBoundary({ fallback, children: React.createElement(Calm) }));
  assert.doesNotThrow(() => inst.componentDidCatch(new Error('x'), { componentStack: '\n    in Boom\n    in App' }));
  assert.equal(inst.state.componentStack, '\n    in Boom\n    in App');
});

test('t-887: the fallback shows BOTH message and component stack once componentDidCatch has run', () => {
  const inst = withWorkingSetState(new ErrorBoundary({ fallback, children: React.createElement(Boom) }));
  Object.assign(inst.state, ErrorBoundary.getDerivedStateFromError(new Error('simulated render crash')));
  inst.componentDidCatch(new Error('simulated render crash'), { componentStack: '\n    in Boom\n    in App' });
  const html = renderToStaticMarkup(inst.render());
  assert.ok(html.includes('simulated render crash'));
  assert.ok(html.includes('in Boom') && html.includes('in App'), 'the component stack is on screen, not just in devtools');
  assert.ok(html.includes('data-error-boundary-details'), 'the details block has a stable hook for future tooling');
});

test('t-887: a copy button is offered only once there is something to copy', () => {
  const clean = new ErrorBoundary({ fallback, children: React.createElement(Calm) });
  assert.ok(!renderToStaticMarkup(clean.render()).includes('common.copy'), 'nothing to copy while nothing has failed');

  const crashed = new ErrorBoundary({ fallback, children: React.createElement(Boom) });
  Object.assign(crashed.state, ErrorBoundary.getDerivedStateFromError(new Error('simulated render crash')));
  assert.ok(renderToStaticMarkup(crashed.render()).includes('common.copy'), 'reuses the existing generic key, same convention as SetupPanel.tsx');
});

test('t-887: AppErrorFallback itself omits the copy button when message and componentStack are both empty', () => {
  // The two branches above never actually exercise AppErrorFallback with empty details -- the
  // "clean" boundary returns `children`, not the fallback, so it never renders AppErrorFallback at
  // all. Pinning the fallback component directly closes that gap (found in review: a
  // `{true && <PixelButton copy>}` mutant survived the test above 9/9).
  const html = renderToStaticMarkup(React.createElement(AppErrorFallback, { message: '', componentStack: '' }));
  assert.ok(!html.includes('common.copy'), 'an empty message + empty stack is nothing to copy, even called directly');
});

test('t-887: main.tsx wraps <App /> in the boundary, passing the caught error through to the fallback', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/renderer/src/main.tsx'), 'utf8');
  assert.match(src, /import \{ ErrorBoundary, AppErrorFallback \} from '\.\/components\/ErrorBoundary';/);
  assert.match(src, /<ErrorBoundary fallback=\{\(caught\) => <AppErrorFallback \{\.\.\.caught\} \/>\}>\s*<App \/>\s*<\/ErrorBoundary>/,
    'App is INSIDE the boundary, not the other way around — a throw in App must not skip it; fallback receives the caught error, not a fixed element');
});

test('t-887: the reload button calls a real window.location.reload(), not a no-op', () => {
  const src = fs.readFileSync(FILE, 'utf8');
  assert.match(src, /onClick=\{\(\) => window\.location\.reload\(\)\}/);
});
