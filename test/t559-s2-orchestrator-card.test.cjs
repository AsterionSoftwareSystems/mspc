'use strict';

/**
 * t-559 stage 2 (Nicolás's markup 2026-09-12-nicolas-monitor-to-agents-page.png, green;
 * 0.5.2 sec-15; plan hive/research/munder-difflin/t559-agents-page-plan-kelly.md D0-D7 +
 * A20): under Pro, the top of the Agents page is ONE orchestrator card.
 * - God's head: portrait, name, "orchestrator", engine · model, status, and its own Edit.
 * - The role line.
 * - The 4 stat-cards: the same StatCards and numbers as t-517a, not clickable.
 * - The task box: a 1-row textarea that grows with its text (seeded issues keep their
 *   lines), the suggested-owner picker, and a button-only Send that runs the SAME dispatch().
 * - The effect note.
 * God's engine row (provider, model, apply, restart and continue) moves out of god's roster
 * row and behind that Edit.
 *
 * Office (Chill) keeps its dispatch section and god's engine row exactly as they were. Its
 * whole monitor render is pinned byte-identical by t559-s1-agents-header.test.cjs.
 *
 * FloorTab is MOUNTED with a hook harness, so typing, picking an owner, Send and Edit are
 * real state changes; react-dom/server serialises the tree.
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
const sent = [];
global.window = {
  cth: new Proxy({}, { get: (_t, k) => (k === 'hiveSend' ? async (msg, from) => { sent.push([msg, from]); return { ok: true }; } : async () => []) }),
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
  assert.ok(src.includes(from), `mutant anchor must exist: ${from.slice(0, 60)}`);
  return src.replace(from, to);
};

const GOD = { id: 'god', name: 'Michael', isGod: true, character: 'michael', accent: 'coral', description: 'runs the floor', model: 'claude-opus-5', cwd: '/w/hive', status: 'idle', ptyId: 'p0' };
const JIM = { id: 'w1', name: 'Jim', character: 'jim', accent: 'sky', description: 'growth hacker', model: 'claude-opus-5', cwd: '/w/a', status: 'idle', ptyId: 'p1' };
const PAM = { id: 'w2', name: 'Pam', character: 'pam', accent: 'mint', description: 'designer', cwd: '/w/b', status: 'working', ptyId: 'p2' };
const STATE = { agents: [GOD, JIM, PAM], archivedAgents: [], toolCounts: {}, select() {}, updateAgent() {} };
const useStore = (selector) => (typeof selector === 'function' ? selector(STATE) : STATE);
useStore.getState = () => STATE;

let SKIN = 'professional';
const passthrough = (tag) => (props) => React.createElement(tag, { title: props.title }, props.children ?? props.label ?? null);
const nothing = () => null;
const STUBS = {
  // t-805: one shared table of what CommandCenterPanel imports, so a new VALUE import in the
  // panel is ONE edit there instead of eighteen here (and t805-panel-stub-coverage catches it
  // the moment it is added). Spread FIRST: every entry below still overrides it.
  ...require('./commandCenterPanelStubs.cjs').PANEL_STUBS,
  react: REACT,
  'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
  '@/store/store': { useStore, triggerHistoryVisible: () => false },
  '@/design/skin': { useAppSkin: () => SKIN },
  '@/i18n/useDirection': { useRtl: () => false },
  '@/i18n/platformCopy': { osVariant: () => 'Mac', holdKeyVariant: () => 'Mac' },
  '@/hooks/usePtyParser': { usePtyParser: () => () => {} },
  '@/hooks/whenVisible': { whenVisible: (f) => f },
  '@/hooks/useTelemetry': { useFleetTelemetry: () => ({ breakers: {}, samples: {}, spark: {}, rate: {}, lastTool: {} }), isBreakerArmed: () => false, totalTokens: () => 0, fleetTokenTotal: () => 0 },
  '@/hooks/useTerminalTails': { useTerminalTails: () => ({}) },
  '@shared/imeGuard': { isComposingKey: () => false },
  '@shared/agentRole': { roleForHiveSpawn: () => '' },
  '@shared/agentProvider': { isGodEligible: () => true },
  '@/scene/office/pickableCast': { drawnCharacterFor: (_t, a) => a.character },
  '@/store/config': {
    buildSpawnCommand: () => '', decodeProviderModel: () => null, encodeProviderModel: () => '',
    inferAgentProvider: () => 'claude', isClaudeProvider: () => true, modelProvidersForAgent: () => [],
    modelsForProvider: () => [], providerCanResume: () => true, providerPreset: () => ({ id: 'claude', label: 'Claude', supportsModel: true }),
    tokenizeCommand: () => [], AGENT_PROVIDER_PRESETS: []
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
  './TasksKanban': { TasksKanban: nothing, parseTasks: () => [], taskCounts: () => ({ todo: 0, doing: 0, blocked: 0, done: 0 }), waitsOnHuman: () => false, POLL_MS: 5000, useHiveTasks: () => [] },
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

/** FloorTab mounted as `skin`: { tree(), rerender(), html() }. */
function floor(skin, { seed = { text: '', seq: 0 }, source } = {}) {
  SKIN = skin;
  const { FloorTab } = load(source ?? fs.readFileSync(CC, 'utf8'));
  const m = mount(FloorTab, { seed, tasks: [], agentQuery: '' });
  let tree = m.render();
  return { tree: () => tree, rerender: () => { tree = m.render(); }, html: () => { SKIN = skin; return renderToStaticMarkup(tree); } };
}
const cardOf = (html) => {
  const a = html.indexOf('<div data-orchestrator-card');
  assert.ok(a !== -1, 'the orchestrator card is rendered');
  return html.slice(a, html.indexOf('commandCenter.agents<', a));
};
const task = (f) => findAll(f.tree(), (n) => n.type === 'textarea' && n.props['data-orchestrator-task'] !== undefined)[0];
const send = (f) => findAll(f.tree(), (n) => n.props.children === 'commandCenter.orchestratorCard.send')[0];
const edit = (f) => findAll(f.tree(), (n) => n.props['data-orchestrator-edit'] !== undefined)[0];
const typeTask = (f, text) => { task(f).props.onChange({ target: { value: text } }); f.rerender(); };

