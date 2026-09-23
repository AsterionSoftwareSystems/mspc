'use strict';

/**
 * t-541 (Nicolás's markup #2 on the Pro agent header; screenshot
 * references/mspc-screens/2026-09-12-nicolas-markup-agent-header.png). Pro only:
 *   G1  the agent controls (block tools / stop after this step / 1:1) move UP into
 *       the header row, where "talk" was;
 *   G2  "talk" moves DOWN into the composer, beside Send;
 *   G3  the live·pty·12px·⤡ row moves to the terminal's FOOT, above the composer;
 *   R1  ⧉ leaves the headers (the rail's own chevron does the same). With the rail
 *       collapsed, a thin edge keeps that SAME chevron, so there is always a way back;
 *   R2  the note/steer ("orientar") row is gone.
 * Office keeps all of it exactly as before (t-508's hashes pin its focus view and
 * composer; this file pins AgentControlStrip's own default render).
 *
 * FullscreenTerminal and MessageQueueComposer are RENDERED (react-dom/server) with
 * t-508's stub map; the placement stubs record the props they receive.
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
  // t-805: one shared table of what CommandCenterPanel imports, so a new VALUE import in the
  // panel is ONE edit there instead of eighteen here (and t805-panel-stub-coverage catches it
  // the moment it is added). Spread FIRST: every entry below still overrides it.
  ...require('./commandCenterPanelStubs.cjs').PANEL_STUBS,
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
  './TeamsSidebarSection': { TeamsSidebarSection: nothing },
  // t-772: CommandCenterPanel's Teams switch now consumes its result through this helper, so the
  // panel imports it as a VALUE and every harness that loads the panel needs it resolvable. The
  // REAL module, not a stub: it is pure (no React, no window), so it costs nothing and cannot lie.
  '@/teams/applyChange': require('./load-ts.cjs')('src/renderer/src/teams/applyChange.ts'),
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


const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ── recording stubs: where each piece lands, and with which props ────────────
STUBS['./AgentControlStrip'] = { AgentControlStrip: (p) => React.createElement('div', { 'data-stub': 'strip', 'data-buttons-only': p.buttonsOnly ? 'yes' : 'no' }) };
STUBS['./PtyTerminalView'] = { PtyTerminalView: (p) => React.createElement('div', { 'data-stub': 'pty', 'data-foot': p.toolbarAtFoot ? 'yes' : 'no' }) };
STUBS['./MessageQueueComposer'] = { MessageQueueComposer: (p) => React.createElement('div', { 'data-stub': 'composer' }, p.trailing ?? null) };
STUBS['./RealtimeMichaelToggle'] = { RealtimeMichaelToggle: () => React.createElement('span', { 'data-stub': 'talk' }) };
STUBS['./CommandCenterPanel'] = { CommandCenterPanel: (p) => React.createElement('div', { 'data-stub': 'cc', 'data-props': Object.keys(p).sort().join(',') }), GLOBAL_NAV_TABS: [{ key: 'floor', icon: 'grid', labelKey: 'cc.floor' }] };

const FT_SRC = read('src/renderer/src/components/FullscreenTerminal.tsx');
const COLLAPSED_VALUE = (/getItem\(ROSTER_COLLAPSED_KEY\)\s*===\s*'([^']+)'/.exec(FT_SRC) || [])[1] ?? 'true';
let collapsed = false;
globalThis.localStorage = { getItem: (k) => (k === 'cth.fullscreen.rosterCollapsed' && collapsed ? COLLAPSED_VALUE : null), setItem() {} };
globalThis.window.localStorage = globalThis.localStorage;

function loadFromText(text, rel) {
  const out = ts.transpileModule(text, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: rel });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => {
    if (STUBS[r]) return STUBS[r];
    if (r.startsWith('.') || r.startsWith('@')) throw new Error(`unstubbed import ${r}`);
    return require(r);
  });
  return mod.exports;
}
const FT = loadFromText(FT_SRC, 'FullscreenTerminal.tsx').FullscreenTerminal;
function view({ as, focus = 'w1', isCollapsed = false, Comp = FT }) {
  skin = as; collapsed = isCollapsed; STATE.fullscreenAgentId = focus;
  return renderToStaticMarkup(React.createElement(Comp, { config: null }));
}
const count = (html, re) => (html.match(re) || []).length;
const EDGE = /<button[^>]*aria-label="fullscreenTerminal\.showAgentList"[^>]*>›<\/button>/;
const SIDEBAR_ICON = /data-icon="sidebar"/;

test('G1 + G2 + R2 (Pro, a worker focused): the controls sit in the header row where "talk" was; "talk" sits in the composer; one strip only', () => {
  const html = view({ as: 'professional' });
  assert.equal(count(html, /data-stub="strip"/g), 1, 'ONE strip: the header copy (no standalone strip, so no note/steer row)');
  assert.match(html, /data-stub="strip" data-buttons-only="yes"/, 'the header copy is the buttons-only strip');
  const composer = html.slice(html.indexOf('data-stub="composer"'));
  assert.equal(count(html, /data-stub="talk"/g), 1, '"talk" renders once…');
  assert.ok(composer.includes('data-stub="talk"'), '…inside the composer (beside Send)');
  assert.ok(html.indexOf('data-stub="strip"') < html.indexOf('data-stub="pty"'), 'the controls are in the header, above the terminal');
});

test('G3 (Pro): the terminal is asked for its live·pty toolbar at the FOOT; PtyTerminalView draws it after the terminal host', () => {
  assert.match(view({ as: 'professional' }), /data-stub="pty" data-foot="yes"/);
  const ptv = read('src/renderer/src/components/PtyTerminalView.tsx');
  const head = ptv.indexOf('{!toolbarAtFoot && toolbar}'), host = ptv.indexOf('<div ref={hostRef}'), foot = ptv.indexOf('{toolbarAtFoot && toolbar}');
  assert.ok(head > 0 && head < host && host < foot, 'head slot, then the terminal host, then the foot slot');
  // god's terminal tab (CommandCenterPanel) asks for the same under Pro
  assert.match(read('src/renderer/src/components/CommandCenterPanel.tsx'), /toolbarAtFoot=\{skin === 'professional'\}/);
});

test('R1 (Pro): no ⧉ in any header; with the rail collapsed, the rail\'s own chevron stays on its edge, for a worker AND for god', () => {
  for (const focus of ['w1', 'god']) {
    const open = view({ as: 'professional', focus });
    assert.doesNotMatch(open, SIDEBAR_ICON, `${focus}: no ⧉ anywhere in Pro`);
    assert.doesNotMatch(open, EDGE, `${focus}: no edge while the rail is open`);
    const shut = view({ as: 'professional', focus, isCollapsed: true });
    assert.match(shut, EDGE, `${focus}: collapsed → a real <button> labelled "show agent list" on the edge`);
  }
  assert.match(view({ as: 'professional', focus: 'god' }), /data-stub="cc" data-props="agent,fullscreen"/, 'god\'s header gets no roster props any more');
});

test('R1 NEGATIVE CONTROL: without the collapsed edge, a collapsed Pro rail would have NO way back, for a worker AND for god', () => {
  const s = FT_SRC.indexOf("{rosterCollapsed && skin === 'professional' && (");
  const e = FT_SRC.indexOf('\n        )}', s) + '\n        )}'.length;
  assert.ok(s > 0);
  const Tampered = loadFromText(FT_SRC.slice(0, s) + FT_SRC.slice(e), 'FullscreenTerminal.tampered.tsx').FullscreenTerminal;
  for (const focus of ['w1', 'god']) { // god asked: red for god's focus AND a worker's
    const shut = view({ as: 'professional', focus, isCollapsed: true, Comp: Tampered });
    assert.doesNotMatch(shut, EDGE, `${focus}: the edge is gone`);
    assert.doesNotMatch(shut, /aria-label="fullscreenTerminal\.showAgentList"/, `${focus}: no other control offers the way back`);
  }
});

test('Office is unchanged: talk in the header, the whole strip under it, no trailing control, toolbar at the head, ⧉ in the title bar, no edge', () => {
  const html = view({ as: 'office' });
  assert.match(html, /data-stub="strip" data-buttons-only="no"/, 'the whole strip (with its note row)');
  assert.equal(count(html, /data-stub="strip"/g), 1);
  assert.ok(html.indexOf('data-stub="talk"') < html.indexOf('data-stub="composer"'), 'talk stays in the header');
  assert.doesNotMatch(html.slice(html.indexOf('data-stub="composer"')), /data-stub="talk"/);
  assert.match(html, /data-stub="pty" data-foot="no"/);
  const shut = view({ as: 'office', isCollapsed: true });
  assert.match(shut, SIDEBAR_ICON, 'Office keeps its title-bar ⧉');
  assert.doesNotMatch(shut, EDGE, 'and gets no edge');
});

test('the REAL composer puts the trailing control between files/voice and Send (Pro)', () => {
  const MQC = loadTsx('src/renderer/src/components/MessageQueueComposer.tsx').MessageQueueComposer;
  skin = 'professional';
  const html = renderToStaticMarkup(React.createElement(MQC, { agent: W1, trailing: React.createElement('span', { 'data-stub': 'talk' }) }));
  const files = html.indexOf('queueComposer.files'), talk = html.indexOf('data-stub="talk"'), send = html.indexOf('commandBar.send');
  assert.ok(files > 0 && files < talk && talk < send, 'files … talk, then Send');
});

// The REAL AgentControlStrip, with its own stubs.
const ACS_STUBS = { 'react-i18next': STUBS['react-i18next'], './PixelButton': STUBS['./PixelButton'],
  './AgentHoldButton': { AgentHoldButton: () => React.createElement('span', { 'data-stub': 'hold' }) }, '@shared/imeGuard': STUBS['@shared/imeGuard'] };
function strip(props) {
  const file = path.join(ROOT, 'src/renderer/src/components/AgentControlStrip.tsx');
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: file });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => ACS_STUBS[r] ?? require(r));
  globalThis.window.cth = { ...(globalThis.window.cth || {}), controlSnapshot: async () => null };
  return renderToStaticMarkup(React.createElement(mod.exports.AgentControlStrip, { agentId: 'w1', ...props }));
}
// sha256 of the default render taken from 0650744's AgentControlStrip.tsx, before t-541.
const STRIP_DEFAULT_SHA256 = '247186c736aebffc8a8bd61780d17840435943ea19f8c18f4b0343562efd6a83';

test('the REAL AgentControlStrip: its default render (Office, god\'s popover) is byte-identical; buttonsOnly is the controls without the note row', () => {
  const full = strip({});
  assert.equal(sha(full), STRIP_DEFAULT_SHA256, 'the default render is exactly what it was before t-541');
  assert.match(full, /<input/, 'the default keeps the note/steer input');
  const only = strip({ buttonsOnly: true });
  assert.doesNotMatch(only, /<input|agentControl\.steer/, 'buttonsOnly: no note/steer row (R2)');
  for (const k of ['agentControl.blockTools', 'agentControl.stopAfterStep', 'data-stub="hold"']) assert.ok(only.includes(k), k);
});
