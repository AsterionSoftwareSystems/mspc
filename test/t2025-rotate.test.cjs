'use strict';

/**
 * t-2025 — session rotation, the third rung of the context-trigger escalation ladder
 * (compact -> clear -> rotate). Design: hive/research/munder-difflin/t-2025-session-rotation-kevin.md.
 *
 * Three independent pieces, tested at the layer each actually lives in:
 *   (A) ContextRule.minContextTokens — an ABSOLUTE token bar for `compact`, OR'd with the
 *       existing percentage bars, because on a ~1M window a session can sit at 33% (Jim's
 *       measured session: avg 336k/turn) and never cross even the 40% large-window bar.
 *   (B) src/main/rotate.ts's `makeRotate` — the mechanism (stop, then ask the owning window
 *       for a resume-less respawn), mirroring unstick.ts's `makeRestart` refusal set exactly.
 *   (C) The three safety gates in front of (B): pilot allowlist, t-2021's in-flight retry,
 *       MemoryReflector's unresolved-condense-failure check — wired in `attemptRotate`
 *       (src/main/index.ts) and `fire()`/`revive()` (useHive.ts). index.ts and useHive.ts
 *       cannot load under node:test (Electron / React import graphs), so these are pinned
 *       against source text — the house pattern (see test/compact-latch.test.cjs).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/* ───────────────────────── (A) triggers.ts defaults ────────────────────────── */

const Triggers = loadTs('src/shared/triggers.ts');

test('(A) DEFAULT_CONTEXT_TRIGGER ships the absolute 200k bar on compact, rotate disabled', () => {
  const d = Triggers.DEFAULT_CONTEXT_TRIGGER;
  assert.equal(d.compact.minContextTokens, 200_000);
  assert.equal(d.clear.minContextTokens, undefined, 'the absolute bar is compact-only');
  assert.ok(d.rotate, 'a third rule exists');
  assert.equal(d.rotate.enabled, false, 'rotate ships disabled, like clear did');
  assert.equal(d.rotate.minContextPct, 90);
  assert.equal(d.rotate.minContextPctLargeWindow, 80);
});

/* ───────────────── (B) rotate.ts's makeRotate — the mechanism ──────────────── */

const Rotate = loadTs('src/main/rotate.ts');

function rig(over = {}) {
  const calls = { forceStop: [], send: [] };
  const st = {
    ptyId: 'pty-1',
    isWorker: false,
    hasWorktree: false,
    owner: { isDestroyed: () => false, send: (ch, p) => calls.send.push([ch, p]) },
    forceStop: { ok: true }
  };
  Object.assign(st, over);
  const rotate = Rotate.makeRotate({
    ptyFor: () => st.ptyId,
    isWorker: () => st.isWorker,
    hasWorktree: () => st.hasWorktree,
    ownerOf: () => st.owner,
    forceStop: async (ptyId) => { calls.forceStop.push(ptyId); return st.forceStop; }
  });
  return { rotate, calls, st };
}

test('(B) no live terminal -> refused, nothing stopped', async () => {
  const { rotate, calls } = rig({ ptyId: undefined });
  const r = await rotate('jim', 'seed');
  assert.equal(r.ok, false);
  assert.match(r.error, /no live terminal/);
  assert.deepEqual(calls.forceStop, []);
});

test('(B) an ephemeral worker is refused before any stop', async () => {
  const { rotate, calls } = rig({ isWorker: true });
  const r = await rotate('jim', 'seed');
  assert.equal(r.ok, false);
  assert.match(r.error, /ephemeral worker/);
  assert.deepEqual(calls.forceStop, []);
});

test('(B) an isolated worktree is refused before any stop (the stop would remove it)', async () => {
  const { rotate, calls } = rig({ hasWorktree: true });
  const r = await rotate('jim', 'seed');
  assert.equal(r.ok, false);
  assert.match(r.error, /isolated worktree/);
  assert.deepEqual(calls.forceStop, []);
});

test('(B) no owning window (destroyed or absent) is refused before any stop', async () => {
  const { rotate, calls } = rig({ owner: null });
  const r = await rotate('jim', 'seed');
  assert.equal(r.ok, false);
  assert.match(r.error, /no app window/);
  assert.deepEqual(calls.forceStop, []);

  const { rotate: rotate2, calls: calls2 } = rig({ owner: { isDestroyed: () => true, send: () => {} } });
  const r2 = await rotate2('jim', 'seed');
  assert.equal(r2.ok, false);
  assert.deepEqual(calls2.forceStop, []);
});

