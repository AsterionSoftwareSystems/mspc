'use strict';

/**
 * t-758 root cause #2 (confirmed: research/munder-difflin/t758-root-cause-ryan.md §2, reproduced
 * by Ryan's own restore.cjs probe before this fix): the automatic boot restore latched
 * `autoStarted` the INSTANT the first attempt STARTED, not once every agent was actually
 * resolved. An agent whose spawn genuinely failed (not "already live" — a real refusal) stayed on
 * the restorable list for the rest of the session with no further automatic try; only a manual
 * click tried again.
 *
 * "removal-red conductual": this drives the REAL, unmodified `useRestoreTeam` hook (the real
 * source, loaded whole via `loadTs`, not a rewritten description of its logic) through a real
 * effect-running loop — t-520/t786/t793's fake-`react`-hooks idiom, extended here with
 * `useSyncExternalStore` (a trivial synchronous read in this harness: the loop already re-invokes
 * the hook on every relevant store change, so a subscription is unnecessary for the test to see
 * fresh values) — against a real, minimal store and a `window.cth.spawnPty` that genuinely fails
 * and then genuinely succeeds.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ts = require('typescript');
const fs = require('node:fs');
const React = require('react');

const root = path.join(__dirname, '..');
const FILE = 'src/renderer/src/hooks/useRestoreTeam.ts';

let H = null;
const hook = (name) => (...a) => (H ? H[name] : React[name])(...a);
const REACT = Object.assign({}, React, {
  useEffect: hook('useEffect'),
  // A plain synchronous read: this harness's render loop already re-invokes the hook whenever the
  // fake store or any useState slot changes (see `mount` below), so a real subscription mechanism
  // is not needed for the test to observe fresh values on the next render.
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot()
});
REACT.default = REACT;

/** A minimal, real zustand-shaped store: getState()/subscribe()/setState() with actual listener
 *  fan-out, so `useStore.subscribe(check)` in the real hook genuinely re-invokes `check` on every
 *  mutation, exactly as it does against the real store. */
function makeStore(initial) {
  let state = initial;
  const listeners = new Set();
  const api = {
    getState: () => state,
    setState: (patch) => { state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }; for (const l of [...listeners]) l(); },
    subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); }
  };
  return api;
}

function loadUseRestoreTeam(store, spawnPty) {
  const file = path.resolve(root, FILE);
  const src = fs.readFileSync(file, 'utf8');
  const out = ts.transpileModule(src, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const STUBS = {
    react: REACT,
    '@/store/store': { useStore: store },
    '@/store/config': { buildSpawnCommand: () => 'claude', inferAgentProvider: () => 'claude', tokenizeCommand: (c) => c.split(' ') },
    '@shared/agentRole': { roleForHiveSpawn: () => 'worker' },
    '@/i18n': { t: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key) }
  };
  const mod = { exports: {} };
  const localRequire = (request) => (STUBS[request] ? STUBS[request] : require(request));
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  global.window = global.window || {};
  global.window.cth = { spawnPty, gitIsRepo: async () => false };
  return mod.exports.useRestoreTeam;
}

/** t-520/t786/t793's idiom, extended with a no-op `useSyncExternalStore` slot (handled directly by
 *  the REACT stub above, not by this harness's `fake`). */
