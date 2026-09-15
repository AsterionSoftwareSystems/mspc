// t-590 slice 11: the shared validators' refusals speak the UI language — the floor-package import
// errors, the hire-manifest errors and the integration-record errors — plus the generic REST
// template's label and the "imported, pick a folder" caption.
//
// Shape (S8's rule: src/shared never imports i18next): a validator returns a stable CODE and the
// values it names (src/shared/codedError.ts); whoever SHOWS it renders it with codedText — the
// renderer with its t, main with mainT (a hire file import, an integration save or test, main's
// re-check of a content plan).
//
// Kept English on purpose: main's own prefixes and errors ('invalid hire manifest: …', 'manifest too
// large', 'fetch failed: …', floor:openFile's size note), the secret scanner's paths, the export's
// other too-big notes ('task … (…)', 'tasks.json (… cards)', 'board.md' — names of what is in the
// file), and the product names in the template catalog.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const i18next = require('i18next');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const CODES = ['en', 'es-AR', 'ar', 'zh-CN'];
const get = (tree, key) => key.split('.').reduce((o, p) => (o == null ? undefined : o[p]), tree);
const vars = (s) => [...String(s).matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');

const F = loadTs('src/shared/floorPackage.ts');
const H = loadTs('src/shared/hire.ts');
const I = loadTs('src/shared/integrations.ts');
const { codedText } = loadTs('src/shared/codedError.ts');
const MODULES = [['src/shared/floorPackage.ts', F.FLOOR_ERRORS_NS], ['src/shared/hire.ts', H.HIRE_ERRORS_NS],
  ['src/shared/integrations.ts', I.INTEGRATION_ERRORS_NS]];
// Every code a module can hand out is a literal `coded('<code>'` in its source — a new one shows up here.
const codesOf = (file) => [...new Set([...read(file).matchAll(/\bcoded\('(\w+)'/g)].map((m) => m[1]))];
const EXTRA = ['integrationTemplates.customRest.label', 'captions.importedNoFolder'];
const NEW_KEYS = MODULES.flatMap(([f, ns]) => codesOf(f).map((c) => `${ns}.${c}`)).concat(EXTRA);

// The renderer's i18next on the real es-AR.json (Node 22's navigator.language is es-AR as well).
const i18n = i18next.createInstance();
i18n.init({
  lng: 'es-AR', fallbackLng: false, initImmediate: false,
  interpolation: { escapeValue: false },
  resources: { 'es-AR': { translation: LOC('es-AR') } }
});
const t = (k, v) => i18n.t(k, v);

test('every code the three validators hand out has a key in all four locales, same {{vars}}, no orchestrator name', () => {
  assert.equal(NEW_KEYS.length, 98);   // t-615b: +1 hire code, mcpRemoved
  const locales = CODES.map((c) => [c, LOC(c)]);
  const bad = [];
  for (const k of NEW_KEYS) {
    const en = get(locales[0][1], k);
    for (const [c, tree] of locales) {
      const v = get(tree, k);
      if (typeof v !== 'string' || v === '') bad.push(`${c}: ${k} missing`);
      else if (vars(v) !== vars(en)) bad.push(`${c}: ${k} vars [${vars(v)}] ≠ en [${vars(en)}]`);
      else if (/Michael/i.test(v)) bad.push(`${c}: ${k} hardcodes Michael`);
    }
  }
  assert.deepEqual(bad, []);
  // …and no orphan: every key under the three namespaces is a code some validator still hands out.
  for (const [f, ns] of MODULES) {
    for (const c of CODES) assert.deepEqual(Object.keys(get(LOC(c), ns)).sort(), codesOf(f).sort(), `${c}: ${ns}`);
  }
  // A template whose label is words names its key; every other one is a product name.
  for (const tpl of I.INTEGRATION_TEMPLATES) {
    if (tpl.labelKey) for (const c of CODES) assert.equal(typeof get(LOC(c), tpl.labelKey), 'string', `${c}: ${tpl.labelKey}`);
    else assert.ok(tpl.label, `${tpl.idSuggestion} has neither a label nor a labelKey`);
  }
});

test('es-AR, ar and zh-CN are real translations of every new key', () => {
  const en = LOC('en');
  for (const c of ['es-AR', 'ar', 'zh-CN']) {
    const l = LOC(c);
    assert.deepEqual(NEW_KEYS.filter((k) => get(l, k) === get(en, k)), [], `${c} still reads English`);
  }
  assert.deepEqual(NEW_KEYS.filter((k) => !/[؀-ۿ]/.test(get(LOC('ar'), k))), [], 'ar');
  assert.deepEqual(NEW_KEYS.filter((k) => !/[一-鿿]/.test(get(LOC('zh-CN'), k))), [], 'zh-CN');
});

test('behaviour: a refused package, manifest and record read in es-AR through i18next', () => {
  const CATS = { characters: new Set(['jim']), accents: new Set(['sky']) };
  const floor = (o) => codedText(t, F.FLOOR_ERRORS_NS, F.parseFloorPackage(typeof o === 'string' ? o : JSON.stringify(o), CATS).error);
  assert.equal(floor('{not json'), 'no es un JSON válido');
  assert.equal(floor({ manifest: { format: 'msp-floor', schemaVersion: 9 }, floor: { agents: [] } }),
    'el paquete es del esquema v9; esta app lee v1. Actualizá la app para importarlo.');
  // The nested "where" renders in the same language as the refusal around it.
  assert.equal(floor({ manifest: { format: 'msp-floor', schemaVersion: 1 }, floor: { agents: [], archived: [{ id: 'a-1', name: ' ' }] } }),
    'agente archivado n.º 1 (a-1): no tiene nombre');

  const h = H.validateHireManifest({ spec: H.HIRE_SPEC_V1, name: 'x', homepage: 'http://x', commandFlags: ['--yolo'] });
  assert.equal(h.ok, false);
  const hire = h.errors.map((e) => codedText(t, H.HIRE_ERRORS_NS, e));
  assert.equal(hire.length, 2);
  assert.match(hire[0], /^la entrada "--yolo" de commandFlags no está en la lista de flags seguros/);
  assert.equal(hire[1], '"homepage" tiene que ser https');

  assert.equal(codedText(t, I.INTEGRATION_ERRORS_NS, I.validateBaseUrl('http://example.com/api').error),
    'baseUrl tiene que ser https (http solo se permite para 127.0.0.1/localhost)');
  const rec = I.validateIntegrationRecord({ id: 'ok-id', label: 'x', kind: 'nope', authType: 'none', baseUrl: 'https://a.b' });
  assert.equal(codedText(t, I.INTEGRATION_ERRORS_NS, rec.error), 'kind tiene que ser uno de github, custom-rest');

  assert.equal(t(I.INTEGRATION_TEMPLATES.find((x) => x.labelKey).labelKey), 'API REST personalizada');
  const { displayCaption } = loadTs('src/renderer/src/i18n/captions.ts');
  assert.equal(displayCaption('imported-no-folder', t), 'importado — elegí una carpeta');
  assert.equal(displayCaption(LOC('en').captions.importedNoFolder, t), 'importado — elegí una carpeta', 'a roster saved before still reads');
});

test('main renders what it sends in the UI language; the display sites render codes', () => {
  const M = loadTs('src/main/i18n.ts');
  try {
    M.setMainLanguage('es-AR');
    const v = H.validateHireManifest({ spec: 'nope' });
    assert.equal(codedText(M.mainT, H.HIRE_ERRORS_NS, v.errors[0]), `spec "nope" no soportada (se esperaba "${H.HIRE_SPEC_V1}")`);
  } finally {
    M.setMainLanguage('en');
  }
  const PINS = {
    'src/main/hire.ts': 'codedText(mainT, HIRE_ERRORS_NS, e)',
    'src/main/integrations.ts': 'codedText(mainT, INTEGRATION_ERRORS_NS, v.error)',
    'src/main/floorContent.ts': 'codedText(mainT, FLOOR_ERRORS_NS, checked.error)',
    'src/main/index.ts': 'codedText(mainT, INTEGRATION_ERRORS_NS, probe.error)',
    'src/renderer/src/integrations/registryClient.ts': 'INTEGRATION_ERRORS_NS, v.error)',
    'src/renderer/src/components/FloorBackupSection.tsx': 'codedText(t, FLOOR_ERRORS_NS, p.error)',
    'src/renderer/src/components/IntegrationsRegistry.tsx': '{templateLabel(tr, t)}',
    'src/renderer/src/i18n/captions.ts': "'imported-no-folder': 'captions.importedNoFolder'",
    'src/shared/floorPackage.ts': "action: cwd ? 'imported' : 'imported-no-folder'"
  };
  for (const [f, s] of Object.entries(PINS)) assert.ok(read(f).includes(s), `${f} lacks ${s}`);
  for (const f of ['src/shared/codedError.ts', ...MODULES.map(([file]) => file)]) assert.doesNotMatch(read(f), /from ['"](react-)?i18next['"]|require\(['"](react-)?i18next['"]\)/, `${f} imports i18next`);
});

test('the English refusals are gone from the shared modules', () => {
  const GONE = {
    'src/shared/floorPackage.ts': ["'not valid JSON'", 'Update the app to import it', "'imported — pick a folder'", '`memory of ${',
      "'the backup of the current floor was not written'", "'not a content plan'", 'its id is not a safe folder name`'],
    'src/shared/hire.ts': ["'manifest must be a JSON object'", 'is not in the shared-hire safe-flag list', `'"homepage" must be https'`],
    'src/shared/integrations.ts': ["'baseUrl must be a valid URL'", "label: 'Custom REST API'", 'kind must be one of']
  };
  for (const [f, list] of Object.entries(GONE)) {
    const src = read(f);
    for (const s of list) assert.ok(!src.includes(s), `${f} still has ${JSON.stringify(s)}`);
  }
});
