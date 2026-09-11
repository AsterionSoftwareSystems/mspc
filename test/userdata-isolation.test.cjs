'use strict';

/**
 * Config isolation pins (t-377). Two invariants anyone can break without
 * noticing, each with a real blast radius:
 *
 * 1. `app.setName('msp-company')` must run BEFORE ready and BEFORE any
 *    app.getPath('userData') — it is the single knob that keeps this fork out
 *    of the running upstream app's config dir (~/.config/munder-difflin, where
 *    autoUpdate:false lives). The shipped package.json has no `productName`,
 *    so without this call app.name falls back to 'munder-difflin' in dev AND
 *    packaged. Checked against the COMPILED main bundle (same doctrine as
 *    packed-closure: src/ can lie, out/ is what ships) — both presence and
 *    ORDER, because a setName after the first getPath still "exists" while
 *    isolating nothing.
 *
 * 2. The onboarding wizard's pre-filled hive home must NOT be upstream's
 *    ~/HarnessAgents: on a machine where the upstream app runs, that IS the
 *    live hive, and a fork whose welcome screen pre-fills it undoes its own
 *    isolation the moment someone presses Finish. Pinned in the SOURCE (the
 *    renderer bundle also carries the locale prose that legitimately mentions
 *    ~/HarnessAgents as an example, so only the source pin can distinguish
 *    the functional default from the prose).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

const ROOT = join(__dirname, '..');

test('main sets the isolated app name before ready and before any userData use', () => {
  const bundlePath = join(ROOT, 'out/main/index.js');
  assert.ok(
    existsSync(bundlePath),
    'out/main/index.js is missing — run `npm run build` first; this pin measures the compiled bundle'
  );
  const src = readFileSync(bundlePath, 'utf8');

  const setName = src.search(/\.setName\(["']msp-company["']\)/);
  assert.notEqual(setName, -1, "the compiled main bundle must call setName('msp-company') — without it the fork shares ~/.config/munder-difflin with the running upstream app");

  // Both statements are top-level in the same entry module, and rollup keeps a
  // module's statement order — so text order IS execution order for this pair.
  // (Text order proves nothing across modules: imported code is emitted BEFORE
  // the entry's statements, which is why there is no naive "setName before the
  // first getPath text match" assertion here — the first text match lives
  // inside a function definition that only runs later. The module-scope hazard
  // is covered by the source-level test below instead.)
  const ready = src.search(/\.whenReady\(/);
  assert.ok(ready !== -1 && setName < ready, 'setName must appear BEFORE whenReady in the bundle — after ready it renames nothing that matters');
});

test("no main module reads getPath('userData') at module scope (it would run before setName)", () => {
  // Imports evaluate before the entry's top-level statements, so a module-scope
  // `app.getPath('userData')` anywhere in src/main would resolve the OLD name
  // no matter how early index.ts calls setName. Every current use sits inside a
  // function body (measured for t-377); this pins that shape. Heuristic: a
  // module-scope use is a column-0 statement — every legitimate in-function use
  // is indented.
  const mainDir = join(ROOT, 'src/main');
  const offenders = [];
  for (const f of readdirSync(mainDir).filter((n) => n.endsWith('.ts'))) {
    const lines = readFileSync(join(mainDir, f), 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (line.includes("getPath('userData')") && !/^[\s*/]/.test(line)) {
        offenders.push(`${f}:${i + 1}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `module-scope getPath('userData') would run BEFORE setName and touch the upstream config dir: ${offenders.join(', ')}`);
});

test('the onboarding wizard does not pre-fill the live hive folder', () => {
  const src = readFileSync(join(ROOT, 'src/renderer/src/components/OnboardingWizard.tsx'), 'utf8');
  assert.match(src, /setHome\('~\/MSPCAgents'\)/, 'the wizard must pre-fill the fork-own folder (~/MSPCAgents)');
  assert.doesNotMatch(src, /setHome\('~\/HarnessAgents'\)/, "the wizard must never pre-fill ~/HarnessAgents — on this fork's target machine that is the LIVE hive, and accepting the default would undo the config isolation");

  // …and the compiled renderer actually ships the new default — in the ENTRY chunk,
  // the one out/renderer/index.html loads. Not "the first index-*.js": since the
  // voice SDK became a lazy chunk (t-385) Vite emits a second index-<hash>.js (the
  // OpenAI realtime SDK), and which one sorts first depends on the content hashes —
  // so the old pick passed or failed per build with no change to the wizard (t-483).
  const assets = join(ROOT, 'out/renderer/assets');
  assert.ok(existsSync(assets), 'out/renderer/assets is missing — run `npm run build` first');
  const html = readFileSync(join(ROOT, 'out/renderer/index.html'), 'utf8');
  const entry = (html.match(/<script[^>]*type="module"[^>]*src="\.\/assets\/([^"]+\.js)"/) || [])[1];
  assert.ok(entry && existsSync(join(assets, entry)), 'out/renderer/index.html names no entry script under assets/');
  assert.ok(
    readFileSync(join(assets, entry), 'utf8').includes('~/MSPCAgents'),
    `the renderer entry chunk (${entry}) does not carry the ~/MSPCAgents default — stale out/? rebuild`
  );
});
