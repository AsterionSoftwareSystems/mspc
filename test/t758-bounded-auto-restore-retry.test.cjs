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
  return { render, get result() { return result; } };
}

const tick = () => new Promise((r) => setImmediate(r));
const AGENT = (id) => ({ id, name: id, cwd: `/repo/${id}`, command: 'claude', ptyId: `pty-${id}` });

test('t758 #2: a failed spawn is retried automatically — bounded, no manual click needed (the confirmed defect, closed)', async () => {
  const realSetTimeout = global.setTimeout;
  global.setTimeout = (fn, _ms, ...a) => realSetTimeout(fn, 0, ...a); // collapse the real 2.5s delay for the test
  try {
    const store = makeStore({ agents: [], restorableAgents: [AGENT('a')], selectedId: null, select: () => {}, addAgent: () => {}, removeRestorableAgent: () => {} });
    let calls = 0;
    const spawnPty = async () => { calls++; return calls < 3 ? { ok: false, error: 'spawn refused (transient)' } : { ok: true, seedPrompt: undefined }; };
    const useRestoreTeam = loadUseRestoreTeam(store, spawnPty);
    const h = mount(useRestoreTeam, { onboardingComplete: true });
    // Up to MAX_AUTO_RESTORE_ATTEMPTS (3) automatic tries, each after the collapsed delay, each an
    // async spawnPty call plus a re-render — a handful of ticks covers all of it comfortably.
    for (let n = 0; n < 30; n++) { await tick(); h.render(); }
    assert.ok(calls >= 3, `spawnPty must have been retried automatically at least 3 times (got ${calls}) — no manual click ever happened`);
  } finally { global.setTimeout = realSetTimeout; }
});

test('t758 #2: the retry is BOUNDED — it gives up after MAX_AUTO_RESTORE_ATTEMPTS, never forever, and never a second launcher', async () => {
  const realSetTimeout = global.setTimeout;
  global.setTimeout = (fn, _ms, ...a) => realSetTimeout(fn, 0, ...a);
  try {
    const store = makeStore({ agents: [], restorableAgents: [AGENT('a')], selectedId: null, select: () => {}, addAgent: () => {}, removeRestorableAgent: () => {} });
    let calls = 0;
    // Always fails — a persistent wedge (e.g. an unaccepted trust prompt) that a blind retry cannot fix.
    const spawnPty = async () => { calls++; return { ok: false, error: 'spawn refused (persistent)' }; };
    const useRestoreTeam = loadUseRestoreTeam(store, spawnPty);
    const h = mount(useRestoreTeam, { onboardingComplete: true });
    for (let n = 0; n < 40; n++) { await tick(); h.render(); }
    assert.equal(calls, 3, `exactly MAX_AUTO_RESTORE_ATTEMPTS (3) tries, never more — got ${calls}`);
    // Give it a further, generous wait: no further calls must ever arrive.
    for (let n = 0; n < 20; n++) { await tick(); h.render(); }
    assert.equal(calls, 3, 'no attempt beyond the bound, ever — this is not "retry forever"');
  } finally { global.setTimeout = realSetTimeout; }
});

test('t758 #2: once every agent resolves, no further attempt runs (bounded by outcome, not just by count)', async () => {
  const realSetTimeout = global.setTimeout;
  global.setTimeout = (fn, _ms, ...a) => realSetTimeout(fn, 0, ...a);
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
    const h = mount(useRestoreTeam, { onboardingComplete: true });
    for (let n = 0; n < 30; n++) { await tick(); h.render(); }
    assert.equal(calls, 1, `a first-try success must not be retried again — got ${calls} calls`);
  } finally { global.setTimeout = realSetTimeout; }
});

test('t758 #2 control: reverting to the pre-fix single-shot latch reopens the defect (removal-red)', async () => {
  const realSetTimeout = global.setTimeout;
  global.setTimeout = (fn, _ms, ...a) => realSetTimeout(fn, 0, ...a);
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
    const h = mount(mod.exports.useRestoreTeam, { onboardingComplete: true });
    for (let n = 0; n < 30; n++) { await tick(); h.render(); }
    assert.throws(
      () => assert.ok(calls >= 3, 'spawnPty must have been retried automatically at least 3 times'),
      (e) => e instanceof assert.AssertionError,
      'with the fix reverted, the retry must not happen and the check must fail with its own message'
    );
    assert.equal(calls, 1, 'and it is really the pre-fix bug: exactly one attempt, ever, automatically');
  } finally { global.setTimeout = realSetTimeout; }
});
