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
const LONG_QUOTE = 'A note so long it would wrap onto a second line and grow the header if nothing stopped it';
const W1 = { id: 'w1', name: 'Stanley', isGod: false, character: 'stanley', accent: 'sky', cwd: '/w/docs', status: 'idle', ptyId: 'p1', model: 'claude-fable-5', description: LONG_QUOTE };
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
const { FT_STUBS } = require('./fullscreenTerminalStubs.cjs');
const STUBS = {
  ...FT_STUBS,
  // t-814: every FullscreenTerminal import resolves through the shared table spread above; only
  // what THIS harness decides differently is written here.
  'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
  'react-dom': { createPortal: () => null },
  '@/store/store': { useStore, triggerHistoryVisible: () => false },
  '@/design/skin': { useAppSkin: () => skin },
  '@/i18n/useDirection': { useRtl: () => false },
  '@/i18n/platformCopy': { holdKeyVariant: () => 'Mac', osVariant: () => 'Mac' },
  '@/hooks/usePtyParser': { usePtyParser: () => () => {} },
  '@/freeflow/recorder': { useFreeflow: () => ({ targetAgentId: null, status: 'idle', error: null }), freeflowRecorder: { toggle() {} } },
  '@shared/imeGuard': { isComposingKey: () => false },
  '@shared/claudeProfiles': { agentAccountLabel: () => null },
  '@/scene/office/pickableCast': { drawnCharacterFor: (_t, a) => a.character },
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
  './CommandCenterPanel': { CommandCenterPanel: nothing, GLOBAL_NAV_TABS: [{ key: 'floor', icon: 'grid', labelKey: 'cc.floor' }] },
  './TasksKanban': { useHiveTasks: () => [], waitsOnHuman: () => false }, // t-533
  './DeleteAgentModal': { DeleteAgentModal: nothing },
  './RecoverAgentModal': { RecoverAgentModal: nothing }, // t-524
  './StuckBanner': { StuckBanner: nothing }, // t-524 banner
  './SpritePortrait': { SpritePortrait: nothing },
  './KnightRiderInfoCard': { KnightRiderInfoCard: nothing, hasKnightRiderCard: () => false },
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
STUBS['./PtyTerminalView'] = { PtyTerminalView: (p) => React.createElement('div', { 'data-stub': 'pty', 'data-foot': p.toolbarAtFoot ? 'yes' : 'no', 'data-hide': p.hideToolbar ? 'yes' : 'no' }) };
STUBS['./MessageQueueComposer'] = { MessageQueueComposer: (p) => React.createElement('div', { 'data-stub': 'composer' }, p.trailing ?? null) };
STUBS['./RealtimeMichaelToggle'] = { RealtimeMichaelToggle: () => React.createElement('span', { 'data-stub': 'talk' }) };
// t-876/W1: records whether the worker Header actually wires the exit-fullscreen callback through.
STUBS['./TerminalZoomControl'] = { TerminalZoomControl: (p) => React.createElement('span', { 'data-stub': 'zoom', 'data-exit': typeof p.onExitFullscreen === 'function' ? 'yes' : 'no' }) };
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

test('t-876/W1 (Pro, a worker): the foot toolbar is hidden and the SAME zoom control moves into the Header, wired to exit fullscreen', () => {
  const html = view({ as: 'professional' });
  assert.match(html, /data-stub="pty"[^>]*data-hide="yes"/, 'the worker terminal must ask PtyTerminalView to hide its own toolbar under Pro');
  assert.equal(count(html, /data-stub="zoom"/g), 1, 'exactly one zoom control on screen (the one this card moved, not a duplicate)');
  assert.match(html, /data-stub="zoom" data-exit="yes"/, 'it must be able to exit fullscreen from here — that button used to live on the toolbar it just lost');
  assert.ok(html.indexOf('data-stub="zoom"') < html.indexOf('data-stub="pty"'), 'the zoom sits in the header, above the terminal, matching the god page');
});

test('t-876/W1 (Office, a worker): unaffected — toolbar stays, no zoom control duplicated into the header', () => {
  const html = view({ as: 'office' });
  assert.match(html, /data-stub="pty"[^>]*data-hide="no"/, 'Office never hides the toolbar (its own zoom copy stays there)');
  assert.equal(count(html, /data-stub="zoom"/g), 0, 'no zoom control in the header outside Pro — the toolbar still owns it');
});

test('t-876/W4 (a worker, any skin): the quote never wraps and always carries the full text as a title', () => {
  const html = view({ as: 'professional' });
  const i = html.indexOf(LONG_QUOTE);
  assert.ok(i > 0, 'the quote text must actually render');
  const tagStart = html.lastIndexOf('<span', i);
  const tag = html.slice(tagStart, html.indexOf('>', tagStart) + 1);
  assert.match(tag, /white-space:nowrap/, 'nowrap: never lets the quote wrap to a 2nd line');
  assert.match(tag, /overflow:hidden/);
  assert.match(tag, /text-overflow:ellipsis/);
  assert.match(tag, new RegExp(`title="${LONG_QUOTE}"`), 'the FULL text stays reachable on hover once it visually truncates');
});

test('t-876/T1+W3+G1 (Pro only — t-508 pins Office byte-for-byte): body padding is 4px top+sides / 12px bottom for BOTH branches, worker gap is 6', () => {
  const src = read('src/renderer/src/components/FullscreenTerminal.tsx');
  assert.match(src, /padding:\s*skin === 'professional' \? '4px 4px 12px' : \(agent\.isGod \? '12px 4px' : 12\),\s*\n\s*gap:\s*skin === 'professional' \? \(agent\.isGod \? 10 : 6\) : 10/,
    'under Pro, god and worker share the same padding now (T1 lowered god\'s top, G1+W3 lowered the worker\'s sides+top); Office/Chill must keep the exact pre-t-876 values (t-508\'s own invariant)');
});

test('t-876/G2+O2: a worker\'s OWN fullscreen terminal gets the smaller 4px gutter (never the docked/CC alignment t-641/t-697 pinned), and O2 anchors content to the bottom everywhere', () => {
  const ptv = read('src/renderer/src/components/PtyTerminalView.tsx');
  // G2: the embedded (docked/CommandCenterPanel) case is UNTOUCHED — shrinking it without also
  // moving the composer would un-level them, which is the "recolocar el composer" this card's
  // boundary forbids. The worker's fullscreen root gets its own opt-in flag instead.
  assert.match(ptv, /padding:\s*embedded \? '0 8px' : 0/, 'embedded stays at 8 — t-641/t-697\'s alignment with the composer is untouched');
  assert.match(ptv, /padding:\s*embedded \? 0 : \(compactPadding \? 4 : 8\),/, 'a non-embedded caller gets 4 only by opting in with compactPadding');
  const ft = read('src/renderer/src/components/FullscreenTerminal.tsx');
  assert.match(ft, /compactPadding\s*$/m, 'the worker\'s own fullscreen call is the one that opts in');
  const hostStart = ptv.indexOf('<div ref={hostRef}');
  const hostBlock = ptv.slice(hostStart, ptv.indexOf('}} />', hostStart));
  assert.match(hostBlock, /justifyContent:\s*'flex-end'/, 'O2: any leftover height sits above the terminal, not below it');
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
  './AgentHoldButton': { AgentHoldButton: () => React.createElement('span', { 'data-stub': 'hold' }) }, '@shared/imeGuard': STUBS['@shared/imeGuard'],
  // t-951: the strip re-reads its snapshot while mounted (static render never runs the effect).
  '@/hooks/whenVisible': { whenVisible: (f) => f } };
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
// t-951: the strip now carries ONE more control (pause this agent's delivery until further notice).
// The pin keeps its meaning: the default render is the pre-t-541 one plus exactly that button.
const T951_PAUSE_BUTTON = '<button data-stub="button"><span class="cth-tip cth-tip-left cth-tip-wrap" data-tip="agentControl.pauseDeliveryTip" aria-label="agentControl.pauseDeliveryTip">agentControl.pauseDelivery</span></button>';

test('the REAL AgentControlStrip: its default render (Office, god\'s popover) is byte-identical; buttonsOnly is the controls without the note row', () => {
  const full = strip({});
  assert.equal(full.split(T951_PAUSE_BUTTON).length - 1, 1, 't-951: the pause button, once');
  assert.equal(sha(full.replace(T951_PAUSE_BUTTON, '')), STRIP_DEFAULT_SHA256, 'the default render is exactly what it was before t-541, plus t-951\'s button');
  assert.match(full, /<input/, 'the default keeps the note/steer input');
  const only = strip({ buttonsOnly: true });
  assert.doesNotMatch(only, /<input|agentControl\.steer/, 'buttonsOnly: no note/steer row (R2)');
  for (const k of ['agentControl.blockTools', 'agentControl.stopAfterStep', 'data-stub="hold"']) assert.ok(only.includes(k), k);
});
