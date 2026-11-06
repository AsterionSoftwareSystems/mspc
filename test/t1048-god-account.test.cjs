'use strict';

/**
 * t-1048 (human request, account 1 at 97% of its weekly cap, no way to move god to
 * account 2 from the UI): god's own engine row (CommandCenterPanel.tsx's renderGodEngine)
 * gains the SAME Claude account picker EditAgentModal already gives every worker
 * (EditAgentModal's `accountRow`, its claude-only branch — same default-option shape, same
 * shownAccountLabel, same source list) plus the SAME accountChangeStartsNewSession confirm.
 * No new backend: `restartWithModel`'s spawnPty call and the post-success `updateAgent` patch
 * already carried `account` for every agent including god; the only gap was a renderer control.
 *
 * Harness: the `floor()`/`mount()` idiom from t559-s2-orchestrator-card.test.cjs — FloorTab is
 * MOUNTED with a hook harness (real useState/useEffect), so Select.onChange and the Apply
 * button's onClick are REAL closures, not stubs. `godEngineRow()` is copied from the same file:
 * it finds AgentFloorControls' `renderGodEngine` prop (present under both skins, since
 * AgentFloorControls is called for god too even when Pro's own skin-gate keeps it from using the
 * prop) and calls it directly, independent of skin.
 *
 * God's spec for this file (verbatim): "el selector aparece solo para god con provider Claude;
 * Aplicar con otra cuenta llama al mismo update que EditAgentModal; un mutante que saque el
 * confirm tiene que fallar." "Only for god" is structural and already pinned elsewhere
 * (renderGodEngine is never called for a non-god agent — see t559's own CONTROL test for the
 * double-render gate); this file covers the two things that are actually new: the Claude-only
 * gate on the picker itself, and the confirm.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');

const root = path.join(__dirname, '..');
const CC = path.join(root, 'src/renderer/src/components/CommandCenterPanel.tsx');

let H = null;
const hook = (n) => (...a) => (H ? H[n] : React[n])(...a);
const REACT = Object.assign({}, React, { useState: hook('useState'), useEffect: hook('useEffect'), useLayoutEffect: hook('useEffect'), useCallback: hook('useCallback'), useMemo: hook('useMemo'), useRef: hook('useRef') });
REACT.default = REACT;
const realSetInterval = global.setInterval;
global.setInterval = (...a) => { const h = realSetInterval(...a); if (h && h.unref) h.unref(); return h; };

// ── window.cth: records every call restartWithModel makes, success by default ──────────────
const spawnCalls = [];
const updateCalls = [];
const confirmCalls = [];
let confirmAnswer = true;
let CONFIG = { claudeProfiles: [{ id: 'cuenta-2', label: 'Account 2' }, { id: 'cuenta-3', label: 'Account 3' }] };

global.window = {
  cth: {
    getConfig: async () => CONFIG,
    spawnPty: async (opts) => { spawnCalls.push(opts); return { ok: true }; },
    killPty: async () => ({ ok: true }),
    floorCwdCheck: async () => ({}),
    hiveRegistry: async () => ({ agents: {} }),
    resolveSessionCwd: async () => true,
    updateConfig: async () => {},
    hiveSend: async () => ({ ok: true })
  },
  confirm: (msg) => { confirmCalls.push(msg); return confirmAnswer; },
  addEventListener() {}, removeEventListener() {}
};
global.document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible', hidden: false };

function mount(Comp, props) {
  const slots = [], effects = []; let i = 0, e = 0, dirty = false;
  const fake = { useState(init) { const k = i++; if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init; return [slots[k], (v) => { const n = typeof v === 'function' ? v(slots[k]) : v; if (!Object.is(n, slots[k])) { slots[k] = n; dirty = true; } }]; },
    useCallback: (f) => f, useMemo: (f) => f(), useRef(v) { const k = i++; if (!(k in slots)) slots[k] = { current: v }; return slots[k]; },
    useEffect(fn, deps) { const k = e++, prev = effects[k]; if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) effects[k] = { fn, deps, run: true, cleanup: prev && prev.cleanup }; } };
  return {
    render() {
      for (let n = 0; n < 10; n++) {
        dirty = false; i = 0; e = 0; H = fake;
        let tree;
        try { tree = Comp(props); } finally { H = null; }
        for (const ef of effects) if (ef && ef.run) { ef.run = false; if (ef.cleanup) ef.cleanup(); ef.cleanup = ef.fn() || undefined; }
        if (!dirty) return tree;
      }
      throw new Error('render loop');
    }
  };
}
function findAll(node, pred, out = []) {
  if (Array.isArray(node)) { for (const c of node) findAll(c, pred, out); return out; }
  if (!node || typeof node !== 'object' || !node.props) return out;
  if (pred(node)) out.push(node);
  for (const v of Object.values(node.props)) if (v && typeof v === 'object') findAll(v, pred, out);
  return out;
}
const mutant = (from, to) => {
  const src = fs.readFileSync(CC, 'utf8');
  assert.ok(src.includes(from), `mutant anchor must exist: ${from.slice(0, 80)}`);
  return src.replace(from, to);
};

const GOD = { id: 'god', name: 'Michael', isGod: true, character: 'michael', accent: 'coral', description: 'runs the floor', model: 'claude-opus-5', cwd: '/w/hive', status: 'idle', ptyId: 'p0', account: undefined };
const STATE = { agents: [GOD], archivedAgents: [], toolCounts: {}, select() {}, updateAgent(id, patch) { updateCalls.push([id, patch]); } };
const useStore = (selector) => (typeof selector === 'function' ? selector(STATE) : STATE);
useStore.getState = () => STATE;

const STUBS = {
  ...require('./commandCenterPanelStubs.cjs').PANEL_STUBS,
  react: REACT,
  'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
  '@/store/store': { useStore, triggerHistoryVisible: () => false },
  '@/design/skin': { useAppSkin: () => 'professional' },
  '@/i18n/useDirection': { useRtl: () => false },
  '@/i18n/platformCopy': { osVariant: () => 'Mac', holdKeyVariant: () => 'Mac' },
  '@/hooks/usePtyParser': { usePtyParser: () => () => {} },
  '@/hooks/whenVisible': { whenVisible: (f) => f },
  '@/hooks/useTelemetry': { useFleetTelemetry: () => ({ breakers: {}, samples: {}, spark: {}, rate: {}, lastTool: {} }), isBreakerArmed: () => false, totalTokens: () => 0, fleetTokenTotal: () => 0 },
  '@/hooks/useTerminalTails': { useTerminalTails: () => ({}) },
  '@shared/imeGuard': { isComposingKey: () => false },
  '@shared/agentRole': { roleForHiveSpawn: () => '' },
  '@shared/agentProvider': { isGodEligible: () => true },
  // t-1048: a controllable stand-in close enough to the real resolveClaudeAccount-based
  // comparison for THIS harness's fixtures — two distinct ids never alias the same configDir here.
  '@shared/claudeProfiles': { accountChangeStartsNewSession: (_cfg, from, to) => from !== to, ACCOUNT_DEFAULT: 'default' },
  '@/i18n/shownAccountLabel': { shownAccountLabel: (p) => p.label },
  '@/scene/office/pickableCast': { drawnCharacterFor: (_t, a) => a.character },
  '@/store/config': {
    buildSpawnCommand: () => '', decodeProviderModel: () => null, encodeProviderModel: () => '',
    inferAgentProvider: () => 'claude', isClaudeProvider: (p) => p === 'claude',
    modelProvidersForAgent: () => [], modelsForProvider: () => [], providerCanResume: () => true,
    providerPreset: (p) => ({ id: p, label: p, supportsModel: true }), tokenizeCommand: () => [],
    AGENT_PROVIDER_PRESETS: [{ id: 'claude', label: 'Claude' }, { id: 'cursor', label: 'Cursor' }]
  },
  // t-1048: restartWithModel reads `oldEntry.term.cols` unconditionally (not just on resume) —
  // the inert stub in commandCenterPanelStubs.cjs returns undefined and would throw before
  // spawnPty is ever reached.
  './terminalPool': { acquireTerminal: () => ({ term: { cols: 80, rows: 24 }, fit: { fit: () => {} } }), disposeTerminal: () => {}, resetTerminal: () => {} },
  './terminalRecovery': { terminalInstanceKey: (id) => String(id) },
  './terminalFontSize': { DEFAULT_TERMINAL_FONT_SIZE: 12, MAX_TERMINAL_FONT_SIZE: 40, MIN_TERMINAL_FONT_SIZE: 8, getTerminalFontSize: () => 12, setTerminalFontSize: () => {}, useTerminalFontSize: () => 12 },
  './TerminalZoomControl': { TerminalZoomControl: () => null },
  './PixelPanel': { PixelPanel: (p) => React.createElement('div', { title: p.title }, p.children) },
  './PixelBadge': { PixelBadge: (p) => React.createElement('span', { 'data-badge': p.status }) },
  './PixelButton': { PixelButton: (p) => React.createElement('button', { title: p.title }, p.children ?? p.label ?? null) },
  './ProEffectNote': { ProEffectNote: (p) => React.createElement('div', { 'data-effect': '' }, p.children) },
  './ContextMeterBadge': { ContextMeterBadge: () => null },
  './Icon': { Icon: () => null },
  './SpritePortrait': { SpritePortrait: () => null },
  './KnightRiderInfoCard': { KnightRiderInfoCard: () => null, hasKnightRiderCard: () => false },
  './ProPageHeader': { ProPageHeader: (p) => React.createElement('div', {}, p.title, p.subtitle, p.children) },
  './feedScrollAnchor': { AT_TOP_THRESHOLD_PX: 4, wasAtTop: () => true, nextFeedScrollTop: () => 0 },
  './AgentChip': { AgentChip: () => null },
  './PtyTerminalView': { PtyTerminalView: () => null },
  './MessageQueueComposer': { MessageQueueComposer: () => null },
  './TasksKanban': { TasksKanban: () => null, parseTasks: () => [], taskCounts: () => ({ todo: 0, doing: 0, blocked: 0, done: 0 }), waitsOnHuman: () => false, POLL_MS: 5000, useHiveTasks: () => [] },
  './AskMeTab': { AskMeTab: () => null },
  './triggers/TriggersTab': { TriggersTab: () => null },
  './triggers/TriggerHistoryTab': { TriggerHistoryTab: () => null },
  './WorkersTab': { WorkersTab: () => null },
  './SkillsTab': { SkillsTab: () => null },
  './MemoryGraphPanel': { MemoryGraphPanel: () => null, topicTotalOf: () => 0, topicsOf: () => [] },
  './restoreArchivedAgent': { restoreArchivedLive: async () => ({ ok: true }) },
  './DeleteAgentModal': { DeleteAgentModal: () => null },
  './RecoverAgentModal': { RecoverAgentModal: () => null },
  './StuckBanner': { StuckBanner: () => null },
  './CrashNoticeBanner': { CrashNoticeBanner: () => null },
  './NewerBuildBanner': { NewerBuildBanner: () => null },
  './TeamsSidebarSection': { TeamsSidebarSection: () => null },
  '@/teams/applyChange': require('./load-ts.cjs')('src/renderer/src/teams/applyChange.ts'),
  './BlockedBanner': { BlockedBanner: () => null }
};
function load(source) {
  const out = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: CC
  }).outputText;
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out)(mod, mod.exports, (r) => {
    if (STUBS[r]) return STUBS[r];
    if (r.startsWith('.') || r.startsWith('@')) throw new Error(`unstubbed import ${r}`);
    return require(r);
  });
  return mod.exports;
}

/** FloorTab mounted as Pro; `{ tree(), rerender() }`. */
function floor({ source } = {}) {
  const { FloorTab } = load(source ?? fs.readFileSync(CC, 'utf8'));
  const m = mount(FloorTab, { seed: { text: '', seq: 0 }, tasks: [], agentQuery: '' });
  let tree = m.render();
  return { tree: () => tree, rerender: () => { tree = m.render(); } };
}
/** Flush the mount effect's `getConfig().then(...)` (two microtask hops) before reading state. */
const flush = () => new Promise((r) => setTimeout(r, 0));