test('(B) a failed stop refuses and never signals the renderer', async () => {
  const { rotate, calls } = rig({ forceStop: { ok: false, error: 'survivors' } });
  const r = await rotate('jim', 'seed');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'survivors');
  assert.equal(calls.forceStop.length, 1);
  assert.deepEqual(calls.send, []);
});

test('(B) happy path: stops the exact pty, then signals the owner with ptyId+agentId+seedText', async () => {
  const { rotate, calls } = rig();
  const r = await rotate('jim', 'pick up here');
  assert.equal(r.ok, true);
  assert.deepEqual(calls.forceStop, ['pty-1']);
  assert.equal(calls.send.length, 1);
  const [channel, payload] = calls.send[0];
  assert.equal(channel, 'agent:rotateSession');
  assert.deepEqual(payload, { ptyId: 'pty-1', agentId: 'jim', seedText: 'pick up here' });
});

/* ──────────────── (C.i) workerWake.ts — isRetryingUnsubmitted ──────────────── */

const WW = loadTs('src/main/workerWake.ts');

test('(C.i) isRetryingUnsubmitted reflects the t-2021 retry hold, respecting its generation guard', () => {
  const w = new WW.WorkerWakeWatchdog();
  assert.equal(w.isRetryingUnsubmitted('jim'), false);
  const gen = w.beginUnsubmittedRetry('jim');
  assert.equal(w.isRetryingUnsubmitted('jim'), true);
  // a STALE generation (angela N1's guard) must not clear a newer retry's hold
  const gen2 = w.beginUnsubmittedRetry('jim');
  w.endUnsubmittedRetry('jim', gen);
  assert.equal(w.isRetryingUnsubmitted('jim'), true, 'the stale end must not clear the current retry');
  w.endUnsubmittedRetry('jim', gen2);
  assert.equal(w.isRetryingUnsubmitted('jim'), false);
});

test('(C.i) isRetryingUnsubmitted is per-agent, and forget() clears it', () => {
  const w = new WW.WorkerWakeWatchdog();
  w.beginUnsubmittedRetry('jim');
  assert.equal(w.isRetryingUnsubmitted('jim'), true);
  assert.equal(w.isRetryingUnsubmitted('oscar'), false);
  w.forget('jim');
  assert.equal(w.isRetryingUnsubmitted('jim'), false);
});

/* ───────────── (C.ii) reflect.ts — hasUnresolvedCondenseFailure ────────────── */

// t-655/t-584's idiom: transpile the real reflect.ts with `./hiddenClaude` stubbed, so the
// "Haiku call" outcome is controlled, against a real temp directory.
const REFLECT_FILE = path.join(ROOT, 'src/main/reflect.ts');
const REFLECT_SOURCE = fs.readFileSync(REFLECT_FILE, 'utf8');
function loadReflect(runHiddenClaude) {
  const out = ts.transpileModule(REFLECT_SOURCE, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: REFLECT_FILE
  });
  const stubs = { './hiddenClaude': { runHiddenClaude } };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => (stubs[r] ? stubs[r] : require(r)));
  return mod.exports;
}

const os = require('node:os');

function reflectFixture(runHiddenClaude) {
  const Reflect = loadReflect(runHiddenClaude);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2025-reflect-'));
  const dir = path.join(home, 'hive', 'agents', 'jim');
  fs.mkdirSync(dir, { recursive: true });
  const settings = {
    enabled: true, intervalMs: 999_999, byteTriggerPct: 0, sectionTrigger: 1,
    recentKeep: 1, minBytes: 0, retryGrowthBytes: 0, retryCooldownMs: 0
  };
  const r = new Reflect.MemoryReflector(() => home, () => 'claude', () => ({}), () => settings, () => {});
  const memoryPath = path.join(dir, 'memory.md');
  fs.writeFileSync(memoryPath, '## 📌 Durable facts (pinned — never condensed)\nx\n\n## 🗜 Condensed history\n\n## Recent\n\n## a\nbody\n');
  return { r, memoryPath };
}

test('(C.ii) no condense attempt yet -> not blocked', () => {
  const { r } = reflectFixture(async () => ({ stdout: '', ok: false }));
  assert.equal(r.hasUnresolvedCondenseFailure('jim'), false);
});

