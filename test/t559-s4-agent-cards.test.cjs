'use strict';

/**
 * t-559 stage 4 (Nicolás's markup 2026-09-12-nicolas-monitor-to-agents-page.png, blue +
 * orange; 0.5.2 key-003; plan hive/research/munder-difflin/t559-agents-page-plan-kelly.md
 * A1-A22): under Pro, the roster is a GRID OF AGENT CARDS, one column when the window is
 * narrow.
 *
 * Each card shows: name, status, engine model · context size · role, the current ticket,
 * the TERMINAL tail (from useTerminalTails: no xterm per card), the tok chip, a compact
 * Context bar, Edit and Prompt.
 *
 * Everything the card does not show sits behind that card's Edit: tool calls, the token
 * limit, the folder, and AgentFloorControls (stage 3), which holds the budget meter, the
 * full context row, the model picker, restart and continue, and the restart error with its
 * recovery. A failed restart is announced on the card even with Edit closed.
 *
 * God is the orchestrator card (stage 2), not a grid card, so his controls (tool calls,
 * limit, folder, telemetry, restart error) join his engine behind that card's Edit.
 *
 * Nothing is lost: every key Office's roster renders is also rendered by Pro with the
 * Edits open. Office itself is unchanged: t559-s3-agent-controls pins its FloorTab renders
 * and t559-s1-agents-header pins its whole monitor.
 *
 * NOT PROVEN here: how it looks. Nobody has seen it rendered in the app.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.join(__dirname, '..');
const CC = path.join(root, 'src/renderer/src/components/CommandCenterPanel.tsx');

let H = null;
const hook = (n) => (...a) => (H ? H[n] : React[n])(...a);
const REACT = Object.assign({}, React, { useState: hook('useState'), useEffect: hook('useEffect'), useLayoutEffect: hook('useEffect'), useCallback: hook('useCallback'), useMemo: hook('useMemo'), useRef: hook('useRef') });
REACT.default = REACT;
const realSetInterval = global.setInterval;
global.setInterval = (...a) => { const h = realSetInterval(...a); if (h && h.unref) h.unref(); return h; };
global.window = { cth: new Proxy({}, { get: () => async () => [] }), addEventListener() {}, removeEventListener() {} };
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
/** Every element in a tree; AgentFloorControls (hook-free apart from t()) is expanded in place. */
function findDeep(node, pred, out = []) {
  if (Array.isArray(node)) { for (const c of node) findDeep(c, pred, out); return out; }
  if (!node || typeof node !== 'object' || !node.props) return out;
  if (typeof node.type === 'function' && node.type.name === 'AgentFloorControls') return findDeep(node.type(node.props), pred, out);
  if (pred(node)) out.push(node);
  for (const v of Object.values(node.props)) if (v && typeof v === 'object') findDeep(v, pred, out);
  return out;
}
const mutant = (from, to) => {
  const src = fs.readFileSync(CC, 'utf8');
  assert.ok(src.includes(from), `mutant anchor must exist: ${from.slice(0, 60)}`);
  return src.replace(from, to);
};

const GOD = { id: 'god', name: 'Michael', isGod: true, character: 'michael', accent: 'coral', description: 'runs the floor', model: 'claude-opus-5', cwd: '/w/hive', status: 'idle', ptyId: 'p0' };
const JIM = { id: 'w1', name: 'Jim', character: 'jim', accent: 'sky', description: 'growth hacker', model: 'claude-opus-5', cwd: '/w/a', status: 'idle', ptyId: 'p1', contextTokens: 50000, contextLimit: 200000 };
const PAM = { id: 'w2', name: 'Pam', character: 'pam', accent: 'mint', description: 'designer', cwd: '/w/b', status: 'working', ptyId: 'p2' };
const calls = [];
const STATE = {
  // t-805: one shared table of what CommandCenterPanel imports, so a new VALUE import in the
  // panel is ONE edit there instead of eighteen here (and t805-panel-stub-coverage catches it
  // the moment it is added). Spread FIRST: every entry below still overrides it.
  ...require('./commandCenterPanelStubs.cjs').PANEL_STUBS,
  agents: [GOD, JIM, PAM], archivedAgents: [], toolCounts: { w1: 7, god: 3 }, updateAgent() {},
  select: (id) => calls.push(['select', id]), setFullscreen: (id) => calls.push(['setFullscreen', id]),
  openAgentFromAgentsPage: (id) => calls.push(['openAgentFromAgentsPage', id])
};
const useStore = (selector) => (typeof selector === 'function' ? selector(STATE) : STATE);
useStore.getState = () => STATE;

