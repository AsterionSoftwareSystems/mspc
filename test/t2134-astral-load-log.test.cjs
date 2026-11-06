'use strict';

/**
 * t-2134 (Kelly N10/N11 from the t-2131 gate): loadAstral's diagnostics. Every load prints ONE
 * '[scm] astral module=<path> watchDir=<d|-> coreDir=<d|-> ASTRAL_NATIVE=<v|-> ASTRAL_WATCH=<v|->' console line and
 * logs ONE {event:'astral-load'} with the same facts. That line is what showed, on the human's Windows PC (0.4.679),
 * that ASTRAL ran with ASTRAL_NATIVE=off. The event's place in select()'s log is pinned by t2033; this pins the content
 * of both. A module path that does not resolve still logs first (the line is written before the import).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { loadAstral } = loadTs('src/main/scm/select.ts');
const MISSING = path.join(__dirname, 'no-such-astral-module-t2134.mjs');

async function capture(env, args) {
  const saved = { ASTRAL_NATIVE: process.env.ASTRAL_NATIVE, ASTRAL_WATCH: process.env.ASTRAL_WATCH };
  for (const k of Object.keys(saved)) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  const lines = [];
  const orig = console.log;
  console.log = (...a) => { lines.push(a.join(' ')); };
  const events = [];
  let result;
  try {
    result = await loadAstral(MISSING, '/tmp/t2134-store', args.watch, (e) => events.push(e), args.core);
  } finally {
    console.log = orig;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  return { result, lines: lines.filter((l) => l.startsWith('[scm] astral ')), events: events.filter((e) => e.event === 'astral-load') };
}

test('t-2134: with dirs and both switches set, one console line and one astral-load event carry exactly those values', async () => {
  const r = await capture({ ASTRAL_NATIVE: 'off', ASTRAL_WATCH: 'off' }, { watch: '/w/prebuilds', core: '/c/prebuilds' });
  assert.equal(r.result, null, 'an unresolvable module still returns null');
  assert.deepEqual(r.lines, [`[scm] astral module=${MISSING} watchDir=/w/prebuilds coreDir=/c/prebuilds ASTRAL_NATIVE=off ASTRAL_WATCH=off`]);
  assert.equal(r.events.length, 1);
  assert.deepEqual(r.events[0], { event: 'astral-load', module: MISSING, watchDir: '/w/prebuilds', coreDir: '/c/prebuilds', ASTRAL_NATIVE: 'off', ASTRAL_WATCH: 'off' });
});

test('t-2134: with nothing set, the line shows "-" and the event null (never undefined, never a stale value)', async () => {
  const r = await capture({}, { watch: undefined, core: undefined });
  assert.deepEqual(r.lines, [`[scm] astral module=${MISSING} watchDir=- coreDir=- ASTRAL_NATIVE=- ASTRAL_WATCH=-`]);
  assert.deepEqual(r.events, [{ event: 'astral-load', module: MISSING, watchDir: null, coreDir: null, ASTRAL_NATIVE: null, ASTRAL_WATCH: null }]);
});

test('t-2134: a throwing log callback never breaks the load (best-effort diagnostic)', async () => {
  const orig = console.log; console.log = () => {};
  try {
    const r = await loadAstral(MISSING, '/tmp/t2134-store', undefined, () => { throw new Error('log sink down'); }, undefined);
    assert.equal(r, null);
  } finally { console.log = orig; }
});

test('t-2134: the two switches are reported independently (ASTRAL_NATIVE=off with the watcher unset, and the reverse)', async () => {
  const a = await capture({ ASTRAL_NATIVE: 'off' }, { watch: undefined, core: '/c' });
  assert.deepEqual(a.lines, [`[scm] astral module=${MISSING} watchDir=- coreDir=/c ASTRAL_NATIVE=off ASTRAL_WATCH=-`]);
  assert.equal(a.events[0].ASTRAL_NATIVE, 'off');
  assert.equal(a.events[0].ASTRAL_WATCH, null);
  const b = await capture({ ASTRAL_WATCH: 'off' }, { watch: '/w', core: undefined });
  assert.deepEqual(b.lines, [`[scm] astral module=${MISSING} watchDir=/w coreDir=- ASTRAL_NATIVE=- ASTRAL_WATCH=off`]);
  assert.equal(b.events[0].ASTRAL_NATIVE, null);
  assert.equal(b.events[0].ASTRAL_WATCH, 'off');
  assert.equal(b.events[0].watchDir, '/w');
  assert.equal(b.events[0].coreDir, null);
});
