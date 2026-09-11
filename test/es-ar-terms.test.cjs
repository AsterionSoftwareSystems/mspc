'use strict';

/**
 * t-476: one action, one word (docs/ES-AR-VOICE.md, "Una acción, una palabra").
 * The Command Center is "Centro de comando" on its own title and everywhere it is
 * named. The onboarding card said "CENTRO DE MANDO", two names for one screen.
 *
 * Derived, not listed: EVERY English string that names the Command Center must
 * say "centro de comando" in es-AR, so a new key cannot bring the other word
 * back. Case-insensitive, because titles shout and prose does not.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'src/renderer/src/i18n/locales');
const read = (code) => JSON.parse(fs.readFileSync(path.join(DIR, `${code}.json`), 'utf8'));
const leaves = (o, p = '') => Object.entries(o).flatMap(([k, v]) =>
  v && typeof v === 'object' ? leaves(v, p ? `${p}.${k}` : k) : [[p ? `${p}.${k}` : k, v]]);

test('es-AR names the Command Center one way: "Centro de comando"', () => {
  const es = new Map(leaves(read('es-AR')));
  const naming = leaves(read('en')).filter(([, v]) => typeof v === 'string' && /command cent(er|re)/i.test(v));
  assert.ok(naming.length >= 3, `sanity: expected the Command Center to be named in several strings, found ${naming.length}`);
  const wrong = naming
    .filter(([k]) => !/centro de comando/i.test(es.get(k) ?? '') || /centro de mando/i.test(es.get(k) ?? ''))
    .map(([k]) => `${k}: ${es.get(k)}`);
  assert.deepEqual(wrong, [], 'es-AR strings that name the Command Center must say "centro de comando"');
});
