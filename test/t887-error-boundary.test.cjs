'use strict';

/**
 * t-887 (P0, 0.4.658) — the missing safety net. Before this card `git grep -E
 * 'componentDidCatch|ErrorBoundary|getDerivedStateFromError' src/renderer` was empty: one
 * render-phase throw anywhere in the tree unmounted the WHOLE app with nothing on screen (the
 * human's trigger was disabling Teams/discovery, but the boundary's whole point is that the
 * NEXT throw, wherever it comes from, gets the same fallback instead of another black screen).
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

test('t-887: getDerivedStateFromError flips the boundary into its error state', () => {
  assert.deepEqual(ErrorBoundary.getDerivedStateFromError(new Error('x')), { hasError: true });
});

test('t-887: render() shows the real children until an error is recorded', () => {
  const inst = new ErrorBoundary({ fallback: React.createElement(AppErrorFallback), children: React.createElement(Calm) });
  assert.equal(inst.state.hasError, false, 'starts clean');
  const html = renderToStaticMarkup(inst.render());
  assert.ok(html.includes('data-stub="calm-child"'), 'the real child renders through untouched');
  assert.ok(!html.includes('appShell.errorBoundary.title'), 'the fallback never shows when nothing failed');
});

test('t-887: render() swaps to the fallback once state says an error was caught', () => {
  const inst = new ErrorBoundary({ fallback: React.createElement(AppErrorFallback), children: React.createElement(Boom) });
  // What React itself does after calling getDerivedStateFromError: replace state, re-render.
  inst.state = ErrorBoundary.getDerivedStateFromError(new Error('simulated render crash'));
  const html = renderToStaticMarkup(inst.render());
  assert.ok(!html.includes('simulated render crash'), 'the crashed child is never asked to render again');
  assert.ok(html.includes('appShell.errorBoundary.title'), 'the fallback title is on screen (i18n key, t() stubbed to identity)');
  assert.ok(html.includes('appShell.errorBoundary.body'), 'and its explanation');
  assert.ok(html.includes('appShell.errorBoundary.reload'), 'and a way out');
});

test('t-887: componentDidCatch runs without throwing (it only logs — no new IPC surface, per the card\'s scope)', () => {
  const inst = new ErrorBoundary({ fallback: React.createElement(AppErrorFallback), children: React.createElement(Calm) });
  assert.doesNotThrow(() => inst.componentDidCatch(new Error('x'), { componentStack: '\n    in Boom' }));
});

test('t-887: main.tsx wraps <App /> in the boundary, at the very top of the tree', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/renderer/src/main.tsx'), 'utf8');
  assert.match(src, /import \{ ErrorBoundary, AppErrorFallback \} from '\.\/components\/ErrorBoundary';/);
  assert.match(src, /<ErrorBoundary fallback=\{<AppErrorFallback \/>\}>\s*<App \/>\s*<\/ErrorBoundary>/,
    'App is INSIDE the boundary, not the other way around — a throw in App must not skip it');
});

test('t-887: the reload button calls a real window.location.reload(), not a no-op', () => {
  const src = fs.readFileSync(FILE, 'utf8');
  assert.match(src, /onClick=\{\(\) => window\.location\.reload\(\)\}/);
});
