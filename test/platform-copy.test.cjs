'use strict';

/**
 * t-437: copy that names ONE platform's thing — a key, an app, an OS pane — in a
 * key every platform renders. Nothing crashes; the screen just tells a Linux user
 * to press a Mac key. The fix is per-platform variants chosen by
 * `src/renderer/src/i18n/platformCopy.ts` (the pattern `f34697f` set for
 * stayAwakeDesc), so this pins two things:
 *
 *   1. every split base exists ONLY as its variants, in en — and the parity guard
 *      carries that to every locale;
 *   2. no English string outside a Mac variant claims a Mac-only thing, and none
 *      anywhere claims the RIGHT Option/Alt arms dictation (holdOption.ts
 *      deliberately excludes AltRight — on an AltGr layout it types characters).
 *
 * Keys that NAME their platform on purpose (`*MacMini`, `stayAwakeDescMac`) are
 * the pattern working, not a violation.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/renderer/src/i18n/locales/en.json'), 'utf8'));

const SPLITS = {
  'settings.general.keepAwake': ['Mac', 'Windows', 'Linux'],
  'commandCenter.openInTerminal': ['Mac', 'Windows', 'Linux'],
  'settings.voice.freeFlowHint': ['Mac', 'Alt'],
  'queueComposer.ffTitle': ['Mac', 'Alt'],
  'queueComposer.ffClickOrHold': ['Mac', 'Alt'],
  'queueComposer.ffHoldHint': ['Mac', 'Alt'],
};

const get = (p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), en);

function leaves(node, prefix = '') {
  if (typeof node !== 'object' || node === null) return [[prefix, node]];
  return Object.entries(node).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k));
}

test('every split key exists only as its platform variants', () => {
  for (const [base, variants] of Object.entries(SPLITS)) {
    assert.equal(get(base), undefined, `${base} must not survive unsplit`);
    for (const v of variants) {
      assert.equal(typeof get(base + v), 'string', `${base}${v} is missing`);
      assert.ok(get(base + v).length > 0, `${base}${v} is empty`);
    }
  }
});

test('no component still asks for an unsplit key', () => {
  const dir = path.join(ROOT, 'src/renderer/src/components');
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.tsx'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const base of Object.keys(SPLITS)) {
      assert.ok(!src.includes(`'${base}'`), `${f} renders '${base}' unsplit`);
    }
  }
});

test('Mac-only claims live only in keys that are Mac by name', () => {
  const MAC_ONLY = /Terminal\.app|Keep Mac\b|Option \(⌥\)|Option key|macOS will ask/;
  const offenders = leaves(en)
    .filter(([p, v]) => typeof v === 'string' && MAC_ONLY.test(v) && !/Mac(Mini)?$/.test(p))
    .map(([p]) => p);
  assert.deepEqual(offenders, [], 'a Mac-only claim in a key every platform renders');
});

test('nothing tells the user the RIGHT Option/Alt key arms dictation on its own', () => {
  const offenders = leaves(en)
    .filter(([, v]) => typeof v === 'string' && /hold the right (Option|Alt)/i.test(v))
    .map(([p]) => p);
  assert.deepEqual(offenders, []);
});

test('the helper maps each platform to the variant its copy was written for', () => {
  // Loaded through the `@/` alias (the fixture re-exports it), so this also
  // pins that test/load-ts.cjs resolves `@/` — it did not before t-437.
  const { osVariant, holdKeyVariant } = require('./load-ts.cjs')('test/fixtures/alias-probe.ts');
  assert.equal(osVariant('darwin'), 'Mac');
  assert.equal(osVariant('win32'), 'Windows');
  assert.equal(osVariant('linux'), 'Linux');
  assert.equal(holdKeyVariant('darwin'), 'Mac');
  assert.equal(holdKeyVariant('win32'), 'Alt');
  assert.equal(holdKeyVariant('linux'), 'Alt');
});

test('the engines card states no count the table will outgrow', () => {
  const { label, descPlain } = en.onboarding.welcome.features.engines;
  for (const s of [label, descPlain]) assert.ok(!/\b(eleven|twelve|thirteen|\d+)\b/i.test(s), s);
});
