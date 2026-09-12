'use strict';

/**
 * Professional has rounded controls; Office stays square. (t-451)
 *
 * Nicolás switched the fork to Professional and asked for 0.5.2 Pro's look:
 * rounded buttons and neutral type. The headings were already neutral, but
 * buttons, toggles and cards kept square corners — and the cause was NOT that
 * Professional failed to set the radius tokens (it sets 6/8/10/12/999). It was
 * that the core components never READ one: PixelButton (which is also every
 * on/off toggle in Settings), PixelPanel and PixelBadge declared no radius at
 * all. The token existed; nobody read it.
 *
 * They could not simply read --cth-radius-md: that token is 2px in Office, so
 * every Office button would have rounded. So they read three new tokens that are
 * 0 in Office — computing exactly like "no radius", so Office is untouched — and
 * take the 0.5.2 kit's numbers in Professional.
 *
 * The components are RENDERED (react-dom/server), because the question is not
 * whether the token exists but whether the component uses it.
 *
 * NOT COVERED: the code editor's font. CodeEditor builds a CodeMirror theme at
 * module load and pulls the whole editor stack; its move to --cth-font-code is
 * pinned here at the token level only (Office keeps VT323, Professional gets the
 * mono), not by rendering the editor. And whether it LOOKS right is Nicolás's
 * call on screen — this proves the wiring, not the taste.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const STUBS = {
  'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
  '@/design/tokens': {},
  // t-505 stage 4: PixelPanel now reads this for its dialog-only overlay
  // shadow — irrelevant to the radius assertion below (variant defaults to
  // 'default', not 'dialog'), so a fixed value is fine here.
  '@/design/skin': { useAppSkin: () => 'office' }
};

function loadTsx(rel) {
  const file = path.resolve(__dirname, '..', rel);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => STUBS[r] ?? require(r));
  return mod.exports;
}

const html = (el) => renderToStaticMarkup(el);
const { PixelButton } = loadTsx('src/renderer/src/components/PixelButton.tsx');
const { PixelPanel } = loadTsx('src/renderer/src/components/PixelPanel.tsx');
const { PixelBadge } = loadTsx('src/renderer/src/components/PixelBadge.tsx');

test('buttons — and every Settings toggle, which IS a PixelButton — read the control radius', () => {
  const out = html(React.createElement(PixelButton, { onClick: () => {} }, 'guardar'));
  assert.match(out, /border-radius:var\(--cth-radius-control\)/,
    'the button must READ the token; a token nothing reads rounds nothing');
});

test('panels and cards read the surface radius', () => {
  assert.match(html(React.createElement(PixelPanel, null, 'x')), /border-radius:var\(--cth-radius-surface\)/);
});

test('status badges read the badge radius', () => {
  assert.match(html(React.createElement(PixelBadge, { status: 'working', label: 'libre' })), /border-radius:var\(--cth-radius-badge\)/);
});

// ── tokens.css ───────────────────────────────────────────────────────────────

const css = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/src/design/tokens.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
function block(selector) {
  const m = css.match(new RegExp(selector.replace(/[[\]'().*+?^$|\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
  assert.ok(m, `block ${selector} must exist`);
  const out = {};
  for (const [, k, v] of m[1].matchAll(/(--cth-[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[k] = v.trim();
  return out;
}
const OFFICE = block(':root');
const PRO = block(":root[data-cth-skin='professional']");
const resolve = (v, scope) => { const m = /^var\((--[a-z0-9-]+)\)$/.exec(v); return m ? (scope[m[1]] ?? OFFICE[m[1]]) : v; };

test('OFFICE IS UNTOUCHED: the new radii are 0, which computes as no radius at all', () => {
  for (const k of ['--cth-radius-control', '--cth-radius-surface', '--cth-radius-badge']) {
    assert.equal(OFFICE[k], '0', `${k} must be 0 in Office — those components were square because they declared none`);
  }
  assert.match(OFFICE['--cth-font-code'], /^VT323\b/, 'the Office code editor keeps its pixel face');
});

test('PROFESSIONAL takes the 0.5.2 kit numbers — never 0, never 4', () => {
  assert.equal(resolve(PRO['--cth-radius-control'], PRO), '8px', 'controls: md 8');
  assert.equal(resolve(PRO['--cth-radius-surface'], PRO), '10px', 'surfaces: lg 10');
  assert.equal(resolve(PRO['--cth-radius-badge'], PRO), '999px', 'the pill, reserved for status pills');
  for (const k of ['--cth-radius-control', '--cth-radius-surface']) {
    assert.ok(!['0', '0px', '4px'].includes(resolve(PRO[k], PRO)), `${k}: the kit says never 0, never 4`);
  }
});

test('PROFESSIONAL drops the pixel face from the code editor', () => {
  assert.equal(PRO['--cth-font-code'], 'var(--cth-font-mono)');
  assert.doesNotMatch(resolve(PRO['--cth-font-code'], PRO), /VT323|Press Start/);
});
