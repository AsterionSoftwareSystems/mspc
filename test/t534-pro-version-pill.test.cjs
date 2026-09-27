'use strict';

/**
 * t-534 (t512-backlog-jim.md item 16 / S6, 0.5.2 sec-01): the running version sits in a soft pill at
 * the left of the Pro title bar.
 *
 * t-518 (13f96ad) already mounted the SAME UpdateBadge in Pro's fullscreen strip, and App.tsx's title
 * bar has always carried it — so the version was already there, as bare text. What sec-01 shows and we
 * lacked is the PILL. This task is that and only that: under Pro, the badge's quiet (idle-tone) state
 * draws as a status pill from tokens.css (--cth-chip-inactive fill, --cth-border-hairline edge,
 * --cth-radius-pill, mono type). No accent (it is not a call to action), no "Connected" dot (we have no
 * such global state), and the update states (ready/warn/busy) keep their own chips untouched.
 *
 * The badge is RENDERED for real through react-dom's server renderer, once per skin. Office's markup is
 * pinned by hash against the render taken from the base (874eb0b) before this task — byte-identical by
 * measurement, not by reading the diff.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const BADGE = 'src/renderer/src/components/UpdateBadge.tsx';

// A version no source file types, so a hit can only come from __APP_VERSION__.
globalThis.__APP_VERSION__ = '9.8.7-t534';
globalThis.window = globalThis.window || {};
globalThis.window.cth = { platform: 'linux', arch: 'x64' };

let SKIN = 'office';
const passthrough = (tag) => (props) => React.createElement(tag, null, props.children ?? null);
const STUBS = {
  'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
  '@/design/skin': { useAppSkin: () => SKIN },
  './PixelButton': { PixelButton: passthrough('button') },
  // t-911 made the chip non-interactive (and re-titled) while UPDATES_DISABLED. This file pins the
  // SKIN, not the updater policy, so it renders the updates-enabled chip — the one the 874eb0b hash
  // was taken from. The disabled chip is test/t911-updater-ui-honest's.
  '@shared/buildFlags': { UPDATES_DISABLED: false }
};

function loadTsx(relativePath) {
  const file = path.resolve(root, relativePath);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true
    },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (request) => {
    if (Object.prototype.hasOwnProperty.call(STUBS, request)) return STUBS[request];
    if (request === '@shared/updateState') return loadTs('src/shared/updateState.ts');
    return require(request);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}

const { UpdateBadge } = loadTsx(BADGE);
const render = (skin) => { SKIN = skin; return renderToStaticMarkup(React.createElement(UpdateBadge)); };
/** The badge's own <button> opening tag — where the pill is (or is not) drawn. */
const buttonTag = (html) => { const m = html.match(/<button[^>]*>/); assert.ok(m, 'the badge renders a button'); return m[0]; };
const isPill = (tag) =>
  tag.includes('background:var(--cth-chip-inactive)')
  && tag.includes('box-shadow:inset 0 0 0 1px var(--cth-border-hairline)')
  && tag.includes('border-radius:var(--cth-radius-pill, 999px)')
  && tag.includes('font-family:var(--cth-font-mono)');

// sha256 of the office render at 874eb0b (the base, before t-534). If Office changes on purpose,
// re-take it from the new render and say why.
const OFFICE_BASE_SHA = 'a756a43f86d2d7f377e72d6dd5b7d1351576d3f671a3b15feeb4497b0199fe0a';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

test('t534: under Pro the running version is a soft pill drawn from tokens.css', () => {
  const html = render('professional');
  assert.ok(html.includes('v9.8.7-t534'), 'the pill carries the running __APP_VERSION__');
  assert.ok(isPill(buttonTag(html)), `Pro's quiet badge must be the pill, got ${buttonTag(html)}`);
});

test('t534 NEGATIVE CONTROL: the pill check bites — Office renders the same version with no pill', () => {
  const html = render('office');
  assert.ok(html.includes('v9.8.7-t534'), 'Office still shows the version');
  assert.equal(isPill(buttonTag(html)), false, 'the detector must reject the bare Office badge');
  for (const token of ['--cth-chip-inactive', '--cth-radius-pill', '--cth-font-mono', '--cth-border-hairline']) {
    assert.ok(!buttonTag(html).includes(token), `Office's badge must not read ${token}`);
  }
});

test('t534: Office\'s render is byte-identical to the base (hash of the 874eb0b render)', () => {
  assert.equal(sha(render('office')), OFFICE_BASE_SHA);
});

test('t534: only the quiet state becomes the pill — the update chips keep their own look, and no literal version', () => {
  const src = read(BADGE);
  assert.match(src, /const pill = skin === 'professional' && view\.tone === 'idle';/, 'Pro gate + idle tone only');
  assert.match(src, /background: pill \? 'var\(--cth-chip-inactive\)' : chipBg,/, 'ready/warn/busy keep chipBg');
  assert.doesNotMatch(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''), /['"`]v?\d+\.\d+\.\d+/, 'never a typed version');
  assert.doesNotMatch(src, /accent-primary/, 'no accent: the version is not a call to action');
  assert.doesNotMatch(src, /[Cc]onnected/, 'no invented "Connected" dot');
});

test('t534: every token the pill reads is defined in tokens.css\'s base block (so both Pro themes resolve it)', () => {
  const tokens = read('src/renderer/src/design/tokens.css');
  const base = tokens.slice(tokens.indexOf('\n:root {'), tokens.indexOf('\n}', tokens.indexOf('\n:root {')));
  for (const name of ['--cth-chip-inactive', '--cth-border-hairline', '--cth-radius-pill', '--cth-font-mono']) {
    assert.match(base, new RegExp(`${name}\\s*:`), `${name} must be defined in :root`);
  }
});
