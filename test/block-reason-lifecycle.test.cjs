'use strict';

/**
 * `blockReason` used to OUTLIVE the block. The parser writes status five ways —
 * idle, working twice, blocked, and the sub-agent arm — and until t-416 only the
 * last of those cleared the reason. `updateAgent` is a shallow merge, so once the
 * god blocked once the object stayed in the store through every later transition:
 * the agent went back to work and the store still said why it had stopped.
 *
 * It was unobservable, which is why it was not urgent and not a bug report. The
 * banner's mount also checks `status === 'blocked'`, so nothing rendered it. But
 * the next reader of `agent.blockReason` has no reason to suspect that check is
 * required, and would get a stale reason presented as a current one. A value that
 * survives the condition that produced it is a lie with a deferred date.
 *
 * THE PARSER IS RUN FOR REAL. usePtyParser is a hook, so it is called inside a
 * probe component that react-dom's server renderer renders once; useRef and
 * useCallback work during render, which is all this hook needs to hand back its
 * stream callback. That callback is then fed the same text a pty would carry.
 * The ANSI stripper is the real module, not a stub — it decides what the parser
 * actually sees.
 *
 * THE ASSERTION IS `in`, NOT `=== undefined`, AND THAT IS THE WHOLE POINT.
 * A shallow merge only overwrites the keys it is handed, so a patch that simply
 * OMITS blockReason leaves the old one in place — and `patch.blockReason ===
 * undefined` is true for an absent key just as it is for a cleared one. Asserting
 * the value alone would have stayed green against the exact bug this file exists
 * for.
 *
 * WHAT THIS DOES NOT PROVE: that the 4-second idle timer fires on a real clock.
 * The timer is captured and invoked directly, so what is pinned is the patch that
 * the timeout writes, not the delay before it.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ts = require('typescript');
const fs = require('node:fs');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');

// The idle path goes through window.setTimeout. Capturing the callback instead
// of waiting four seconds keeps this a unit test; firing it by hand is what
// exercises the idle patch.
const pending = [];
globalThis.window = {
  setTimeout: (fn) => pending.push(fn),
  clearTimeout: () => {}
};

let patches = [];
let agents = [];
const state = {
  updateAgent: (id, patch) => { patches.push({ id, patch }); },
  pushFeed: () => {},
  agents: []
};
const useStore = (selector) => (typeof selector === 'function' ? selector(state) : state);
useStore.getState = () => ({ ...state, agents });

const STUBS = {
  '@/store/store': { useStore },
  '@/components/ansiText': loadTs('src/renderer/src/components/ansiText.ts'),
  // t-2113: usePtyParser now imports BLOCK_HINTS from here (pulled out so the background
  // status poll can reuse the same classification without a mounted view). Real module, not
  // a stub, same as ansiText above — it is pure (no React, no window) and this file's whole
  // point is running the parser for real.
  './ptyScreenStatus': loadTs('src/renderer/src/hooks/ptyScreenStatus.ts')
};

function loadHook(relativePath) {
  const file = path.resolve(root, relativePath);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true
    },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (request) => STUBS[request] ?? require(request);
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}

const { usePtyParser } = loadHook('src/renderer/src/hooks/usePtyParser.ts');

/** Render once to get the stream callback the hook hands to PtyTerminalView. */
function parser(agentId = 'god') {
  let fn = null;
  const Probe = () => { fn = usePtyParser(agentId); return null; };
  renderToStaticMarkup(React.createElement(Probe));
  assert.ok(typeof fn === 'function', 'the hook must return the stream callback');
  return fn;
}

function feed(chunk, { isGod = true } = {}) {
  patches = [];
  pending.length = 0;
  agents = [{ id: 'god', isGod }];
  parser()(chunk);
  return patches;
}

const clears = (patch) =>
  Object.prototype.hasOwnProperty.call(patch, 'blockReason') && patch.blockReason === undefined;

test('a tool line puts the agent back to work AND drops the stale reason', () => {
  const [first] = feed('● Read SPEC.md\n');
  assert.ok(first, 'a tool line must produce a patch at all');
  assert.equal(first.patch.status, 'working', 'the transition under test is the one to working');
  assert.ok(clears(first.patch),
    'the working patch does not clear blockReason — a shallow merge leaves the old reason '
    + 'in the store, so the agent goes back to work still carrying why it stopped');
});

test('a running turn with no tool line drops it too', () => {
  // The prose/thinking path: the spinner footer is up but nothing was called.
  const [first] = feed('thinking about it… esc to interrupt\n');
  assert.ok(first, 'the running path must produce a patch');
  assert.equal(first.patch.status, 'working');
  assert.ok(clears(first.patch), 'the running-without-a-tool patch leaves blockReason behind');
});

test('drifting to idle drops it as well', () => {
  feed('just some prose with nothing to match\n');
  assert.equal(pending.length, 1, 'quiet output must schedule the idle drift — otherwise this test proves nothing');
  patches = [];
  pending[0]();
  const [idle] = patches;
  assert.ok(idle, 'the idle timeout must write a patch');
  assert.equal(idle.patch.status, 'idle');
  assert.ok(clears(idle.patch), 'the idle patch leaves blockReason behind');
});

test('the block itself still SETS a reason — this clears on the way out, not on the way in', () => {
  const [first] = feed('Do you want to proceed?\n');
  assert.ok(first, 'a prompt must produce a patch');
  assert.equal(first.patch.status, 'blocked');
  assert.equal(typeof first.patch.blockReason, 'object', 'the blocked patch must carry a reason');
  assert.ok(first.patch.blockReason.summary, 'with a summary the banner can show');
  assert.ok(Array.isArray(first.patch.blockReason.actions) && first.patch.blockReason.actions.length > 0,
    'and the actions the human is being asked for');
});

test('a sub-agent at a prompt is waiting, not blocked, and carries no reason', () => {
  // Only the god talks to the human. This arm already cleared the reason before
  // t-416; it is pinned so the clearing cannot be lost while the others gain it.
  const [first] = feed('Do you want to proceed?\n', { isGod: false });
  assert.ok(first);
  assert.equal(first.patch.status, 'waiting');
  assert.ok(clears(first.patch), 'a sub-agent must never carry a human-approval reason');
});

test('the clear is a PRESENT key, because a shallow merge only overwrites what it is given', () => {
  // The instrument check for this whole file. `patch.blockReason === undefined`
  // cannot tell "cleared" from "not mentioned", and not-mentioned is exactly the
  // bug. Proven here on a patch that really does omit it.
  const omits = { status: 'working' };
  assert.equal(omits.blockReason, undefined, 'an absent key reads as undefined — this is the trap');
  assert.equal(clears(omits), false, 'and the helper this file uses must NOT be fooled by it');
  assert.equal(clears({ status: 'working', blockReason: undefined }), true);
});