/** Copied from t559-s2-orchestrator-card.test.cjs: the AgentFloorControls element always carries
 *  `renderGodEngine` as a prop (even under Pro, where the skin-gate just keeps it from using it),
 *  so this locates it and calls it directly — independent of skin. */
const godEngineRow = (f) => {
  const holder = findAll(f.tree(), (n) => typeof n.props.renderGodEngine === 'function')[0];
  assert.ok(holder, 'the god engine row is rendered');
  return holder.props.renderGodEngine(GOD);
};
/** Pro keeps god's engine row behind the orchestrator card's own Edit — open it first. */
const openGodEdit = (f) => {
  const btn = findAll(f.tree(), (n) => n.props['data-orchestrator-edit'] !== undefined)[0];
  assert.ok(btn, 'the orchestrator card\'s Edit button is rendered');
  btn.props.onClick();
  f.rerender();
};
const accountSelect = (row) => findAll(row, (n) => typeof n.props.onChange === 'function' && Array.isArray(n.props.children)
  && n.props.children.some((c) => c && c.type === 'option' && c.props.children === 'addAgent.accountDefault'));
const engineSelect = (row) => findAll(row, (n) => typeof n.props.onChange === 'function' && Array.isArray(n.props.children)
  && n.props.children.some((c) => c && c.type === 'option' && c.props.value === 'cursor'));
