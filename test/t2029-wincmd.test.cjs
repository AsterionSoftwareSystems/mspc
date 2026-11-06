'use strict';

/**
 * t-2029 — Windows: claude.cmd missing after a half-finished npm update (t-2028, Jim).
 *
 * Root cause (research/munder-difflin/t-2028-jim.md): claude-code's own auto-updater fires
 * every ~30 min from every LIVE claude session. On Windows, one agent's updater can hit EBUSY
 * against another agent's `claude.exe` still in use, leaving npm's global shim half-written:
 * the extensionless POSIX sh shim (`%APPDATA%\npm\claude`) exists, but the real `claude.cmd`
 * sibling CreateProcess would actually run never got written. winCandidates used to accept
 * that extensionless file as a valid candidate — "found: true" — so the preflight never fired
 * and spawn() died with "not recognized as a command", silently (failed-start).
 *
 * Fix, in order:
 *  (a) winPath.ts: winCandidates no longer offers the extensionless rung; a new
 *      detectBrokenShim names the broken file instead of accepting it, plus whether npm's own
 *      leftover temp file confirms an interrupted update.
 *  (c) hasHalfUpdateLeftover: the npm temp-file signal, via an optional readDir dep.
 *  (d) hive.ts: claude agents on Windows spawn with DISABLE_AUTOUPDATER=1 — prevention, not
 *      just detection.
 *  index.ts: a dedicated engine-cli-broken card, excluded from BOTH the missing-CLI card and
 *      the auto-install path (re-running the installer would reproduce the same EBUSY).
 *
 * House pattern: winPath.ts/pty.ts/hive.ts/enginePreflight.ts are all loadTs-loadable (no/few
 * electron deps, same as t-2017's predecessor file) — the actual logic is behaviorally
 * executed here, not source-pinned. Only index.ts's thin wiring (which files can't load
 * wholesale) is a source-text pin, same as t-2016/t-2017/t-2025's precedent.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { useDecoyHome } = require('./helpers/decoy-home.cjs');

const ROOT = path.join(__dirname, '..');
const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const electron = require.resolve('electron');
require.cache[electron] = {
  id: electron, filename: electron, loaded: true,
  exports: { Notification: class { show() {} static isSupported() { return false; } } }
};

const W = loadTs('src/main/winPath.ts');
const EP = loadTs('src/main/enginePreflight.ts');

/* ───────────── (a)/(c) winPath.ts — real detection, real failure case ───────────── */

const ENV = { APPDATA: 'C:\\Users\\u\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\u', PATH: 'C:\\Windows' };
const noop = { run: () => ({ status: 1, stdout: '' }), exists: () => false, env: { ...ENV } };

test('(a) THE CASE Jim measured: claude.cmd missing, the sh shim present → not found, brokenShim names it', () => {
  const files = new Set(['C:\\Users\\u\\AppData\\Roaming\\npm\\claude']); // shim only, no .cmd
  const deps = { ...noop, exists: (p) => files.has(p) };
  const r = W.resolveWinCommand('claude', deps);
  assert.equal(r.found, false, 'CreateProcess cannot run the sh shim: must not be reported as found');
  assert.equal(r.brokenShim, 'C:\\Users\\u\\AppData\\Roaming\\npm\\claude');
  assert.equal(r.halfUpdate, false, 'no leftover temp file supplied → not confirmed, just suspected');
});

test('(a) healthy state: claude.cmd present → found, no brokenShim', () => {
  const files = new Set(['C:\\Users\\u\\AppData\\Roaming\\npm\\claude', 'C:\\Users\\u\\AppData\\Roaming\\npm\\claude.cmd']);
  const deps = { ...noop, exists: (p) => files.has(p) };
  const r = W.resolveWinCommand('claude', deps);
  assert.deepEqual(r, { path: 'C:\\Users\\u\\AppData\\Roaming\\npm\\claude.cmd', found: true, refreshed: false });
  assert.equal(r.brokenShim, undefined, 'a healthy sibling must never be flagged broken');
});

