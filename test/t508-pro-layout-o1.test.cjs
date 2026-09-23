'use strict';

/**
 * t-508: O1 of Jim's modo Pro reorganisation (research t507-pro-layout-reorg-jim.md
 * §D, option 1; frames 0.5.2 sec-01 and sec-19). Three moves, Pro only:
 *
 *   1. The big "+ add agent" button stops splitting the roster column. It becomes
 *      a small "+" in the roster section's own header (sec-01, AGENTS), with the
 *      same handler, and the full text as its aria-label and tooltip.
 *   2. The repository groups that already exist wear 0.5.2's micro-label
 *      (sec-19). Restyle only: the grouping is untouched.
 *   3. The composer becomes ONE soft card (t-505 tokens): the COLA label, the
 *      queue, the field and every action inside the same edge, with files + voice
 *      at the bottom-left and send at the bottom-right.
 *
 * Office (Chill) must stay BYTE-IDENTICAL. Both components are RENDERED
 * (react-dom/server) with every import stubbed, and Office's markup is compared
 * against the hash of the SAME render taken at aa2230c, before this task. If you
 * change Office on purpose, re-take the hash from the new render and say why.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
if (typeof globalThis.localStorage === 'undefined') globalThis.localStorage = { getItem: () => null, setItem: () => {} };
if (typeof globalThis.window === 'undefined') {
  globalThis.window = { cth: {}, localStorage: globalThis.localStorage, addEventListener() {}, removeEventListener() {} };
}

// ── the fixture: a god plus two workers in one repository, a worker focused ──

const GOD = { id: 'god', name: 'Michael', isGod: true, character: 'michael', accent: 'coral', cwd: '/w/hive', status: 'idle', ptyId: 'p0' };
const W1 = { id: 'w1', name: 'Stanley', isGod: false, character: 'stanley', accent: 'sky', cwd: '/w/docs', status: 'idle', ptyId: 'p1', model: 'claude-fable-5' };
const W2 = { id: 'w2', name: 'Kevin', isGod: false, character: 'kevin', accent: 'mint', cwd: '/w/docs', status: 'working', ptyId: 'p2' };
const STATE = {
  agents: [GOD, W1, W2], restorableAgents: [], fullscreenAgentId: 'w1', addAgentOpen: false,
  messageQueues: { w1: [] }, drafts: {}, freeflowEnabled: true, hasGroqKey: true,
  setFullscreen() {}, select() {}, setAddAgentOpen() {}, openGodTab() {}, setAgentNote() {}, updateAgent() {},
  reorderAgents() {}, enqueueMessage() {}, removeQueuedMessage() {}, releaseQueuedMessage() {}, clearQueue() {}, setDraft() {},
  removeRestorableAgent() {}
};
const useStore = (sel) => (typeof sel === 'function' ? sel(STATE) : STATE);
useStore.getState = () => STATE;

const nothing = () => null;
const passthrough = (tag) => (p) => React.createElement(tag, { 'data-stub': tag, title: p.title }, p.children ?? p.label ?? null);
let skin = 'office';
const STUBS = {
  'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
  'react-dom': { createPortal: () => null },
  '@/store/store': { useStore, triggerHistoryVisible: () => false },
  '@/design/skin': { useAppSkin: () => skin },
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
  './terminalFontSize': { useTerminalFontSize: () => 13 },
  '@/hooks/whenVisible': { whenVisible: (f) => f }, // t-516 C2
  './terminalPool': { useHasTerminalDraft: () => false, disposeTerminal() {}, reflowTerminal() {}, notifyThemeChangeAll() {},
    clearTerminalDraft: () => '', dismissTerminalPicker() {}, terminalAutomationBlockFor: () => null },
  './terminalRecovery': { terminalInstanceKey: (id) => String(id) },
  './PixelBadge': { PixelBadge: passthrough('span') },
  './PixelButton': { PixelButton: passthrough('button') },
  './Icon': { Icon: (p) => React.createElement('i', { 'data-icon': p.name }) },
  './PtyTerminalView': { PtyTerminalView: nothing },
  './MessageQueueComposer': { MessageQueueComposer: nothing },
  './AgentControlStrip': { AgentControlStrip: nothing },
  './CommandCenterPanel': { CommandCenterPanel: nothing, GLOBAL_NAV_TABS: [{ key: 'floor', icon: 'grid', labelKey: 'cc.floor' }] },
  './TasksKanban': { useHiveTasks: () => [], waitsOnHuman: () => false }, // t-533
  './EditAgentModal': { EditAgentModal: nothing },
  './DeleteAgentModal': { DeleteAgentModal: nothing },
  './RecoverAgentModal': { RecoverAgentModal: nothing }, // t-524
  './StuckBanner': { StuckBanner: nothing }, // t-524 banner
  './SpritePortrait': { SpritePortrait: nothing },
  './KnightRiderInfoCard': { KnightRiderInfoCard: nothing, hasKnightRiderCard: () => false },
  './RealtimeMichaelToggle': { RealtimeMichaelToggle: nothing },
  './UpdateBadge': { UpdateBadge: nothing },
  './TeamsSidebarSection': { TeamsSidebarSection: nothing }
};

function loadTsx(rel) {
  const file = path.join(ROOT, rel);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (r) => {
    if (STUBS[r]) return STUBS[r];
    if (r.startsWith('.') || r.startsWith('@')) throw new Error(`unstubbed import ${r} in ${rel}`);
    return require(r);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}

const { FullscreenTerminal } = loadTsx('src/renderer/src/components/FullscreenTerminal.tsx');
const { MessageQueueComposer } = loadTsx('src/renderer/src/components/MessageQueueComposer.tsx');
function render(as) {
  skin = as;
  return {
    ft: renderToStaticMarkup(React.createElement(FullscreenTerminal, { config: null })),
    mq: renderToStaticMarkup(React.createElement(MessageQueueComposer, { agent: W1 }))
  };
}
const OFFICE = render('office');
const PRO = render('professional');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** The 0.5.2 micro-label, as React serialises PRO_MICRO_LABEL. */
const MICRO = 'font-family:var(--cth-font-ui);font-size:11px;font-weight:600;line-height:16px;letter-spacing:0.06em;text-transform:uppercase;color:var(--cth-ink-500)';

