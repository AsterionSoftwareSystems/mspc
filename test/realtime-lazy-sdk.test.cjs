'use strict';

/**
 * THE VOICE SDK LOADS WHEN THE VOICE TOGGLE IS ARMED, NOT AT EVERY BOOT. (t-385)
 *
 * @openai/agents-realtime (+ agents-core + ws, ~1.1 MB) reached the initial chunk
 * through one chain: App → AgentCard / FullscreenTerminal → RealtimeMichaelToggle
 * → realtime/session.ts, which imported the SDK — and tools.ts / actions.ts,
 * which call its `tool()` — at the top of the module. The feature starts OFF.
 * Now session.ts keeps only `import type` of the SDK and loads the SDK plus the
 * two tool modules with import() inside connect(): the toggle, the hook and the
 * indicator stay eager and look the same; the SDK arrives on the first connect.
 *
 * A lazy boundary is only as good as its WEAKEST importer: one static value
 * import anywhere in the renderer pulls the whole package back in. So this test
 * walks every renderer source file, not only session.ts.
 *
 * WHAT THIS DOES NOT PROVE: that a live connect works (mint, mic, WebRTC — none
 * of it runs here). Source text is pinned, which is weaker than running it; the
 * built-copy check (initial chunk without the SDK markers, the lazy chunk
 * present and referenced) is reported with the commit, not re-run here, because
 * a build does not belong in the unit suite.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src/renderer/src');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const SESSION = 'src/renderer/src/realtime/session.ts';

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(e.name) ? [p] : [];
  });
}

/** Static VALUE imports (not `import type`, not `import(`) of a specifier. */
function staticValueImports(src, spec) {
  const re = /^\s*import\s+(?!type\b)[^;]*?\bfrom\s+['"]([^'"]+)['"]/gm;
  const hits = [];
  for (let m; (m = re.exec(src));) if (spec(m[1])) hits.push(m[0].trim());
  return hits;
}

const isLazyTarget = (s) =>
  s === '@openai/agents-realtime' || s.startsWith('@openai/agents') ||
  /(^|\/)realtime\/(tools|actions)$/.test(s) || s === './tools' || s === './actions';

test('no renderer file statically imports the SDK or the two tool modules built on it', () => {
  const files = walk(RENDERER);
  assert.ok(files.length > 100, `walked only ${files.length} files — the walk is broken`);
  const offenders = [];
  for (const f of files) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    const src = fs.readFileSync(f, 'utf8');
    // tools.ts/actions.ts import `tool` from the SDK themselves; that is fine as
    // long as nothing loads THEM statically — they are lazy along with the SDK.
    if (/realtime\/(tools|actions)\.ts$/.test(rel)) continue;
    for (const hit of staticValueImports(src, (s) => {
      // "./tools" / "./actions" only mean the realtime ones from inside realtime/.
      if ((s === './tools' || s === './actions') && !rel.includes('/realtime/')) return false;
      return isLazyTarget(s);
    })) offenders.push(`${rel}: ${hit}`);
  }
  assert.deepEqual(offenders, [], 'a static value import pulls the voice SDK back into the initial chunk');
});

test('session.ts keeps the type, and loads SDK + tools with import() inside connect()', () => {
  const src = read(SESSION);
  assert.match(src, /^import type \{ RealtimeSession \} from '@openai\/agents-realtime';$/m);
  for (const spec of ["'@openai/agents-realtime'", "'./tools'", "'./actions'"]) {
    assert.ok(src.includes(`import(${spec})`), `import(${spec}) missing`);
  }
  const connect = src.slice(src.indexOf('export async function connect'), src.indexOf('export function disconnect'));
  assert.ok(connect.length > 500, 'connect() not found — the slice is broken');
  assert.match(connect, /const voiceModules = loadVoiceModules\(\);/, 'the load starts in connect()');
  assert.match(connect, /\] = await voiceModules;/, 'and is awaited in connect()');
  // Awaited inside the try, before first use: a failed chunk load is a connect error.
  const tryAt = connect.indexOf('try {'), awaitAt = connect.indexOf('] = await voiceModules;');
  assert.ok(tryAt > 0 && tryAt < awaitAt, 'awaited inside the try');
  assert.ok(awaitAt < connect.indexOf('new OpenAIRealtimeWebRTC('), 'awaited before the first SDK use');
});

test('once armed it builds exactly what it built before', () => {
  const connect = read(SESSION).slice(read(SESSION).indexOf('export async function connect'));
  assert.match(connect, /new OpenAIRealtimeWebRTC\(\{ mediaStream: stream, audioElement: audioEl \}\)/);
  assert.match(connect, /tools: \[\.\.\.realtimeReadTools\(\), \.\.\.realtimeActionTools\(\)\]/);
  assert.match(connect, /new RealtimeSession\(agent, \{/);
  assert.match(connect, /await realtimeSessionSummary\(\)\.catch\(\(\) => ''\)/);
});

test('every lazily imported name still exists where the import points', () => {
  const sdk = require.resolve('@openai/agents-realtime', { paths: [ROOT] });
  assert.ok(fs.existsSync(sdk), 'the SDK specifier does not resolve');
  const sdkMod = require(sdk);
  for (const n of ['RealtimeAgent', 'RealtimeSession', 'OpenAIRealtimeWebRTC', 'tool']) {
    assert.equal(typeof sdkMod[n], 'function', `@openai/agents-realtime has no ${n}`);
  }
  assert.match(read('src/renderer/src/realtime/tools.ts'), /export function realtimeReadTools\(/);
  assert.match(read('src/renderer/src/realtime/tools.ts'), /export async function realtimeSessionSummary\(/);
  assert.match(read('src/renderer/src/realtime/actions.ts'), /export function realtimeActionTools\(/);
});
