// t-590 slice 5: the IDE, the file editor and the terminals speak the UI language.
//
// Every t('…') key these components ask for must exist in en.json (a typo would
// render the raw key), the IDE's shortcut labels are ids with a translation each,
// and terminalPool's own lines inside the terminal (exited / killed / resuming)
// go through i18n.t — they are written straight into xterm, outside React.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const LOC = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const get = (tree, key) => key.split('.').reduce((o, p) => (o == null ? undefined : o[p]), tree);

const FILES = [
  'src/renderer/src/ide/IdePanel.tsx',
  'src/renderer/src/components/CodeEditor.tsx',
  'src/renderer/src/ide/ImagePreview.tsx',
  'src/renderer/src/ide/MonacoDiff.tsx',
  'src/renderer/src/ide/MonacoEditor.tsx',
  'src/renderer/src/components/PtyTerminalView.tsx',
  'src/renderer/src/components/MessageQueueComposer.tsx',
  'src/renderer/src/components/TerminalView.tsx',
  'src/renderer/src/components/RecentText.tsx',
  'src/renderer/src/realtime/CompletionToast.tsx',
  'src/renderer/src/components/AgentDetailPanel.tsx',
  'src/renderer/src/components/terminalPool.ts',
];

test('every static t() / i18n.t() key in the slice-5 files exists in every locale', () => {
  const locales = ['en', 'es-AR', 'ar', 'zh-CN'].map((c) => [c, LOC(c)]);
  const missing = [];
  for (const f of FILES) {
    for (const m of read(f).matchAll(/\b(?:i18n\.)?t\('([\w.]+)'/g)) {
      for (const [c, tree] of locales) if (typeof get(tree, m[1]) !== 'string') missing.push(`${c}: ${m[1]} (${f})`);
    }
  }
  assert.deepEqual(missing, []);
});

test('the IDE shortcut labels are ids, each with a translation, rendered through t()', () => {
  const src = read('src/renderer/src/ide/IdePanel.tsx');
  const block = src.slice(src.indexOf('const EDITOR_SHORTCUTS'), src.indexOf('function Centered'));
  const ids = [...new Set([...block.matchAll(/\['[^']+', '(\w+)'\]/g)].map((m) => m[1]))].sort();
  assert.deepEqual(ids, ['find', 'line', 'palette', 'replace', 'symbol']);
  const en = LOC('en').idePanel.shortcuts;
  const es = LOC('es-AR').idePanel.shortcuts;
  for (const id of ids) {
    assert.equal(typeof en[id], 'string', id);
    assert.notEqual(es[id], en[id], `es-AR idePanel.shortcuts.${id} is still English`);
  }
  assert.match(src, /<span>\{t\(`idePanel\.shortcuts\.\$\{label\}`\)\}<\/span>/);
  assert.match(src, /function ShortcutHint\(\) \{\n {2}const \{ t \} = useTranslation\(\);/);
});

test('terminalPool writes its exited / killed / resuming lines through i18n.t, colours kept', () => {
  const src = read('src/renderer/src/components/terminalPool.ts');
  assert.match(src, /^import i18n from '@\/i18n';$/m);
  assert.match(src, /const sig = signal \? i18n\.t\('terminal\.signal', \{ signal \}\) : '';/);
  assert.match(src, /\\x1b\[31m─ \$\{i18n\.t\('terminal\.killedOom', \{ code: exitCode, signal: sig \}\)\} ─\\x1b\[0m/);
  assert.match(src, /\\x1b\[2m─ \$\{i18n\.t\('terminal\.exited', \{ code: exitCode, signal: sig \}\)\} ─\\x1b\[0m/);
  assert.match(src, /\\x1b\[2m─ \$\{i18n\.t\('terminal\.resuming'\)\} ─\\x1b\[0m/);
  for (const old of ['killed: out of memory (code', 'process exited (code', 'resuming existing session']) {
    assert.ok(!src.includes(old), `still English in terminalPool: ${old}`);
  }
  // the {{signal}} slot takes the already-translated suffix, so both halves follow the language
  const en = LOC('en').terminal;
  assert.equal(en.killedOom.replace('{{code}}', '137').replace('{{signal}}', en.signal.replace('{{signal}}', 'SIGKILL')),
    'killed: out of memory (code 137, signal SIGKILL)');
});

test('CompletionToast: labels are read before the toast list shadows `t`', () => {
  const src = read('src/renderer/src/realtime/CompletionToast.tsx');
  assert.match(src, /const completedLabel = t\('completionToast\.completed'\);\n {2}const dismissLabel = t\('common\.dismiss'\);/);
  assert.ok(src.includes('{godName} · {completedLabel}'));
  assert.ok(src.includes('aria-label={dismissLabel}'));
  assert.ok(!src.includes('aria-label="Dismiss"'));
});

test('the IDE god badge follows commandCenter.godTag in every locale', () => {
  for (const c of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const l = LOC(c);
    const tag = l.commandCenter.godTag.trim();
    assert.equal(l.idePanel.godBadge, tag.replace(/^\(\s*|\s*\)$/g, ''), c);
  }
});
