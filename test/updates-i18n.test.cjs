'use strict';

/**
 * t-472 (audit t-468 #7): the update surfaces — the corner toast and the title-bar
 * badge — were hard-coded English. They now read `updates.toast.*` and
 * `updates.badge.*`. The brand half of #7 landed in t-469; the name still comes
 * from FORK_NAME, handed to the restart line at the call site.
 *
 * NOT here, on purpose (reported, not done):
 *   - UpdatesSection's two census strings are the default children of existing
 *     <Trans i18nKey> elements, so they were already translated.
 *   - The chip labels/titles and per-OS install steps are built in
 *     src/shared/updateState.ts, outside the census and pinned by update-state.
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
const code = (p) => read(p).replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const leaves = (o, p = '') => Object.entries(o).flatMap(([k, v]) =>
  v && typeof v === 'object' ? leaves(v, `${p}${k}.`) : [[`${p}${k}`, v]]);

const SURFACES = [
  ['toast', 'src/renderer/src/components/UpdateToast.tsx', [
    'downloaded`', 'is available`', 'can’t update itself', 'What’s new', 'Read more',
    'Star us on GitHub', "'restarting…'", "'restart to update'", '`download ', "'open releases'"
  ]],
  ['badge', 'src/renderer/src/components/UpdateBadge.tsx', [
    'check for updates`', 'Click to download', 'replace the app you have', '>On {',
    '"Install the update"', 'is downloading in your browser', 'When it lands', '>got it<',
    'You are on the latest version', 'Checked just now'
  ]]
];

test('no hard-coded English is left in the update toast or badge', () => {
  for (const [, file, phrases] of SURFACES) {
    const src = code(file);
    for (const p of phrases) assert.ok(!src.includes(p), `${file} still hard-codes "${p}"`);
    assert.match(src, /import \{ useTranslation \} from 'react-i18next';/);
  }
  assert.ok(!/>\s*later\s*</.test(code('src/renderer/src/components/UpdateToast.tsx')), 'the "later" button is still a literal');
});

test('each surface uses every key of its subsection, and only keys that exist', () => {
  const en = locale('en').updates;
  for (const [sub, file] of SURFACES) {
    const src = code(file);
    const used = new Set([...src.matchAll(new RegExp(`'updates\\.${sub}\\.(\\w+)'`, 'g'))].map((m) => m[1]));
    const defined = Object.keys(en[sub]);
    assert.deepEqual(defined.filter((k) => !used.has(k)), [], `updates.${sub} keys nothing renders`);
    assert.deepEqual([...used].filter((k) => !defined.includes(k)), [], `updates.${sub} keys missing from en.json`);
  }
});

test('the restart line names the fork through FORK_NAME, in every locale', () => {
  for (const c of ['en', 'es-AR', 'ar', 'zh-CN']) {
    assert.ok(locale(c).updates.toast.restartHint.includes('{{forkName}}'), `${c}: restartHint must interpolate {{forkName}}`);
  }
  assert.ok(code('src/renderer/src/components/UpdateToast.tsx')
    .includes("t('updates.toast.restartHint', { forkName: FORK_NAME })"));
});

// ar and zh-CN are pinned by their own PENDING_HUMAN lists, not twice here.
test('es-AR translates every updates string', () => {
  const en = new Map(leaves(locale('en').updates));
  const es = new Map(leaves(locale('es-AR').updates));
  assert.deepEqual([...en].filter(([k, v]) => es.get(k) === v).map(([k]) => k), [],
    'es-AR updates strings still in English');
});