const TELEMETRY = {
  breakers: { w2: { armed: true, reason: 'looping on the same tool' } },
  samples: { w1: { input: 120000, output: 30000, cacheRead: 50000, cacheCreation: 0 }, god: { input: 1000, output: 0, cacheRead: 0, cacheCreation: 0 } },
  spark: { w1: [0, 2, 5, 3] }, rate: { w1: 1500 }, lastTool: { w1: 'Bash' }
};
let SKIN = 'professional';
const passthrough = (tag) => (props) => React.createElement(tag, { title: props.title }, props.children ?? props.label ?? null);
const nothing = () => null;
const STUBS = {
  react: REACT,
  'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
  '@/store/store': { useStore, triggerHistoryVisible: () => false },
  '@/design/skin': { useAppSkin: () => SKIN },
  '@/i18n/useDirection': { useRtl: () => false },
  '@/i18n/platformCopy': { osVariant: () => 'Mac', holdKeyVariant: () => 'Mac' },
  '@/hooks/usePtyParser': { usePtyParser: () => () => {} },
  '@/hooks/whenVisible': { whenVisible: (f) => f },
  '@/hooks/useTelemetry': { useFleetTelemetry: () => TELEMETRY, isBreakerArmed: (b) => !!(b && b.armed), totalTokens: () => 0, fleetTokenTotal: () => 0 },
  '@/hooks/useTerminalTails': { useTerminalTails: () => ({ p1: ['> hello', 'ctx 10k/200k'] }) },
  '@shared/imeGuard': { isComposingKey: () => false },
  '@shared/agentRole': { roleForHiveSpawn: () => '' },
  '@shared/agentProvider': { isGodEligible: () => true },
  '@/scene/office/pickableCast': { drawnCharacterFor: (_t, a) => a.character },
  '@/store/config': {
    buildSpawnCommand: () => '', decodeProviderModel: () => null, encodeProviderModel: (p, m) => `${p}:${m ?? ''}`,
    inferAgentProvider: () => 'claude', isClaudeProvider: () => true,
    modelProvidersForAgent: () => [{ id: 'claude', label: 'Claude' }],
    modelsForProvider: () => [{ id: 'claude-opus-5', label: 'Opus 5' }, { id: undefined, label: 'CLI default' }],
    providerCanResume: () => true, providerPreset: () => ({ id: 'claude', label: 'Claude', supportsModel: true }),
    tokenizeCommand: () => [], AGENT_PROVIDER_PRESETS: [{ id: 'claude', label: 'Claude' }]
  },
  './terminalRecovery': { terminalInstanceKey: (id) => String(id) },
  './terminalPool': { acquireTerminal: () => {}, disposeTerminal: () => {}, resetTerminal: () => {} },
  './terminalFontSize': { DEFAULT_TERMINAL_FONT_SIZE: 12, MAX_TERMINAL_FONT_SIZE: 40, MIN_TERMINAL_FONT_SIZE: 8, getTerminalFontSize: () => 12, setTerminalFontSize: () => {}, useTerminalFontSize: () => 12 }, // t-644: the header row's zoom
  './TerminalZoomControl': { TerminalZoomControl: () => null },
  './PixelPanel': { PixelPanel: passthrough('div') },
  './PixelBadge': { PixelBadge: (p) => React.createElement('span', { 'data-badge': p.status }) },
  './PixelButton': { PixelButton: passthrough('button') },
  './ProEffectNote': { ProEffectNote: (p) => React.createElement('div', { 'data-effect': '' }, p.children) },
  './Icon': { Icon: nothing },
  './SpritePortrait': { SpritePortrait: nothing },
  './KnightRiderInfoCard': { KnightRiderInfoCard: nothing, hasKnightRiderCard: () => false },
  './ProPageHeader': { ProPageHeader: (p) => React.createElement('div', Object.fromEntries(Object.entries(p).filter(([k]) => k.startsWith('data-'))), p.title, p.subtitle, p.children) }, // t-582: CommandCenterPanel's new local import
  './feedScrollAnchor': { AT_TOP_THRESHOLD_PX: 4, wasAtTop: () => true, nextFeedScrollTop: () => 0 }, // t-669: pure scroll-anchor math, never invoked under SSR
  './AgentChip': { AgentChip: nothing },
  './PtyTerminalView': { PtyTerminalView: nothing },
  './MessageQueueComposer': { MessageQueueComposer: nothing },
  './TasksKanban': { TasksKanban: nothing, parseTasks: () => [], taskCounts: () => ({ todo: 0, doing: 1, blocked: 0, done: 0 }), waitsOnHuman: () => false, POLL_MS: 5000, useHiveTasks: () => [] },
  './AskMeTab': { AskMeTab: nothing },
  './triggers/TriggersTab': { TriggersTab: nothing },
  './triggers/TriggerHistoryTab': { TriggerHistoryTab: nothing },
  './WorkersTab': { WorkersTab: nothing },
  './SkillsTab': { SkillsTab: nothing },
  './MemoryGraphPanel': { MemoryGraphPanel: nothing, topicTotalOf: () => 0, topicsOf: () => [] },
  './restoreArchivedAgent': { restoreArchivedLive: async () => ({ ok: true }) },
  './DeleteAgentModal': { DeleteAgentModal: nothing },
  './RecoverAgentModal': { RecoverAgentModal: nothing },
  './StuckBanner': { StuckBanner: nothing },
  // t-709 S2: CommandCenterPanel now imports it (the Equipo page shows the Teams UI that
  // already exists instead of a second copy of it). Stubbed to nothing: no assertion in this
  // file is about Teams, and without the stub the harness dies on the unresolved import.
  './TeamsSidebarSection': { TeamsSidebarSection: () => null },
  // t-1048: god's own engine row gained an account picker.
  '@shared/claudeProfiles': { accountChangeStartsNewSession: () => false },
  '@/i18n/shownAccountLabel': { shownAccountLabel: (p) => p.label },
  // t-772: CommandCenterPanel's Teams switch now consumes its result through this helper, so the
  // panel imports it as a VALUE and every harness that loads the panel needs it resolvable. The
  // REAL module, not a stub: it is pure (no React, no window), so it costs nothing and cannot lie.
  '@/teams/applyChange': require('./load-ts.cjs')('src/renderer/src/teams/applyChange.ts'),
  './BlockedBanner': { BlockedBanner: nothing }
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

const TASKS = [{ id: 't-1', title: 'ship it', assignee: 'w1', status: 'doing' }];
function floor(skin, source) {
  SKIN = skin;
  const { FloorTab } = load(source ?? fs.readFileSync(CC, 'utf8'));
  const m = mount(FloorTab, { seed: { text: '', seq: 0 }, tasks: TASKS, agentQuery: '' });
  const f = { tree: m.render() };
  f.rerender = () => { SKIN = skin; f.tree = m.render(); };
  f.html = () => { SKIN = skin; return renderToStaticMarkup(f.tree); };
  return f;
}
const click = (f, pred) => { const el = findDeep(f.tree, pred)[0]; assert.ok(el, 'the control exists'); const r = el.props.onClick(); f.rerender(); return r; };
const editOf = (id) => (n) => n.props['data-agent-edit'] !== undefined && n.props['aria-controls'] === `agent-edit-${id}`;
/** The html of one card (from its opening tag to the next card or the grid's end). */
function cardHtml(html, id) {
  const a = html.indexOf(`data-agent-card="${id}"`);
  assert.ok(a !== -1, `card ${id} rendered`);
  const next = html.indexOf('data-agent-card="', a + 1);
  return html.slice(a, next === -1 ? html.indexOf('commandCenter.fleetInputs', a) : next);
}

// ── the grid ─────────────────────────────────────────────────────────────────

test('Pro: the roster is a grid of cards that falls to ONE column in a narrow window', () => {
  const html = floor('professional').html();
  assert.match(html, /<div data-agent-grid="true" style="[^"]*grid-template-columns:repeat\(auto-fill, minmax\(min\(100%, 240px\), 1fr\)\)"/,
    'auto-fill of 240px columns, and min(100%, …) so a window under 240px is one full-width column');
});

