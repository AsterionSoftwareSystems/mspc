'use strict';

/**
 * t-558 (Nicolás's markup, 2026-09-12-nicolas-edit-agent-model-column.png): in EDIT AGENT, under
 * Pro, the engine's MODEL + ACCOUNT + the "Engine changes are saved for the next restart" note
 * move to the empty right column, level with PROVIDER (which stays on the left), so the dialog
 * scrolls less. In a narrow window (~400-600px) it is one column and nothing is cut off. The
 * modal is shared: Office (the Chill skin) keeps its exact layout. Same controls, same keyboard
 * order (provider → model → account), same save.
 *
 * EditAgentModal is RENDERED: a small hook harness runs its effects (the config load), then
 * react-dom/server serialises it.
 *
 * NOT PROVEN here: how it looks. Nobody has seen it rendered in the app.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.join(__dirname, '..');
const FILE = path.join(root, 'src/renderer/src/components/EditAgentModal.tsx');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

let H = null;
const hook = (n) => (...a) => (H ? H[n] : React[n])(...a);
const REACT = Object.assign({}, React, { useState: hook('useState'), useEffect: hook('useEffect'), useLayoutEffect: hook('useEffect'), useCallback: hook('useCallback'), useMemo: hook('useMemo'), useRef: hook('useRef') });
REACT.default = REACT;

const CONFIG = { defaultModel: 'fable', providerDefaultModels: {}, claudeProfiles: [{ id: 'acct2', label: 'Account 2' }] };
global.window = { innerWidth: 1280, addEventListener() {}, removeEventListener() {}, confirm: () => true, cth: { getConfig: async () => CONFIG, codexAccountsList: async () => [{ name: "default", dir: "/tmp/.codex", login: "missing-dir" }], hiveRegistry: async () => ({ godId: null, agents: {} }) } };

let SKIN = 'office';
const updates = [];
const STATE = { officeTheme: 'office', updateAgent: (id, patch) => updates.push([id, patch]) };
const useStore = (sel) => (typeof sel === 'function' ? sel(STATE) : STATE);
useStore.getState = () => STATE;

const passthrough = (tag) => (p) => React.createElement(tag, null, p.children ?? null);
const STUBS = {
  react: REACT,
  'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
  '@shared/claudeProfiles': { keepLegacyWrapper: (_old, next) => next, accountChangeStartsNewSession: () => false, ACCOUNT_DEFAULT: 'default' },
  '@/i18n/shownAccountLabel': { shownAccountLabel: (p) => p.label, shownAgentAccountLabel: () => null }, // t-590 S16
  // t-2116 (kev5): the restart-now path's new imports.
  '@shared/agentRole': { roleForHiveSpawn: () => '' },
  './terminalPool': { resetTerminal: () => {} },
  './PixelPanel': { PixelPanel: (p) => React.createElement('section', { 'data-title': p.title }, p.children) },
  './PixelButton': { PixelButton: (p) => React.createElement('button', { onClick: p.onClick, 'data-variant': p.variant }, p.children) },
  './SpritePortrait': { SpritePortrait: () => null },
  './ProviderLogo': { ProviderLogo: () => null },
  './OlderModelsToggle': { OlderModelsToggle: () => null }, // t-937
  '@/store/store': { useStore },
  '@/scene/office/pickableCast': { pickableCast: () => [{ name: 'jim', displayName: 'Jim', blurbKey: 'b' }, { name: 'pam', displayName: 'Pam', blurbKey: 'b' }] },
  '@/scene/office/characterNames': {},
  '@/design/tokens': {},
  '@/store/config': {
    AGENT_PROVIDER_PRESETS: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex · GPT' }],
    buildSpawnCommand: (_c, model, provider) => `${provider} --model ${model}`,
    modelsForProvider: (p) => (p === 'claude' ? [{ id: 'fable', label: 'Fable 5.1' }, { id: 'opus', label: 'Opus 5' }] : []),
    // t-937: the real fold; this stub's models carry no `legacy`, so it shows them all, as before.
    visibleModels: (all) => ({ shown: [...all], hidden: 0 }),
    foldSummary: () => ({ hidden: 0, hasOlder: false }), // t-937: no legacy in this stub's lists
    inferAgentProvider: () => 'claude',
    providerPreset: () => ({ supportsModel: true }),
    isClaudeProvider: (p) => p === 'claude',
    tokenizeCommand: (c) => c.split(' ')
  },
  '@/design/skin': { useAppSkin: () => SKIN }
};

function loadModal(source = fs.readFileSync(FILE, 'utf8')) {
  const out = ts.transpileModule(source, {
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
  const fake = { useState(init) { const k = i++; if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init; return [slots[k], (v) => { const n = typeof v === 'function' ? v(slots[k]) : v; if (!Object.is(n, slots[k])) { slots[k] = n; dirty = true; } }]; },
    useCallback: (f) => f, useMemo: (f) => f(), useRef(v) { const k = i++; if (!(k in slots)) slots[k] = { current: v }; return slots[k]; },
    useEffect(fn, deps) { const k = e++, prev = effects[k]; if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) effects[k] = { fn, deps, run: true, cleanup: prev && prev.cleanup }; } };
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

const AGENT = { id: 'jim', name: 'Jim', character: 'jim', accent: 'sky', provider: 'claude', model: 'fable', account: undefined, description: 'writes', goal: '', command: 'claude' };

/** The settled modal at `skin` and viewport `width`: its element tree and its HTML. */
async function open(skin, width, Modal = loadModal().EditAgentModal) {
  SKIN = skin;
  window.innerWidth = width;
  const m = mount(Modal, { agent: AGENT, onClose() {} });
  await settle(m);
  return { m, tree: m.tree, html: renderToStaticMarkup(React.createElement(React.Fragment, null, m.tree)) };
}