function mount(hookFn, configArg) {
  const slots = [], effects = [];
  let i = 0, e = 0, dirty = false, result = null;
  const fake = {
    useState(init) {
      const k = i++;
      if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init;
      return [slots[k], (v) => { const n = typeof v === 'function' ? v(slots[k]) : v; if (!Object.is(n, slots[k])) { slots[k] = n; dirty = true; } }];
    },
    useEffect(fn, deps) {
      const k = e++, prev = effects[k];
      if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) effects[k] = { fn, deps, run: true, cleanup: prev && prev.cleanup };
    }
  };
  const render = () => {
    for (let n = 0; n < 10; n++) {
      dirty = false; i = 0; e = 0;
      H = fake;
      try { result = hookFn(configArg); } finally { H = null; }
      for (const ef of effects) if (ef && ef.run) { ef.run = false; if (ef.cleanup) ef.cleanup(); ef.cleanup = ef.fn() || undefined; }
      if (!dirty) return result;
    }
    throw new Error('render loop');
  };
  render();
  // Kelly's t758-gate finding: a mutant that removes the retry bound turns this into an endless
  // zero-delay setTimeout chain (each test below overrides global.setTimeout to fire at 0ms) — the
  // test's own bounded
  // `for` loop still returns, but the DANGLING effect keeps rescheduling itself forever and the
  // node:test PROCESS never exits, "the SUITE would hang rather than go red" (killed by hand after
  // ~10 min in her run). `unmount()` calls the effect's own cleanup — the SAME `clearTimeout` React
  // calls on a real unmount — stopping the chain for real, not just failing the test after a wait.
  const unmount = () => { for (const ef of effects) if (ef && ef.cleanup) ef.cleanup(); };
  return { render, unmount, get result() { return result; } };
}

const tick = () => new Promise((r) => setImmediate(r));
const AGENT = (id) => ({ id, name: id, cwd: `/repo/${id}`, command: 'claude', ptyId: `pty-${id}` });

/** t-2118: a MANUAL timer queue instead of real 0 ms timers. These tests used to collapse the hook's
 *  2.5 s retry delay to a real setTimeout(fn, 0) and then wait a FIXED number of setImmediate ticks.
 *  A 0 ms timer still needs >= 1 ms of wall clock, so whether three retries landed inside the ticks
 *  depended on how fast the machine was: on an idle box the ticks finished first ("got 1"), under
 *  suite load they did not. That is the "fails alone, passes in the suite, flips with HOME" flake
 *  (Oscar, t-2109 PART 4); HOME was incidental. Here time only moves when the test fires a timer, so
 *  the outcome no longer depends on wall-clock speed. clearTimeout really dequeues, so unmount()'s
 *  cleanup is still what stops a chain. */
function fakeTimers() {
  const realSet = global.setTimeout, realClear = global.clearTimeout;
  const queue = new Map();
  let next = 1;
  global.setTimeout = (fn, _ms, ...a) => { const id = next++; queue.set(id, () => fn(...a)); return id; };
  global.clearTimeout = (id) => { queue.delete(id); };
  const settle = async (h) => { for (let k = 0; k < 20; k++) { await tick(); h.render(); } };
  return {
    pending: () => queue.size,
    /** Settle, then fire the oldest pending timer and settle again, until none is pending or `maxTimers` fired. */
    async run(h, maxTimers = 50) {
      let fired = 0;
      await settle(h);
      while (queue.size && fired < maxTimers) {
        const [id, fn] = queue.entries().next().value;
        queue.delete(id);
        fn();
        fired++;
        await settle(h);
      }
      return fired;
    },
    restore() { global.setTimeout = realSet; global.clearTimeout = realClear; }
  };
}

test('t758 #2: a failed spawn is retried automatically — bounded, no manual click needed (the confirmed defect, closed)', { timeout: 5000 }, async () => {
  const clock = fakeTimers(); // the hook's 2.5 s delay, fired by hand
  let h;
  try {
    const store = makeStore({ agents: [], restorableAgents: [AGENT('a')], selectedId: null, select: () => {}, addAgent: () => {}, removeRestorableAgent: () => {} });
    let calls = 0;
    const spawnPty = async () => { calls++; return calls < 3 ? { ok: false, error: 'spawn refused (transient)' } : { ok: true, seedPrompt: undefined }; };
    const useRestoreTeam = loadUseRestoreTeam(store, spawnPty);
    h = mount(useRestoreTeam, { onboardingComplete: true });
    // Up to MAX_AUTO_RESTORE_ATTEMPTS (3) automatic tries, each after the collapsed delay, each an
    // async spawnPty call plus a re-render — a handful of ticks covers all of it comfortably.
    await clock.run(h);
    assert.ok(calls >= 3, `spawnPty must have been retried automatically at least 3 times (got ${calls}) — no manual click ever happened`);
  } finally { h?.unmount(); clock.restore(); }
});

