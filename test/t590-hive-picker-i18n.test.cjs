// t-590 slice 7a: the hive picker (it had no i18n at all), the booting card and
// the Credits title speak the UI language. The Credits attribution lines stay
// verbatim (god's ruling: title only — the licence credit is owed as written).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const get = (tree, key) => key.split('.').reduce((o, p) => (o == null ? undefined : o[p]), tree);
const tFor = (c) => { const L = LOC(c); return (k, o = {}) => String(get(L, k) ?? k).replace(/\{\{(\w+)\}\}/g, (_, v) => (v in o ? String(o[v]) : `{{${v}}}`)); };

const FILES = ['src/renderer/src/components/HivePicker.tsx', 'src/renderer/src/components/MichaelBooting.tsx', 'src/renderer/src/components/CreditsSection.tsx'];

function loadPicker(lang) {
  const file = path.join(ROOT, 'src/renderer/src/components/HivePicker.tsx');
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  const stubs = {
    'react-i18next': { useTranslation: () => ({ t: tFor(lang) }) },
    './PixelPanel': { PixelPanel: (p) => React.createElement('div', { 'data-panel-title': p.title }, p.children) },
    './PixelButton': { PixelButton: (p) => React.createElement('button', null, p.children) },
    './Icon': { Icon: () => null },
    '@shared/fork': loadTs('src/shared/fork.ts'),
    '@shared/hiveAtStartup': loadTs('src/shared/hiveAtStartup.ts'),  // t-2085 (#4)
  };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => stubs[r] ?? require(r));
  return mod.exports.HivePicker;
}
const CONFIG = { harnessHome: '/h/current', recentHives: ['/h/recent'] };
const GATE = { ok: false, reason: 'mspc-owner', info: { pid: 777, hostname: 'box', appIdentity: 'msp-company', isolated: true, version: '0.4.7', startedAt: new Date(Date.now() - 120_000).toISOString(), heartbeatAt: new Date().toISOString() } };

test('every t() key in the slice-7a components exists in all four locales', () => {
  const locales = ['en', 'es-AR', 'ar', 'zh-CN'].map((c) => [c, LOC(c)]);
  const missing = [];
  for (const f of FILES) {
    for (const m of read(f).matchAll(/\bt\('([\w.]+)'/g)) {
      for (const [c, tree] of locales) if (typeof get(tree, m[1]) !== 'string') missing.push(`${c}: ${m[1]} (${f})`);
    }
  }
  assert.deepEqual(missing, []);
});

test('behaviour: in es-AR the picker — title, lock banner, holder line, buttons, list labels — reads Spanish', () => {
  const HivePicker = loadPicker('es-AR');
  const es = LOC('es-AR').hivePicker;
  const locked = renderToStaticMarkup(React.createElement(HivePicker, { config: CONFIG, onOpenCurrent() {}, lockGate: GATE, onRetryLock() {} }));
  for (const k of ['lockedTitle', 'devInstance', 'quit', 'openAnother', 'tryAgain', 'openExisting', 'createNew']) {
    assert.ok(locked.includes(es[k]), `missing es ${k}`);
  }
  assert.match(locked, /desde hace 2 min\)/, 'the relative time is Spanish too, inside the holder line');
  assert.ok(locked.includes(`data-panel-title="${es.title}"`));
  for (const en of ['HIVE LOCKED', 'open another hive', 'try again', 'already open in', 'dev/isolated instance', 'm ago', 'create new config']) {
    assert.ok(!locked.includes(en), `English left: ${en}`);
  }
  const open = renderToStaticMarkup(React.createElement(HivePicker, { config: CONFIG, onOpenCurrent() {} }));
  assert.ok(open.includes(es.current) && open.includes(es.recent) && open.includes(es.switchRow));
  assert.ok(open.includes(`<strong>${es.introTerm}</strong>`), 'the intro keeps its bold term, now translated');
});

test('relativeTime and holderLine take the translator — no module-level English left', () => {
  const src = read('src/renderer/src/components/HivePicker.tsx');
  assert.match(src, /function relativeTime\(iso: string, t: TFunction, now = Date\.now\(\)\): string \{/);
  assert.match(src, /function holderLine\(gate: HiveOpenGate & \{ ok: false \}, t: TFunction\): string \{/);
  assert.ok(src.includes('{holderLine(locked, t)}'));
  for (const s of ["'a moment ago'", "'just now'", 'm ago`', 'This hive is already open', "'a dev/isolated instance'", 'SELECT A HARNESS CONFIG']) {
    assert.ok(!src.includes(s), `still in HivePicker: ${s}`);
  }
});

// t-590 S9 re-pin: the connecting words translate now, each with its English as t()'s default so a missing
// key still reads the English line (t590-dwight-r3-i18n pins the rest).
test('Credits: the title and the connecting words go through i18n, the English kept as each default', () => {
  const src = read('src/renderer/src/components/CreditsSection.tsx');
  assert.ok(src.includes("{t('credits.title')}"));
  for (const s of ["t('credits.forkOf', 'is a private fork of')", "t('credits.pixelArt', 'Pixel art:')",
    "t('credits.usedUnder', ', used under the Complete Version licence.')"]) assert.ok(src.includes(s), s);
  assert.equal(LOC('es-AR').credits.title, 'Créditos');
});

test('the booting card names the orchestrator through the key', () => {
  const src = read('src/renderer/src/components/MichaelBooting.tsx');
  assert.ok(src.includes("{t('booting.settling', { godName })}"));
  assert.ok(src.includes("title={t('booting.title')}") && !src.includes('CLOCKING IN'), 'the dialog title too');
  assert.ok(!src.includes('is settling into the corner office'));
  for (const c of ['en', 'es-AR', 'ar', 'zh-CN']) assert.ok(LOC(c).booting.settling.includes('{{godName}}'), c);
});