/** Every focusable control, in DOM (= keyboard) order, by what it shows. */
function controls(html) {
  const out = [];
  const re = /<(input|textarea|button)\b[^>]*?(?:placeholder="([^"]*)")?[^>]*>([^<]*)/g;
  let x;
  while ((x = re.exec(html))) out.push(`${x[1]}:${x[2] || x[3] || ''}`);
  return out;
}

const byData = (tree, attr) => findAll(tree, (el) => el.props && el.props[attr] !== undefined);
const text = (el) => renderToStaticMarkup(React.createElement(React.Fragment, null, el));

test('Pro, a wide window: MODEL, ACCOUNT and the engine note sit in the right column, on PROVIDER\'s row', async () => {
  const { tree } = await open('professional', 1280);
  const grid = byData(tree, 'data-edit-layout')[0];
  assert.equal(grid.props['data-edit-layout'], 'two');
  assert.equal(grid.props.style.gridTemplateColumns, 'repeat(2, minmax(0, 1fr))');
  const right = byData(tree, 'data-edit-engine-right')[0];
  assert.equal(right.props.style.gridColumn, '2');
  assert.equal(right.props.style.gridRow, '3');
  const r = text(right);
  for (const s of ['addAgent.model', 'Fable 5.1', 'Opus 5', 'addAgent.account', 'Account 2', 'editAgent.engineNote']) assert.ok(r.includes(s), `right column holds ${s}`);
  assert.ok(!r.includes('addAgent.provider'), 'PROVIDER stays on the left');
  const providerCell = grid.props.children.find((c) => c && c.props && text(c).includes('addAgent.provider'));
  assert.equal(providerCell.props.style.gridColumn, '1');
  assert.equal(providerCell.props.style.gridRow, '3', 'the same row as the right block: level with PROVIDER');
});

test('Pro, a narrow window (500px): one column, in the same order, nothing left out', async () => {
  const { tree, html } = await open('professional', 500);
  const grid = byData(tree, 'data-edit-layout')[0];
  assert.equal(grid.props['data-edit-layout'], 'one');
  assert.equal(grid.props.style.gridTemplateColumns, 'minmax(0, 1fr)');
  for (const cell of grid.props.children.filter(Boolean)) {
    assert.equal(cell.props.style.gridColumn, '1');
    assert.equal(cell.props.style.gridRow, undefined, 'no fixed rows: the cells stack in DOM order');
  }
  const wide = await open('professional', 1280);
  assert.deepEqual(controls(html), controls(wide.html), 'every control is still there');
});