test('t758 #2: the retry is BOUNDED — it gives up after MAX_AUTO_RESTORE_ATTEMPTS, never forever, and never a second launcher', { timeout: 5000 }, async () => {
  const clock = fakeTimers();
  let h;
  try {
    const store = makeStore({ agents: [], restorableAgents: [AGENT('a')], selectedId: null, select: () => {}, addAgent: () => {}, removeRestorableAgent: () => {} });
    let calls = 0;
    // Always fails — a persistent wedge (e.g. an unaccepted trust prompt) that a blind retry cannot fix.
    const spawnPty = async () => { calls++; return { ok: false, error: 'spawn refused (persistent)' }; };
    const useRestoreTeam = loadUseRestoreTeam(store, spawnPty);
    h = mount(useRestoreTeam, { onboardingComplete: true });
    await clock.run(h);
    assert.equal(calls, 3, `exactly MAX_AUTO_RESTORE_ATTEMPTS (3) tries, never more — got ${calls}`);
    // Give it a further, generous wait: no further calls must ever arrive.
    assert.equal(clock.pending(), 0, 'and no retry is left scheduled');
    await clock.run(h);
    assert.equal(calls, 3, 'no attempt beyond the bound, ever — this is not "retry forever"');
  } finally { h?.unmount(); clock.restore(); }
});

test('t758 #2: once every agent resolves, no further attempt runs (bounded by outcome, not just by count)', { timeout: 5000 }, async () => {
  const clock = fakeTimers();
  let h;
  try {
    let restorable = [AGENT('a')];
    const store = makeStore({
      agents: [], get restorableAgents() { return restorable; }, selectedId: null,
      select: () => {}, addAgent: () => {}, removeRestorableAgent: () => {}
    });
    // Patch getState to reflect the live `restorable` binding (the object literal above captures
    // it once); simplest is to override getState directly.
    store.getState = () => ({ agents: [], restorableAgents: restorable, selectedId: null, select: () => {}, addAgent: () => {}, removeRestorableAgent: () => {} });
    let calls = 0;
    const spawnPty = async () => { calls++; restorable = []; return { ok: true, seedPrompt: undefined }; }; // succeeds on the FIRST try
    const useRestoreTeam = loadUseRestoreTeam(store, spawnPty);
    h = mount(useRestoreTeam, { onboardingComplete: true });
    await clock.run(h);
    assert.equal(calls, 1, `a first-try success must not be retried again — got ${calls} calls`);
  } finally { h?.unmount(); clock.restore(); }
});

test('t758 #2 control: reverting to the pre-fix single-shot latch reopens the defect (removal-red)', { timeout: 5000 }, async () => {
  const clock = fakeTimers();
  let h;
  try {
    const store = makeStore({ agents: [], restorableAgents: [AGENT('a')], selectedId: null, select: () => {}, addAgent: () => {}, removeRestorableAgent: () => {} });
    let calls = 0;
    const spawnPty = async () => { calls++; return { ok: false, error: 'spawn refused (transient)' }; };
    const file = path.resolve(root, FILE);
    let src = fs.readFileSync(file, 'utf8');
    const anchor = 'autoStarted = true;\n        attempt();';
    assert.equal(src.split(anchor).length - 1, 1, 'mutation anchor must match exactly once');
    src = src.replace(anchor,
      "autoStarted = true;\n        autoRestoring = true;\n        emit();\n        void restoreTeam().finally(() => { autoRestoring = false; emit(); });");
    const out = ts.transpileModule(src, {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: file
    });
    const STUBS = {
      react: REACT,
      '@/store/store': { useStore: store },
      '@/store/config': { buildSpawnCommand: () => 'claude', inferAgentProvider: () => 'claude', tokenizeCommand: (c) => c.split(' ') },
      '@shared/agentRole': { roleForHiveSpawn: () => 'worker' },
      '@/i18n': { t: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key) }
    };
    const mod = { exports: {} };
    const localRequire = (request) => (STUBS[request] ? STUBS[request] : require(request));
    new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
    global.window = global.window || {};
    global.window.cth = { spawnPty, gitIsRepo: async () => false };
    h = mount(mod.exports.useRestoreTeam, { onboardingComplete: true });
    await clock.run(h);
    assert.throws(
      () => assert.ok(calls >= 3, 'spawnPty must have been retried automatically at least 3 times'),
      (e) => e instanceof assert.AssertionError,
      'with the fix reverted, the retry must not happen and the check must fail with its own message'
    );
    assert.equal(calls, 1, 'and it is really the pre-fix bug: exactly one attempt, ever, automatically');
  } finally { h?.unmount(); clock.restore(); }
});

