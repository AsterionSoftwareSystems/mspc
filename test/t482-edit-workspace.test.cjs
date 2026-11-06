'use strict';

/**
 * t-482 (0.5.2 parity, Jim's G7, card t-482): EDIT AGENT shows the agent's Workspace, as ADD does. Under Pro it is a
 * READ-ONLY section: the project, the folder the agent runs in (its own worktree when git isolation is on) and git
 * isolation on/off. It is text in Row labels, not a control, so the keyboard order and the save stay exactly as
 * t-558 pins them. Changing the folder or isolation is a later step (it applies on the next respawn).
 * The dialog is shared: Office (the Chill skin) does not draw the section and stays byte-identical (t558's pins).
 * ADD is unchanged (this commit does not touch AddAgentModal).
 *
 * EditAgentModal is RENDERED with t558's harness (copied verbatim), with fixtures that carry a folder and a worktree.
 *
 * NOT PROVEN here: how it looks in the app.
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

const AGENT = { id: 'jim', name: 'Jim', character: 'jim', accent: 'sky', provider: 'claude', model: 'fable', account: undefined, description: 'writes', goal: '', command: 'claude',
  project: 'paper-co', cwd: '/home/u/work/msp-company' }; // t-482b (Kelly): a project that is NOT part of its cwd, so a swap shows
const ISOLATED = { ...AGENT, id: 'pam', name: 'Pam', cwd: '/home/u/work/msp-company/.worktrees/pam', worktreePath: '/home/u/work/msp-company/.worktrees/pam' };

/** The settled modal at `skin` and viewport `width`: its element tree and its HTML. */
async function open(skin, width, Modal = loadModal().EditAgentModal, agent = AGENT) {
  SKIN = skin;
  window.innerWidth = width;
  const m = mount(Modal, { agent, onClose() {} });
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

const cellOf = (tree) => byData(tree, 'data-edit-workspace-cell')[0];
/** t-482b: the text of the ONE element carrying `attr` (a read-only value is a plain string child). */
const valueOf = (tree, attr) => { const els = byData(tree, attr); assert.equal(els.length, 1, `one ${attr}`); return els[0].props.children; };

test('Pro: Edit shows the Workspace section with the agent\'s real values (project, the folder it runs in, isolation off)', async () => {
  const { tree } = await open('professional', 1280);
  const cell = cellOf(tree);
  assert.ok(cell, 'the Workspace cell is drawn under Pro');
  const h = text(cell);
  for (const s of ['addAgent.sections.workspace.label', 'editAgent.workspaceHint', 'addAgent.project', 'editAgent.runsIn', 'addAgent.gitIsolation', 'editAgent.isolationOff']) {
    assert.ok(h.includes(s), `shows ${s}`);
  }
  // t-482b (Kelly's BLOCK): each value on ITS OWN element, not somewhere in the cell.
  assert.equal(valueOf(tree, 'data-workspace-project'), 'paper-co', 'Project shows agent.project');
  assert.equal(valueOf(tree, 'data-workspace-cwd'), '/home/u/work/msp-company', 'Runs in shows agent.cwd');
  assert.match(h, /data-workspace-isolation="off"/);
  assert.equal(cell.props.style.gridColumn, '1 / -1', 'it spans both columns');
  assert.equal(cell.props.style.gridRow, '4', 'below the rows t-558 pins (1-3)');
});

test('Pro, an isolated agent: isolation on, and it runs in its own worktree', async () => {
  const { tree } = await open('professional', 1280, undefined, ISOLATED);
  const h = text(cellOf(tree));
  assert.equal(valueOf(tree, 'data-workspace-cwd'), ISOLATED.worktreePath, 'Runs in is the worktree');
  assert.equal(valueOf(tree, 'data-workspace-project'), 'paper-co', 'Project is still the picked project');
  assert.match(h, /data-workspace-isolation="on"/);
  assert.ok(h.includes('editAgent.isolationOn') && !h.includes('editAgent.isolationOff'));
  assert.ok(h.includes('/home/u/work/msp-company/.worktrees/pam'), 'the folder it runs in is the worktree');
});

test('READ-ONLY: no control in the section, the same controls as Office, and save sends no workspace field', async () => {
  const pro = await open('professional', 1280);
  assert.doesNotMatch(text(cellOf(pro.tree)), /<(input|textarea|select|button)\b/, 'nothing to edit, nothing to focus');
  const office = await open('office', 1280);
  assert.deepEqual(controls(pro.html), controls(office.html), 'the same controls, in the same keyboard order');
  updates.length = 0;
  const [save] = findAll(pro.tree, (el) => el.props && el.props.variant === 'primary'); // t558's lookup (the unrendered PixelButton)
  save.props.onClick();
  assert.equal(updates.length, 1);
  for (const k of ['cwd', 'project', 'worktreePath']) assert.ok(!(k in updates[0][1]), `save does not send ${k}`);
});

test('Pro, a narrow window: the section is there, one column, after the briefing', async () => {
  const { tree, html } = await open('professional', 500);
  const cell = cellOf(tree);
  assert.ok(cell);
  assert.equal(cell.props.style.gridColumn, '1');
  assert.equal(cell.props.style.gridRow, undefined, 'it stacks in DOM order');
  assert.ok(html.indexOf('addAgent.sections.briefing.label') < html.indexOf('addAgent.sections.workspace.label'));
});

test('Office (the shared dialog, the Chill skin): no Workspace section', async () => {
  const { tree, html } = await open('office', 1280);
  assert.equal(cellOf(tree), undefined);
  assert.ok(!html.includes('editAgent.runsIn') && !html.includes('addAgent.sections.workspace.label'));
});

test('i18n: the four new strings in every locale', () => {
  for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const e = JSON.parse(fs.readFileSync(path.join(root, `src/renderer/src/i18n/locales/${l}.json`), 'utf8')).editAgent;
    for (const k of ['workspaceHint', 'runsIn', 'isolationOn', 'isolationOff']) assert.ok(typeof e[k] === 'string' && e[k].trim(), `${l}: editAgent.${k}`);
  }
});

// ── NEGATIVE CONTROLS: each mutant of the real source must turn a check above red ──
const REAL = fs.readFileSync(FILE, 'utf8');
function mutant(from, to) {
  assert.equal(REAL.split(from).length, 2, `control anchor must occur exactly once: ${from}`);
  return loadModal(REAL.replace(from, to)).EditAgentModal;
}

test('CONTROL: without the Pro cell, Edit shows no Workspace', async () => {
  const { tree } = await open('professional', 1280, mutant("                <div data-edit-workspace-cell style={{ ...at('1 / -1', '4'), marginTop: 4 }}>{workspaceSection}</div>\n", ''));
  assert.equal(cellOf(tree), undefined);
});

test('CONTROL: isolation read backwards → the isolated agent reads "off"', async () => {
  const M = mutant("agent.worktreePath ? t('editAgent.isolationOn') : t('editAgent.isolationOff')", "agent.worktreePath ? t('editAgent.isolationOff') : t('editAgent.isolationOn')");
  const h = text(cellOf((await open('professional', 1280, M, ISOLATED)).tree));
  assert.ok(h.includes('editAgent.isolationOff'));
});

test('CONTROL (t-482b, Kelly): the Project row showing the folder instead → caught', async () => {
  const M = mutant('<span data-workspace-project style={readOnlyValue}>{agent.project}</span>', '<span data-workspace-project style={readOnlyValue}>{agent.cwd}</span>');
  const { tree } = await open('professional', 1280, M);
  assert.notEqual(valueOf(tree, 'data-workspace-project'), 'paper-co');
});