test('(C.ii) a failed condense (no parseable summary) blocks until a later success clears it', async () => {
  // First pass: hiddenClaude returns something unparseable -> condense fails -> abort recorded.
  const { r, memoryPath } = reflectFixture(async () => ({ stdout: 'not json', ok: true }));
  await r.reflectNow('jim');
  assert.equal(r.hasUnresolvedCondenseFailure('jim'), true, 'a failed attempt must be visible to the rotate gate');

  // Make the file grow past the retry gate, then succeed this time.
  fs.appendFileSync(memoryPath, 'more\n');
  const r2 = loadReflect(async () => ({
    stdout: JSON.stringify({ condensed: 'summary', hoist: [] }), ok: true
  }));
  // Re-point a FRESH reflector at the same settings/home so this pass's hiddenClaude succeeds.
  const home = path.dirname(path.dirname(path.dirname(memoryPath)));
  const settings = {
    enabled: true, intervalMs: 999_999, byteTriggerPct: 0, sectionTrigger: 1,
    recentKeep: 1, minBytes: 0, retryGrowthBytes: 0, retryCooldownMs: 0
  };
  const rSuccess = new r2.MemoryReflector(() => home, () => 'claude', () => ({}), () => settings, () => {});
  await rSuccess.reflectNow('jim');
  assert.equal(rSuccess.hasUnresolvedCondenseFailure('jim'), false, 'a later success must clear the block (lastAbort.delete)');
});

/* ─────────────── (C.iii) index.ts wiring — source-text pins ────────────────── */

const idx = read('src/main/index.ts');

test('(C.iii) the context-timer action union carries rotate everywhere main threads it', () => {
  assert.match(idx, /const contextTimers = new Map<'compact' \| 'clear' \| 'rotate', MissionTimer>\(\);/);
  assert.match(idx, /function contextLastRunAt\(action: 'compact' \| 'clear' \| 'rotate'\): number/);
  assert.match(idx, /function stampContextRun\(action: 'compact' \| 'clear' \| 'rotate'\): number/);
  assert.match(idx, /function contextRule\(action: 'compact' \| 'clear' \| 'rotate'\): ContextRule/);
  assert.match(idx, /function emitContextTrigger\(action: 'compact' \| 'clear' \| 'rotate', rule: ContextRule\): void/);
  assert.match(idx, /for \(const action of \['compact', 'clear', 'rotate'\] as const\)/);
});

test('(C.iii) attemptRotate checks the pilot allowlist, THEN the t-2021 retry hold, THEN the condense-failure gate — in that order', () => {
  const fn = idx.slice(idx.indexOf('async function attemptRotate'), idx.indexOf('ipcMain.handle(\'agent:rotate\''));
  assert.ok(fn, 'attemptRotate exists');
  const iAllow = fn.indexOf('rotatePilotAgentIds');
  const iRetry = fn.indexOf('workerWake.isRetryingUnsubmitted');
  const iCondense = fn.indexOf('reflector.hasUnresolvedCondenseFailure');
  const iCall = fn.indexOf('await rotate(agentId, seedText)');
  assert.ok(iAllow >= 0 && iRetry >= 0 && iCondense >= 0 && iCall >= 0, 'all four checkpoints are present');
  assert.ok(iAllow < iRetry, 'the pilot allowlist is checked before the retry hold');
  assert.ok(iRetry < iCondense, 'the retry hold is checked before the condense-failure gate');
  assert.ok(iCondense < iCall, 'the condense gate runs before the mechanism is ever invoked');
});

test('(C.iii) a blocked rotation (condense failure) is logged distinctly, and the mechanism is never called for ANY refusal path', () => {
  const fn = idx.slice(idx.indexOf('async function attemptRotate'), idx.indexOf('ipcMain.handle(\'agent:rotate\''));
  assert.match(fn, /kind: 'rotate-blocked'/);
  // Exactly one call site invokes the mechanism — every early return above it is a refusal.
  const calls = fn.match(/\brotate\(agentId, seedText\)/g) ?? [];
  assert.equal(calls.length, 1, 'the mechanism is invoked from exactly one place in attemptRotate');
});

