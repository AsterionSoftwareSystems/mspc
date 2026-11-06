'use strict';

// t-2122 (677 blocker): t552b's headless preflight gave a REAL Electron launch 12s to print `READY pty=`. That is
// a launch budget, not a hang detector, and 12s was crossed by load alone: measured on this box (8 cores), ~4s
// idle, 11-13.5s with 16 busy loops, 17-22s with 32, never a hang. In the full heavy suite (k2112 gate) it timed
// out, and with T2063_REQUIRE_HEADLESS=1 that is a red for a working recipe. The fix is ONE shared budget,
// ELECTRON_PROBE_MS, used by every real-Electron preflight caller. These pins keep it that way.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ELECTRON_PROBE_MS } = require('./fixtures/t2063-headless-preflight.cjs');

const TEST_DIR = __dirname;
const callers = fs.readdirSync(TEST_DIR)
  .filter((f) => f.endsWith('.electron.test.cjs'))
  .map((f) => ({ f, src: fs.readFileSync(path.join(TEST_DIR, f), 'utf8') }))
  .filter(({ src }) => /\bheadlessWorks(Once)?\s*\(/.test(src));

test('t-2122: the shared real-Electron probe budget is a launch budget (>= 60s), not the 12s that load alone crossed', () => {
  assert.strictEqual(typeof ELECTRON_PROBE_MS, 'number');
  assert.ok(ELECTRON_PROBE_MS >= 60_000, `ELECTRON_PROBE_MS=${ELECTRON_PROBE_MS}: under load a healthy launch measured 17-22s; keep >= 60s`);
});

test('t-2122: there ARE real-Electron preflight callers to check (t552b and t570) — an empty list would pass vacuously', () => {
  const names = callers.map((c) => c.f);
  for (const f of ['t552b-sigterm.electron.test.cjs', 't570-window-guard.electron.test.cjs']) {
    assert.ok(names.includes(f), `${f} no longer calls headlessWorks/headlessWorksOnce; found: ${names.join(', ')}`);
  }
});

test('t-2122: every real-Electron preflight caller uses ELECTRON_PROBE_MS, never its own literal probeMs', () => {
  for (const { f, src } of callers) {
    const literal = src.match(/probeMs\s*:\s*[\d_]+/);
    assert.strictEqual(literal, null, `${f}: a literal ${literal && literal[0]} — use ELECTRON_PROBE_MS (t-2122)`);
    assert.match(src, /probeMs\s*:\s*ELECTRON_PROBE_MS\b/, `${f}: its preflight must pass probeMs: ELECTRON_PROBE_MS`);
  }
});

// A large budget is only free if an early READY really ends the probe: its probeMs timer must not outlive it. Run in
// a CHILD process, because only process exit shows a leaked timer (the test runner's own handles would hide it).
// 'late-print' prints READY after 1.5s: past the probe's first 400ms window, so the probeMs timer IS armed (a READY
// inside that window never arms it, and a leak would go unseen: the first cut of this pin survived its mutant that way).
test('t-2122: a probe that sees READY early leaves no timer behind, so a 60s budget does not keep its process alive', () => {
  const { spawnSync } = require('node:child_process');
  const pf = path.join(__dirname, 'fixtures', 't2063-headless-preflight.cjs');
  const probe = path.join(__dirname, 'fixtures', 't2063-preflight-probe.cjs');
  const code = `require(${JSON.stringify(pf)}).headlessWorks(process.execPath, [${JSON.stringify(probe)}, 'late-print'],` +
    ` { probeMs: 60000, readyPattern: /PROBE-READY/ }).then((r) => console.log('OK=' + r.ok));`;
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 45_000, env: { ...process.env, T2063_REQUIRE_HEADLESS: '' } });
  const ms = Date.now() - t0;
  assert.match(r.stdout, /OK=true/, `the probe itself must succeed; stdout=${r.stdout} stderr=${r.stderr}`);
  assert.ok(r.signal === null && ms < 30_000, `the process stayed alive ${ms}ms after an early READY (signal=${r.signal}) — a probe timer leaked (t-2122)`);
});