test('same controls in the same keyboard order in Office and in both Pro layouts (provider → model → account)', async () => {
  const office = controls((await open('office', 1280)).html);
  const proWide = controls((await open('professional', 1280)).html);
  const proNarrow = controls((await open('professional', 500)).html);
  assert.deepEqual(proWide, office);
  assert.deepEqual(proNarrow, office);
  const i = (label) => office.findIndex((c) => c.endsWith(label));
  assert.ok(i('Claude Code') < i('Fable 5.1') && i('Fable 5.1') < i('Account 2'), 'provider, then model, then account');
});

test('the same save: pick a model in the Pro layout, save, and updateAgent gets it', async () => {
  const { m } = await open('professional', 1280);
  findAll(m.tree, (el) => el.type === 'button' && text(el).includes('Opus 5'))[0].props.onClick();
  m.render();
  updates.length = 0;
  findAll(m.tree, (el) => el.props && el.props.variant === 'primary')[0].props.onClick();
  assert.equal(updates.length, 1);
  assert.equal(updates[0][1].model, 'opus');
  assert.equal(updates[0][1].command, 'claude --model opus');
});

// sha256 of the Office (Chill) renders at two widths, taken with this same harness from
// 7bba311's EditAgentModal.tsx (before t-558): Office is byte-identical.
const OFFICE_SHA256 = { 1280: "9b9e7c617b9226afce4af11941790049442d582490e9e8ba98f4141be85b7696", 500: "9b9e7c617b9226afce4af11941790049442d582490e9e8ba98f4141be85b7696" };

test('Office (the Chill skin) is byte-identical, wide and narrow (sha256 of 7bba311\'s renders)', async () => {
  for (const [w, pin] of Object.entries(OFFICE_SHA256)) assert.equal(sha((await open('office', Number(w))).html), pin, `Office at ${w}px moved`);
});

/** The Office hashes above (read by a one-off script, never by the suite). */
async function officeHashes() {
  const out = {};
  for (const w of [1280, 500]) out[w] = sha((await open('office', w)).html);
  return JSON.stringify(out);
}
module.exports = { officeHashes };

// ── NEGATIVE CONTROLS: each mutant of the real source must turn a check above red ──
const REAL = fs.readFileSync(FILE, 'utf8');
function mutant(from, to) {
  assert.equal(REAL.split(from).length, 2, `control anchor must occur exactly once: ${from}`);
  return loadModal(REAL.replace(from, to)).EditAgentModal;
}

test('CONTROL: the Pro layout for every skin → Office\'s render moves', async () => {
  const M = mutant("const proLayout = skin === 'professional' ?", 'const proLayout = true ?');
  assert.notEqual(sha((await open('office', 1280, M)).html), OFFICE_SHA256[1280]);
});

test('CONTROL: the engine block left in column 1 → it is not in the right column', async () => {
  const M = mutant("...at('2', '3'), display: 'flex'", "...at('1', '4'), display: 'flex'");
  const right = byData((await open('professional', 1280, M)).tree, 'data-edit-engine-right')[0];
  assert.notEqual(right.props.style.gridColumn, '2');
});

test('CONTROL: no narrow fallback → a 500px window still gets two columns', async () => {
  const M = mutant('viewportWidth >= PRO_TWO_COLUMN_MIN_VW', 'viewportWidth >= 0');
  const grid = byData((await open('professional', 500, M)).tree, 'data-edit-layout')[0];
  assert.notEqual(grid.props['data-edit-layout'], 'one');
});

test('CONTROL: account placed before model → the keyboard order check fails', async () => {
  const M = mutant('                  {modelRow}\n                  {accountRow}\n', '                  {accountRow}\n                  {modelRow}\n');
  const office = controls((await open('office', 1280)).html);
  assert.notDeepEqual(controls((await open('professional', 1280, M)).html), office);
});