test('(C.iii) the IPC handler exists and delegates to attemptRotate with the renderer-supplied id', () => {
  assert.match(idx, /ipcMain\.handle\('agent:rotate', \(_evt, id: unknown\) => \{/);
  const handler = idx.slice(idx.indexOf("ipcMain.handle('agent:rotate'"));
  assert.match(handler.slice(0, 300), /attemptRotate\(id\)/);
});

test('(C.iii) sanitizeContextRule clamps minContextTokens and preserves "unset" vs "zero"; setContext sanitizes rotate too', () => {
  assert.match(idx, /minContextTokens: typeof p\.minContextTokens === 'number' && Number\.isFinite\(p\.minContextTokens\)/);
  assert.match(idx, /rotate: sanitizeContextRule\(p\.rotate, current\.rotate\)/);
});

/* ─────────────── (C.iv) useHive.ts wiring — source-text pins ───────────────── */

const hive = read('src/renderer/src/hooks/useHive.ts');

test('(C.iv) passesContextPressure checks the absolute token bar BEFORE the percentage bars', () => {
  const fn = hive.slice(hive.indexOf('function passesContextPressure'), hive.indexOf('function passesContextPressure') + 900);
  const iAbs = fn.indexOf('rule.minContextTokens');
  const iPct = fn.indexOf('const large =');
  assert.ok(iAbs >= 0 && iPct >= 0, 'both checks are present');
  assert.ok(iAbs < iPct, 'the absolute bar is checked first, so it can fire even when % would say no');
});

test('(C.iv) fire() handles rotate as its own branch (IPC, not a typed command) and never falls through to building one', () => {
  const start = hive.indexOf("const fire = (action: 'compact' | 'clear' | 'rotate'");
  assert.ok(start > 0, 'fire() accepts rotate');
  const body = hive.slice(start, start + 2200);
  const iRotateBranch = body.indexOf("if (action === 'rotate')");
  const iRotateCall = body.indexOf('window.cth.rotateAgent');
  const iContinue = body.indexOf('continue;', iRotateCall);
  const iCommandBuild = body.indexOf('compactionCommandForProvider');
  assert.ok(iRotateBranch >= 0 && iRotateCall > iRotateBranch, 'rotate calls the IPC inside its own branch');
  assert.ok(iContinue > iRotateCall && iContinue < iCommandBuild, 'rotate continues BEFORE the command-building code that only applies to compact/clear');
});

test('(C.iv) onContextTrigger passes rotate through instead of collapsing it to compact', () => {
  const start = hive.indexOf('onContextTrigger?.((p) => {');
  assert.ok(start > 0, 'the listener is still wired');
  const body = hive.slice(start, start + 400);
  assert.match(body, /fire\(p\.action === 'clear' \|\| p\.action === 'rotate' \? p\.action : 'compact', p\.rule\);/);
  // the OLD collapsing ternary must be gone, not merely shadowed by a second dispatch
  assert.equal(/fire\(p\.action === 'clear' \? 'clear' : 'compact', p\.rule\);/.test(hive), false,
    'the pre-t-2025 ternary that silently turned every rotate into a compact must not remain');
});

test('(C.iv) revive() accepts resume/seedText options, defaulting resume to true for the pre-existing callers', () => {
  assert.match(hive, /resume: opts\?\.resume \?\? true,/);
  assert.match(hive, /if \(opts\?\.seedText\) useStore\.getState\(\)\.enqueueMessage\(a\.id, opts\.seedText\);/);
  // the two pre-existing call sites must be unaffected (no options object => default true, no seed)
  assert.match(hive, /void revive\(e\.ptyId, 'restarted by the orchestrator \(unstick\)'\);/);
});

test('(C.iv) onRotateSession respawns fresh (resume:false) and carries the seed text', () => {
  const start = hive.indexOf('onRotateSession?.((e) => {');
  assert.ok(start > 0);
  const body = hive.slice(start, start + 300);
  assert.match(body, /resume: false/);
  assert.match(body, /seedText: e\.seedText/);
});

/* ───────────────── (C.v) preload + config + api.ts — wiring pins ───────────── */

test('(C.v) preload exposes rotateAgent + onRotateSession, and widens onContextTrigger', () => {
  const preload = read('src/preload/index.ts');
  assert.match(preload, /rotateAgent: \(id: string\): Promise<\{ ok: boolean; error\?: string \}> => ipcRenderer\.invoke\('agent:rotate', id\)/);
  assert.match(preload, /ipcRenderer\.on\('agent:rotateSession', listener\);/);
  assert.match(preload, /onContextTrigger: \(cb: \(evt: \{ action: 'compact' \| 'clear' \| 'rotate'; rule: ContextRule \}\) => void\)/);
});

test('(C.v) config.ts documents rotatePilotAgentIds as fail-closed (unset = nobody) and deep-fills rotate', () => {
  const cfg = read('src/main/config.ts');
  assert.match(cfg, /rotatePilotAgentIds\?: string\[\];/);
  assert.match(cfg, /rotate: \{ \.\.\.DEFAULT_CONTEXT_TRIGGER\.rotate, \.\.\.cfg\.contextTrigger\?\.rotate \}/);
});

test('(C.v) the renderer trigger api deep-fills rotate on every read path', () => {
  const api = read('src/renderer/src/components/triggers/api.ts');
  const occurrences = api.match(/rotate: fillRule\(cfg\??\.rotate, DEFAULT_CONTEXT_TRIGGER\.rotate\)/g) ?? [];
  assert.equal(occurrences.length, 2, 'both reconcileContextTrigger and getContextTrigger deep-fill rotate');
  assert.match(api, /minContextTokens: typeof partial\?\.minContextTokens === 'number' \? partial\.minContextTokens : fallback\.minContextTokens,/);
});