test('(a) genuinely missing: no shim at all → not found, no brokenShim (a real "please install it" case)', () => {
  const r = W.resolveWinCommand('claude', { ...noop });
  assert.deepEqual(r, { path: 'claude', found: false, refreshed: false });
  assert.equal(r.brokenShim, undefined);
});

test('(a) the SAME broken-shim shape at the other rung: ~\\.claude\\local, not just %APPDATA%\\npm', () => {
  const files = new Set(['C:\\Users\\u\\.claude\\local\\claude']);
  const deps = { ...noop, exists: (p) => files.has(p) };
  const r = W.resolveWinCommand('claude', deps);
  assert.equal(r.found, false);
  assert.equal(r.brokenShim, 'C:\\Users\\u\\.claude\\local\\claude');
});

test('(a) Kelly T1 — a broken npm shim never shadows a VALID install found at a later candidate rung', () => {
  // Kelly (t-2029 gate review): detectBrokenShim must run AFTER the candidates loop,
  // never before it — otherwise a genuinely working install elsewhere (here, the
  // .local\bin rung) would be reported as broken/not-found just because npm's OWN
  // half-written shim also happens to exist.
  const files = new Set([
    'C:\\Users\\u\\AppData\\Roaming\\npm\\claude', // broken npm shim, no .cmd sibling
    'C:\\Users\\u\\.local\\bin\\claude.exe' // a perfectly valid install elsewhere
  ]);
  const r = W.resolveWinCommand('claude', { ...noop, exists: (p) => files.has(p) });
  assert.deepEqual(r, { path: 'C:\\Users\\u\\.local\\bin\\claude.exe', found: true, refreshed: false });
  assert.equal(r.brokenShim, undefined, 'a real hit at a later rung must win outright, not merely be preferred');
});

test('(a) winCandidates itself never offers an extensionless path (the bug: it used to)', () => {
  const list = W.winCandidates('claude', ENV);
  assert.ok(!list.includes('C:\\Users\\u\\AppData\\Roaming\\npm\\claude'), 'npm rung must be extension-only now');
  assert.ok(!list.includes('C:\\Users\\u\\.claude\\local\\claude'), '.claude\\local rung must be extension-only now');
  // ENV sets USERPROFILE but not LOCALAPPDATA, so the kimi-code/.local/bin rungs (which
  // always carry real extensions and were never part of this bug) are present too.
  assert.deepEqual(list, [
    'C:\\Users\\u\\AppData\\Roaming\\npm\\claude.cmd',
    'C:\\Users\\u\\.claude\\local\\claude.cmd',
    'C:\\Users\\u\\.kimi-code\\bin\\claude.exe',
    'C:\\Users\\u\\.kimi-code\\bin\\claude.cmd',
    'C:\\Users\\u\\.local\\bin\\claude.exe',
    'C:\\Users\\u\\.local\\bin\\claude.cmd'
  ]);
});

test('(c) hasHalfUpdateLeftover: npm\'s own temp file CONFIRMS the half-update when readDir sees it', () => {
  const files = new Set(['C:\\Users\\u\\AppData\\Roaming\\npm\\claude']);
  const deps = {
    ...noop,
    exists: (p) => files.has(p),
    readDir: (d) => (d === 'C:\\Users\\u\\AppData\\Roaming\\npm' ? ['.claude.cmd-p8xtNar9', 'other-package.cmd'] : [])
  };
  const r = W.resolveWinCommand('claude', deps);
  assert.equal(r.brokenShim, 'C:\\Users\\u\\AppData\\Roaming\\npm\\claude');
  assert.equal(r.halfUpdate, true);
});

