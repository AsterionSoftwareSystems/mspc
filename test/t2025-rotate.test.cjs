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

/* ─── (A.ii) passesContextPressure/contextFillPct — hoisted, REAL behavior (angela R1/M5) ─── */
// These were pure all along but lived in unloadable useHive.ts, so the only prior check was
// a source-text indexOf — blind to the comparator's actual direction. Hoisted into
// shared/triggers.ts (t-2025); these exercise the real functions, not their wording.

const rule200k = (pct) => ({ enabled: true, everyMs: 0, minContextPct: pct, minContextPctLargeWindow: pct, minContextTokens: 200_000, message: '' });
const rulePctOnly = (pct) => ({ enabled: true, everyMs: 0, minContextPct: pct, minContextPctLargeWindow: pct, message: '' });

test('(A.ii) the absolute bar is >= (inclusive), not >, and fires regardless of the % bars', () => {
  // M5's exact mutant: `>=` flipped to `<`. At exactly 200_000 the rule must fire even
  // though both percentage bars are set impossibly high (100) — proves the absolute
  // bar is a real EITHER/OR, not a no-op that happens to agree with %.
  assert.equal(Triggers.passesContextPressure({ contextTokens: 200_000, contextLimit: 1_000_000 }, rule200k(100)), true, 'exactly 200_000 must fire (>=, not >)');
  assert.equal(Triggers.passesContextPressure({ contextTokens: 199_999, contextLimit: 1_000_000 }, rule200k(100)), false, 'one token under must NOT fire on the absolute bar alone');
  assert.equal(Triggers.passesContextPressure({ contextTokens: 300_000, contextLimit: 1_000_000 }, rule200k(100)), true, 'well above the bar still fires');
});

test('(A.ii) Jim\'s measured shape: 336k of a 1M window never crosses the 40% large-window bar, but DOES cross the 200k absolute bar', () => {
  const reading = { contextTokens: 336_000, contextLimit: 1_000_000 };
  assert.equal(Triggers.contextFillPct(reading), 33.6);
  assert.equal(Triggers.passesContextPressure(reading, rulePctOnly(40)), false, 'the percentage-only rule (pre-t-2025 shape) never fires for this session');
  assert.equal(Triggers.passesContextPressure(reading, rule200k(40)), true, 'the absolute bar catches exactly what the design doc exists to fix');
});

test('(A.ii) with no absolute bar set, behavior is percentage-only (pre-t-2025, unaffected)', () => {
  const reading = { contextTokens: 50_000, contextLimit: 1_000_000 };
  assert.equal(Triggers.passesContextPressure(reading, rulePctOnly(40)), false);
  assert.equal(Triggers.passesContextPressure(reading, rulePctOnly(1)), true);
});

test('(A.ii) fail-open with no reading at all (unmetered provider), on both bars', () => {
  assert.equal(Triggers.passesContextPressure({}, rule200k(60)), true);
  assert.equal(Triggers.contextFillPct({}), null);
});