// ── Pro: one orchestrator card ───────────────────────────────────────────────

test('Pro: one card holds god\'s head, the role line, the 4 stat-cards, the task box and the effect note, in that order', () => {
  const card = cardOf(floor('professional').html());
  const order = ['>Michael<', 'commandCenter.orchestratorCard.badge', 'Claude · claude-opus-5', 'data-badge="idle"', 'commandCenter.orchestratorCard.edit',
    'commandCenter.runsTheFloor', 'commandCenter.statCards.budget', 'commandCenter.statCards.breaker', 'commandCenter.statCards.tasks',
    'commandCenter.statCards.waiting', 'commandCenter.michaelDecides', '<textarea', 'commandCenter.orchestratorCard.send', 'commandCenter.dispatchEffect'];
  let at = -1;
  for (const k of order) {
    const i = card.indexOf(k, at + 1);
    assert.ok(i > at, `${k} is in the card, after the previous item`);
    at = i;
  }
});

test('Pro: the old "DISPATCH — VIA …" section is gone (the card replaces it); nothing about it is lost', () => {
  const html = floor('professional').html();
  assert.ok(!html.includes('commandCenter.dispatchViaMichael'));
  assert.equal(html.split('<textarea').length - 1, 1, 'one task box');
  assert.match(cardOf(html), /<select aria-label="commandCenter\.suggestedOwner"[^>]*><option value="" selected="">commandCenter\.michaelDecides<\/option><option value="w1">Jim<\/option><option value="w2">Pam<\/option><\/select>/,
    'the owner picker, with its label for screen readers and every worker');
});