// ── Office: byte-identical ───────────────────────────────────────────────────

test('t-508 OFFICE IS BYTE-IDENTICAL: the focus view renders exactly what it did at aa2230c', () => {
  // t-524 stage 2: + the "recover…" button, which shows in both skins; nothing else moved.
  // t-590 S9: re-pinned — PRO MODE, no note and the restore chips go through t(), which this stub echoes as the
  // key; with those keys mapped back to the old English, the old hash (d9ddebdf…) matches again.
  assert.equal(sha(OFFICE.ft), '628c78df96496146815b540f19368f6e1e95a9a4fae6acee43d11caa28116a24',
    'Office\'s FullscreenTerminal markup changed; t-508 is Pro only');
});

test('t-508 OFFICE IS BYTE-IDENTICAL: the composer renders exactly what it did at aa2230c', () => {
  assert.equal(sha(OFFICE.mq), 'e0df99dc64d572010aa2d3ff1020e5355ab5062187e78c40821fdce18bb48fe0',
    'Office\'s MessageQueueComposer markup changed; t-508 is Pro only');
});

// ── 1. the roster's small "+" ────────────────────────────────────────────────

test('t-508 Pro: the big "+ add agent" is gone from the column; Office keeps it', () => {
  assert.ok(OFFICE.ft.includes('agentStrip.addAgent</button>'), 'Office\'s full-width button, with its text');
  assert.ok(!PRO.ft.includes('agentStrip.addAgent</button>'), 'Pro no longer splits the column with the big button');
});

test('t-508 Pro: a small "+" sits in the roster section header, beside the AGENTS micro-label, above the roster', () => {
  // t-559 S1: the AGENTS label is wrapped in its own entry button (it opens the Pro
  // Agents page), so that button's close sits between the label and the "+".
  assert.match(PRO.ft,
    /commandCenter\.agents<\/span><\/button><button title="fullscreenTerminal\.addAgent" aria-label="agentStrip\.addAgent" class="cth-hoverable" style="[^"]*"><i data-icon="plus"><\/i><\/button>/,
    'a "+" with the full text as tooltip AND aria-label, right after the section label');
  assert.ok(PRO.ft.includes(`<span style="${MICRO};flex:1;min-width:0">commandCenter.agents</span>`), 'the section label wears the micro-label');
  assert.ok(PRO.ft.indexOf('commandCenter.agents') < PRO.ft.indexOf('Michael'), 'the header comes before the first roster row');
});

test('t-508: both skins\' add controls open the SAME Add flow (one handler, two perches)', () => {
  const src = read('src/renderer/src/components/FullscreenTerminal.tsx');
  assert.equal(src.split('onClick={() => setAddAgentOpen(true)}').length - 1, 2);
});

// ── 2. repository groups wear the micro-label ────────────────────────────────

