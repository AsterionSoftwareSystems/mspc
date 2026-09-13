'use strict';

/**
 * t-556d (god, from Jim's review of 559c867): DROP_TAGS covered two SDK phrases, but at least
 * five more voice-SDK log paths can carry dictated text (the strongest: agents-core
 * handoff.mjs 'Invalid JSON when parsing: ${inputJsonString}'). All of them go through
 * agents-core's getLogger (error/warn = console.error/warn), which cannot be injected. So the
 * SDK's lines are closed BY ORIGIN: the build names every chunk holding @openai/agents-*
 * voice-sdk-* (naming only, so the SDK stays lazy), and the forwarder drops any line whose sourceId is that chunk (or, in dev,
 * vite's @openai_agents-* pre-bundle), whatever it says. The app's own errors still pass.
 *
 * NOT PROVEN here: the built chunk's real name (the commit reports it from the built export).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const R = loadTs('src/main/rendererConsole.ts');

function forwarder() {
  const lines = [];
  const fwd = R.createConsoleForwarder((l) => lines.push(l), () => 1000, () => {});
  return { fwd, lines };
}
const SDK_PROD = 'file:///opt/app/resources/app.asar/out/renderer/assets/voice-sdk-B1xQ9a.js';

test('any line from the voice SDK chunk is dropped, whatever it says (the handoff JSON included)', () => {
  const f = forwarder();
  f.fwd('error', 'Invalid JSON when parsing: {"to":"pam","text":"dictated secret"} for Handoff', SDK_PROD);
  f.fwd('warning', 'Error in the realtime session: dictated secret', SDK_PROD);
  f.fwd('error', 'Something new the SDK logs one day: dictated secret', SDK_PROD);
  assert.deepEqual(f.lines, []);
});

test('in dev (vite pre-bundle) and from raw node_modules paths too', () => {
  const f = forwarder();
  f.fwd('error', 'dictated secret', 'http://localhost:5173/node_modules/.vite/deps/@openai_agents-realtime.js?v=3f2a');
  f.fwd('error', 'dictated secret', 'http://localhost:5173/node_modules/@openai/agents-core/dist/handoff.mjs');
  assert.deepEqual(f.lines, []);
});

test('the app\'s own errors still reach the log; a line with no source too', () => {
  const f = forwarder();
  f.fwd('error', 'a normal renderer error', 'file:///opt/app/resources/app.asar/out/renderer/assets/index-Cz81.js');
  f.fwd('warning', 'no source', undefined);
  assert.deepEqual(f.lines, ['[renderer:error] a normal renderer error (index-Cz81.js)', '[renderer:warning] no source']);
  assert.ok(!f.lines.join('\n').includes('dictated secret'));
});

test('the build names the SDK chunk voice-sdk, and the forwarder matches that name (pins)', () => {
  const cfg = code('electron.vite.config.ts');
  assert.match(cfg, /chunkFileNames: \(chunk: \{ moduleIds: string\[\] \}\) => \(chunk\.moduleIds\.some\(\(id\) => \/\[\\\\\/\]node_modules\[\\\\\/\]@openai\[\\\\\/\]agents-\/\.test\(id\)\) \? 'assets\/voice-sdk-\[hash\]\.js' : 'assets\/\[name\]-\[hash\]\.js'\)/);
  // manualChunks moved vite's preload helper into the SDK chunk: index imported and preloaded it at boot (t-385).
  assert.ok(!/manualChunks/.test(cfg), 'no manualChunks: it made the voice SDK load at boot');
  assert.ok(R.SDK_SOURCE.test('assets/voice-sdk-B1xQ9a.js'), 'rollup names it [name]-[hash].js');
  assert.ok(!R.SDK_SOURCE.test('assets/index-Cz81.js'));
  assert.match(code('src/main/rendererConsole.ts'), /if \(source && SDK_SOURCE\.test\(String\(source\)\)\) return;/);
});
