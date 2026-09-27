'use strict';

/**
 * THE UPDATE CHIP AND THE INSTALL STEPS ARE TRANSLATABLE. (t-474)
 *
 * Oscar (t-472) left the most visible English on the update surface where it was
 * built: src/shared/updateState.ts — the title-bar chip's labels and tooltips
 * ("latest", "checking…", "update check failed", "v… · restart") and the per-OS
 * manual install steps. That module is shared and main imports it, so it does
 * not import i18n: describeUpdate and manualInstallSteps now return
 * { key, params } and UpdateBadge / UpdatesSection call t(key, params).
 *
 * What is pinned here: every message those two functions can produce names a key
 * that exists in all four locales with the same {{variables}}, and every variable
 * it uses is supplied; es-AR is real voseo reusing Settings > Updates' verbs;
 * ar and zh-CN carry the English and are declared PENDING_HUMAN (never invented);
 * shared/ stays i18n-free and main still only consumes the copy-free helpers.
 *
 * WHAT THIS DOES NOT PROVE: how the chip reads on screen, or whether a German or
 * Arabic label fits its width. The updater is disabled in this fork, so most of
 * these states never appear here; the copy is kept correct for the day they do.
 * Settings > Updates' own prose (describeUpdateSettings) was already re-derived
 * through updatesSection.* by UpdatesSection and is not touched.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const locale = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const get = (o, key) => key.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
const vars = (s) => [...String(s).matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();
const { describeUpdate, manualInstallSteps } = loadTs('src/shared/updateState.ts');

// Every state the chip knows, including the reason/no-reason split.
const STATES = [
  null, { state: 'idle' }, { state: 'checking' }, { state: 'not-available' },
  { state: 'just-updated', version: '0.4.6' }, { state: 'error', message: 'ENOTFOUND github.com' },
  { state: 'available', version: '0.9.0' }, { state: 'downloading', version: '0.9.0', percent: 42.4 },
  { state: 'downloaded', version: '0.9.0' },
  { state: 'available-manual', version: '0.9.0', url: 'https://x' },
  { state: 'available-manual', version: '0.9.0', url: 'https://x', reason: 'win-portable' }
];
function allMessages() {
  const out = [];
  for (const s of STATES) {
    const v = describeUpdate(s, '0.4.6');
    if (v.label) out.push(v.label);
    out.push(v.title);
  }
  for (const p of ['darwin', 'win32', 'linux']) out.push(...manualInstallSteps(p).steps);
  return out;
}

test('the chip and the steps return keys, never English', () => {
  const msgs = allMessages();
  assert.ok(msgs.length >= 25, `only ${msgs.length} messages — the state list is broken`);
  for (const m of msgs) {
    assert.equal(typeof m, 'object', `a string came back: ${JSON.stringify(m)}`);
    assert.match(m.key, /^updateState\.(chip|steps)\.\w+$/);
  }
  // Presence of every key the locales carry: none is dead, none is missing.
  const used = new Set(msgs.map((m) => m.key));
  const en = locale('en').updateState;
  const declared = [...Object.keys(en.chip).map((k) => `updateState.chip.${k}`), ...Object.keys(en.steps).map((k) => `updateState.steps.${k}`)];
  assert.deepEqual([...used].sort(), declared.sort(), 'every returned key is declared, and every declared key is reachable');
});

test('every message resolves in all four locales, with exactly the variables it is given', () => {
  const locs = Object.fromEntries(['en', 'es-AR', 'ar', 'zh-CN'].map((c) => [c, locale(c)]));
  for (const m of allMessages()) {
    const want = vars(get(locs.en, m.key));
    assert.deepEqual(Object.keys(m.params ?? {}).sort(), want, `${m.key}: params do not match the English {{vars}}`);
    for (const [c, o] of Object.entries(locs)) {
      const s = get(o, m.key);
      assert.equal(typeof s, 'string', `${c}: ${m.key} missing`);
      assert.deepEqual(vars(s), want, `${c}: ${m.key} lost or gained a variable`);
    }
  }
});

test('es-AR is translated, in voseo, with Settings > Updates\' own verbs', () => {
  const en = locale('en').updateState, es = locale('es-AR').updateState;
  for (const sec of ['chip', 'steps']) for (const k of Object.keys(en[sec])) {
    assert.notEqual(es[sec][k], en[sec][k], `es-AR updateState.${sec}.${k} is still English`);
  }
  // The same verbs the Updates block already uses: bajar, reiniciar.
  const section = locale('es-AR').updatesSection;
  assert.match(section.downloadBtn, /^Bajar/); assert.match(section.restartBtn, /^Reiniciar/);
  assert.match(es.chip.restartLabel, /reiniciar$/);
  assert.match(es.chip.downloadLabel, /bajar$/);
  assert.match(es.chip.downloadTitle, /^Tocá para bajar/, 'the badge already says "Tocá para bajar la v…"');
  assert.match(es.steps.mac1, /^Abrí .* Elegí /); // voseo imperatives, not "Abre/Elige"
  assert.doesNotMatch(Object.values(es.steps).join(' '), /\b(Abre|Elige|Cierra|Haz)\b/, 'tuteo slipped in');
});

test('ar and zh-CN carry the English, declared PENDING_HUMAN, never invented', () => {
  const en = locale('en').updateState;
  for (const c of ['ar', 'zh-CN']) assert.deepEqual(locale(c).updateState, en, `${c} must carry the English until a human translates it`);
  for (const f of ['test/arabic-ui.test.cjs', 'test/zh-cn-ui.test.cjs']) {
    const src = read(f);
    assert.match(src, /\.\.\.UPDATE_STATE_PENDING,/, `${f} does not spread the pending list`);
    for (const sec of ['chip', 'steps']) for (const k of Object.keys(en[sec])) {
      assert.ok(src.includes(`'updateState.${sec}.${k}'`), `${f}: updateState.${sec}.${k} not declared pending`);
    }
  }
});

test('shared/ stays i18n-free, main still uses only the copy-free helpers, the renderer translates', () => {
  const shared = read('src/shared/updateState.ts');
  assert.doesNotMatch(shared, /i18next|react-i18next|from '@\/i18n/);
  const main = read('src/main/updater.ts').match(/import \{([^}]*)\} from '\.\.\/shared\/updateState'/)[1];
  assert.doesNotMatch(main, /describeUpdate|manualInstallSteps/, 'main started consuming copy — it cannot translate');
  const badge = read('src/renderer/src/components/UpdateBadge.tsx');
  // t-911: a disabled build shows its own tooltip first (`disabledTitle ?? …`); the chip's title is otherwise unchanged.
  assert.match(badge, /title=\{(?:disabledTitle \?\? )?t\(view\.title\.key, view\.title\.params\)\}/);
  assert.match(badge, /\{t\(view\.label\.key, view\.label\.params\)\}/);
  for (const f of ['src/renderer/src/components/UpdateBadge.tsx', 'src/renderer/src/components/UpdatesSection.tsx']) {
    assert.match(read(f), /steps\.steps\.map\(\(step\) => <li key=\{step\.key\}>\{t\(step\.key, step\.params\)\}<\/li>\)/, f);
  }
});