function groupHeader(html) {
  const f = html.indexOf('data-icon="folder"');
  assert.ok(f > 0, 'the /w/docs repository group must render');
  const label = html.lastIndexOf('<div', f);
  const section = html.lastIndexOf('<div', label - 1);
  return { section: html.slice(section, html.indexOf('>', section) + 1), label: html.slice(label, html.indexOf('>', label) + 1) };
}

test('t-508 Pro: the repository group wears the 0.5.2 micro-label, with air above instead of a rule', () => {
  const pro = groupHeader(PRO.ft);
  assert.ok(pro.label.includes(MICRO), `the group label must be the micro-label: ${pro.label}`);
  assert.equal(pro.section, '<div style="margin-top:12px">');
  const office = groupHeader(OFFICE.ft);
  assert.match(office.section, /border-top:1px solid var\(--cth-ink-300\)/, 'Office keeps its hairline');
  assert.match(office.label, /font-family:var\(--cth-font-display\)/, 'and its display-font label');
  assert.ok(PRO.ft.includes('>DOCS</span>') && OFFICE.ft.includes('>DOCS</span>'), 'the same group, same name, in both');
});

test('t-508: the grouping logic itself is untouched', () => {
  assert.match(read('src/renderer/src/components/FullscreenTerminal.tsx'),
    /function groupKey\(agent: Agent\): string \{\n  return agent\.isGod \? '__god__' : repoKeyOf\(agent\);\n\}/);
});

// ── 3. the composer is ONE soft card ─────────────────────────────────────────

test('t-508 Pro: the composer is one soft card holding COLA, the field and every action', () => {
  const at = PRO.mq.indexOf('border-radius:var(--cth-radius-sm)');
  assert.ok(at > 0, 'the card must exist');
  assert.equal(PRO.mq.split('border-radius:var(--cth-radius-sm)').length - 1, 1, 'exactly ONE card');
  const card = PRO.mq.slice(PRO.mq.lastIndexOf('<div', at));
  assert.match(card.slice(0, card.indexOf('>')), /background:var\(--cth-surface-card\);box-shadow:inset 0 0 0 1px var\(--cth-border-hairline\)/, 't-505 card tokens');
  // t-557 S2 drops the COLA micro-label in Pro; the field + every action remain.
  for (const k of ['<textarea', 'queueComposer.files', 'queueComposer.voice', 'commandBar.send']) {
    assert.ok(card.includes(k), `inside the card: ${k}`);
  }
  assert.ok(!card.includes(`<span style="${MICRO}">queueComposer.queue</span>`),
    't-557 S2: the COLA/queue micro-label is gone in Pro');
  assert.doesNotMatch(card.match(/<textarea[^>]*>/)[0], /class="cth-input"/, 'the field drops its own ring inside the card');
});

test('t-508 Pro: files + voice on the card\'s bottom-left edge, send on its bottom-right; Office keeps all three on the right', () => {
  const order = (html) => {
    const files = html.indexOf('queueComposer.files');
    const voice = html.indexOf('queueComposer.voice');
    const send = html.indexOf('commandBar.send');
    const spacer = html.lastIndexOf('<span style="flex:1"></span>', send);
    return { files, voice, send, spacer };
  };
  const p = order(PRO.mq);
  assert.ok(p.files < p.voice && p.voice < p.spacer && p.spacer < p.send, `Pro: files, voice, spacer, send — got ${JSON.stringify(p)}`);
  const o = order(OFFICE.mq);
  assert.ok(o.spacer < o.files && o.files < o.voice && o.voice < o.send, `Office: spacer, files, voice, send — got ${JSON.stringify(o)}`);
});

// ── remove nothing ───────────────────────────────────────────────────────────

test('t-508: Pro removes nothing: every label, tooltip and control Office renders is still there', () => {
  const keys = (s) => new Set(s.match(/\b[a-zA-Z]+\.[a-zA-Z]+\b/g));
  // t-557 S2 intentionally drops ONE label in Pro — the COLA/queue micro-label;
  // everything else Office renders must still be present in Pro.
  const REMOVED_IN_PRO = new Set(['queueComposer.queue']);
  for (const part of ['ft', 'mq']) {
    const pro = keys(PRO[part]);
    assert.deepEqual([...keys(OFFICE[part])].filter((k) => !pro.has(k) && !REMOVED_IN_PRO.has(k)), [], `${part}: keys Office shows and Pro lost`);
  }
  const count = (s, tag) => s.split(tag).length - 1;
  assert.equal(count(PRO.mq, '<button'), count(OFFICE.mq, '<button'), 'the composer keeps every button');
  assert.equal(count(PRO.mq, '<textarea'), 1);
});
