'use strict';

/**
 * t-472 (audit t-468 #10): the App shell — the title-bar tooltips and
 * aria-labels, the auto-mode label, the three placeholder panels (empty floor,
 * waking the floor, no agent selected) and the IDE's lazy-load fallback — were
 * hard-coded English. They now read `appShell.*`. The two "add agent" buttons
 * reuse `agentStrip.addAgent`: one action, one word (docs/ES-AR-VOICE.md).
 *
 * ar and zh-CN carry the English, declared on arabic-ui / zh-cn-ui PENDING_HUMAN.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const locale = (code) => JSON.parse(read(`src/renderer/src/i18n/locales/${code}.json`));
const stripComments = (s) => s.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
// t-887: the boundary wraps App at main.tsx's root (App itself cannot catch its OWN throw), so
// its fallback screen's three appShell.errorBoundary.* keys live there instead of in App.tsx —
// still the app shell's own placeholder screen, same family as emptyFloor/waking/noAgent above it.
const SRC = stripComments(read('src/renderer/src/App.tsx')) + '\n' + stripComments(read('src/renderer/src/components/ErrorBoundary.tsx'));
const leaves = (o, p = '') => Object.entries(o).flatMap(([k, v]) =>
  v && typeof v === 'object' ? leaves(v, `${p}${k}.`) : [[`${p}${k}`, v]]);

test('no hard-coded English is left in the App shell', () => {
  for (const phrase of [
    "'auto mode on'", "'auto mode off'", "'Light theme'", "'Dark theme'", '"Toggle dark mode"',
    '"Settings"', "'Exit focus mode (Esc)'", "'Focus mode'", '"Toggle focus mode"',
    '"EMPTY FLOOR"', 'No agents on the floor yet', '> add agent', 'WAKING THE FLOOR', 'is clocking in',
    'once he', 'NO AGENT SELECTED', 'Spawn an agent from the strip', 'command bar will land here',
    'loading the IDE'
  ]) {
    assert.ok(!SRC.includes(phrase), `App.tsx still hard-codes ${phrase}`);
  }
});

test('every appShell key is used, every key used exists, and add agent reuses agentStrip', () => {
  const en = locale('en');
  const defined = new Set(leaves(en.appShell).map(([k]) => k));
  const used = new Set([...SRC.matchAll(/'appShell\.([\w.]+)'/g)].map((m) => m[1]));
  assert.deepEqual([...defined].filter((k) => !used.has(k)), [], 'appShell keys nothing renders');
  assert.deepEqual([...used].filter((k) => !defined.has(k)), [], 'appShell keys missing from en.json');
  assert.equal((SRC.match(/t\('agentStrip\.addAgent'\)/g) ?? []).length, 2, 'both add-agent buttons reuse agentStrip.addAgent');
  assert.equal(en.agentStrip.addAgent, 'add agent');
});

test('the waking line interpolates the god name, never a literal', () => {
  for (const c of ['en', 'es-AR', 'ar', 'zh-CN']) {
    assert.ok(locale(c).appShell.waking.line1.includes('{{godName}}'), `${c}: waking.line1 must interpolate {{godName}}`);
  }
  assert.ok(SRC.includes("t('appShell.waking.line1', { godName: bootingGodName })"));
});

// ar and zh-CN are pinned by their own PENDING_HUMAN lists, not twice here.
test('es-AR translates every appShell string', () => {
  const en = new Map(leaves(locale('en').appShell));
  const es = new Map(leaves(locale('es-AR').appShell));
  assert.deepEqual([...en].filter(([k, v]) => es.get(k) === v).map(([k]) => k), [],
    'es-AR appShell strings still in English');
});

// t-472 follow-up (god): the god name is the user's choice, so the line after it
// must not guess a pronoun (it said "once he's seated").
test('the waking line after the god name guesses no pronoun', () => {
  assert.doesNotMatch(locale('en').appShell.waking.line2, /\b(he|she|they|him|her|them)\b/i,
    'en waking.line2 guesses a pronoun for a name the user chose');
  assert.doesNotMatch(locale('es-AR').appShell.waking.line2, /(^|\s)(él|ella)(\s|[.,]|$)/i,
    'es-AR waking.line2 guesses a pronoun');
});