test('Pro: the task box is one row, grows with its text, and stops at six rows', () => {
  const f = floor('professional');
  assert.equal(task(f).props.rows, 1);
  typeTask(f, 'a\nb\nc');
  assert.equal(task(f).props.rows, 3);
  typeTask(f, Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n'));
  assert.equal(task(f).props.rows, 6, 'capped; the rest scrolls');
});

test('Pro: a seeded task (an issue or a task-detail assign) lands in the box with every line', () => {
  const text = 'GitHub Issue #7: fix x\n\nbody line\n\nURL: https://example.test/7';
  const f = floor('professional', { seed: { text, seq: 1 } });
  assert.equal(task(f).props.value, text);
  assert.equal(task(f).props.rows, 5);
});

test('Pro: Send is button-only, disabled while empty, and runs the SAME dispatch (a request to god, with the owner as a suggestion)', async () => {
  const f = floor('professional');
  assert.equal(send(f).props.disabled, true, 'nothing to send yet');
  assert.equal(task(f).props.onKeyDown, undefined, 'no Enter-to-send (approved default)');
  typeTask(f, 'Ship the orchestrator card');
  findAll(f.tree(), (n) => n.props.label === 'commandCenter.suggestedOwner')[0].props.onChange('w1');
  f.rerender();
  assert.equal(send(f).props.disabled, false);
  sent.length = 0;
  await send(f).props.onClick();
  assert.equal(sent.length, 1);
  const [msg, from] = sent[0];
  assert.equal(from, 'human');
  assert.equal(msg.to, 'god');
  assert.equal(msg.act, 'request');
  assert.equal(msg.subject, 'commandCenter.taskFromHuman');
  assert.equal(msg.body, 'Ship the orchestrator card\n\ncommandCenter.dispatchSuggestion');
});

test('Pro: the stat-cards are not clickable (approved default)', () => {
  const card = cardOf(floor('professional').html());
  const stats = card.slice(card.indexOf('commandCenter.statCards.budget') - 400, card.indexOf('commandCenter.michaelDecides'));
  assert.ok(!/<button|role="button"|<a /.test(stats.slice(stats.indexOf('commandCenter.statCards.budget'))));
});

// ── Pro: god's engine behind the card's Edit ─────────────────────────────────

test('Pro: god\'s engine row is behind Edit (collapsed at first, not in god\'s roster row), and Edit toggles it', () => {
  const f = floor('professional');
  assert.ok(!f.html().includes('commandCenter.engine'), 'no engine row anywhere until Edit');
  assert.equal(edit(f).props['aria-expanded'], false);
  edit(f).props.onClick();
  f.rerender();
  assert.equal(edit(f).props['aria-expanded'], true);
  const card = cardOf(f.html());
  for (const k of ['id="orchestrator-engine"', 'commandCenter.engine', 'commandCenter.apply', 'commandCenter.restartContinue']) {
    assert.ok(card.includes(k), `inside the card: ${k}`);
  }
  assert.equal(f.html().split('commandCenter.engine').length - 1, 1, 'drawn once: in the card, not also in god\'s row');
  edit(f).props.onClick();
  f.rerender();
  assert.ok(!f.html().includes('commandCenter.engine'), 'Edit closes it again');
});

// ── Office: unchanged ────────────────────────────────────────────────────────

test('Office: no card; the dispatch section and god\'s engine row are where they were', () => {
  const html = floor('office').html();
  assert.ok(!html.includes('data-orchestrator-card'));
  assert.ok(html.includes('commandCenter.dispatchViaMichael'));
  assert.match(html, /<textarea rows="2"/);
  assert.ok(html.includes('commandCenter.engine'), 'god\'s engine row is still in his roster row');
  assert.ok(!html.includes('aria-label="commandCenter.suggestedOwner"'), 'Office\'s picker gains no new attribute');
});

// ── NEGATIVE CONTROLS ────────────────────────────────────────────────────────

test('CONTROL: without the card\'s skin gate, Office would draw the card', () => {
  const html = floor('office', { source: mutant("{skin === 'professional' && (\n        <div data-orchestrator-card", "{true && (\n        <div data-orchestrator-card") }).html();
  assert.ok(html.includes('data-orchestrator-card'));
});

test('CONTROL: without the Office gate on the old section, Pro would draw both', () => {
  const html = floor('professional', { source: mutant("{skin !== 'professional' && (\n      <Section title={t('commandCenter.dispatchViaMichael'", "{true && (\n      <Section title={t('commandCenter.dispatchViaMichael'") }).html();
  assert.ok(html.includes('commandCenter.dispatchViaMichael'));
});

test('CONTROL: without the Pro gate inside AgentFloorControls, god\'s engine would be drawn twice in the card\'s Edit', () => {
  // t-559 S4: god has no roster card under Pro; his AgentFloorControls sit in the orchestrator
  // card's Edit next to renderGodEngine, and this gate is what keeps the engine there once.
  const f = floor('professional', { source: mutant("{a.isGod && skin !== 'professional' && renderGodEngine(a)}", '{a.isGod && renderGodEngine(a)}') });
  edit(f).props.onClick();
  f.rerender();
  assert.equal(f.html().split('commandCenter.engine').length - 1, 2);
});

test('CONTROL: without the six-row cap, a long task would keep growing', () => {
  const f = floor('professional', { source: mutant('Math.min(6, Math.max(1, ', 'Math.min(60, Math.max(1, ') });
  typeTask(f, Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n'));
  assert.equal(task(f).props.rows, 10);
});
