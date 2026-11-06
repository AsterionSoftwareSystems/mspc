'use strict';

/**
 * t-559 stage 3 (plan hive/research/munder-difflin/t559-agents-page-plan-kelly.md, stage 3):
 * a PURE refactor. The controls in each FloorTab roster row move into one component,
 * AgentFloorControls, so stage 4 can host them behind an agent card's Edit. The moved
 * controls are the live telemetry (rate, last tool, budget meter), the context row, the
 * model picker with restart and continue, the restart error with its folder recovery,
 * and god's engine row. Nothing may change for anyone: both skins must render
 * BYTE-IDENTICALLY to 6cb0a54, before this stage.
 *
 * FloorTab is MOUNTED with a hook harness in three states, each in Office and Pro:
 * - a plain roster;
 * - a telemetry-rich one (tokens, spark, rate, last tool, an armed breaker, a context window);
 * - a real restart error, reached by clicking "restart and continue" and awaiting its failure.
 * The six renders are pinned by sha256, taken with this same harness on 6cb0a54.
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
const CC = path.join(root, 'src/renderer/src/components/CommandCenterPanel.tsx');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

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
/** Every element in a tree. AgentFloorControls (hook-free apart from t()) is expanded in
 *  place, so the same controls are reachable before and after this stage. */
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
const JIM = { id: 'w1', name: 'Jim', character: 'jim', accent: 'sky', description: 'growth hacker', model: 'claude-opus-5', cwd: '/w/a', status: 'idle', ptyId: 'p1' };
const PAM = { id: 'w2', name: 'Pam', character: 'pam', accent: 'mint', description: 'designer', cwd: '/w/b', status: 'working', ptyId: 'p2' };
const STATE = { agents: [GOD, JIM, PAM], archivedAgents: [], toolCounts: { w1: 7 }, select() {}, updateAgent() {} };
const useStore = (selector) => (typeof selector === 'function' ? selector(STATE) : STATE);
useStore.getState = () => STATE;

const PLAIN_TELEMETRY = { breakers: {}, samples: {}, spark: {}, rate: {}, lastTool: {} };
const RICH_TELEMETRY = {
  // t-805: one shared table of what CommandCenterPanel imports, so a new VALUE import in the
  // panel is ONE edit there instead of eighteen here (and t805-panel-stub-coverage catches it
  // the moment it is added). Spread FIRST: every entry below still overrides it.
  ...require('./commandCenterPanelStubs.cjs').PANEL_STUBS,
  breakers: { w2: { armed: true, reason: 'looping on the same tool' } },
  samples: { w1: { input: 120000, output: 30000, cacheRead: 50000, cacheCreation: 0 }, w2: { input: 900000, output: 10000, cacheRead: 0, cacheCreation: 0 } },
  spark: { w1: [0, 2, 5, 3] }, rate: { w1: 1500 }, lastTool: { w1: 'Bash' }
};
let TELEMETRY = PLAIN_TELEMETRY;
let SKIN = 'office';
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
  '@/hooks/useTelemetry': { useFleetTelemetry: () => TELEMETRY, isBreakerArmed: (b) => !!(b && b.armed), totalTokens: require('./load-ts.cjs')('src/renderer/src/hooks/useTelemetry.ts').totalTokens, fleetTokenTotal: () => 0 },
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
  '@shared/claudeProfiles': { accountChangeStartsNewSession: () => false, ACCOUNT_DEFAULT: 'default' },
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
/** FloorTab as `skin` with `telemetry`, mounted: { tree, rerender(), html() }. */
function floor(skin, telemetry, source) {
  SKIN = skin; TELEMETRY = telemetry;
  const { FloorTab } = load(source ?? fs.readFileSync(CC, 'utf8'));
  const m = mount(FloorTab, { seed: { text: '', seq: 0 }, tasks: TASKS, agentQuery: '' });
  const f = { tree: m.render() };
  f.rerender = () => { SKIN = skin; TELEMETRY = telemetry; f.tree = m.render(); };
  f.html = () => { SKIN = skin; TELEMETRY = telemetry; return renderToStaticMarkup(f.tree); };
  return f;
}
/** Click the first "restart and continue" and wait for it to fail (the registry has no
 *  agents in this harness), so the restart-error branch is rendered. */