const applyBtn = (row) => findAll(row, (n) => typeof n.props.onClick === 'function' && n.props.children === 'commandCenter.apply')[0];

function reset() {
  spawnCalls.length = 0; updateCalls.length = 0; confirmCalls.length = 0; confirmAnswer = true;
}

// ── the picker's own gate: Claude only ──────────────────────────────────────────────────────

test('the account Select appears behind god\'s Edit when the engine provider is Claude, with the default option plus every profile', async () => {
  reset();
  const f = floor();
  await flush();
  f.rerender();
  openGodEdit(f);
  const row = godEngineRow(f);
  const found = accountSelect(row);
  assert.equal(found.length, 1, 'exactly one account Select');
  const opts = found[0].props.children.map((c) => c.props.value);
  // t-2116 F2 (Jim's review): the default option's value is the EXPLICIT ACCOUNT_DEFAULT
  // sentinel now, never '' -- picking "Default" must save a value resolveClaudeAccount can
  // tell apart from "never named an account at all" (which is what '' / undefined meant).
  assert.deepEqual(opts, ['default', 'cuenta-2', 'cuenta-3'], 'the default option (ACCOUNT_DEFAULT) plus every claudeProfiles entry, in order');
});

test('CONTROL: switching the engine to a non-Claude provider removes the account Select (the picker really is Claude-only)', async () => {
  reset();
  const f = floor();
  await flush();
  f.rerender();
  openGodEdit(f);
  const before = godEngineRow(f);
  assert.equal(accountSelect(before).length, 1, 'present on claude');
  engineSelect(before)[0].props.onChange('cursor');
  f.rerender();
  const after = godEngineRow(f);
  assert.equal(accountSelect(after).length, 0, 'gone once the engine is not Claude');
});

