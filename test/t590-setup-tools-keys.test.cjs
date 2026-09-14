// t-590 (hard-fail step): every setup-tool row the Setup panel shows is translated.
//
// src/shared/toolCatalog.ts keeps each tool's `why` / `note` in English on purpose:
// setupPrompt hands `note` to the model. SetupPanel.tsx shows them in the UI language
// through WHY_KEYS / NOTE_KEYS, and a row the table does not know falls back to the
// English. So a tool added to the catalog without a key would reach the screen in
// English, and the English-literal guard would keep it as a 'fallback' pair. This
// test is what makes that fallback safe: every static tool with a `why` has a
// WHY_KEYS entry, every `note` a NOTE_KEYS entry, and every key exists in all four
// locales. Engine rows share one line naming their command (the first branch).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const LOCALES = ['en', 'es-AR', 'ar', 'zh-CN'];
const locale = (c) => JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`));
const get = (o, k) => k.split('.').reduce((a, s) => (a == null ? a : a[s]), o);

// the key tables, read from SetupPanel.tsx's source (they are module-private)
function table(src, name) {
  const m = src.match(new RegExp(`const ${name}: Record<string, string> = \\{([\\s\\S]*?)\\};`));
  assert.ok(m, `${name} not found in SetupPanel.tsx`);
  return Object.fromEntries([...m[1].matchAll(/(\w+):\s*'([\w.]+)'/g)].map((x) => [x[1], x[2]]));
}

// the static tool rows, read from toolCatalog.ts's source: id plus whether it has why / note
function staticTools(src) {
  const rows = [];
  for (const m of src.matchAll(/\bid: '([\w-]+)',([\s\S]*?)(?=\n\s*\{\s*\n\s*id: '|\n\];|\nexport )/g)) {
    rows.push({ id: m[1], why: /\bwhy:/.test(m[2]), note: /\bnote:/.test(m[2]) });
  }
  return rows;
}

test('every static setup tool with a why / note has a SetupPanel key', () => {
  const panel = read('src/renderer/src/components/SetupPanel.tsx');
  const why = table(panel, 'WHY_KEYS');
  const note = table(panel, 'NOTE_KEYS');
  const tools = staticTools(read('src/shared/toolCatalog.ts'));
  assert.ok(tools.length >= 4, `expected the static tool rows, found ${tools.map((r) => r.id)}`);
  assert.deepEqual(tools.filter((r) => r.why && !why[r.id]).map((r) => r.id), [], 'tools whose why shows in English (add a WHY_KEYS entry)');
  assert.deepEqual(tools.filter((r) => r.note && !note[r.id]).map((r) => r.id), [], 'tools whose note shows in English (add a NOTE_KEYS entry)');
  assert.ok(panel.includes('t(WHY_KEYS[tool.id])') && panel.includes('t(NOTE_KEYS[tool.id])'), 'SetupPanel renders through the key tables');
});

test('every SetupPanel tool key exists in all four locales', () => {
  const panel = read('src/renderer/src/components/SetupPanel.tsx');
  const keys = [...Object.values(table(panel, 'WHY_KEYS')), ...Object.values(table(panel, 'NOTE_KEYS'))];
  for (const c of LOCALES) {
    const d = locale(c);
    assert.deepEqual(keys.filter((k) => typeof get(d, k) !== 'string' || !get(d, k).trim()), [], `${c}: missing setup-tool keys`);
  }
});