test('(A.ii) large-window bar selection follows LARGE_CONTEXT_WINDOW, same as before the hoist', () => {
  const rule = { enabled: true, everyMs: 0, minContextPct: 10, minContextPctLargeWindow: 90, message: '' };
  // Below LARGE_CONTEXT_WINDOW: judged against minContextPct (10) -> 20% clears it.
  assert.equal(Triggers.passesContextPressure({ contextTokens: 20_000, contextLimit: 100_000 }, rule), true);
  // At/above LARGE_CONTEXT_WINDOW: judged against minContextPctLargeWindow (90) -> 20% does not.
  assert.equal(Triggers.passesContextPressure({ contextTokens: 200_000, contextLimit: Triggers.LARGE_CONTEXT_WINDOW }, rule), false);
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

/* ─── (B.ii) rotate.ts's rotateGate — the pure safety predicate (angela R1/M3) ──── */
// Behavioral, not a source-text pin: deleting the allowlist refusal (M3), inverting the
// retry check, or reordering any of the three now fails one of these directly.

test('(B.ii) off the pilot allowlist is refused, and refused BEFORE either other check runs', () => {
  const r = Rotate.rotateGate({ onPilot: false, retrying: true, condenseFailed: true });
  assert.equal(r.ok, false);
  assert.match(r.error, /pilot allowlist/);
});

test('(B.ii) on the pilot, an in-flight t-2021 retry is refused (deferred, not blocked)', () => {
  const r = Rotate.rotateGate({ onPilot: true, retrying: true, condenseFailed: false });
  assert.equal(r.ok, false);
  assert.match(r.error, /Enter-retry/);
  assert.equal(r.blockedReason, undefined, 'a retry defers; it is not the same as a condense BLOCK');
});

test('(B.ii) on the pilot, not retrying, an unresolved condense failure blocks with blockedReason set', () => {
  const r = Rotate.rotateGate({ onPilot: true, retrying: false, condenseFailed: true });
  assert.equal(r.ok, false);
  assert.match(r.error, /condense failure/);
  assert.equal(r.blockedReason, 'condense-failure');
});

test('(B.ii) all three clear -> ok', () => {
  assert.deepEqual(Rotate.rotateGate({ onPilot: true, retrying: false, condenseFailed: false }), { ok: true });
});

test('(B.ii) retrying is checked before condenseFailed: both true still reports the retry, not the condense block', () => {
  // This is the ORDER contract: an in-flight retry must never be shadowed by a condense
  // failure that happens to also be true — rotation should defer, not log a 'rotate-blocked'.
  const r = Rotate.rotateGate({ onPilot: true, retrying: true, condenseFailed: true });
  assert.match(r.error, /Enter-retry/);
  assert.equal(r.blockedReason, undefined);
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

// angela R1/M1: a mutable stub box so ONE reflector instance can fail, then succeed, on the
// SAME agent — the only shape that can actually exercise `lastAbort.delete(id)`. The
// earlier fixture asserted the clear on a FRESH instance whose map was never blocked, which
// is vacuously true whether or not the delete exists (M1 survived 24/24 against it).
function reflectFixture() {
  // runHiddenClaude's real reply shape is { ok, text, error? } — NOT { stdout, ok }.
  let behavior = async () => ({ ok: false, error: 'no stub set' });
  const Reflect = loadReflect((...args) => behavior(...args));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 't2025-reflect-'));
  const dir = path.join(home, 'hive', 'agents', 'jim');
  fs.mkdirSync(dir, { recursive: true });
  const settings = {
    enabled: true, intervalMs: 999_999, byteTriggerPct: 0, sectionTrigger: 1,
    recentKeep: 1, minBytes: 0, retryGrowthBytes: 0, retryCooldownMs: 0
  };
  const r = new Reflect.MemoryReflector(() => home, () => 'claude', () => ({}), () => settings, () => {});
  const memoryPath = path.join(dir, 'memory.md');
  // TWO recent sections, not one: with recentKeep:1, condense() keeps the newest and
  // evicts the rest — a single section means evict.length===0 ("nothing-to-evict", N2),
  // which returns BEFORE ever calling the stub and would make this fixture silently
  // untestable regardless of what the stub answers. The EVICTED section's body is
  // deliberately long (verify()'s 'too-small'/'not-smaller' checks: newBytes must clear
  // 200 bytes AND be < 95% of oldBytes once reduced to "summary" — a two-line fixture
  // fails both, which is why the earlier version of this fixture silently always
  // aborted 'too-small' regardless of the stub, on BOTH passes).
  // The condensed summary itself is tiny ("summary"), so what keeps `newBytes` above
  // verify()'s 200-byte floor is the PINNED block and the KEPT section, both of which
  // pass through untouched — only the evicted section actually shrinks.
  const longEvictedBody = 'filler '.repeat(60).trim();
  const pinnedLine = 'a durable fact that must survive every condense pass unchanged';
  const keptBody = 'a kept section long enough that newBytes clears the 200-byte floor after condensing.';
  fs.writeFileSync(
    memoryPath,
    `## 📌 Durable facts (pinned — never condensed)\n${pinnedLine}\n\n## 🗜 Condensed history\n\n## Recent\n\n## a\n${longEvictedBody}\n\n## b\n${keptBody}\n`
  );
  return { r, memoryPath, setBehavior: (b) => { behavior = b; } };
}

test('(C.ii) no condense attempt yet -> not blocked', () => {
  const { r } = reflectFixture();
  assert.equal(r.hasUnresolvedCondenseFailure('jim'), false);
});

test('(C.ii) a failed condense blocks, and a LATER success on the SAME instance clears it (kills the deleted-delete mutant)', async () => {
  const { r, memoryPath, setBehavior } = reflectFixture();

  // Pass 1: unparseable summary -> condense fails -> abort recorded.
  setBehavior(async () => ({ ok: true, text: 'not json' }));
  await r.reflectNow('jim');
  assert.equal(r.hasUnresolvedCondenseFailure('jim'), true, 'a failed attempt must be visible to the rotate gate');

  // Pass 2, same `r`, same agent: grow past the retry gate and succeed this time.
  fs.appendFileSync(memoryPath, 'more\n');
  setBehavior(async () => ({ ok: true, text: JSON.stringify({ condensed: 'summary', hoist: [] }) }));
  await r.reflectNow('jim');
  assert.equal(r.hasUnresolvedCondenseFailure('jim'), false, 'a later success on the SAME reflector must clear the earlier block (lastAbort.delete)');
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

test('(C.iii) attemptRotate builds rotateGate\'s input from the real sources (allowlist, t-2021 retry, condense failure), and the mechanism runs from exactly one place', () => {
  // The ORDER contract itself now lives in rotate.ts's `rotateGate` (behaviorally tested in
  // (B.ii) above, immune to a source-text reorder). What's left to pin here is that
  // attemptRotate actually WIRES the three real sources into it, rather than e.g. hardcoding
  // `true`/`false` or reading a different config key.
  const fn = idx.slice(idx.indexOf('async function attemptRotate'), idx.indexOf("ipcMain.handle('agent:rotate'"));
  assert.ok(fn, 'attemptRotate exists');
  assert.match(fn, /rotateGate\(\{/);
  assert.match(fn, /onPilot: pilot\.includes\(agentId\)/);
  assert.match(fn, /retrying: workerWake\.isRetryingUnsubmitted\(agentId\)/);
  assert.match(fn, /condenseFailed: reflector\.hasUnresolvedCondenseFailure\(agentId\)/);
  assert.match(fn, /rotatePilotAgentIds/);
  // Exactly one call site invokes the mechanism — every refusal path returns before it.
  const calls = fn.match(/\brotate\(agentId, seedText\)/g) ?? [];
  assert.equal(calls.length, 1, 'the mechanism is invoked from exactly one place in attemptRotate');
});

test('(C.iii) a blocked rotation (condense failure specifically) is logged as rotate-blocked; a deferred retry is not', () => {
  const fn = idx.slice(idx.indexOf('async function attemptRotate'), idx.indexOf("ipcMain.handle('agent:rotate'"));
  assert.match(fn, /if \(gate\.blockedReason === 'condense-failure'\) \{/);
  assert.match(fn, /kind: 'rotate-blocked'/);
});

test('(C.iii) R2 — the rotate/rotate-failed log line carries the pilot\'s measurement payload', () => {
  const fn = idx.slice(idx.indexOf('async function attemptRotate'), idx.indexOf("ipcMain.handle('agent:rotate'"));
  assert.match(fn, /preRotateCtxPct: info\.contextPct,/);
  assert.match(fn, /preRotateTokensEstimate: info\.contextTokens,/);
  assert.match(fn, /memoryBytesSeeded: Buffer\.byteLength\(memoryText, 'utf8'\),/);
});

test('(C.iii) the IPC handler exists, validates id+info defensively, and delegates to attemptRotate', () => {
  assert.match(idx, /ipcMain\.handle\('agent:rotate', \(_evt, id: unknown, info: unknown\) => \{/);
  const handler = idx.slice(idx.indexOf("ipcMain.handle('agent:rotate'"), idx.indexOf("ipcMain.handle('agent:rotate'") + 400);
  assert.match(handler, /typeof i\.contextPct === 'number' \? i\.contextPct : null/);
  assert.match(handler, /attemptRotate\(id, \{/);
});

test('(C.iii) sanitizeContextRule clamps minContextTokens and preserves "unset" vs "zero"; setContext sanitizes rotate too', () => {
  assert.match(idx, /minContextTokens: typeof p\.minContextTokens === 'number' && Number\.isFinite\(p\.minContextTokens\)/);
  assert.match(idx, /rotate: sanitizeContextRule\(p\.rotate, current\.rotate\)/);
});

/* ─────────────── (C.iv) useHive.ts wiring — source-text pins ───────────────── */

const hive = read('src/renderer/src/hooks/useHive.ts');

test('(C.iv) passesContextPressure/contextFillPct are imported from shared/triggers.ts, not redefined locally', () => {
  // t-2025 angela R1: these moved to src/shared/triggers.ts (tested for real in (A.ii)
  // above) specifically so they stop being unloadable-source-text-pin-only. Pin the
  // import, and that the old local definitions are gone (not merely shadowed).
  assert.match(hive, /import \{ DEFAULT_CONTEXT_TRIGGER, contextFillPct, passesContextPressure, type ContextRule \} from '\.\.\/\.\.\/\.\.\/shared\/triggers';/);
  assert.equal(/^function passesContextPressure\(/m.test(hive), false, 'the local definition must be gone, not shadowed by the import');
  assert.equal(/^function contextFillPct\(/m.test(hive), false);
});

test('(C.iv) fire() handles rotate as its own branch (IPC, not a typed command), carries the ctx reading (angela R2), and never falls through to building a command', () => {
  const start = hive.indexOf("const fire = (action: 'compact' | 'clear' | 'rotate'");
  assert.ok(start > 0, 'fire() accepts rotate');
  const body = hive.slice(start, start + 2400);
  const iRotateBranch = body.indexOf("if (action === 'rotate')");
  const iRotateCall = body.indexOf('window.cth.rotateAgent');
  const iContinue = body.indexOf('continue;', iRotateCall);
  const iCommandBuild = body.indexOf('compactionCommandForProvider');
  assert.ok(iRotateBranch >= 0 && iRotateCall > iRotateBranch, 'rotate calls the IPC inside its own branch');
  assert.ok(iContinue > iRotateCall && iContinue < iCommandBuild, 'rotate continues BEFORE the command-building code that only applies to compact/clear');
  const rotateCallSite = body.slice(iRotateCall, iRotateCall + 150);
  assert.match(rotateCallSite, /contextPct: contextFillPct\(a\),/);
  assert.match(rotateCallSite, /contextTokens: a\.contextTokens \?\? null/);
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

test('(C.v) preload exposes rotateAgent (carrying the R2 ctx payload) + onRotateSession, and widens onContextTrigger', () => {
  const preload = read('src/preload/index.ts');
  assert.match(preload, /ipcRenderer\.invoke\('agent:rotate', id, info\)/);
  assert.match(preload, /info\?: \{ contextPct: number \| null; contextTokens: number \| null \}/);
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
