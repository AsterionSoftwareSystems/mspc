'use strict';

/**
 * t-557 — the Pro agent view is brought to 0.5.2 (Nicolás's markup
 * references/mspc-screens/2026-09-12-nicolas-agent-terminal-composer.png, and the
 * shipped 0.5.2 build). THREE self-contained stages, Pro only; Office/Chill
 * (both non-'professional' skins) stay BYTE-IDENTICAL.
 *
 *   S1 (BLUE): the terminal fills the height — the empty 8px band directly below
 *      the xterm host (between the terminal content and the composer) is removed,
 *      and the whole flex/height chain (App → PixelPanel → tab body → terminal
 *      wrapper → PtyTerminalView host) is flex:1 + minHeight:0 end-to-end. The
 *      pixel-level fill (Claude's prompt reaching the exact bottom) is an xterm
 *      runtime concern a render test cannot see — asserted here as STRUCTURE.
 *   S2 (RED): the "● live · pty {id}" label leaves the terminal toolbar (Pro);
 *      its live/dead state (and the pty id) moves to AgentDetailPanel's header
 *      status pill. The "− {fontSize}px +" zoom control is NOT lost — it stays in
 *      the terminal's foot toolbar, which under Pro becomes a thin zoom-only bar
 *      (see WHERE in the report). The composer's own "queue"/COLA micro-label is
 *      removed in Pro.
 *   S3 (GREEN): the composer is compact like 0.5.2 — 3 rows, and "Message for
 *      <agent>" is the field's PLACEHOLDER with the Enter/Shift-Enter hint folded
 *      into it; the single bottom control row (files, voice, send) is unchanged.
 *
 * PtyTerminalView pulls in xterm (a DOM/WebGL module) and cannot be rendered
 * under node:test, so its stage-1/2 invariants are asserted against SOURCE, the
 * same way t471/chill-mode do. AgentDetailPanel and MessageQueueComposer are
 * RENDERED (react-dom/server) with a stub map, and Office is pinned by sha256.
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
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
// t-590 S12: the keys S12 introduced in the panel, mapped to the literals the pre-S12 source rendered, so the Office
// hash below keeps its old pin. The S12 control turns the map off: a plain key echo does not reproduce it.
const OLD_WORDS = {
  // t-805: one shared table of what CommandCenterPanel imports, so a new VALUE import in the
  // panel is ONE edit there instead of eighteen here (and t805-panel-stub-coverage catches it
  // the moment it is added). Spread FIRST: every entry below still overrides it.
  ...require('./commandCenterPanelStubs.cjs').PANEL_STUBS,
  'agentDetail.editTip': (o) => `Edit ${o.name}: their name and face, which engine they run on, and the briefing that tells them what they are for.`,
  'agentDetail.editAria': () => 'Edit this agent',
  'agentDetail.edit': () => 'edit',
  'agentDetail.unknownError': () => 'unknown error'
};
let oldWords = true;

if (typeof globalThis.localStorage === 'undefined') globalThis.localStorage = { getItem: () => null, setItem: () => {} };
if (typeof globalThis.window === 'undefined') {
  globalThis.window = { cth: {}, localStorage: globalThis.localStorage, addEventListener() {}, removeEventListener() {} };
}

// ── fixture: one worker with a live pty ──────────────────────────────────────
const W1 = { id: 'w1', name: 'Stanley', isGod: false, character: 'stanley', accent: 'sky', cwd: '/w/docs', status: 'idle', ptyId: 'p1', project: 'docs' };
const STATE = {
  agents: [W1], restorableAgents: [], fullscreenAgentId: null, sidebarTab: 'terminal',
  messageQueues: { w1: [] }, drafts: {}, freeflowEnabled: true, hasGroqKey: true,
  archiveAgent() {}, updateAgent() {}, renameAgent() {}, setFullscreen() {}, setSidebarTab() {},
  setIdeOpen() {}, enqueueMessage() {}, removeQueuedMessage() {}, releaseQueuedMessage() {},
  clearQueue() {}, setDraft() {}
};
const useStore = (sel) => (typeof sel === 'function' ? sel(STATE) : STATE);
useStore.getState = () => STATE;

const nothing = () => null;
const passthrough = (tag) => (p) => React.createElement(tag, { 'data-stub': tag, title: p.title }, p.children ?? p.label ?? null);
let skin = 'office';

const STUBS = {
  'react-i18next': { useTranslation: () => ({ t: (k, o) => (oldWords && OLD_WORDS[k] ? OLD_WORDS[k](o || {}) : k) }) },
  'react-dom': { createPortal: () => null },
  '@/store/store': { useStore, triggerHistoryVisible: () => false },
  '@/design/skin': { useAppSkin: () => skin },
  '@/design/theme': { useAppTheme: () => 'light', toggleAppTheme() {} },
  '@/i18n/useDirection': { useRtl: () => false },
  '@/i18n/platformCopy': { holdKeyVariant: () => 'Mac', osVariant: () => 'Mac' },
  '@/hooks/usePtyParser': { usePtyParser: () => () => {} },
  '@/freeflow/recorder': { useFreeflow: () => ({ targetAgentId: null, status: 'idle', error: null }), freeflowRecorder: { toggle() {} } },
  '@shared/imeGuard': { isComposingKey: () => false },
  './terminalFontSize': { useTerminalFontSize: () => 13 },
  './TerminalZoomControl': { TerminalZoomControl: () => null },
  '@/hooks/whenVisible': { whenVisible: (f) => f },
  './terminalPool': { useHasTerminalDraft: () => false, disposeTerminal() {}, reflowTerminal() {}, notifyThemeChangeAll() {},
    clearTerminalDraft: () => '', dismissTerminalPicker() {}, terminalAutomationBlockFor: () => null },
  './terminalRecovery': { terminalInstanceKey: (id) => String(id) },
  './PixelPanel': { PixelPanel: (p) => React.createElement('div', { 'data-stub': 'panel' }, p.children) },
  './PixelBadge': { PixelBadge: passthrough('span') },
  './PixelButton': { PixelButton: passthrough('button') },
  './SpritePortrait': { SpritePortrait: nothing },
  './Icon': { Icon: (p) => React.createElement('i', { 'data-icon': p.name }) },
  './AgentNameEditor': { AgentNameEditor: (p) => React.createElement('span', { 'data-stub': 'name' }, p.name) },
  './PtyTerminalView': { PtyTerminalView: (p) => React.createElement('div', { 'data-stub': 'pty', 'data-embedded': p.embedded ? 'yes' : 'no' }) },
  './MessageQueueComposer': { MessageQueueComposer: () => React.createElement('div', { 'data-stub': 'composer' }) },
  './CommandCenterPanel': { CommandCenterPanel: nothing, GLOBAL_NAV_TABS: [] },
  './SidebarTabs': { SidebarTabs: nothing },
  './ThreadsPanel': { ThreadsPanel: nothing },
  './ToolWaterfall': { ToolWaterfall: nothing },
  './AgentControlStrip': { AgentControlStrip: nothing },
  './EditAgentModal': { EditAgentModal: nothing },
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
  './GitTab': { GitTab: nothing }
};

function loadTsx(rel) {
  const file = path.join(ROOT, rel);
  const out = ts.transpileModule(read(rel), {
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

const PTV = read('src/renderer/src/components/PtyTerminalView.tsx');
const PANEL = read('src/renderer/src/components/AgentDetailPanel.tsx');
const COMPOSER_SRC = read('src/renderer/src/components/MessageQueueComposer.tsx');
const EN = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
const ES = JSON.parse(read('src/renderer/src/i18n/locales/es-AR.json'));

const { AgentDetailPanel } = loadTsx('src/renderer/src/components/AgentDetailPanel.tsx');
const { MessageQueueComposer } = loadTsx('src/renderer/src/components/MessageQueueComposer.tsx');
const panel = (as) => { skin = as; return renderToStaticMarkup(React.createElement(AgentDetailPanel, { agent: W1 })); };
const composer = (as, extra = {}) => { skin = as; return renderToStaticMarkup(React.createElement(MessageQueueComposer, { agent: W1, ...extra })); };

// ══ STAGE 1 (BLUE): the terminal fills the height ════════════════════════════

test('S1: the flex/height chain is flex:1 + minHeight:0 end-to-end (tab body → terminal wrapper → inner row)', () => {
  // The tab body that holds the active tab.
  assert.match(PANEL, /\{\s*\/\* Active tab body[\s\S]*?<div style=\{\{ flex: 1, minHeight: 0, display: 'flex' \}\}>/);
  // The terminal column: fills, then its inner row that holds PtyTerminalView.
  assert.match(PANEL, /<div style=\{\{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' \}\}>\s*\n\s*<div style=\{\{ flex: 1, minHeight: 0, display: 'flex' \}\}>/);
  // The composer sits below the terminal, in that same column.
  assert.ok(PANEL.indexOf('<PtyTerminalView') < PANEL.indexOf('<MessageQueueComposer agent={agent}'));
});

test('S1: PtyTerminalView is a flex column whose host is flex:1 + minHeight:0, and the embedded host has NO empty band below it', () => {
  assert.match(PTV, /height: '100%',\s*\n\s*width: '100%',\s*\n\s*minHeight: 0,\s*\n\s*display: 'flex',\s*\n\s*flexDirection: 'column'/);
  assert.match(PTV, /<div ref=\{hostRef\}[\s\S]*?flex: 1, minHeight: 0,/);
  // S1 fix: the 8px bottom padding (the empty band under the prompt) is gone.
  assert.match(PTV, /padding: embedded \? '0 8px' : 0/);
  assert.ok(!PTV.includes("'0 8px 8px'"), 'S1 NEGATIVE CONTROL: the old bottom-padding band must be gone');
});

test('S1: the rendered panel nests the terminal stub and the composer stub as siblings in the fill column', () => {
  const html = panel('professional');
  const col = html.indexOf('flex:1;min-width:0;min-height:0;display:flex;flex-direction:column');
  assert.ok(col > 0, 'the fill column must render');
  assert.ok(html.indexOf('data-stub="pty"') > col && html.indexOf('data-stub="composer"') > html.indexOf('data-stub="pty"'),
    'pty then composer, both inside the fill column');
});

// ══ STAGE 2 (RED): the live·pty strip text goes; zoom stays; pill carries live ═

test('S2: the "live · pty {ptyId}" label + its pulsing dot are gated behind !pro (Office keeps them)', () => {
  assert.match(PTV, /const pro = useAppSkin\(\) === 'professional';/);
  // Office still has the label (t-590: through i18n, `terminal.livePty`)…
  assert.ok(PTV.includes("{t('terminal.livePty', { id: ptyId })}"), 'the Office label must survive');
  // …but only inside the !pro block.
  const gate = PTV.indexOf('{!pro && (');
  const label = PTV.indexOf("{t('terminal.livePty', { id: ptyId })}");
  const zoomRow = PTV.indexOf("<div style={{ marginLeft: 'auto'");
  assert.ok(gate > 0 && gate < label && label < zoomRow, 'dot+label live inside {!pro && ( … )} before the zoom row');
});

test('S2/S1 + t-644: every DOCKED Pro terminal hides its toolbar entirely (embedded && pro && !fullscreen → null), so it runs flush to the composer', () => {
  // t-644 dropped `&& !toolbarAtFoot`: the god command-center used to be excluded from this hide so it
  // could keep the − {px} + at its foot, but that zoom now lives on the page’s own header row, and under
  // Pro the bar held nothing else (the live·pty label is Office/Chill only). So the page loses the row.
  // t-697: one more caller hides it — the god's Pro FULLSCREEN command center, which asks explicitly
  // (hideToolbar) because its header row now hosts the zoom. The docked rule is unchanged inside it.
  assert.match(PTV, /const toolbar = \(hideToolbar \|\| \(embedded && pro && !fullscreen\)\) \? null : \(/);
  // NEGATIVE CONTROL: the dashed-border bar (with the live·pty strip) still
  // exists for the OTHER contexts — Office and Pro fullscreen. (t-644 took the god
  // command-center out of that list: its zoom moved to the page header and the bar is gone there.)
  assert.ok(PTV.includes("borderBottom: '1px dashed var(--cth-ink-300)'"), 'the toolbar still exists for non-docked-worker contexts');
});

test('S2 + t-644: Pro FULLSCREEN and Office keep the − {px} + zoom in the terminal toolbar (the god command-center’s moved to its header row), and the 4 hover buttons stay', () => {
  assert.match(PTV, /\(embedded && pro && !fullscreen\)/);
  for (const h of ['onClick={() => zoom(-1)}', 'onClick={resetZoom}', 'onClick={() => zoom(1)}']) {
    assert.ok(PTV.includes(h), `terminal-toolbar zoom present: ${h}`);
  }
  assert.equal((PTV.match(/className="cth-hoverable"/g) || []).length, 4, 'PtyTerminalView keeps its 4 hover buttons (t471)');
});

test('S2: the zoom control moved INTO the Pro composer control row, before files/voice, and is reachable', () => {
  const pro = composer('professional', { zoomInline: true });
  assert.ok(pro.includes('title="terminal.zoomOut"') && pro.includes('title="terminal.zoomReset"') && pro.includes('title="terminal.zoomIn"'),
    'the −, reset and + controls are present in the composer row');
  assert.match(pro, /13px<\/button>/, 'the reset button shows the live size and is a real clickable button');
  const zoom = pro.indexOf('title="terminal.zoomOut"');
  const files = pro.indexOf('queueComposer.files');
  const voice = pro.indexOf('queueComposer.voice');
  const send = pro.indexOf('commandBar.send');
  assert.ok(zoom > 0 && zoom < files, 'the zoom group sits ahead of files/voice');
  assert.ok(files < voice && voice < send, 'and the files/voice/send row order is unchanged');
});

test('S2 + t-644: only AgentDetailPanel (docked worker) passes zoomInline; the god command-center’s zoom is its own header row and FullscreenTerminal keeps the toolbar zoom (no duplicate)', () => {
  assert.match(PANEL, /zoomInline=\{skin === 'professional'\}/);
  assert.ok(!read('src/renderer/src/components/CommandCenterPanel.tsx').includes('zoomInline'),
    't-644: god’s zoom is on its own header row now, so its composer still must not add one');
  assert.ok(!read('src/renderer/src/components/FullscreenTerminal.tsx').includes('zoomInline'),
    'fullscreen keeps its terminal-toolbar zoom, so its composer must not add one');
  // t-644 R1 (angela's first pass): the god's Pro FULLSCREEN overlay mounts a SECOND
  // CommandCenterPanel (FullscreenTerminal.tsx: <CommandCenterPanel agent fullscreen />). It defaults
  // to tab='terminal', so the page header renders; and its PtyTerminalView gets
  // embedded={!fullscreen}=false, so the docked hide does NOT fire and the foot toolbar keeps the
  // zoom. Gating the header-row zoom on skin ALONE therefore drew TWO live zoom controls for one
  // pty on one screen. This is the pin that stops it coming back silently.
  // t-697 (Nicolás) REMOVES the docked-only gate on purpose: the fullscreen overlay's zoom moves onto its
  // header row too. R1's invariant was never "docked-only" — it was EXACTLY ONE ZOOM PER SCREEN, and
  // docked-only was how t-644 kept it. It is now kept by a PAIR that only works together, so this pin
  // asserts both halves at once: the header-row zoom renders in fullscreen AND that same instance tells
  // its terminal to drop the toolbar that carries the other copy. Removing either half alone is the R1
  // regression — the header zoom without hideToolbar draws two, hideToolbar without it draws none.
  const CCP = read('src/renderer/src/components/CommandCenterPanel.tsx');
  assert.match(CCP, /const ccZoom = skin === 'professional'/,
    't-697: the header-row zoom renders docked AND fullscreen');
  assert.match(CCP, /hideToolbar=\{skin === 'professional' && fullscreen\}/,
    "R1 (t-644), kept by t-697: the fullscreen instance MUST hide its terminal toolbar, or its zoom renders twice");
  assert.match(PTV, /hideToolbar \|\| \(embedded && pro && !fullscreen\)/,
    'R1: PtyTerminalView must honour hideToolbar, or the pin above guards a prop nothing reads');
  // t-876/W1 extends the SAME pair to a worker's OWN fullscreen overlay (FullscreenTerminal.tsx), which
  // used to be the one context R1 left alone (its 33px foot toolbar was the only zoom on that screen, so
  // no duplicate was possible). Now that its Header also mounts a header-row zoom, it needs the SAME
  // hideToolbar half of the pair, or IT would draw two.
  const FT = read('src/renderer/src/components/FullscreenTerminal.tsx');
  assert.match(FT, /hideToolbar=\{skin === 'professional'\}/,
    "t-876/W1: the worker's own fullscreen terminal must also hide its toolbar zoom under Pro, now that its Header draws one");
  assert.match(FT, /<TerminalZoomControl onExitFullscreen={onToggleFullscreen} \/>/,
    "t-876/W1: … and the Header it hides the toolbar for must be the one drawing the replacement");
});

// ══ t-697 (Nicolás): the composer is not cut off, and its text still lines up with the terminal ══
// Measured in the real app before this card: nothing overflowed — the field's text and the outermost
// controls (files, Send) sat EXACTLY on the Pro card's 1px ring (inset 0px both edges), because t-641 #2
// had zeroed the card's side padding to line the text up with the terminal. That alignment had NO guard,
// so the fix could have silently undone it. These pin BOTH of Nicolás's asks on the RENDERED markup.
const sidePad = (style) => {
  const m = /padding:([^;"]+)/.exec(style);
  assert.ok(m, 'an element that must carry padding carries none: ' + style.slice(0, 120));
  const v = m[1].trim().split(/\s+/).map((x) => parseFloat(x));
  return v.length === 1 ? v[0] : v[1];          // "8px" -> 8, "8px 4px" -> 4
};
const rootStyle = (html) => /^<div[^>]*style="([^"]*)"/.exec(html)[1];
const cardStyle = (html) => { const m = /<div[^>]*style="([^"]*border-radius:var\(--cth-radius-sm\)[^"]*)"/.exec(html); return m && m[1]; };
// The terminal's own text inset, read from PtyTerminalView rather than retyped: the embedded xterm host
// sits at '0 8px' and the non-embedded (fullscreen) root pads 8 — the composer text must match it.
const TERMINAL_INSET = 8;
test('t-697: under Pro the composer text still starts level with the terminal (wrapper + card side padding == the terminal inset)', () => {
  assert.match(PTV, /padding: embedded \? '0 8px' : 0/, 'the embedded terminal host is inset 8px (the number this pin is measured against)');
  // t-876/G2: the fullscreen root's inset is now conditional (a worker's OWN fullscreen call
  // asks for a tighter 4 via a separate `compactPadding` prop — see PtyTerminalView's own doc
  // comment); CommandCenterPanel's call (what `composer('professional')` below renders) never
  // passes that prop, so it still gets the plain 8 this test measures against.
  assert.match(PTV, /padding: embedded \? 0 : \(compactPadding \? 4 : 8\),/, 'the fullscreen terminal root defaults to inset 8px too');
  const html = composer('professional');
  const card = cardStyle(html);
  assert.ok(card, 'the Pro composer renders its card');
  assert.equal(sidePad(rootStyle(html)) + sidePad(card), TERMINAL_INSET,
    "t-641 #2: the field's text must stay level with the terminal's — split the side padding, never add to it");
});
test('t-697: under Pro the card keeps real side padding, so no control sits on its ring', () => {
  const card = cardStyle(composer('professional'));
  assert.ok(sidePad(card) > 0,
    "t-697: zero side padding puts files/Send and the text exactly on the card's 1px ring, which reads as the composer being cut off");
});
test('t-697 NEGATIVE CONTROL: Office has no card and keeps the whole 8px wrapper padding (its markup does not move)', () => {
  const html = composer('office');
  assert.equal(cardStyle(html), null, 'Office renders no Pro card');
  assert.equal(sidePad(rootStyle(html)), 8);
});

test('S2 NEGATIVE CONTROL: the composer zoom is Pro + zoomInline only — never Office, and never a Pro composer without the flag (fullscreen)', () => {
  assert.ok(!composer('office', { zoomInline: true }).includes('terminal.zoomOut'), 'Office never shows it, even if asked');
  assert.ok(!composer('professional').includes('terminal.zoomOut'), 'a Pro composer WITHOUT zoomInline (fullscreen) does not duplicate the toolbar zoom');
});

test('S2 NEGATIVE CONTROL: without the !pro gate the label would ship in Pro', () => {
  // Prove the gate is what removes it: strip the gate and the label is no longer conditional.
  assert.equal((PTV.match(/t\('terminal\.livePty', \{ id: ptyId \}\)/g) || []).length, 1, 'exactly one label site, under the gate');
});

test('S2: the header status pill carries live/dead + pty id in Pro; Office/Chill pill has no such title', () => {
  const pro = panel('professional');
  assert.ok(pro.includes('title="terminal.livePty"'), 'Pro pill tooltip carries the live state');
  assert.match(PANEL, /t\('terminal\.livePty', \{ id: agent\.ptyId \}\)/, '…and hands it the pty id (t-590: i18n)');
  const office = panel('office');
  assert.ok(!office.includes('terminal.livePty'), 'Office pill has no live·pty title (byte-identical path)');
});

test('S2: PixelBadge takes an optional title, defaulting to undefined so untitled callers are byte-identical', () => {
  const badge = read('src/renderer/src/components/PixelBadge.tsx');
  assert.match(badge, /title\?: string;/);
  assert.match(badge, /<span\s*\n\s*title=\{title\}/);
});

test('S2: the composer drops the COLA/queue micro-label in Pro; Office keeps it', () => {
  assert.ok(!composer('professional').includes('queueComposer.queue'), 'Pro: no queue label');
  assert.ok(composer('office').includes('queueComposer.queue'), 'Office: keeps the queue label');
});

// ══ STAGE 3 (GREEN): the compact composer ════════════════════════════════════

test('S3: the placeholder carries "Message for <agent>" AND the Enter/Shift-Enter hint (Pro); Office keeps the bare placeholder', () => {
  const pro = composer('professional');
  // With the key-returning t stub, both keys land in the placeholder attribute.
  assert.match(pro, /placeholder="queueComposer\.messagePlaceholder\. queueComposer\.enterHint"/);
  // Tie the keys to the real English + es-AR strings — "Message {{name}}" / the
  // Enter hint, and es-AR's literal "Mensaje para {{name}}".
  assert.equal(EN.queueComposer.messagePlaceholder, 'Message {{name}}');
  assert.equal(ES.queueComposer.messagePlaceholder, 'Mensaje para {{name}}');
  assert.match(EN.queueComposer.enterHint, /Enter sends, Shift Enter/);
  const office = composer('office');
  assert.match(office, /placeholder="queueComposer\.messagePlaceholder"/);
  assert.ok(!office.includes('enterHint'), 'Office placeholder has no enter hint appended');
});

test('S3: the field is 3 rows in Pro, 5 in Office, and there is exactly one textarea in both', () => {
  const pro = composer('professional');
  const office = composer('office');
  assert.match(pro, /<textarea[^>]*rows="3"/);
  assert.match(office, /<textarea[^>]*rows="5"/);
  assert.equal((pro.match(/<textarea/g) || []).length, 1);
  assert.equal((office.match(/<textarea/g) || []).length, 1);
});

test('S3: a single bottom control row keeps files, voice and send in order (no functionality dropped)', () => {
  const pro = composer('professional');
  const files = pro.indexOf('queueComposer.files');
  const voice = pro.indexOf('queueComposer.voice');
  const send = pro.indexOf('commandBar.send');
  assert.ok(files > 0 && files < voice && voice < send, `files, voice, send in one row — got ${JSON.stringify({ files, voice, send })}`);
  // The move is a placeholder/label change, not a rewrite: the submit + key
  // handler are the SAME functions the source already had.
  assert.match(COMPOSER_SRC, /const queueIt = \(\) => \{/);
  assert.match(COMPOSER_SRC, /if \(e\.key === 'Enter' && !e\.shiftKey\) \{/);
});

// ══ Office / Chill byte-identical (sha pin) ══════════════════════════════════

test('Office is BYTE-IDENTICAL: the composer render is pinned (Chill shares this non-professional path)', () => {
  assert.equal(sha(composer('office')), 'e0df99dc64d572010aa2d3ff1020e5355ab5062187e78c40821fdce18bb48fe0',
    'Office MessageQueueComposer markup changed — t-557 is Pro only');
});

test('Office is BYTE-IDENTICAL: the agent panel render is pinned', () => {
  assert.equal(sha(panel('office')), 'a0d7fb69143782bd54b3119876db4521fcb9fb40ce3d0b629f4e546d0b20433d',
    'Office AgentDetailPanel markup changed — t-557 is Pro only');
});

test('t-590 S12 control: with a plain key echo (no old-words map) the Office panel does not reproduce its pinned hash', () => {
  oldWords = false;
  try { assert.notEqual(sha(panel('office')), 'a0d7fb69143782bd54b3119876db4521fcb9fb40ce3d0b629f4e546d0b20433d'); } finally { oldWords = true; }
});
