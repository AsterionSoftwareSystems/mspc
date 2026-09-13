'use strict';

/**
 * t-556d follow-up (Jim's review of d705e34 + d377a16): the drop-by-origin in
 * rendererConsole.ts assumes the voice-sdk-* chunks hold ONLY the SDK. The build now fails
 * if app source ever lands in one (voiceSdkChunkGuard in electron.vite.config.ts), and the
 * config says why next to chunkFileNames.
 *
 * NOT PROVEN here: the guard firing inside a real build (the pipeline's real build proves
 * the other half: today's app builds with the guard on, so it has no false positive).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const raw = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const code = (p) => raw(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const V = loadTs('src/shared/voiceSdkChunk.ts');

const NM = '/repo/node_modules';
const SRC = '/repo/src/renderer/src';

test('app source inside a voice-sdk chunk is reported', () => {
  const bad = V.voiceSdkChunkIntruders([
    { fileName: 'assets/voice-sdk-B1xQ9a.js', moduleIds: [`${NM}/@openai/agents-core/dist/handoff.mjs`, `${SRC}/realtime/session.ts`] }
  ]);
  assert.deepEqual(bad, [`assets/voice-sdk-B1xQ9a.js: ${SRC}/realtime/session.ts`]);
});

test('SDK code, its node_modules deps and rollup virtual helpers are not app source', () => {
  assert.deepEqual(V.voiceSdkChunkIntruders([
    { fileName: 'assets/voice-sdk-B1xQ9a.js', moduleIds: [`${NM}/@openai/agents-realtime/dist/index.mjs`, `${NM}/zod/lib/index.mjs`, '\0commonjsHelpers.js', '\0vite/preload-helper.js'] },
    { fileName: 'assets/index-Cz81.js', moduleIds: [`${SRC}/App.tsx`] }
  ]), []);
});

test('the guard is on in the renderer build and fails it, and it reads the same SDK rule as chunkFileNames', () => {
  const cfg = code('electron.vite.config.ts');
  assert.match(cfg, /plugins: \[react\(\), voiceSdkChunkGuard\(\)\]/);
  assert.match(cfg, /const bad = voiceSdkChunkIntruders\(/);
  assert.match(cfg, /if \(bad\.length\) throw new Error\(/);
  assert.ok(cfg.includes(`chunk.moduleIds.some((id) => ${V.VOICE_SDK_MODULE.toString()}.test(id))`), 'one rule for naming and for the guard');
});

test('the config says the assumption next to chunkFileNames', () => {
  assert.match(raw('electron.vite.config.ts'), /voice-sdk-\* must hold ONLY @openai\/agents-\* code[^\n]*\n[^\n]*voiceSdkChunkGuard/);
});