test('Pro: one card per worker, in roster order; god is the orchestrator card, not a grid card', () => {
  const html = floor('professional').html();
  const ids = [...html.matchAll(/data-agent-card="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['w1', 'w2']);
});

test('Pro card: name, status, model · context size · role, ticket, TERMINAL tail, tok, Context bar, Edit, Prompt, in that order', () => {
  const card = cardHtml(floor('professional').html(), 'w1');
  const order = ['>Jim<', 'data-badge="idle"', 'data-agent-subline', 'Opus 5 · ', ' · growth hacker', '>t-1 ship it<', 'commandCenter.tabs.terminal',
    'costHud.tok', '&gt; hello', 'data-agent-context', 'commandCenter.agentCard.context', '>25%<', 'data-agent-edit', 'commandCenter.agentCard.prompt'];
  let at = -1;
  for (const k of order) {
    const i = card.indexOf(k, at + 1);
    assert.ok(i > at, `${k} is on the card, after the previous item`);
    at = i;
  }
});

test('Pro card: nothing the card does not show is on it until Edit (tool calls, limit, folder, budget, full context row, model)', () => {
  const card = cardHtml(floor('professional').html(), 'w1');
  for (const k of ['commandCenter.toolCalls', 'commandCenter.setLimit', '/w/a', 'commandCenter.budget', 'commandCenter.ctx<', 'commandCenter.modelRestarts', 'commandCenter.restartContinue']) {
    assert.ok(!card.includes(k), `not on the closed card: ${k}`);
  }
});

// ── Edit ─────────────────────────────────────────────────────────────────────

test('Pro: Edit opens THAT card\'s controls (and only that card\'s), and closes them again', () => {
  const f = floor('professional');
  click(f, editOf('w1'));
  assert.equal(findDeep(f.tree, editOf('w1'))[0].props['aria-expanded'], true);
  const jim = cardHtml(f.html(), 'w1');
  for (const k of ['id="agent-edit-w1"', 'commandCenter.toolCalls', 'commandCenter.setLimit', '/w/a', 'Bash', 'commandCenter.budget', 'commandCenter.meterTitle',
    'commandCenter.ctx', 'commandCenter.modelRestarts', 'commandCenter.restartContinue']) {
    assert.ok(jim.includes(k), `in Jim's Edit: ${k}`);
  }
  assert.ok(!cardHtml(f.html(), 'w2').includes('commandCenter.budget'), 'Pam\'s card stays closed');
  click(f, editOf('w1'));
  assert.ok(!cardHtml(f.html(), 'w1').includes('commandCenter.budget'));
});

test('Pro: Prompt opens that agent through the store (t-559 S5: select + focus mode + composer focus + the way back)', () => {
  const f = floor('professional');
  calls.length = 0;
  const card = findDeep(f.tree, (n) => n.props['data-agent-card'] === 'w1')[0];
  const prompt = findDeep(card, (n) => n.props.children === 'commandCenter.agentCard.prompt')[0];
  prompt.props.onClick();
  assert.deepEqual(calls, [['openAgentFromAgentsPage', 'w1']]);
  assert.equal(prompt.props.title, 'commandCenter.agentCard.promptTitle');
});

test('Pro: an armed breaker still marks the card (coral, the looping badge, the reason on hover)', () => {
  const pam = cardHtml(floor('professional').html(), 'w2');
  assert.match(pam, /^data-agent-card="w2" style="[^"]*background:var\(--cth-coral-light\)/);
  assert.ok(pam.includes('data-badge="looping"'));
  assert.ok(pam.includes('title="looping on the same tool"'));
});

test('Pro: a failed restart is announced on the card with Edit closed, and the notice opens Edit', async () => {
  const f = floor('professional');
  click(f, editOf('w1'));
  const panel = findDeep(f.tree, (n) => n.props.id === 'agent-edit-w1')[0];
  const restart = findDeep(panel, (n) => typeof n.props.onClick === 'function'
    && findDeep(n.props.children, (c) => c.props && c.props.title === 'commandCenter.restartContinueTitle').length > 0)[0];
  assert.ok(restart, 'restart and continue is in Jim\'s Edit');
  await restart.props.onClick();
  f.rerender();
  click(f, editOf('w1'));
  assert.ok(cardHtml(f.html(), 'w1').includes('commandCenter.agentCard.restartFailed'), 'the closed card says the restart failed');
  click(f, (n) => n.props['data-agent-restart-failed'] !== undefined);
  assert.equal(findDeep(f.tree, editOf('w1'))[0].props['aria-expanded'], true, 'the notice opened Edit');
  assert.match(cardHtml(f.html(), 'w1'), /color:var\(--cth-coral\)">[^<]+/, 'where the error itself is shown');
});

// ── god, and nothing lost ────────────────────────────────────────────────────

test('Pro: god\'s controls (tool calls, limit, folder, telemetry, engine) are behind the orchestrator card\'s Edit', () => {
  const f = floor('professional');
  click(f, (n) => n.props['data-orchestrator-edit'] !== undefined);
  const html = f.html();
  const panel = html.slice(html.indexOf('id="orchestrator-engine"'), html.indexOf('commandCenter.statCards.budget'));
  for (const k of ['commandCenter.engine', 'commandCenter.apply', 'commandCenter.toolCalls', 'commandCenter.setLimit', '/w/hive', 'commandCenter.budget', 'commandCenter.ctx']) {
    assert.ok(panel.includes(k), `in god's Edit: ${k}`);
  }
  assert.equal(html.split('commandCenter.engine').length - 1, 1, 'god\'s engine is drawn once');
});

test('Pro removes nothing: every key Office\'s roster renders is rendered by Pro with the Edits open', () => {
  const keys = (s) => new Set(s.match(/\b(?:commandCenter|costHud|common)\.[A-Za-z.]*[A-Za-z]/g));
  const office = keys(floor('office').html());
  const f = floor('professional');
  click(f, (n) => n.props['data-orchestrator-edit'] !== undefined);
  click(f, editOf('w1'));
  click(f, editOf('w2'));
  const pro = keys(f.html());
  // Office-only by design: the old dispatch section's title and button (the orchestrator card's
  // Send replaced them, stage 2) and god's " (god)" name tag (he is the orchestrator card now).
  const BY_DESIGN = new Set(['commandCenter.dispatchViaMichael', 'commandCenter.dispatch', 'commandCenter.godTag']);
  assert.deepEqual([...office].filter((k) => !pro.has(k) && !BY_DESIGN.has(k)), []);
});

test('no terminal is built per card: the tail is plain text from useTerminalTails', () => {
  const src = fs.readFileSync(CC, 'utf8');
  const ft = src.slice(src.indexOf('export function FloorTab('), src.indexOf('\n// ─── ', src.indexOf('export function FloorTab(')));
  assert.doesNotMatch(ft, /<PtyTerminalView/);
  assert.match(ft, /const terminalTails = useTerminalTails\(/);
});

// ── NEGATIVE CONTROLS ────────────────────────────────────────────────────────

test('CONTROL: without the god filter, god would get a grid card too', () => {
  const html = floor('professional', mutant("if (skin === 'professional' && a.isGod) return null;", '')).html();
  assert.ok(html.includes('data-agent-card="god"'));
});

test('CONTROL: without the Edit gate, the controls would sit on the closed card', () => {
  const html = floor('professional', mutant('{editOpen && (\n                  <div id={`agent-edit-${a.id}`}', '{true && (\n                  <div id={`agent-edit-${a.id}`}')).html();
  assert.ok(cardHtml(html, 'w1').includes('commandCenter.budget'));
});

test('CONTROL: a grid that ignored the skin would wrap Office\'s roster too', () => {
  const html = floor('office', mutant('return pro ? <div data-agent-grid', 'return true ? <div data-agent-grid')).html();
  assert.ok(html.includes('data-agent-grid'));
});

test('CONTROL: without the restart-failed notice, the closed card would hide the failure', async () => {
  const f = floor('professional', mutant('{restartErrors[a.id] && !editOpen && (', '{false && ('));
  click(f, editOf('w1'));
  const panel = findDeep(f.tree, (n) => n.props.id === 'agent-edit-w1')[0];
  const restart = findDeep(panel, (n) => typeof n.props.onClick === 'function'
    && findDeep(n.props.children, (c) => c.props && c.props.title === 'commandCenter.restartContinueTitle').length > 0)[0];
  await restart.props.onClick();
  f.rerender();
  click(f, editOf('w1'));
  assert.ok(!cardHtml(f.html(), 'w1').includes('commandCenter.agentCard.restartFailed'));
});
