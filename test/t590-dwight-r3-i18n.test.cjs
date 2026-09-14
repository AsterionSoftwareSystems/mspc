// t-590 slice 9: Dwight's live walks (r3 #1 and #2) — the English and the broken
// Spanish he saw on the running app, plus one Arabic line from Kelly's review.
//
//   E1/E2 the Pro title bar and roster · E4 the sidebar splitter · E5 main's
//   config-error notices · E6 Credits' connecting words · E8 the Knight Rider
//   blurb was a dev placeholder · E9 the seeded heartbeat's label · E12 '6 de 16
//   listos2' / 'la 2 herramienta' · E13 the base-URL placeholders · E16 the
//   browser's own 'Default' device.
//
// Kept English on purpose: stored labels (translated at display only while they
// are the untouched default), URLs, product names, claude's own screen words
// inside the notices, and the licence's name "Complete Version".
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const CODES = ['en', 'es-AR', 'ar', 'zh-CN'];
const get = (tree, key) => key.split('.').reduce((o, p) => (o == null ? undefined : o[p]), tree);
const vars = (s) => [...String(s).matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');
const tFor = (c) => { const tree = LOC(c); return (k, v = {}) => get(tree, k).replace(/\{\{(\w+)\}\}/g, (_, n) => v[n]); };
const C = 'src/renderer/src/components/';

const NEW_KEYS = [
  'fullscreenTerminal.proModeTag', 'agentStrip.noNote', 'agentStrip.privateNoteHeading', 'sidebar.resizeTip',
  'mainUi.configErrorScreen', 'mainUi.configGaveUp', 'mainUi.configStateAbsent', 'mainUi.configStateValid', 'mainUi.configStateInvalid',
  'credits.forkOf', 'credits.pixelArt', 'credits.by', 'credits.usedUnder', 'schedulesSection.heartbeatLabel',
  'setupPanel.summaryMissingOne', 'aiEngines.baseUrlPlaceholder', 'aiEngines.hintOpencode', 'aiEngines.hintProxy', 'aiEngines.hintPi',
  'devicePicker.osDefault', 'devicePicker.osDefaultOf'
];
// Reused, not duplicated: the roster already had these keys (the Office strip uses them).
const REUSED = ['agentStrip.restoringTeam', 'agentStrip.restorable', 'agentStrip.dismiss', 'agentStrip.dismissAria', 'agentStrip.oneLineOneBullet'];

test('every new key exists in all four locales with the same {{vars}}, and none names the orchestrator', () => {
  assert.equal(NEW_KEYS.length, 21);
  const bad = [];
  for (const k of NEW_KEYS.concat(REUSED, ['themeBlurbs.knightrider'])) {
    const en = get(LOC('en'), k);
    for (const c of CODES) {
      const v = get(LOC(c), k);
      if (typeof v !== 'string' || v.trim() === '') bad.push(`${c}: ${k} missing`);
      else if (vars(v) !== vars(en)) bad.push(`${c}: ${k} vars [${vars(v)}] ≠ en [${vars(en)}]`);
      else if (/Michael/i.test(v)) bad.push(`${c}: ${k} hardcodes Michael`);
    }
  }
  assert.deepEqual(bad, []);
});

test('the display sites call the keys, and the old English is gone from them', () => {
  const USES = {
    [C + 'FullscreenTerminal.tsx']: ["{FORK_NAME.toUpperCase()} · {t('fullscreenTerminal.proModeTag')}</span>", "{t('agentStrip.restoringTeam')}",
      "title={t('agentStrip.restorable', { name: a.name })}", "title={t('agentStrip.dismiss', { name: a.name })}",
      "aria-label={t('agentStrip.dismissAria', { name: a.name })}", "{t('agentStrip.noNote')}", "{t('agentStrip.privateNoteHeading')}",
      "{t('agentStrip.oneLineOneBullet')}"],
    [C + 'SidebarSplitter.tsx']: ["title={t('sidebar.resizeTip')}"],
    [C + 'SetupPanel.tsx']: ["t('setupPanel.summaryMissingOne')", "t('setupPanel.summaryMissing', { count: missingEssential.length })",
      "t('setupPanel.askDescPlural', { count: missingEssential.length })"],
    [C + 'AiEnginesSettings.tsx']: ["placeholder={t('aiEngines.baseUrlPlaceholder', { hint: t(c.hintKey) })}"],
    'src/renderer/src/realtime/DevicePicker.tsx': ['{deviceLabel(m, t)}', '{deviceLabel(s, t)}'],
    'src/main/configErrorRestart.ts': ["mainT('mainUi.configErrorScreen'", "mainT('mainUi.configGaveUp'"]
  };
  for (const [f, list] of Object.entries(USES)) for (const s of list) assert.ok(read(f).includes(s), `${f} lacks ${s}`);
  const GONE = {
    [C + 'FullscreenTerminal.tsx']: ['· PRO MODE', 'restoring your team…', 'restorable from last session`', '`Dismiss ${a.name}',
      '>no note<', '>PRIVATE NOTE<', '>one line = one bullet'],
    [C + 'SidebarSplitter.tsx']: ['Drag to resize'],
    [C + 'SetupPanel.tsx']: ['missing: missingEssential.length }'],
    [C + 'AiEnginesSettings.tsx']: ['injected as a local provider', 'used as the proxy upstream', 'base-URL reserved', '`base-URL — '],
    'src/main/configErrorRestart.ts': ['Claude stopped at its', 'Not answering it', 'was not started again'],
    [C + 'CreditsSection.tsx']: ["</strong> is a private fork of", 'Pixel art: <strong>', '</a>,\n']
  };
  for (const [f, list] of Object.entries(GONE)) for (const s of list) assert.ok(!read(f).includes(s), `${f} still has ${JSON.stringify(s)}`);
});

test('Credits: each connecting word is t() with its English as the default, equal to en.json; names and the licence name stay', () => {
  const src = read(C + 'CreditsSection.tsx');
  const calls = [...src.matchAll(/t\('credits\.(\w+)', '([^']*)'\)/g)];
  assert.deepEqual(calls.map((m) => m[1]).sort(), ['by', 'forkOf', 'pixelArt', 'usedUnder']);
  const en = LOC('en').credits;
  for (const [, k, dflt] of calls) assert.equal(dflt, en[k], `the fallback for credits.${k} is the en line itself`);
  for (const s of ['{FORK_NAME}', '{UPSTREAM.name}', '{ART_CREDIT.work}', '{ART_CREDIT.author}', '{UPSTREAM.licence}']) assert.ok(src.includes(s), s);
  for (const c of CODES) assert.ok(LOC(c).credits.usedUnder.includes('Complete Version'), `${c}: the licence keeps its name`);
  assert.match(en.usedUnder, /Complete Version licence/, 'art-credit-invariant renders this phrase');
});

test('E8: the Knight Rider blurb describes the floor; the placeholder note is nowhere in the locales or the source', () => {
  const PLACEHOLDER = /placeholder map|mapa provisorio|خريطة مؤقتة|临时地图/;
  const flat = (o) => Object.values(o).flatMap((v) => (typeof v === 'object' ? flat(v) : [v]));
  for (const c of CODES) {
    assert.deepEqual(flat(LOC(c)).filter((v) => PLACEHOLDER.test(v)), [], c);
    assert.match(LOC(c).themeBlurbs.knightrider, /FLAG/, `${c}: still names FLAG`);
  }
  assert.equal(LOC('en').themeBlurbs.knightrider, 'FLAG headquarters');
  const hits = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|tsx)$/.test(e.name) && read(path.relative(ROOT, p)).includes('placeholder map: the office')) hits.push(p);
  } };
  walk(path.join(ROOT, 'src'));
  assert.deepEqual(hits, []);
});

