'use strict';

/**
 * t-589 B — the Stapler's switch: Settings → Voice has an On/Off toggle for the
 * floating puck, OFF unless the config says true, staged and written by saveAll like
 * every other setting (main shows or removes the puck on that write), with its copy
 * in every locale.
 * The puck itself is test/t589-stapler.test.cjs.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('t589 B: Settings → Voice carries the Stapler toggle — absent = off, staged like every setting (saveAll is the one writer)', () => {
  const settings = read('src/renderer/src/components/SettingsModal.tsx');
  assert.match(settings, /useState\(config\.staplerEnabled === true\)/, 'absent = off');
  assert.match(settings, /setStaplerEnabled\(cc\.staplerEnabled === true\);/, 'a fresh config read refreshes it too');
  assert.match(settings, /stage\(\{ staplerEnabled: next \}\)/, 'staged for saveAll');
  assert.ok(!/updateConfig\(\{ staplerEnabled/.test(settings), 'never its own config write (settings-one-save)');
  const voice = settings.slice(settings.indexOf("activeSection === 'Voice'"));
  assert.ok(voice.indexOf("t('settings.voice.staplerTitle')") > 0, 'the toggle lives in the Voice section');
  assert.ok(voice.indexOf("t('settings.voice.staplerTitle')") < voice.indexOf("t('settings.voice.realtime')"), 'between Free Flow and Realtime');
});

test('t589 B: every locale carries the Stapler copy, and the description names the orchestrator', () => {
  for (const code of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const v = JSON.parse(read(`src/renderer/src/i18n/locales/${code}.json`)).settings.voice;
    assert.ok(v.stapler && v.staplerTitle, `${code}: title keys`);
    assert.ok(v.staplerDesc.includes('{{godName}}'), `${code}: the description says who gets the messages`);
  }
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json')).settings.voice;
  assert.match(en.staplerDesc, /Groq/, 'says the mic needs the Groq key');
});