// ── Apply with a different account: same update as EditAgentModal, plus the live respawn ────

test('Apply with a different account persists it via the SAME updateAgent EditAgentModal uses, and respawns on it', async () => {
  reset();
  const f = floor();
  await flush();
  f.rerender();
  openGodEdit(f);
  const row = godEngineRow(f);
  accountSelect(row)[0].props.onChange('cuenta-2');
  f.rerender();
  await applyBtn(godEngineRow(f)).props.onClick();

  assert.equal(confirmCalls.length, 1, 'the account-change confirm fired (and only that one)');
  assert.equal(confirmCalls[0], 'editAgent.confirmAccountChange', 'the SAME confirm key EditAgentModal shows for a worker');
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].account, 'cuenta-2', 'the live respawn carries the newly-picked account');
  assert.equal(updateCalls.length, 1);
  const [id, patch] = updateCalls[0];
  assert.equal(id, 'god');
  assert.equal(patch.account, 'cuenta-2', 'the persisted record is updated through the same updateAgent(id, {account}) EditAgentModal.save() uses');
});

test('declining the account-change confirm blocks both the respawn and the persisted update', async () => {
  reset();
  confirmAnswer = false;
  const f = floor();
  await flush();
  f.rerender();
  openGodEdit(f);
  const row = godEngineRow(f);
  accountSelect(row)[0].props.onChange('cuenta-2');
  f.rerender();
  await applyBtn(godEngineRow(f)).props.onClick();

  assert.equal(confirmCalls.length, 1);
  assert.equal(spawnCalls.length, 0, 'declined — nothing was spawned');
  assert.equal(updateCalls.length, 0, 'declined — nothing was persisted');
});

// ── mutant: removing the confirm's guard must make the decline test above fail ──────────────

test('CONTROL: without the account-change confirm\'s guard, a DECLINED confirm no longer blocks anything (proves the test above would fail)', async () => {
  reset();
  confirmAnswer = false; // the user declines — the real code must stop here; the mutant must not
  const mutated = mutant(
    "if (!window.confirm(t('editAgent.confirmAccountChange', { name: a.name }))) return;",
    ''
  );
  const f = floor({ source: mutated });
  await flush();
  f.rerender();
  openGodEdit(f);
  const row = godEngineRow(f);
  accountSelect(row)[0].props.onChange('cuenta-2');
  f.rerender();
  await applyBtn(godEngineRow(f)).props.onClick();

  assert.equal(spawnCalls.length, 1, 'the mutant proceeds to spawn even though the user declined — the guard was the only thing stopping it');
  assert.equal(updateCalls.length, 1, 'and persists the account change too — the real code (tested above) must never do this on a decline');
});