test('(c) hasHalfUpdateLeftover: a DIFFERENT command\'s leftover does not false-positive', () => {
  const files = new Set(['C:\\Users\\u\\AppData\\Roaming\\npm\\claude']);
  const deps = {
    ...noop,
    exists: (p) => files.has(p),
    readDir: () => ['.kimi.cmd-abc123'] // someone else's half-update, not claude's
  };
  assert.equal(W.resolveWinCommand('claude', deps).halfUpdate, false);
});

test('(c) readDir is optional and never throws the detection: a throwing readDir degrades to halfUpdate:false', () => {
  const files = new Set(['C:\\Users\\u\\AppData\\Roaming\\npm\\claude']);
  const deps = { ...noop, exists: (p) => files.has(p), readDir: () => { throw new Error('ENOENT'); } };
  const r = W.resolveWinCommand('claude', deps);
  assert.equal(r.brokenShim, 'C:\\Users\\u\\AppData\\Roaming\\npm\\claude', 'detection itself must survive a bad readDir');
  assert.equal(r.halfUpdate, false);
});

/* ───────────── (b) PtyManager (pty.ts) — the real resolveCommand wiring ───────────── */

function asWin32(envOverrides, fn) {
  const desc = Object.getOwnPropertyDescriptor(process, 'platform');
  const saved = {};
  for (const k of Object.keys(envOverrides)) { saved[k] = process.env[k]; process.env[k] = envOverrides[k]; }
  Object.defineProperty(process, 'platform', { value: 'win32' });
  try { return fn(); } finally {
    Object.defineProperty(process, 'platform', desc);
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

// winPath.ts builds candidates with LITERAL backslashes (`${appData}\\npm\\${command}`),
// never node's path.join — so the fixture files must be created at backslash-joined
// paths too (same technique as t-2017's own PtyManager test). On Linux a backslash is
// just an ordinary filename character, so this creates real, findable files.
test('(b) PtyManager.commandBrokenShim: the real shim (a file on disk) is found broken on win32', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2029-'));
  try {
    const home = `${dir}\\h`;
    const appData = `${home}\\AppData\\Roaming`;
    fs.mkdirSync(`${appData}\\npm`, { recursive: true });
    fs.writeFileSync(`${appData}\\npm\\claude`, '#!/bin/sh\n'); // shim, no .cmd
    const { PtyManager } = loadTs('src/main/pty.ts');
    const env = { USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: `${dir}\\none` };
    const r = asWin32(env, () => new PtyManager().commandBrokenShim('claude'));
    assert.deepEqual(r, { path: `${appData}\\npm\\claude`, halfUpdate: false });
    assert.equal(asWin32(env, () => new PtyManager().isCommandAvailable('claude')), false, 'still not spawnable');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('(b) PtyManager.commandBrokenShim: null once the real .cmd sibling exists', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2029-'));
  try {
    const home = `${dir}\\h`;
    const appData = `${home}\\AppData\\Roaming`;
    fs.mkdirSync(`${appData}\\npm`, { recursive: true });
    fs.writeFileSync(`${appData}\\npm\\claude`, '#!/bin/sh\n');
    fs.writeFileSync(`${appData}\\npm\\claude.cmd`, '@echo off\n');
    const { PtyManager } = loadTs('src/main/pty.ts');
    const env = { USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: `${dir}\\none` };
    assert.equal(asWin32(env, () => new PtyManager().commandBrokenShim('claude')), null);
    assert.equal(asWin32(env, () => new PtyManager().isCommandAvailable('claude')), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('(b) PtyManager.commandBrokenShim: always null off Windows, even with the same broken files on disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2029-'));
  try {
    const home = `${dir}\\h`;
    fs.mkdirSync(`${home}\\.claude\\local`, { recursive: true });
    fs.writeFileSync(`${home}\\.claude\\local\\claude`, '#!/bin/sh\n');
    const { PtyManager } = loadTs('src/main/pty.ts');
    const saved = process.env.HOME;
    process.env.HOME = home;
    try { assert.equal(new PtyManager().commandBrokenShim('claude'), null, 'only win32\'s resolveCommandUncached branch ever sets brokenShim'); }
    finally { process.env.HOME = saved; }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/* ───────────── (d) hive.ts — DISABLE_AUTOUPDATER, Windows + claude only ───────────── */

const { HiveManager } = loadTs('src/main/hive.ts');

async function ensureAgentEnv(id, provider, platform) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2029hive-'));
  const decoy = useDecoyHome('t2029-home-'); // t-2112: a codex spawn writes under homedir()/.codex
  try {
    const hive = new HiveManager(() => home);
    const desc = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: platform });
    try {
      const inj = await hive.ensureAgent({ id, name: id, provider, cwd: home });
      return inj.env;
    } finally { Object.defineProperty(process, 'platform', desc); }
  } finally { decoy.restore(); fs.rmSync(home, { recursive: true, force: true }); }
}

test('(d) claude + win32 → DISABLE_AUTOUPDATER=1', async () => {
  const env = await ensureAgentEnv('jim-1', 'claude', 'win32');
  assert.equal(env.DISABLE_AUTOUPDATER, '1');
});

test('(d) claude + darwin/linux → DISABLE_AUTOUPDATER is absent (Windows-only, deliberately)', async () => {
  for (const platform of ['darwin', 'linux']) {
    const env = await ensureAgentEnv('jim-1', 'claude', platform);
    assert.equal(env.DISABLE_AUTOUPDATER, undefined, platform);
  }
});

test('(d) a non-claude provider on win32 → DISABLE_AUTOUPDATER is absent (claude-only: other CLIs never update this way)', async () => {
  const env = await ensureAgentEnv('pam-1', 'codex', 'win32');
  assert.equal(env.DISABLE_AUTOUPDATER, undefined);
});

// Kelly (t-2029 gate review, T2/K5): the test above goes through codex, and codex —
// like every provider except claude — is caught by ensureAgent's EARLIER
// `!isHiveAwareProvider` return and never reaches this check at all (claude is the
// ONLY hiveAware:true preset today), so that test alone cannot tell "claudeProvider
// &&" apart from no conjunct at all. Pinning the conjunct's literal presence closes
// the real gap directly, regardless of today's provider-reachability details.
test("hive.ts: Kelly T2 — the DISABLE_AUTOUPDATER guard is claude-AND-win32, not win32 alone", () => {
  assert.match(src('src/main/hive.ts'), /if \(claudeProvider && process\.platform === 'win32'\) \{\n\s+env\.DISABLE_AUTOUPDATER = '1';/);
});

test('(d) clearEngineCliBroken: clears only the engine-cli-broken reason, same contract as clearEngineCliMissing', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2029clear-'));
  try {
    const hive = new HiveManager(() => home);
    hive.recordDegraded({ agentId: 'a1', name: 'A1', reason: 'engine-cli-broken', message: 'x' });
    assert.equal(hive.clearEngineCliBroken('a1'), true);
    assert.equal(hive.degradedAgents().length, 0);
    hive.recordDegraded({ agentId: 'a1', name: 'A1', reason: 'failed-start', message: 'x' });
    assert.equal(hive.clearEngineCliBroken('a1'), false, 'wrong reason: must not clear');
    assert.equal(hive.degradedAgents().length, 1);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

/* ───────────── enginePreflight.ts — the card plan + text ───────────── */

test('planBrokenShimMessage: claude gets --allow-scripts folded into its npm step, same as the missing-CLI plan', () => {
  // claude has BOTH an installCommand and a nativeInstallCommand — exercises the
  // "both steps present" ladder too (the dedicated test below covers it generically).
  const plan = EP.planBrokenShimMessage({ bin: 'claude', provider: 'claude', platform: 'win32', shimPath: 'C:\\npm\\claude', halfUpdate: false });
  assert.match(plan.steps[0], /--allow-scripts/);
  assert.equal(plan.shimPath, 'C:\\npm\\claude');
  assert.equal(plan.halfUpdate, false);
});

// Kelly (t-2029 gate review, F1): planBrokenShimMessage used to fall back to a
// bare `reinstall ${bin}` whenever installInfoForProvider had no npm installCommand
// — kimi (native-only installer) and qwen (neither) both have no installCommand, so
// that invented a command that does not exist, printed as if it were real (same
// class of bug as t-2016's invented login command). It must use the SAME ladder
// planMissingCliMessage uses: command -> nativeCommand -> a manual sentence.

test('planBrokenShimMessage: kimi (native-only installer, no npm installCommand) gets its REAL native command, never an invented "reinstall kimi"', () => {
  const plan = EP.planBrokenShimMessage({ bin: 'kimi', provider: 'kimi', platform: 'win32', shimPath: 'C:\\x', halfUpdate: true });
  assert.ok(!plan.steps.some((s) => s.includes('reinstall kimi')), 'must never invent a command');
  assert.ok(plan.steps.some((s) => /powershell|irm|install\.ps1/.test(s)), 'the real native installer line must be present');
  assert.equal(plan.halfUpdate, true);
});

test('planBrokenShimMessage: qwen (neither an npm installCommand nor a native one) gets the manual sentence, never an invented "reinstall qwen"', () => {
  const plan = EP.planBrokenShimMessage({ bin: 'qwen', provider: 'qwen', platform: 'win32', shimPath: 'C:\\x', halfUpdate: false });
  assert.ok(!plan.steps.some((s) => s.includes('reinstall qwen')), 'must never invent a command');
  assert.equal(plan.steps.length, 1);
  assert.match(plan.steps[0], /whatever method its docs recommend/);
});

test('planBrokenShimMessage: a provider with BOTH an npm command and a native one gets both steps, numbered', () => {
  const plan = EP.planBrokenShimMessage({ bin: 'claude', provider: 'claude', platform: 'win32', shimPath: 'C:\\x', halfUpdate: false });
  // claude has both an installCommand and a nativeInstallCommand (win32) — exercise it.
  assert.ok(plan.steps.length >= 1);
  assert.match(plan.steps[0], /^1\. /);
  if (plan.steps.length > 1) assert.match(plan.steps[1], /^2\. /);
});

test('brokenShimCard: picks the CONFIRMED detail key only when halfUpdate is true, and the fix-header + steps always run', () => {
  const calls = [];
  const t = (key, vars) => { calls.push(key); return `${key}:${JSON.stringify(vars)}`; };
  const base = { bin: 'claude', label: 'Claude Code', shimPath: 'C:\\npm\\claude', steps: ['1. npm install -g x --allow-scripts'] };
  const out1 = EP.brokenShimCard(t, { ...base, halfUpdate: false });
  assert.deepEqual(calls, ['mainUi.engineCliBrokenHeader', 'mainUi.engineCliBrokenDetail', 'mainUi.engineCliBrokenFixHeader']);
  assert.ok(out1.includes('1. npm install -g x --allow-scripts'), 'the raw step text is appended verbatim, never translated');
  calls.length = 0;
  EP.brokenShimCard(t, { ...base, halfUpdate: true });
  assert.deepEqual(calls, ['mainUi.engineCliBrokenHeader', 'mainUi.engineCliBrokenDetailConfirmed', 'mainUi.engineCliBrokenFixHeader']);
});

test('the four new card strings exist in every locale with their interpolation vars', () => {
  for (const loc of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const j = JSON.parse(src(`src/renderer/src/i18n/locales/${loc}.json`));
    assert.ok(j.mainUi.engineCliBrokenHeader.includes('{{cli}}') && j.mainUi.engineCliBrokenHeader.includes('{{label}}'), `${loc}: engineCliBrokenHeader`);
    assert.ok(j.mainUi.engineCliBrokenDetail.includes('{{path}}'), `${loc}: engineCliBrokenDetail`);
    assert.ok(j.mainUi.engineCliBrokenDetailConfirmed.includes('{{path}}'), `${loc}: engineCliBrokenDetailConfirmed`);
    assert.ok(j.mainUi.engineCliBrokenFixHeader.includes('{{cli}}'), `${loc}: engineCliBrokenFixHeader`);
  }
});

/* ───────────── index.ts wiring — source-text pins (house pattern: the file can't load wholesale) ───────────── */

const idx = src('src/main/index.ts');

test('index.ts: brokenShim is computed once, right before the preflight, from the real resolver', () => {
  const at = idx.indexOf("const brokenShim = ptyManager.commandBrokenShim(bin);");
  assert.ok(at > 0, 'computed exactly once, not inline per-gate');
  assert.ok(idx.indexOf('const bin = opts.command') < at, 'after bin is known');
  assert.ok(at < idx.indexOf("if (opts.hive?.id && !ptyManager.isCommandAvailable(bin)"), 'before the first gate that excludes it');
});

test('index.ts: BOTH preflight gates exclude a broken shim — the missing-CLI card AND the auto-install path', () => {
  assert.match(idx, /if \(opts\.hive\?\.id && !ptyManager\.isCommandAvailable\(bin\) && !ptyManager\.commandBlockedAt\(bin\) && !brokenShim\) \{/);
  assert.match(idx, /if \(!opts\.noAutoInstall && !ptyManager\.isCommandAvailable\(bin\) && !ptyManager\.commandBlockedAt\(bin\) && !brokenShim\) \{/);
});

test('index.ts: a broken shim gets its OWN markDegraded card, built from the real broken-shim path + halfUpdate', () => {
  const at = idx.indexOf('if (opts.hive?.id && brokenShim) {');
  assert.ok(at > 0);
  const block = idx.slice(at, at + 700);
  assert.match(block, /planBrokenShimMessage\(\{ bin, provider, platform: process\.platform, shimPath: brokenShim\.path, halfUpdate: brokenShim\.halfUpdate \}\)/);
  assert.match(block, /hive\.markDegraded\(\{ agentId, name, reason: 'engine-cli-broken', message: brokenShimCard\(mainT, plan\) \}\)/);
});

// angela (t-2029 review, F1): without an early return, a broken shim's card was
// transient — the real spawn attempt still ran, died via cmd.exe, and quitGuard's
// failedStart markDegraded('failed-start') overwrote it a moment later (hive.ts's
// degraded notices are ONE SLOT PER AGENT, by design — see the behavioral contract
// test below). R1 stops the spawn attempt from ever happening for this case.

test('index.ts: R1 — a broken shim returns BEFORE any PTY spawn, never reaching failed-start', () => {
  const at = idx.indexOf('if (brokenShim) {\n      analytics.track');
  assert.ok(at > 0, 'the early-return guard exists, right after the card block');
  const block = idx.slice(at, at + 400);
  assert.match(block, /analytics\.track\('agent_spawn_failed', \{ provider, reason: 'cli_broken_shim' \}\);/);
  assert.match(block, /syncKeepAwake\(\);/);
  assert.match(block, /return \{ ok: false, error: `engine CLI "\$\{bin\}" resolved to a broken shim: \$\{brokenShim\.path\}` \};/);
  // Not gated on opts.hive?.id (unlike the card above it) — a hive-less spawn attempt
  // is just as doomed, and must stop here too.
  assert.ok(!/if \(opts\.hive\?\.id && brokenShim\) \{\s*analytics\.track/.test(idx), 'the return must not be hive-gated');
  // Must precede the FIRST ptyManager.spawn( call reachable from this branch (the
  // auto-install block's installer PTY) — the whole point is that spawn never runs.
  const firstSpawnCall = idx.indexOf('ptyManager.spawn(\n        {\n          id: opts.id,');
  assert.ok(firstSpawnCall > at, 'the early return sits before the installer spawn, not after');
});

test('index.ts: R1 — the early return sits between the card block and the (unchanged) auto-install exclusion', () => {
  const cardAt = idx.indexOf("if (opts.hive?.id && brokenShim) {\n      try {\n        const agentId = opts.hive?.id ?? opts.id;\n        const name = hive.registry().agents[agentId]?.name ?? agentId;\n        const plan = planBrokenShimMessage");
  const returnAt = idx.indexOf('if (brokenShim) {\n      analytics.track');
  const autoInstallAt = idx.indexOf("if (!opts.noAutoInstall && !ptyManager.isCommandAvailable(bin) && !ptyManager.commandBlockedAt(bin) && !brokenShim) {");
  assert.ok(cardAt > 0 && returnAt > cardAt && autoInstallAt > returnAt, 'order: card -> early return -> (dead-but-documented) auto-install exclusion');
});

test("hive.ts: the ONE-SLOT-PER-AGENT overwrite contract (angela's F1 demo, pinned as a regression guard)", () => {
  // This is the mechanism R1 works AROUND, not a bug in hive.ts: recordDegraded
  // genuinely replaces whatever reason was there. Pinning it so a future change to
  // multi-reason degraded state doesn't silently invalidate R1's whole premise.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2029overwrite-'));
  try {
    const hive = new HiveManager(() => home);
    hive.recordDegraded({ agentId: 'a1', name: 'A1', reason: 'engine-cli-broken', message: 'close every claude, reinstall' });
    hive.recordDegraded({ agentId: 'a1', name: 'A1', reason: 'failed-start', message: 'exit code 1' });
    const after = hive.degradedAgents();
    assert.equal(after.length, 1);
    assert.equal(after[0].reason, 'failed-start', 'the later notice silently replaced the earlier one — this is what R1 must prevent from ever happening for a broken shim');
    assert.equal(hive.clearEngineCliBroken('a1'), false, 'no-op: the card it would have cleared is already gone');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('index.ts: a respawn clears the engine-cli-broken card the same way clearEngineCliMissing does', () => {
  assert.match(idx, /try \{ if \(hive\.clearEngineCliMissing\(opts\.hive\.id\)\)[\s\S]{0,200}catch \{[\s\S]{0,60}\}[\s\S]{0,300}try \{ if \(hive\.clearEngineCliBroken\(opts\.hive\.id\)\)/);
});

test('index.ts: imports brokenShimCard + planBrokenShimMessage from enginePreflight alongside the missing-CLI pair', () => {
  // t-2062 S9: scmAstralDefaultBlockedCard joins the list — ASTRAL is the default backend in 0.4.677,
  // so a preflight that cannot open it raises a card from the same module. The list stays pinned
  // exactly rather than loosened to a wildcard: the point of this assertion is that the pair is
  // imported from enginePreflight and not re-declared locally, which a wildcard would stop proving.
  assert.match(idx, /import \{ lastOutputLines, missingCliCard, planMissingCliMessage, brokenShimCard, planBrokenShimMessage, scmAstralUnavailableCard, scmAstralDefaultBlockedCard, scmAstralLeaseDegradedCard \} from '\.\/enginePreflight';/);
});

test("index.ts: N1 (angela) — the headless spawn-request door names a broken shim instead of the generic 'not installed'", () => {
  const at = idx.indexOf('const blockedAt = ptyManager.commandBlockedAt(bin);');
  assert.ok(at > 0);
  const block = idx.slice(at, at + 900);
  assert.match(block, /const brokenShim = ptyManager\.commandBrokenShim\(bin\);/);
  assert.match(block, /\} else if \(brokenShim\) \{/);
  assert.match(block, /resolved to a broken install at \$\{brokenShim\.path\}/);
  // The truly-missing case (neither blocked nor broken) still keeps the old words.
  assert.match(block, /\} else \{\n\s+fail\(`engine CLI "\$\{bin\}" is not installed`\);/);
});
