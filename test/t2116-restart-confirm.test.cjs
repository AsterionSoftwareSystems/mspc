'use strict';

/**
 * t-2116 (kev5): a LIVE agent's account change must PERSIST AND RESTART on confirmation —
 * "Restart X now on Cuenta N?" — not just a warning that it "takes effect next restart"
 * (that was the whole complaint: the human tried a manual restart by hand and it kept
 * reverting). Declining aborts the WHOLE save, same as the pre-existing confirm did. Also:
 * the editor shows a visible mismatch note when the account the PROCESS is actually running
 * (registry.json, fetched via window.cth.hiveRegistry()) differs from the roster's own
 * record (agent.account) — a stale persisted-but-never-restarted edit, or an old manual one.
 *
 * EditAgentModal is RENDERED with the SAME hook-harness/stub convention t558/t482 use (a
 * small fake useState/useEffect runner, then react-dom/server for inspection); clicks fire
 * real onClick handlers, `settle()` drains the async restart's microtasks.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.join(__dirname, '..');
const FILE = path.join(root, 'src/renderer/src/components/EditAgentModal.tsx');

let H = null;
const hook = (n) => (...a) => (H ? H[n] : React[n])(...a);
const REACT = Object.assign({}, React, { useState: hook('useState'), useEffect: hook('useEffect'), useLayoutEffect: hook('useEffect'), useCallback: hook('useCallback'), useMemo: hook('useMemo'), useRef: hook('useRef') });
REACT.default = REACT;

const CONFIG = { defaultModel: 'fable', providerDefaultModels: {}, claudeProfiles: [{ id: 'cuenta-2', label: 'Cuenta 2' }] };

let confirmAnswer = true;
let confirmArgs = [];
const calls = { killPty: [], spawnPty: [], hiveRegistryCalls: 0 };
let registryAccount; // what the "running process" is on, per window.cth.hiveRegistry()
let spawnResult = { ok: true };
let killResult = { ok: true };

global.window = {
  innerWidth: 1280, addEventListener() {}, removeEventListener() {},
  confirm: (msg) => { confirmArgs.push(msg); return confirmAnswer; },
  cth: {
    getConfig: async () => CONFIG,
    codexAccountsList: async () => [],
    hiveRegistry: async () => { calls.hiveRegistryCalls++; return { godId: null, agents: { jim: { id: 'jim', name: 'Jim', cwd: '/w/a', account: registryAccount } } }; },
    killPty: async (id) => { calls.killPty.push(id); return killResult; },
    spawnPty: async (opts) => { calls.spawnPty.push(opts); return spawnResult; }
  }
};

let SKIN = 'office';
const updates = [];
const STATE = { officeTheme: 'office', updateAgent: (id, patch) => updates.push([id, patch]) };
const useStore = (sel) => (typeof sel === 'function' ? sel(STATE) : STATE);
useStore.getState = () => STATE;

const nothing = () => null;
const passthrough = (tag) => (p) => React.createElement(tag, null, p.children ?? null);
const STUBS = {
  react: REACT,
  'react-i18next': { useTranslation: () => ({ t: (k, vars) => (vars ? `${k}:${JSON.stringify(vars)}` : k) }) },
  '@shared/claudeProfiles': { keepLegacyWrapper: (_old, next) => next, accountChangeStartsNewSession: (_cfg, before, after) => before !== after, ACCOUNT_DEFAULT: 'default' },
  '@/i18n/shownAccountLabel': { shownAccountLabel: (p) => p.label, shownAgentAccountLabel: () => null },
  '@shared/agentRole': { roleForHiveSpawn: () => 'agent' },
  './terminalPool': { resetTerminal: (id) => calls.killPty.includes(id) || true },
  './PixelPanel': { PixelPanel: passthrough('section') },
  './PixelButton': { PixelButton: (p) => React.createElement('button', { onClick: p.onClick, disabled: p.disabled, 'data-variant': p.variant }, p.children) },
  './SpritePortrait': { SpritePortrait: nothing },
  './ProviderLogo': { ProviderLogo: nothing },
  './OlderModelsToggle': { OlderModelsToggle: nothing },
  '@/store/store': { useStore },
  '@/scene/office/pickableCast': { pickableCast: () => [{ name: 'jim', displayName: 'Jim', blurbKey: 'b' }] },
  '@/scene/office/characterNames': {},
  '@/design/tokens': {},
  '@/store/config': {
    AGENT_PROVIDER_PRESETS: [{ id: 'claude', label: 'Claude Code' }],
    buildSpawnCommand: (_c, model) => `claude --model ${model ?? 'fable'}`,
    modelsForProvider: () => [{ id: 'fable', label: 'Fable 5.1' }],
    visibleModels: (all) => ({ shown: [...all], hidden: 0 }),
    foldSummary: () => ({ hidden: 0, hasOlder: false }),
    inferAgentProvider: () => 'claude',
    providerPreset: () => ({ supportsModel: true }),
    isClaudeProvider: () => true,
    tokenizeCommand: (c) => c.split(' ')
  },
  '@/design/skin': { useAppSkin: () => SKIN }
};

function loadModal() {
  const out = ts.transpileModule(fs.readFileSync(FILE, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: FILE
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => {
    if (r in STUBS) return STUBS[r];
    if (r.startsWith('.') || r.startsWith('@')) throw new Error('unstubbed ' + r);
    return require(r);
  });
  return mod.exports;
}

function mount(Comp, props) {
  const slots = [], effects = []; let i = 0, e = 0, dirty = false, tree = null;
  const fake = {
    useState(init) { const k = i++; if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init; return [slots[k], (v) => { const n = typeof v === 'function' ? v(slots[k]) : v; if (!Object.is(n, slots[k])) { slots[k] = n; dirty = true; } }]; },
    useCallback: (f) => f, useMemo: (f) => f(), useRef(v) { const k = i++; if (!(k in slots)) slots[k] = { current: v }; return slots[k]; },
    useEffect(fn, deps) { const k = e++, prev = effects[k]; if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) effects[k] = { fn, deps, run: true, cleanup: prev && prev.cleanup }; }
  };
  const render = () => { for (let n = 0; n < 10; n++) { dirty = false; i = 0; e = 0; H = fake; try { tree = Comp(props); } finally { H = null; } for (const ef of effects) if (ef && ef.run) { ef.run = false; if (ef.cleanup) ef.cleanup(); ef.cleanup = ef.fn() || undefined; } if (!dirty) return tree; } throw new Error('render loop'); };
  render(); return { render, get tree() { return tree; } };
}
const settle = async (m) => { for (let k = 0; k < 6; k++) { await new Promise((r) => setImmediate(r)); m.render(); } };
function findAll(node, pred, out = []) {
  if (Array.isArray(node)) { for (const n of node) findAll(n, pred, out); return out; }
  if (!node || typeof node !== 'object' || !node.props) return out;
  if (pred(node)) out.push(node);
  for (const v of Object.values(node.props)) if (v && typeof v === 'object') findAll(v, pred, out);
  return out;
}
const text = (el) => renderToStaticMarkup(React.createElement(React.Fragment, null, el));

const LIVE_AGENT = { id: 'jim', name: 'Jim', character: 'jim', accent: 'sky', provider: 'claude', model: 'fable', account: undefined, description: 'writes', goal: '', command: 'claude', cwd: '/w/a', ptyId: 'p1', isGod: false, isAssistant: false };

async function openLive() {
  const m = mount(loadModal().EditAgentModal, { agent: LIVE_AGENT, onClose() {} });
  await settle(m);
  return m;
}
function clickAccount(m, label) {
  findAll(m.tree, (el) => el.type === 'button' && text(el).includes(label))[0].props.onClick();
  m.render();
}
function clickSave(m) {
  findAll(m.tree, (el) => el.props && el.props.variant === 'primary')[0].props.onClick();
}

test.beforeEach(() => {
  confirmAnswer = true; confirmArgs = [];
  calls.killPty.length = 0; calls.spawnPty.length = 0; calls.hiveRegistryCalls = 0;
  registryAccount = undefined;
  spawnResult = { ok: true }; killResult = { ok: true };
  updates.length = 0;
});

test('live agent, account changed, confirmed: kills the old pty and spawns fresh with the new account', async () => {
  const m = await openLive();
  clickAccount(m, 'Cuenta 2');
  clickSave(m);
  await settle(m);
  assert.equal(confirmArgs.length, 1);
  assert.match(confirmArgs[0], /confirmRestartOnAccount/, 'the restart-now confirm, not the old "applies next restart" warning');
  assert.deepEqual(calls.killPty, ['p1']);
  assert.equal(calls.spawnPty.length, 1);
  assert.equal(calls.spawnPty[0].id, 'p1');
  assert.equal(calls.spawnPty[0].account, 'cuenta-2', 'the new account, explicit — this is what drives CLAUDE_CONFIG_DIR on the main side');
  assert.equal(calls.spawnPty[0].resume, false, 'an account change always starts a new session');
  assert.equal(updates.length, 1, 'persisted');
  assert.equal(updates[0][1].account, 'cuenta-2');
});

test('live agent, account changed, DECLINED: nothing is persisted and nothing is restarted', async () => {
  confirmAnswer = false;
  const m = await openLive();
  clickAccount(m, 'Cuenta 2');
  clickSave(m);
  await settle(m);
  assert.equal(confirmArgs.length, 1);
  assert.equal(calls.killPty.length, 0);
  assert.equal(calls.spawnPty.length, 0);
  assert.equal(updates.length, 0, 'the whole save is aborted, not just the account field');
});

test('a failed restart keeps the modal state visible in restartError, and does not silently report success', async () => {
  spawnResult = { ok: false, error: 'cwd does not exist' };
  const m = await openLive();
  clickAccount(m, 'Cuenta 2');
  clickSave(m);
  await settle(m);
  assert.equal(updates.length, 1, 'the roster patch still saves — only the live restart failed');
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, m.tree));
  assert.match(html, /cwd does not exist/);
});

test('mismatch note: the roster says one account, the registry says the process is running another', async () => {
  registryAccount = 'cuenta-2'; // the live process IS on cuenta-2 per the registry
  // LIVE_AGENT.account is undefined (the roster's own record) — a real mismatch.
  const m = await openLive();
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, m.tree));
  assert.match(html, /accountMismatch/);
  assert.equal(calls.hiveRegistryCalls, 1);
});

test('no mismatch note when the registry agrees with the roster', async () => {
  registryAccount = undefined; // matches LIVE_AGENT.account (both "default")
  const m = await openLive();
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, m.tree));
  assert.doesNotMatch(html, /accountMismatch/);
});

test('an account change that is NOT live (no ptyId) keeps the old "applies next restart" warning, never a restart attempt', async () => {
  const archived = { ...LIVE_AGENT, ptyId: undefined };
  const m = mount(loadModal().EditAgentModal, { agent: archived, onClose() {} });
  await settle(m);
  clickAccount(m, 'Cuenta 2');
  clickSave(m);
  await settle(m);
  assert.equal(confirmArgs.length, 1);
  assert.match(confirmArgs[0], /confirmAccountChange(?!OnAccount)/, 'the plain "applies next restart" text, not the restart-now one');
  assert.equal(calls.killPty.length, 0);
  assert.equal(calls.spawnPty.length, 0);
  assert.equal(updates.length, 1, 'still persisted — only the live restart is skipped');
});
