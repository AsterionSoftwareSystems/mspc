'use strict';

/**
 * t-559 stage 5 (plan hive/research/munder-difflin/t559-agents-page-plan-kelly.md, A21;
 * 0.5.2 `pro.agents.promptTitle` "Open {{name}} with the composer ready"): under Pro, an
 * agent card's Prompt opens that agent in its Pro view with its COMPOSER FOCUSED, ready to
 * type. Esc, or the "‹ Agents" button in that agent's header, goes back to the Agents page.
 *
 * - The store (loaded for real, as t503 does):
 *   - openAgentFromAgentsPage selects the agent, puts it in focus mode, records the way
 *     back, and posts a one-shot composer-focus request.
 *   - returnToAgentsPage forgets the way back and opens god's monitor tab.
 *   - consumeComposerFocus clears only the request it was given.
 * - MessageQueueComposer (mounted): takes focus a frame later, only for ITS agent, then
 *   consumes the request.
 * - FullscreenTerminal (mounted): Esc goes back to the page only under Pro and only for the
 *   agent the Prompt opened; every other Esc keeps its old meaning (leave focus mode). The
 *   header shows "‹ Agents" only in that case.
 * Office never sets the return, so none of it reaches Office. Its renders stay pinned by
 * t508, t557 and t559-s1.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const MQC = path.join(ROOT, 'src/renderer/src/components/MessageQueueComposer.tsx');
const FT = path.join(ROOT, 'src/renderer/src/components/FullscreenTerminal.tsx');

// The real store loads FIRST, with no window, as t503 loads it: its module init reads the
// roster through window.cth when a window exists, and the stub window below is not that.
const { useStore: realStore } = loadTs('src/renderer/src/store/store.ts');

// ── globals the components touch ─────────────────────────────────────────────
if (typeof globalThis.localStorage === 'undefined') globalThis.localStorage = { getItem: () => null, setItem: () => {} };
let keyListeners = [];
global.window = {
  cth: new Proxy({}, { get: () => async () => [] }), localStorage: globalThis.localStorage,
  addEventListener(type, fn) { if (type === 'keydown') keyListeners.push(fn); },
  removeEventListener(type, fn) { if (type === 'keydown') keyListeners = keyListeners.filter((f) => f !== fn); }
};
global.document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible', hidden: false };
let rafQueue = [];
global.requestAnimationFrame = (fn) => { rafQueue.push(fn); return rafQueue.length; };
global.cancelAnimationFrame = () => {};
if (typeof global.ResizeObserver === 'undefined') global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
const realSetInterval = global.setInterval;
global.setInterval = (...a) => { const h = realSetInterval(...a); if (h && h.unref) h.unref(); return h; };

// ── (1) the store, for real ──────────────────────────────────────────────────
const GOD = { id: 'god', isGod: true, name: 'Michael', character: 'michael', accent: 'coral', status: 'idle', ptyId: 'p0', cwd: '/w/hive' };
const W1 = { id: 'w1', isGod: false, name: 'Stanley', character: 'stanley', accent: 'sky', status: 'idle', ptyId: 'p1', cwd: '/w/docs' };
const W2 = { id: 'w2', isGod: false, name: 'Kevin', character: 'kevin', accent: 'mint', status: 'idle', ptyId: 'p2', cwd: '/w/docs' };
const fresh = () => realStore.setState({ agents: [GOD, W1, W2], selectedId: GOD.id, fullscreenAgentId: GOD.id, ccTabRequest: { tab: 'floor', seq: 1 }, agentsPageReturn: null, composerFocusRequest: null });

test('store: Prompt opens the agent, remembers the way back, and asks its composer for focus', () => {
  fresh();
  realStore.getState().openAgentFromAgentsPage('w1');
  const s = realStore.getState();
  assert.equal(s.selectedId, 'w1');
  assert.equal(s.fullscreenAgentId, 'w1', 'its Pro view is the one on screen');
  assert.equal(s.agentsPageReturn, 'w1');
  assert.equal(s.composerFocusRequest?.agentId, 'w1');
  const seq = s.composerFocusRequest.seq;
  realStore.getState().openAgentFromAgentsPage('w1');
  assert.equal(realStore.getState().composerFocusRequest.seq, seq + 1, 'a second Prompt is a new request');
});

test('store: an unknown agent is a no-op', () => {
  fresh();
  realStore.getState().openAgentFromAgentsPage('nobody');
  const s = realStore.getState();
  assert.equal(s.fullscreenAgentId, 'god');
  assert.equal(s.agentsPageReturn, null);
  assert.equal(s.composerFocusRequest, null);
});

test('store: back to the Agents page = god\'s monitor tab, and the way back is forgotten', () => {
  fresh();
  realStore.getState().openAgentFromAgentsPage('w1');
  realStore.getState().returnToAgentsPage();
  const s = realStore.getState();
  assert.equal(s.agentsPageReturn, null);
  assert.equal(s.selectedId, 'god');
  assert.equal(s.fullscreenAgentId, 'god');
  assert.equal(s.ccTabRequest?.tab, 'floor');
});

test('store: consuming a focus request clears only that request', () => {
  fresh();
  realStore.getState().openAgentFromAgentsPage('w1');
  const { seq } = realStore.getState().composerFocusRequest;
  realStore.getState().consumeComposerFocus(seq - 1);
  assert.ok(realStore.getState().composerFocusRequest, 'a stale seq leaves the live request alone');
  realStore.getState().consumeComposerFocus(seq);
  assert.equal(realStore.getState().composerFocusRequest, null);
});

// ── a hook harness for the two components ────────────────────────────────────
let H = null;
const hook = (n) => (...a) => (H ? H[n] : React[n])(...a);
const REACT = Object.assign({}, React, { useState: hook('useState'), useEffect: hook('useEffect'), useLayoutEffect: hook('useEffect'), useCallback: hook('useCallback'), useMemo: hook('useMemo'), useRef: hook('useRef') });
REACT.default = REACT;
function mount(Comp, props) {
  const slots = [], effects = []; let i = 0, e = 0, dirty = false;
  const fake = { useState(init) { const k = i++; if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init; return [slots[k], (v) => { const n = typeof v === 'function' ? v(slots[k]) : v; if (!Object.is(n, slots[k])) { slots[k] = n; dirty = true; } }]; },
    useCallback: (f) => f, useMemo: (f) => f(), useRef(v) { const k = i++; if (!(k in slots)) slots[k] = { current: v }; return slots[k]; },
    useEffect(fn, deps) { const k = e++, prev = effects[k]; if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) effects[k] = { fn, deps, run: true, cleanup: prev && prev.cleanup }; } };
  for (let n = 0; n < 10; n++) {
    dirty = false; i = 0; e = 0; H = fake;
    let tree;
    try { tree = Comp(props); } finally { H = null; }
    for (const ef of effects) if (ef && ef.run) { ef.run = false; if (ef.cleanup) ef.cleanup(); ef.cleanup = ef.fn() || undefined; }
    if (!dirty) return tree;
  }
  throw new Error('render loop');
}
function findAll(node, pred, out = []) {
  if (Array.isArray(node)) { for (const c of node) findAll(c, pred, out); return out; }
  if (!node || typeof node !== 'object' || !node.props) return out;
  if (pred(node)) out.push(node);
  for (const v of Object.values(node.props)) if (v && typeof v === 'object') findAll(v, pred, out);
  return out;
}
const calls = [];
let STATE;
const stubStore = (sel) => (typeof sel === 'function' ? sel(STATE) : STATE);
stubStore.getState = () => STATE;
let SKIN = 'professional';
const nothing = () => null;
const passthrough = (tag) => (p) => React.createElement(tag, { 'data-stub': tag, title: p.title }, p.children ?? p.label ?? null);
const STUBS = {
  // t-805: one shared table of what CommandCenterPanel imports, so a new VALUE import in the
  // panel is ONE edit there instead of eighteen here (and t805-panel-stub-coverage catches it
  // the moment it is added). Spread FIRST: every entry below still overrides it.
  ...require('./commandCenterPanelStubs.cjs').PANEL_STUBS,
  react: REACT,
  'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
  'react-dom': { createPortal: () => null },
  '@/store/store': { useStore: stubStore, triggerHistoryVisible: () => false },
  '@/design/skin': { useAppSkin: () => SKIN },
  '@/design/theme': { useAppTheme: () => 'light', toggleAppTheme() {} },
  // t-773 phase 2: the theme toggles mirror into config.terminalTheme through this hook
  // instead of a bare `void`. Stubbed quiet — this harness is about markup, not the mirror,
  // whose own three outcomes live in t773-terminal-theme-mirror.test.cjs.
  '@/design/useTerminalThemeMirror': { useTerminalThemeMirror: () => ({ notice: undefined, mirror() {} }) },
  '@/i18n/useDirection': { useRtl: () => false },
  '@/i18n/platformCopy': { holdKeyVariant: () => 'Mac', osVariant: () => 'Mac' },
  '@/hooks/usePtyParser': { usePtyParser: () => () => {} },
  '@/hooks/useRestoreTeam': { useRestoreTeam: () => ({ restoring: false, autoRestoring: false, restoreTeam() {} }) },
  '@/freeflow/recorder': { useFreeflow: () => ({ targetAgentId: null, status: 'idle', error: null }), freeflowRecorder: { toggle() {} } },
  '@shared/imeGuard': { isComposingKey: () => false },
  '@shared/fork': { FORK_NAME: 'MSPC' },
  '@shared/claudeProfiles': { agentAccountLabel: () => null },
  '@/i18n/shownAccountLabel': { shownAccountLabel: (p) => p.label, shownAgentAccountLabel: () => null }, // t-590 S16
  '@/scene/office/pickableCast': { drawnCharacterFor: (_t, a) => a.character },
  '@/scene/office/portraitArt': { PORTRAIT_W: 16 },
  '@/realtime/CostHud': { CostHud: nothing },
  '@/hooks/whenVisible': { whenVisible: (f) => f },
  './terminalFontSize': { useTerminalFontSize: () => 13, getTerminalFontSize: () => 13, setTerminalFontSize() {}, DEFAULT_TERMINAL_FONT_SIZE: 13, MIN_TERMINAL_FONT_SIZE: 8, MAX_TERMINAL_FONT_SIZE: 24 },
  './terminalPool': { useHasTerminalDraft: () => false, disposeTerminal() {}, reflowTerminal() {}, notifyThemeChangeAll() {},
    clearTerminalDraft: () => '', dismissTerminalPicker() {}, terminalAutomationBlockFor: () => null },
  './terminalRecovery': { terminalInstanceKey: (id) => String(id) },
  './PixelBadge': { PixelBadge: passthrough('span') },
  './PixelButton': { PixelButton: passthrough('button') },
  './Icon': { Icon: nothing },
  './PtyTerminalView': { PtyTerminalView: nothing },
  './MessageQueueComposer': { MessageQueueComposer: nothing },
  './AgentControlStrip': { AgentControlStrip: nothing },
  './CommandCenterPanel': { CommandCenterPanel: nothing, GLOBAL_NAV_TABS: [] },
  './TasksKanban': { useHiveTasks: () => [], waitsOnHuman: () => false },
  './EditAgentModal': { EditAgentModal: nothing },
  './DeleteAgentModal': { DeleteAgentModal: nothing },
  './RecoverAgentModal': { RecoverAgentModal: nothing },
  './StuckBanner': { StuckBanner: nothing },
  './SpritePortrait': { SpritePortrait: nothing },
  './KnightRiderInfoCard': { KnightRiderInfoCard: nothing, hasKnightRiderCard: () => false },
  './RealtimeMichaelToggle': { RealtimeMichaelToggle: nothing },
  './UpdateBadge': { UpdateBadge: nothing },
  './TeamsSidebarSection': { TeamsSidebarSection: nothing },
  // t-772: CommandCenterPanel's Teams switch now consumes its result through this helper, so the
  // panel imports it as a VALUE and every harness that loads the panel needs it resolvable. The
  // REAL module, not a stub: it is pure (no React, no window), so it costs nothing and cannot lie.
  '@/teams/applyChange': require('./load-ts.cjs')('src/renderer/src/teams/applyChange.ts'),
};
function load(file, source) {
  const out = ts.transpileModule(source ?? fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  }).outputText;
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out)(mod, mod.exports, (r) => {
    if (STUBS[r]) return STUBS[r];
    if (r.startsWith('.') || r.startsWith('@')) throw new Error(`unstubbed import ${r}`);
    return require(r);
  });
  return mod.exports;
}
const mutant = (file, from, to) => {
  const src = fs.readFileSync(file, 'utf8');
  assert.ok(src.includes(from), `mutant anchor must exist: ${from.slice(0, 60)}`);
  return src.replace(from, to);
};
function baseState(extra) {
  return Object.assign({
    agents: [GOD, W1, W2], restorableAgents: [], fullscreenAgentId: 'w1', selectedId: 'w1', addAgentOpen: false,
    messageQueues: {}, drafts: {}, freeflowEnabled: false, hasGroqKey: false, agentsPageReturn: null, composerFocusRequest: null,
    setFullscreen: (id) => calls.push(['setFullscreen', id]), returnToAgentsPage: () => calls.push(['returnToAgentsPage']),
    consumeComposerFocus: (seq) => calls.push(['consumeComposerFocus', seq]),
    select() {}, setAddAgentOpen() {}, openGodTab() {}, setAgentNote() {}, updateAgent() {}, reorderAgents() {}, enqueueMessage() {},
    removeQueuedMessage() {}, releaseQueuedMessage() {}, clearQueue() {}, setDraft() {}, removeRestorableAgent() {}, refocusFullscreen() {}, archiveAgent() {}
  }, extra);
}

// ── (2) the composer takes focus for its own agent only ──────────────────────
function composerFocus(request, source) {
  STATE = baseState({ composerFocusRequest: request });
  calls.length = 0; rafQueue = [];
  const { MessageQueueComposer } = load(MQC, source);
  const tree = mount(MessageQueueComposer, { agent: W1 });
  const [textarea] = findAll(tree, (n) => n.type === 'textarea');
  let focused = false;
  // React 18 keeps a host element's ref on the element, not in its props.
  (textarea.props.ref ?? textarea.ref).current = { focus: () => { focused = true; } };
  const frames = rafQueue.length;
  rafQueue.forEach((fn) => fn());
  return { focused, frames };
}

test('composer: a request for ITS agent focuses the field one frame later and consumes the request', () => {
  const r = composerFocus({ agentId: 'w1', seq: 4 });
  assert.equal(r.frames, 1, 'the focus waits one frame');
  assert.equal(r.focused, true);
  assert.deepEqual(calls, [['consumeComposerFocus', 4]]);
});

test('composer: a request for another agent (or none) leaves this field alone', () => {
  assert.deepEqual(composerFocus({ agentId: 'w2', seq: 4 }), { focused: false, frames: 0 });
  assert.deepEqual(composerFocus(null), { focused: false, frames: 0 });
  assert.deepEqual(calls, []);
});

// ── (3) Esc and the header's way back ────────────────────────────────────────
function focusView(skin, agentsPageReturn, source) {
  SKIN = skin;
  STATE = baseState({ agentsPageReturn });
  calls.length = 0; keyListeners = [];
  const { FullscreenTerminal } = load(FT, source);
  const tree = mount(FullscreenTerminal, { config: null });
  return {
    esc() { keyListeners.forEach((fn) => fn({ key: 'Escape', preventDefault() {} })); return calls.slice(); },
    html: () => { SKIN = skin; return renderToStaticMarkup(tree); }
  };
}

test('Pro, opened from the Agents page: Esc goes back to the page (not out of Pro)', () => {
  assert.deepEqual(focusView('professional', 'w1').esc(), [['returnToAgentsPage']]);
});

test('every other Esc keeps its old meaning: leave focus mode', () => {
  assert.deepEqual(focusView('professional', null).esc(), [['setFullscreen', null]], 'Pro, not opened from the page');
  assert.deepEqual(focusView('professional', 'w2').esc(), [['setFullscreen', null]], 'Pro, the way back belongs to another agent');
  assert.deepEqual(focusView('office', 'w1').esc(), [['setFullscreen', null]], 'Office never goes to the Agents page');
});

test('Pro header: "‹ Agents" shows only for the agent the Prompt opened, and calls the way back', () => {
  const html = focusView('professional', 'w1').html();
  assert.match(html, /<button type="button" data-agents-page-back="true" title="commandCenter\.agentsPage\.open" aria-label="commandCenter\.agentsPage\.open" class="cth-hoverable"[^>]*>‹ commandCenter\.agentsPage\.title<\/button>/);
  assert.ok(!focusView('professional', null).html().includes('data-agents-page-back'));
  assert.ok(!focusView('professional', 'w2').html().includes('data-agents-page-back'));
  assert.ok(!focusView('office', 'w1').html().includes('data-agents-page-back'));
  assert.match(fs.readFileSync(FT, 'utf8'), /data-agents-page-back\n\s+onClick=\{returnToAgentsPage\}/);
});

test('the Agents page\'s Prompt goes through the store action', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'src/renderer/src/components/CommandCenterPanel.tsx'), 'utf8'), /onClick=\{\(\) => openAgentFromAgentsPage\(a\.id\)\}/);
});

// ── NEGATIVE CONTROLS ────────────────────────────────────────────────────────

test('CONTROL: without the agent check, another agent\'s composer would steal the focus', () => {
  const r = composerFocus({ agentId: 'w2', seq: 4 }, mutant(MQC, 'if (!focusRequest || focusRequest.agentId !== agent.id) return;', 'if (!focusRequest) return;'));
  assert.equal(r.focused, true);
});

test('CONTROL: without the Esc branch, Prompt\'s agent would drop out of Pro instead of going back', () => {
  const src = mutant(FT, 'if (skin === \'professional\' && st.agentsPageReturn && st.agentsPageReturn === st.fullscreenAgentId) {', 'if (false) {');
  assert.deepEqual(focusView('professional', 'w1', src).esc(), [['setFullscreen', null]]);
});

test('CONTROL: without the skin gate, Office\'s Esc would go to the Agents page', () => {
  const src = mutant(FT, 'if (skin === \'professional\' && st.agentsPageReturn && st.agentsPageReturn === st.fullscreenAgentId) {', 'if (st.agentsPageReturn && st.agentsPageReturn === st.fullscreenAgentId) {');
  assert.deepEqual(focusView('office', 'w1', src).esc(), [['returnToAgentsPage']]);
});
