'use strict';

/**
 * THE SECOND EDITOR STACK LOADS WHEN A WEBHOOK SCHEMA IS OPENED, NOT AT BOOT. (t-384)
 *
 * CodeMirror (@uiw/react-codemirror + @codemirror/* + @lezer/*, ~0.87 MB) reached
 * the initial chunk through ONE live chain (Jim, t-382/385 §2): CommandCenterPanel
 * → TriggersTab → WebhooksSection → JsonEditor. The other apparent consumer,
 * FilesTab → CodeEditor, is dead code: nothing imports FilesTab, so rollup already
 * drops it. WebhooksSection now loads JsonEditor with React.lazy + Suspense, and
 * the editor only mounts after "edit schema" is pressed. Nothing is deleted:
 * CodeMirror, CodeEditor and FilesTab all stay (client rule "no quitar nada").
 *
 * A lazy boundary is only as good as its weakest importer, so the renderer is
 * walked: a static import of JsonEditor, or of CodeMirror from anywhere new, or a
 * live importer for FilesTab/CodeEditor, would put the stack back in the boot.
 *
 * WHAT THIS DOES NOT PROVE: that the editor paints once the chunk lands, with the
 * theme colours (a screen is needed). The built-copy check — initial chunk without
 * CodeMirror, the lazy chunk present and referenced — goes with the commit.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src/renderer/src');
const WEBHOOKS = 'src/renderer/src/components/triggers/WebhooksSection.tsx';
const JSON_EDITOR = 'src/renderer/src/components/triggers/JsonEditor.tsx';
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(e.name) ? [p] : [];
  });
}
/** Static VALUE imports (not `import type`, not `import(`), as [file, specifier]. */
function staticImports() {
  const re = /^\s*import\s+(?!type\b)[^;]*?\bfrom\s+['"]([^'"]+)['"]/gm;
  const out = [];
  for (const f of walk(RENDERER)) {
    const src = fs.readFileSync(f, 'utf8');
    // Forward-slash (t-2154): path.relative() uses the OS separator, but every caller here
    // compares against forward-slash literals (the repo's own import-path convention).
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    for (let m; (m = re.exec(src));) out.push([rel, m[1]]);
  }
  return out;
}
const isCodeMirror = (s) => s === '@uiw/react-codemirror' || s.startsWith('@codemirror/') || s.startsWith('@lezer/');

test('nothing imports JsonEditor statically', () => {
  const all = staticImports();
  assert.ok(all.length > 500, `only ${all.length} imports found — the walk is broken`);
  const hits = all.filter(([, s]) => /(^|\/)JsonEditor$/.test(s));
  assert.deepEqual(hits, [], 'a static import of JsonEditor puts CodeMirror back in the initial chunk');
});

test('CodeMirror is imported only by JsonEditor and by the unreachable CodeEditor', () => {
  const importers = [...new Set(staticImports().filter(([, s]) => isCodeMirror(s)).map(([f]) => f))].sort();
  assert.deepEqual(importers, [
    'src/renderer/src/components/CodeEditor.tsx',
    'src/renderer/src/components/triggers/JsonEditor.tsx'
  ], 'a new CodeMirror importer — make it lazy too, or the stack rides the boot again');
});

test('CodeEditor stays unreachable: its only importer is FilesTab, and nothing imports FilesTab', () => {
  const all = staticImports();
  const codeEditorImporters = all.filter(([, s]) => /(^|\/)CodeEditor$/.test(s)).map(([f]) => f);
  assert.deepEqual(codeEditorImporters, ['src/renderer/src/components/FilesTab.tsx']);
  assert.deepEqual(all.filter(([, s]) => /(^|\/)FilesTab$/.test(s)), [],
    'FilesTab gained an importer: CodeEditor (and CodeMirror) is now reachable — lazy it first');
  // Kept, not deleted.
  for (const f of ['src/renderer/src/components/CodeEditor.tsx', 'src/renderer/src/components/FilesTab.tsx', JSON_EDITOR]) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} was removed`);
  }
});

test('WebhooksSection loads it with React.lazy inside a Suspense whose box matches the editor', () => {
  const src = read(WEBHOOKS);
  assert.match(src, /const JsonEditor = lazy\(\(\) => import\('\.\/JsonEditor'\)\.then\(\(m\) => \(\{ default: m\.JsonEditor \}\)\)\);/);
  assert.match(src, /<Suspense fallback=\{JSON_EDITOR_FALLBACK\}>\s*<JsonEditor value=\{schemaText\}/);
  // Mounted only on the "edit schema" gesture, so the fallback can never show at boot.
  assert.match(src, /\{schemaOpen && \(\s*<>\s*<Suspense/);
  // The fallback box is the editor's own height, so nothing jumps when it lands.
  const editorH = read(JSON_EDITOR).match(/height="(\d+)px"/)[1];
  assert.match(src, new RegExp(`JSON_EDITOR_FALLBACK = \\(\\s*<div style=\\{\\{ height: ${editorH},`));
  assert.match(read(JSON_EDITOR), /export function JsonEditor\(/, 'the named export the lazy import maps to');
});