test('t758 #2 control (Kelly\'s t758-gate MB1): dropping the attempts bound reopens "retry forever" — and unmount() is what actually stops the chain, not just the timeout', { timeout: 5000 }, async () => {
  const anchor = 'useStore.getState().restorableAgents.length && autoAttempts < MAX_AUTO_RESTORE_ATTEMPTS';
  const mutate = (text) => {
    assert.equal(text.split(anchor).length - 1, 1, 'mutation anchor must match exactly once');
    return text.replace(anchor, 'useStore.getState().restorableAgents.length');
  };
  const clock = fakeTimers();
  let h;
  try {
    const store = makeStore({ agents: [], restorableAgents: [AGENT('a')], selectedId: null, select: () => {}, addAgent: () => {}, removeRestorableAgent: () => {} });
    let calls = 0;
    const spawnPty = async () => { calls++; return { ok: false, error: 'spawn refused (persistent)' }; };
    const file = path.resolve(root, FILE);
    const src = mutate(fs.readFileSync(file, 'utf8'));
    const out = ts.transpileModule(src, {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: file
    });
    const STUBS = {
      react: REACT,
      '@/store/store': { useStore: store },
      '@/store/config': { buildSpawnCommand: () => 'claude', inferAgentProvider: () => 'claude', tokenizeCommand: (c) => c.split(' ') },
      '@shared/agentRole': { roleForHiveSpawn: () => 'worker' },
      '@/i18n': { t: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key) }
    };
    const mod = { exports: {} };
    const localRequire = (request) => (STUBS[request] ? STUBS[request] : require(request));
    new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
    global.window = global.window || {};
    global.window.cth = { spawnPty, gitIsRepo: async () => false };
    h = mount(mod.exports.useRestoreTeam, { onboardingComplete: true });
    // A BOUNDED number of ticks (unlike the removed test's premise, this loop itself can never
    // hang — it is bounded by iteration count, not by the retry chain) still proves the chain is
    // unbounded: with the real fix this would settle at 3 calls; here it keeps climbing. More ticks
    // than the bounded tests need (each retry round costs several event-loop turns).
    await clock.run(h, 50);
    assert.throws(
      () => assert.ok(calls <= 3, 'the mutant premise: without the bound, calls climb well past MAX_AUTO_RESTORE_ATTEMPTS'),
      (e) => e instanceof assert.AssertionError,
      'with the bound removed, retries must NOT stop at 3 and the check must fail with its own message'
    );
    assert.ok(calls > 3, `and they really did keep climbing (${calls} calls) — the unbounded chain Kelly's gate found`);
    // The point of this test: unmount() (React's own real cleanup path — clearTimeout on the
    // pending timer) is what actually stops it. Without calling it, this dangling chain would be
    // exactly what "hangs the whole test FILE for ~10 minutes" in Kelly's run (a real setTimeout
    // callback keeps firing, keeps rescheduling, keeps the event loop — and node:test's process —
    // alive long after this test function has returned).
    h.unmount();
    const after = calls;
    assert.equal(clock.pending(), 0, 'unmount() cleared the pending retry timer');
    await clock.run(h);
    assert.equal(calls, after, 'once unmounted, the chain is truly stopped — not just outpaced by the timeout');
  } finally { h?.unmount(); clock.restore(); }
});