test('E9: the heartbeat label translates at display only while it is the seeded default; storage stays English', () => {
  const guard = "'heartbeat' && %.label === 'Floor heartbeat' ? t('schedulesSection.heartbeatLabel')";
  assert.ok(read(C + 'triggers/SchedulesSection.tsx').includes('mission.id === ' + guard.replace('%', 'mission')));
  assert.ok(read(C + 'triggers/AutomationsScreen.tsx').includes('m.id === ' + guard.replace('%', 'm')));
  assert.match(read('src/main/config.ts'), /id: 'heartbeat',\n  label: 'Floor heartbeat',/, 'the seed is unchanged');
  assert.equal(LOC('es-AR').schedulesSection.heartbeatLabel, 'Latido del piso');
});

test("E12: the setup header and banner read right in es-AR (no '…listos2', no 'la 2 herramienta')", () => {
  const t = tFor('es-AR');
  const tail = (n) => (n === 0 ? '' : n === 1 ? t('setupPanel.summaryMissingOne') : t('setupPanel.summaryMissing', { count: String(n) }));
  assert.equal(t('setupPanel.summary', { ready: '6', total: '16', missing: tail(2) }), '6 de 16 listos · faltan 2 recomendados');
  assert.equal(t('setupPanel.summary', { ready: '15', total: '16', missing: tail(1) }), '15 de 16 listos · falta 1 recomendado');
  assert.equal(t('setupPanel.summary', { ready: '16', total: '16', missing: tail(0) }), '16 de 16 listos');
  assert.match(t('setupPanel.askDescPlural', { count: '2', godName: 'X' }), /las 2 herramientas recomendadas que faltan/);
  assert.match(t('setupPanel.askDesc', { count: '1', godName: 'X' }), /la 1 herramienta recomendada que falta/);
  assert.equal(tFor('en')('setupPanel.summary', { ready: '6', total: '16', missing: ' · 2 recommended missing' }), '6 of 16 ready · 2 recommended missing');
});

