'use strict';

/**
 * t-495 — the Professional skin draws line icons (Lucide, ISC); Office keeps its
 * pixel set. The switch lives in ONE place, components/Icon.tsx: every call site
 * names an icon and never asks which skin is on.
 *
 * Icon is RENDERED here, through react-dom's server renderer with the real
 * lucide-react package, once per skin — the claim is about what reaches the
 * markup, not about which strings sit in the source. Only the skin hook is
 * stubbed, so the test can flip it.
 *
 * What it pins:
 *   - Office: every pixel name still renders the crisp-edged 16-box pixel svg; the
 *     new concept names render EXACTLY the drawing their tab used before (so Office
 *     is unchanged); the title-bar chrome keeps its own strokes and ☀/☾ text.
 *   - Professional: every name renders a Lucide svg — none falls back to pixels.
 *   - No two tool tabs share an icon in Professional (bell was ask-me AND activity,
 *     sparkle was memory AND skills), and the workers tab no longer wears the icon
 *     of the Settings button beside it.
 *   - The focus-mode Settings button is labelled through i18n, like the main one.
 *   - lucide-react is pinned exactly, imported by name (tree-shaken), from Icon.tsx
 *     only, and credited in NOTICE.md.
 *
 * What it does not prove: that the icons LOOK right at 16px on a real screen —
 * that needs the running app.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const ICON_SRC = read('src/renderer/src/components/Icon.tsx');

let SKIN = 'office';
const STUBS = { '@/design/skin': { useAppSkin: () => SKIN } };

function loadIcon() {
  const file = path.join(root, 'src/renderer/src/components/Icon.tsx');
  const out = ts.transpileModule(ICON_SRC, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true
    },
    fileName: file
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(
    mod, mod.exports, (request) => STUBS[request] ?? require(request));
  return mod.exports;
}
const { Icon } = loadIcon();

const render = (skin, name, extra = {}) => {
  SKIN = skin;
  return renderToStaticMarkup(React.createElement(Icon, { name, ...extra }));
};

/** The string literals of one declaration in Icon.tsx, found by its opening text. */
function literalsOf(opening, closing) {
  const at = ICON_SRC.indexOf(opening);
  assert.ok(at >= 0, `Icon.tsx must declare ${opening.trim()}`);
  const body = ICON_SRC.slice(at, ICON_SRC.indexOf(closing, at));
  return [...body.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
}
const PIXEL = literalsOf('type PixelName =', ';');
const ALIAS = Object.fromEntries(
  [...ICON_SRC.slice(ICON_SRC.indexOf('const PIXEL_ALIAS = {'), ICON_SRC.indexOf('} as const', ICON_SRC.indexOf('const PIXEL_ALIAS = {')))
    .matchAll(/^\s*([a-z-]+): '([a-z-]+)'/gm)].map((m) => [m[1], m[2]]));
const CHROME = literalsOf('type ChromeName =', ';');
const ALL = [...PIXEL, ...Object.keys(ALIAS), ...CHROME];

const LUCIDE_SVG = /^<svg[^>]*class="lucide lucide-[a-z0-9 -]+"/;

test('the name inventory is what this test thinks it is (guards the parsing below)', () => {
  assert.equal(PIXEL.length, 24, 'the 24 drawn pixel icons');
  assert.deepEqual(Object.keys(ALIAS).sort(), ['activity', 'ask', 'floor', 'graph', 'memory', 'skills', 'workers']);
  assert.deepEqual(CHROME.sort(), ['focus-enter', 'focus-exit', 'settings', 'theme-dark', 'theme-light']);
});

test('Office draws every pixel name with the pixel set — crisp 16-box svg, no Lucide', () => {
  for (const name of PIXEL) {
    const html = render('office', name);
    assert.match(html, /^<svg viewBox="0 0 16 16" width="16" height="16" shape-rendering="crispEdges"/, name);
    assert.doesNotMatch(html, /lucide/, name);
  }
  assert.match(render('office', 'code', { size: 2 }), /width="32" height="32"/, 'the integer scale still applies');
});

test('Office renders each concept name EXACTLY as the drawing its tab used before', () => {
  const before = { ask: 'bell', activity: 'bell', memory: 'sparkle', skills: 'sparkle', workers: 'gear', floor: 'mcp', graph: 'web' };
  assert.deepEqual(ALIAS, before);
  for (const [concept, drawing] of Object.entries(before)) {
    assert.equal(render('office', concept), render('office', drawing), `${concept} must look like ${drawing} in Office`);
  }
});

test('Office keeps the title bar\'s own stroke glyphs and ☀/☾ text', () => {
  assert.match(render('office', 'settings'), /d="M15\.5 3\.5a5 5 0 0 0-6\.1 6\.1l-5\.6 5\.6/, 'the wrench');
  assert.match(render('office', 'focus-enter'), /stroke-width="1\.4"[^]*d="M6\.2 3H3v3\.2M9\.8 3H13v3\.2/);
  assert.match(render('office', 'focus-exit'), /d="M3 6\.2h3\.2V3M13 6\.2H9\.8V3/);
  assert.equal(render('office', 'theme-light'), '☀');
  assert.equal(render('office', 'theme-dark'), '☾');
});

test('Professional draws EVERY name with Lucide — none falls back to pixels', () => {
  for (const name of ALL) {
    const html = render('professional', name);
    assert.match(html, LUCIDE_SVG, name);
    assert.doesNotMatch(html, /crispEdges/, name);
    assert.match(html, /width="16" height="16"/, name);
    assert.match(html, /aria-hidden="true"/, name);
  }
  assert.match(render('professional', 'code', { size: 2 }), /width="32" height="32"/, 'the integer scale applies to Lucide too');
  assert.match(render('professional', 'sidebar', { style: { width: 16, height: 16 } }), /style="[^"]*width:16px/, 'style passes through');
});

test('no two tool tabs share an icon in Professional', () => {
  const src = read('src/renderer/src/components/CommandCenterPanel.tsx');
  const at = src.indexOf('const TABS:');
  assert.ok(at >= 0);
  const tabs = [...src.slice(at, src.indexOf('];', at)).matchAll(/\{ key: '([a-z-]+)', labelKey: '[^']+', icon: '([a-z-]+)' \}/g)]
    .map((m) => ({ key: m[1], icon: m[2] }));
  assert.ok(tabs.length >= 11, `found ${tabs.length} tabs`);
  const seen = new Map();
  for (const { key, icon } of tabs) {
    const html = render('professional', icon);
    assert.ok(!seen.has(html), `the ${key} tab draws the same icon as the ${seen.get(html)} tab`);
    seen.set(html, key);
  }
  // The two pairs Kevin found, by name, so a failure says which.
  const iconOf = Object.fromEntries(tabs.map((t) => [t.key, t.icon]));
  assert.notEqual(render('professional', iconOf.human), render('professional', iconOf.activity), 'ask-me vs activity');
  assert.notEqual(render('professional', iconOf.memory), render('professional', iconOf.skills), 'memory vs skills');
  // And the workers tab is not the Settings button's icon.
  assert.notEqual(render('professional', iconOf.workers), render('professional', 'settings'), 'workers vs Settings');
});

test('the focus-mode Settings button is labelled through i18n, like the main one', () => {
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
  const es = JSON.parse(read('src/renderer/src/i18n/locales/es-AR.json'));
  assert.ok(en.appShell.header.settings && es.appShell.header.settings, 'appShell.header.settings exists');
  for (const [file, anchor] of [
    ['src/renderer/src/components/FullscreenTerminal.tsx', 'className="cth-settings-btn"'],
    ['src/renderer/src/App.tsx', 'className="cth-titlebar-nodrag cth-settings-btn cth-tip"']
  ]) {
    const src = read(file);
    const at = src.indexOf(anchor);
    assert.ok(at >= 0, `${file}: the Settings button`);
    const tag = src.slice(at, src.indexOf('</button>', at));
    assert.doesNotMatch(tag, /(title|aria-label|data-tip)="Settings"/, `${file}: no hard-coded English label`);
    assert.match(tag, /aria-label=\{t\('appShell\.header\.settings'\)\}/, `${file}: aria-label through i18n`);
    assert.match(tag, /<Icon name="settings" \/>|<GearGlyph \/>/, `${file}: the icon comes from Icon`);
  }
});

test('no call site draws its own theme or Settings glyph any more — Icon owns them', () => {
  for (const file of ['src/renderer/src/App.tsx', 'src/renderer/src/components/FullscreenTerminal.tsx']) {
    const src = read(file);
    assert.doesNotMatch(src, /'☀'|'☾'/, `${file}: theme glyph literal`);
    assert.doesNotMatch(src, /M15\.5 3\.5a5 5 0 0 0-6\.1/, `${file}: inline wrench path`);
  }
});

test('lucide-react is pinned exactly, imported by name from Icon.tsx only, and credited', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.devDependencies['lucide-react'] || '', /^\d+\.\d+\.\d+$/, 'an exact version, no range');
  assert.equal((pkg.dependencies || {})['lucide-react'], undefined, 'bundled by Vite, like react — not shipped as a runtime module');
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.packages['node_modules/lucide-react'].version, pkg.devDependencies['lucide-react']);
  assert.equal(lock.packages['node_modules/lucide-react'].license, 'ISC');

  assert.match(ICON_SRC, /import \{[^}]*\bWrench\b[^}]*\} from 'lucide-react';/, 'named imports');
  assert.doesNotMatch(ICON_SRC, /import \* as \w+ from 'lucide-react'|lucide-react\/dynamic|dynamicIconImports|\bicons\b\s*\[/,
    'no namespace or dynamic import — either pulls the whole icon set into the bundle');

  const importers = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx?|jsx?)$/.test(e.name) && fs.readFileSync(p, 'utf8').includes("from 'lucide-react'")) importers.push(path.relative(root, p).split(path.sep).join('/'));
    }
  })(path.join(root, 'src'));
  assert.deepEqual(importers, ['src/renderer/src/components/Icon.tsx'], 'one skin switch, in one place');

  const notice = read('NOTICE.md');
  assert.match(notice, /Lucide/);
  assert.match(notice, /ISC/);
});
