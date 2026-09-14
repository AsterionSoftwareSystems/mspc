// t-590 slice 6d (Kelly's review of S3–S6a): the team-restore summary says "1
// restaurado" for one agent, not "1 restaurados"; and two strings the S4 guard could
// not see (a one-word ternary, and custom-component props) are translated.
//
// Explicit …One/…Many keys, chosen in code: with only i18next _one/_other forms,
// Arabic (six plural categories) falls back to ENGLISH for 0/2/3/11, and
// locale-parity forbids ar-only plural keys.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));

test('the restore summary picks the singular for exactly one, in every locale', () => {
  const src = read('src/renderer/src/hooks/useRestoreTeam.ts');
  assert.match(src, /restored === 1 \? i18n\.t\('agentFlow\.restoredOne'\) : i18n\.t\('agentFlow\.restoredMany', \{ n: restored \}\)/);
  assert.match(src, /alreadyLive === 1 \? i18n\.t\('agentFlow\.alreadyLiveOne'\) : i18n\.t\('agentFlow\.alreadyLiveMany', \{ n: alreadyLive \}\)/);
  assert.match(src, /failures\.length === 1\n\s+\? i18n\.t\('agentFlow\.restoreFailedOne'/);
  const es = LOC('es-AR').agentFlow;
  assert.equal(es.restoredOne, '1 restaurado');
  assert.equal(es.alreadyLiveOne, '1 ya estaba activo');
  assert.match(es.restoreFailedOne, /^1 falló — /);
  for (const c of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const af = LOC(c).agentFlow;
    for (const k of ['restored', 'alreadyLive', 'restoreFailed']) assert.equal(af[k], undefined, `${c} agentFlow.${k} is gone`);
    for (const k of ['restoredMany', 'alreadyLiveMany', 'restoreFailedMany']) assert.ok(af[k].includes('{{n}}'), `${c} ${k}`);
  }
});

test('MarkdownPreview: the image chip and its notes speak the UI language', () => {
  const src = read('src/renderer/src/markdown/MarkdownPreview.tsx');
  assert.ok(src.includes("🖼 {alt || t('markdownImage.image')}"));
  assert.ok(src.includes("note={t('markdownImage.loading')}") && src.includes("note={t('markdownImage.decodeFailed')}"));
  for (const s of ["'image'", 'note="loading"', 'note="could not decode"']) assert.ok(!src.includes(s), s);
});

test("RecentText: the idle/live badge is translated (a one-word ternary the guard couldn't see)", () => {
  const src = read('src/renderer/src/components/RecentText.tsx');
  assert.ok(src.includes("{done ? t('recentText.idle') : t('recentText.live')}"));
  assert.ok(!src.includes("'idle' : 'live'"));
});

test('es-AR reads Spanish for every new key', () => {
  const en = LOC('en'), es = LOC('es-AR');
  for (const [s, ks] of [['markdownImage', ['image', 'loading', 'decodeFailed']], ['recentText', ['idle', 'live']],
    ['agentFlow', ['restoredOne', 'restoredMany', 'alreadyLiveOne', 'alreadyLiveMany', 'restoreFailedOne', 'restoreFailedMany']]]) {
    for (const k of ks) assert.notEqual(es[s][k], en[s][k], `es-AR ${s}.${k}`);
  }
});
