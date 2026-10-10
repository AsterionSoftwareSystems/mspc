'use strict';

/**
 * t-2016 (Steady Monitor BUG 1, cut b): a start failure is VISIBLE.
 *
 * Two seams, two halves:
 *  (a) PtyManager keeps the dead PTY's last output: onExit used to delete the
 *      session before the exit handler ran, so tail(id) read '' exactly when a
 *      failed-start card wanted it. The tail is now snapshotted pre-delete and
 *      exposed read-once via exitTail() — proven behaviorally below with the
 *      real PtyManager and a stubbed node-pty (t597's harness).
 *  (b) The natural-exit teardown hands the failed-start path the exit code and
 *      those last lines: the log.jsonl entry and the degraded card carry them
 *      (pinned at the seams; the quitGuard decision itself is t-751's, whose
 *      pins this file leaves alone except the card-text one it extends).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

// ---- (a) behavioral: the exit tail survives the session ----

const FAKE_PID_BASE = 4_300_000; // > pid_max: no fake pid can ever name a real process
const spawned = [];
require.cache[require.resolve('node-pty')] = { id: 'node-pty', filename: require.resolve('node-pty'), loaded: true,
  exports: { spawn(file, args, opts) {
    const f = { file, args, opts, pid: FAKE_PID_BASE + spawned.length, killed: 0, dataCb: null, exitCb: null, cols: 100, rows: 30 };
    f.onData = (cb) => { f.dataCb = cb; }; f.onExit = (cb) => { f.exitCb = cb; };
    f.write = () => {}; f.resize = () => {}; f.kill = () => { f.killed++; };
    spawned.push(f); return f;
  } } };

const O = loadTs('src/main/oomScope.ts');
O.raiseOomScoreAdj = () => {}; // no /proc writes for fake pids
const { PtyManager } = loadTs('src/main/pty.ts');

test('(a) a natural exit leaves the PTY\'s last output readable ONCE, after the session is gone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2016-'));
  const mgr = new PtyManager();
  mgr['scopes'] = { attach: () => null };
  const exits = [];
  mgr.setExitHandler((id, exitCode) => exits.push([id, exitCode]));
  try {
    const r = mgr.spawn({ id: 'probe', command: '/bin/sh', args: [], cwd: dir });
    assert.deepEqual(r, { ok: true });
    const [proc] = spawned;
    proc.dataCb('claude: command not found\r\n');
    proc.exitCb({ exitCode: 1, signal: 0 });
    assert.equal(mgr.sessions.has('probe'), false, 'the session is deleted on exit, as before');
    assert.deepEqual(exits, [['probe', 1]], 'the exit handler still fires with the exit code');
    assert.equal(mgr.exitTail('probe'), 'claude: command not found\r\n', 'the tail OUTLIVES the session');
    assert.equal(mgr.exitTail('probe'), undefined, 'read-once: a second read finds nothing');
    assert.equal(mgr.exitTail('never-existed'), undefined);
  } finally {
    try { mgr.kill('probe'); } catch { /* already gone */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('(a) the tail snapshot is taken BEFORE sessions.delete, bounded FIFO backstop (pin)', () => {
  const pty = code('src/main/pty.ts');
  assert.match(pty, /this\.exitTails\.set\(opts\.id, session\.tail\.slice\(-SCREEN_TAIL_CHARS\)\);\s*\n?\s*this\.sessions\.delete\(opts\.id\);/);
  assert.match(pty, /exitTail\(id: string\): string \| undefined \{\s*const t = this\.exitTails\.get\(id\);\s*this\.exitTails\.delete\(id\);\s*return t;\s*\}/);
  assert.match(pty, /EXIT_TAILS_CAP = 50;/, 'an exit whose tail is never read cannot grow the map without end');
  assert.match(pty, /this\.exitTails\.size >= PtyManager\.EXIT_TAILS_CAP[\s\S]{0,300}?this\.exitTails\.set\(/);
});

// ---- (b) pins: the failed-start path carries the death details ----

test('(b) the natural-exit teardown receives the exit code and the dead PTY\'s tail (pin)', () => {
  const idx = code('src/main/index.ts');
  assert.match(idx, /function teardownPty\(id: string, opts: \{ naturalExit\?: boolean; exitCode\?: number; exitOutput\?: string \} = \{\}\)/);
  assert.match(idx, /teardownPty\(id, \{ naturalExit: true, exitCode, exitOutput: ptyManager\.exitTail\(id\) \?\? '' \}\);/);
});

test('(b) the failed-start log entry and card carry the exit code and last lines (pin)', () => {
  const idx = code('src/main/index.ts');
  const fs0 = idx.slice(idx.indexOf('failedStart: (a, ageMs) =>'));
  const body = fs0.slice(0, fs0.indexOf('}, spawnedAt'));
  assert.match(body, /hive\.markDisconnected\(\[a\]\)/);
  assert.match(body, /lastOutputLines\(opts\.exitOutput \?\? '', FAILED_START_OUTPUT_LINES\)/);
  assert.match(body, /hive\.appendLog\(\{ kind: 'failed-start', agentId: a, ptyId: id, ageMs, exitCode: typeof opts\.exitCode === 'number' \? opts\.exitCode : null, lastLines \}\)/);
  assert.match(body, /const base = mainT\('mainUi\.failedStart', \{ name, seconds: Math\.round\(ageMs \/ 1000\) \}\)/);
  assert.match(body, /if \(typeof opts\.exitCode === 'number'\) parts\.push\(mainT\('mainUi\.failedStartExit', \{ exitCode: opts\.exitCode \}\)\)/);
  assert.match(body, /if \(lastLines\) parts\.push\(mainT\('mainUi\.failedStartOutput', \{ lines: lastLines \}\)\)/);
  assert.match(body, /hive\.markDegraded\(\{ agentId: a, name, reason: 'failed-start', message: parts\.join\('\\n'\) \}\)/);
  assert.doesNotMatch(body, /setArchived/);
});

test('(b) the preflight marks an engine-cli-missing card before any spawn path (pin)', () => {
  const idx = code('src/main/index.ts');
  const at = idx.indexOf('planMissingCliMessage({ bin, provider, platform: process.platform, nodeUsable: npmAvailable() })');
  assert.ok(at > 0, 'the preflight plan call exists');
  const block = idx.slice(Math.max(0, at - 1200), at);
  // Kelly N3: gated on opts.hive?.id — the clear runs under the same condition, so a
  // hive-less spawn must never leave a never-cleared card keyed by the PTY id.
  // t-2029: also excludes a broken npm shim (brokenShim) — that CLI isn't "missing",
  // it resolved to something CreateProcess can't run, and gets its own card instead.
  assert.match(block, /if \(opts\.hive\?\.id && !ptyManager\.isCommandAvailable\(bin\) && !ptyManager\.commandBlockedAt\(bin\) && !brokenShim\) \{/);
  // Kelly N2: the card is keyed by the hive agent id — a PTY-id keying would land on
  // no agent card and never clear, with the suite green (her K3 mutant survived v1).
  assert.match(block, /const agentId = opts\.hive\?\.id \?\? opts\.id;/);
  // Kelly N1: the npm probe is lazy + memoized, so a spawn whose CLI is present never
  // pays the synchronous `node --version` it costs.
  assert.match(block, /let npmAvailableMemo: boolean \| null = null;/);
  assert.match(block, /nodeIsUsable\(detectNodeVersion\(ptyManager\.commandPath\('node'\)\)\)/);
  assert.match(idx.slice(at, at + 600), /hive\.markDegraded\(\{ agentId, name, reason: 'engine-cli-missing', message: missingCliCard\(mainT, plan\) \}\)/);
  // The preflight sits BEFORE the auto-install short-circuit, so the noAutoInstall
  // relaunch path (spawn → die → failed-start) is covered too.
  assert.ok(at < idx.indexOf('if (!opts.noAutoInstall && !ptyManager.isCommandAvailable(bin)'));
});

test('(b) a spawn that got past the preflight clears the missing-CLI card (pin)', () => {
  const idx = code('src/main/index.ts');
  assert.match(idx, /try \{ if \(hive\.clearFailedStart\(opts\.hive\.id\)\) liveWebContents\(\)\?\.send\('hive:degraded', \{ agentId: opts\.hive\.id, cleared: true \}\); \} catch \{\s*\}\s*try \{ if \(hive\.clearEngineCliMissing\(opts\.hive\.id\)\) liveWebContents\(\)\?\.send\('hive:degraded', \{ agentId: opts\.hive\.id, cleared: true \}\); \} catch/);
  const hive = code('src/main/hive.ts');
  assert.match(hive, /clearEngineCliMissing\(agentId: string\): boolean \{\s*if \(this\.degraded\.get\(agentId\)\?\.reason !== 'engine-cli-missing'\) return false;\s*this\.degraded\.delete\(agentId\);\s*return true;\s*\}/);
});

test('(b) the new card strings exist in every locale with their interpolation vars', () => {
  for (const loc of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, `src/renderer/src/i18n/locales/${loc}.json`), 'utf8'));
    assert.ok(j.mainUi.failedStartExit.includes('{{exitCode}}'), `${loc}: failedStartExit`);
    assert.ok(j.mainUi.failedStartOutput.includes('{{lines}}'), `${loc}: failedStartOutput`);
    assert.ok(j.mainUi.engineCliMissingHeader.includes('{{cli}}') && j.mainUi.engineCliMissingHeader.includes('{{label}}'), `${loc}: engineCliMissingHeader`);
    assert.ok(j.mainUi.engineCliMissingLogin.includes('{{command}}'), `${loc}: engineCliMissingLogin`);
  }
});