async function withRestartError(f) {
  const btn = findDeep(f.tree, (n) => n.props && typeof n.props.onClick === 'function'
    && findDeep(n.props.children, (c) => c.props && c.props.title === 'commandCenter.restartContinueTitle').length > 0)[0];
  assert.ok(btn, 'a restart-and-continue button exists');
  await btn.props.onClick();
  f.rerender();
  return f;
}

/** The six renders this stage must not change (Office and Pro, three states). */
async function renderHashes(source) {
  const out = {};
  // t-559 S4 turned the Pro roster into cards (pinned by t559-s4-agent-cards), so from S4 on
  // this test guards Office's three renders, which must stay byte-identical.
  for (const skin of ['office']) {
    out[`plain-${skin}`] = sha(floor(skin, PLAIN_TELEMETRY, source).html());
    out[`rich-${skin}`] = sha(floor(skin, RICH_TELEMETRY, source).html());
    out[`error-${skin}`] = sha((await withRestartError(floor(skin, PLAIN_TELEMETRY, source))).html());
  }
  return out;
}
// t-1048: re-pinned. The only diff from 6cb0a54's renders is god's new account <Select> in his
// engine row (same row the provider/model selects already render in, unconditionally, in both
// skins — the account picker follows that existing precedent, not a new skin rule).
// t-2116 F2: re-pinned again — the default option's value changed from '' to the explicit
// ACCOUNT_DEFAULT sentinel ('default').
const PINS = {
  'plain-office': '8db37f47719b66830a55ebe849604fc8ea2fa2b4586af767f606402148fede7b',
  'rich-office': 'dc3835383f256f15a1bdf37085b87adb080148dea5ba14ef3f6ed9da809c42e7',
  'error-office': '2dbf1d26b1603c7714987d326aec7c33accbb4f6fecee0dd8cf304ad4cb203db'
};

test('Office renders BYTE-IDENTICALLY to 6cb0a54: plain, telemetry-rich and restart-error states', async () => {
  assert.deepEqual(await renderHashes(), PINS);
});

test('the fixtures really exercise every moved control (so the pins cover them)', async () => {
  const rich = floor('office', RICH_TELEMETRY).html();
  for (const k of ['commandCenter.budget', 'commandCenter.meterTitle', 'commandCenter.ctx', 'commandCenter.noStatusTick', 'Bash', '1.5K/m', 'commandCenter.modelRestarts', 'commandCenter.restartContinue', 'commandCenter.engine']) {
    assert.ok(rich.includes(k), `rendered: ${k}`);
  }
  const err = (await withRestartError(floor('office', PLAIN_TELEMETRY))).html();
  assert.match(err, /color:var\(--cth-coral\)">[^<]+/, 'the restart error line is rendered');
});

test('each roster row renders its controls through ONE AgentFloorControls, with the row\'s own values', () => {
  const f = floor('office', RICH_TELEMETRY);
  const els = [];
  (function walk(n) {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== 'object' || !n.props) return;
    if (typeof n.type === 'function' && n.type.name === 'AgentFloorControls') els.push(n);
    for (const v of Object.values(n.props)) if (v && typeof v === 'object') walk(v);
  })(f.tree);
  assert.deepEqual(els.map((e) => e.props.a.id), ['god', 'w1', 'w2']);
  const jim = els[1].props;
  assert.equal(jim.lastToolName, 'Bash');
  assert.equal(jim.tokens, 200000);
  assert.equal(jim.rateLabel, '1.5K/m');
  assert.equal(els[2].props.meterColor, 'var(--cth-coral)', 'the armed breaker still colours its meter');
});

test('CONTROL: an edit inside the moved controls breaks the pins (they are not vacuous)', async () => {
  const hashes = await renderHashes(mutant("{t('commandCenter.budget')}</span>", "{t('commandCenter.budget')}!</span>"));
  assert.notEqual(hashes['rich-office'], PINS['rich-office']);
});

module.exports = { renderHashes };