test('E13: the base-URL placeholders translate, the URL and file names stay verbatim', () => {
  for (const c of CODES) {
    const a = LOC(c).aiEngines;
    assert.ok(a.hintOpencode.includes('http://localhost:11434/v1') && a.hintOpencode.includes('Ollama'), c);
    assert.ok(a.hintPi.includes('models.json') && a.hintProxy.includes('OpenAI'), c);
  }
  const es = tFor('es-AR');
  assert.equal(es('aiEngines.baseUrlPlaceholder', { hint: es('aiEngines.hintOpencode') }),
    'URL base — http://localhost:11434/v1 (Ollama) — se inyecta como proveedor local');
});

test("E16: only Chromium's own 'Default' device label is translated; real device names are not", () => {
  const src = read('src/renderer/src/realtime/DevicePicker.tsx');
  assert.match(src, /if \(d\.deviceId !== 'default'\) return d\.label;/);
  assert.equal(LOC('es-AR').devicePicker.osDefault, 'Predeterminado');
  assert.equal(tFor('es-AR')('devicePicker.osDefaultOf', { name: 'Realtek' }), 'Predeterminado - Realtek');
});

test('E5: the config-error notices answer in the UI language; claude\'s own screen words stay', () => {
  const i18n = loadTs('src/main/i18n.ts');
  const RS = loadTs('src/main/configErrorRestart.ts');
  const world = () => {
    const notices = [];
    const rs = new RS.ConfigErrorRestarter({
      id: 'a', configPath: '/x/.claude.json', readConfig: () => new Uint8Array(0), killProc: () => {}, restart: () => {},
      clearScreen: () => {}, notice: (s) => notices.push(s), log: () => {}, end: () => {}, now: () => 0, setTimer: () => 1, clearTimer: () => {}
    });
    rs.onData('Configuration error\r\n❯ 1. Exit and fix manually (default)\r\n  2. Reset with default configuration\r\n');
    return notices;
  };
  try {
    i18n.setMainLanguage('es-AR');
    const [es] = world();
    assert.ok(es.includes('Claude se frenó en su pantalla "Configuration error" (/x/.claude.json: inválido)'), es);
    assert.match(es, /^\r\n\x1b\[33m\[MSPC\] /, 'the colour and the tag are the code\'s, not the locale\'s');
    assert.match(es, /reviso cada 1 s/, 'the poll cadence (CONFIG_POLL_MS, t-593e) is the {{seconds}} var');
  } finally {
    i18n.setMainLanguage('en');
  }
  assert.match(world()[0], /\(\/x\/\.claude\.json is invalid\)\. Not answering it: Enter would pick "Exit"/, 'English is unchanged');
  for (const c of CODES) {
    const m = LOC(c).mainUi;
    assert.ok(m.configErrorScreen.includes('"Configuration error"') && m.configErrorScreen.includes('"Exit"'), c);
  }
});

test('es-AR reads Spanish for every new key', () => {
  const en = LOC('en'), es = LOC('es-AR');
  assert.deepEqual(NEW_KEYS.filter((k) => get(es, k) === get(en, k)), []);
  assert.notEqual(es.themeBlurbs.knightrider, en.themeBlurbs.knightrider);
});

test("Kelly: Arabic 'already live' puts the verb first (a singular verb is right before a plural subject)", () => {
  const af = LOC('ar').agentFlow;
  assert.equal(af.alreadyLiveMany, 'يعمل {{n}} بالفعل');
  assert.equal(af.alreadyLiveOne, 'يعمل 1 بالفعل');
});
