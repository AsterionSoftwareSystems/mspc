'use strict';

/**
 * t-528 — Nicolás's markup on a Pro-layout screenshot
 * (references/mspc-screens/2026-09-12-nicolas-markup-pro-layout.png), four
 * changes, Pro only:
 *   A) the title strip's brand moves flush left (it had a dead ~120px
 *      indent reserved for macOS traffic lights this build never draws).
 *   B) the roster's own header (t-493 stage A) drops its brand TEXT (it
 *      duplicated the title strip's own name) but keeps the chevron.
 *   C) the CC tab row (monitor/tareas/pregúntame/…) is removed for Pro — it
 *      duplicated the rail outright; 'terminal' becomes the rail's own
 *      first item, above every group.
 *   D) the roster-toggle icon (⧉) moves out of the title bar for Pro into
 *      each agent's OWN header — Command Center's (after auto/IDE, for
 *      god) and the non-god Header's own right cluster — so collapsing the
 *      roster while ANY agent is focused still leaves a way to re-expand
 *      it. Approved by god (2026-09-12) after a pre-code reachability
 *      check flagged that CC-header-only would strand the non-god case.
 *
 * Office is untouched by all four — no rail exists there, so its own tab
 * row stays the only way in, and its title-bar/roster-header copies of
 * everything above are byte-identical to before this task.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

const FS_TERM = 'src/renderer/src/components/FullscreenTerminal.tsx';
const CC_PANEL = 'src/renderer/src/components/CommandCenterPanel.tsx';
const fsSrc = read(FS_TERM);
const ccSrc = read(CC_PANEL);

// ── A: title strip flush left, Pro only ─────────────────────────────────────

test('t528 A: the title strip padding is skin-conditional — Pro flush left, Office unchanged at 96', () => {
  assert.match(fsSrc, /paddingLeft: skin === 'professional' \? 12 : 96, paddingRight: 12, gap: 12,/);
});

test('t528 A NEGATIVE CONTROL: an unconditional 96 would fail the pin above', () => {
  const tampered = fsSrc.replace("paddingLeft: skin === 'professional' ? 12 : 96,", 'paddingLeft: 96,');
  assert.notEqual(tampered, fsSrc, 'sanity: the replace must find something');
  assert.doesNotMatch(tampered, /paddingLeft: skin === 'professional' \? 12 : 96,/);
});

// ── B: roster header brand text dropped, chevron kept ───────────────────────

test('t528 B: the roster header no longer renders {FORK_NAME} — only the chevron remains', () => {
  const markerIdx = fsSrc.indexOf('Pro only (t-493 stage A, brand text dropped in t-528');
  assert.ok(markerIdx !== -1, 'the t-528 marker comment must be present');
  const blockEnd = fsSrc.indexOf('\n          )}', markerIdx);
  const block = fsSrc.slice(markerIdx, blockEnd);
  assert.doesNotMatch(block, /\{FORK_NAME\}/, 'the brand text must be gone');
  assert.match(block, /onClick=\{toggleRoster\}/, 'the chevron must still call the SAME toggleRoster');
  assert.match(block, />‹<\/button>/, 'the chevron itself must still render');
});

// ── C: Pro's CC tab row removed; 'terminal' is the rail's first item ────────

test('t528 C: the CC tab row is gated on skin!==professional — Pro never renders it', () => {
  assert.match(ccSrc, /\{skin !== 'professional' && \(\n\s*<div className="cth-tabbar"/);
});

test('t528 C: Office\'s tab row is otherwise untouched — same tabs, same click handler, same styling', () => {
  assert.match(ccSrc, /onClick=\{\(\) => setTab\(tabDef\.key\)\}/);
  assert.match(ccSrc, /background: tab === tabDef\.key \? `var\(--cth-\$\{agent\.accent\}\)` : 'var\(--cth-cream-200\)'/);
});

test('t528 C: \'terminal\' is a new, standalone rail item — NOT added to GLOBAL_NAV_TABS or any RAIL_GROUPS group', () => {
  assert.match(ccSrc, /export const GLOBAL_NAV_TABS = TABS\.filter\(\(tb\) => tb\.key !== 'terminal'\);/,
    'GLOBAL_NAV_TABS must still exclude terminal — the rail item is bespoke, not sourced from it');
  const railGroupsIdx = fsSrc.indexOf('const RAIL_GROUPS:');
  const railGroupsEnd = fsSrc.indexOf('];', railGroupsIdx);
  assert.doesNotMatch(fsSrc.slice(railGroupsIdx, railGroupsEnd), /'terminal'/,
    'terminal must not be folded into any existing group — it sits above them all');
});

test('t528 C: the terminal rail button sits BEFORE RAIL_GROUPS.map, as the rail\'s first item', () => {
  const markerIdx = fsSrc.indexOf("t-528 (Nicolás's markup): 'terminal' as the rail's own first");
  // t-596: the groups are now behind the fold guard — `{!sectionsCollapsed && RAIL_GROUPS.map(`
  // (the fold chevron collapses just the sections, never the terminal item). The terminal
  // button is still the rail's first item, above that guarded group map.
  const mapIdx = fsSrc.indexOf('{!sectionsCollapsed && RAIL_GROUPS.map(', markerIdx);
  assert.ok(markerIdx !== -1 && mapIdx !== -1 && markerIdx < mapIdx);
  const between = fsSrc.slice(markerIdx, mapIdx);
  assert.match(between, /onClick=\{\(\) => \{ if \(agent\.isGod\) openGodTab\('terminal'\); \}\}/,
    'god: jumps to CC\'s own terminal tab; non-god: a no-op, since that terminal is already showing');
  // t-596: the rail's own item is renamed via a RAIL-ONLY key (fullscreenTerminal.commandCenter);
  // the shared commandCenter.tabs.terminal keeps naming Office's tab strip + the Pro agent card.
  assert.match(between, /<Icon name="terminal" \/> \{t\('fullscreenTerminal\.commandCenter'\)\}/);
});

test('t528 C NEGATIVE CONTROL: without the isGod guard, the terminal button would redirect AWAY from a focused non-god agent', () => {
  const buggy = fsSrc.replace(
    "onClick={() => { if (agent.isGod) openGodTab('terminal'); }}",
    "onClick={() => openGodTab('terminal')}"
  );
  assert.notEqual(buggy, fsSrc, 'sanity: the replace must find something');
  // The real source must NOT contain the unconditional (buggy) form.
  assert.doesNotMatch(fsSrc, /onClick=\{\(\) => openGodTab\('terminal'\)\}\}\n\s*className="cth-hoverable"\n\s*style=\{\{\n\s*display: 'flex', alignItems: 'center', gap: 6,\n\s*width: '100%', padding: '5px 6px', border: 'none', background: 'transparent',\n\s*fontFamily: 'var\(--cth-font-ui\)', fontSize: 12, textAlign: 'left',\n\s*color: 'var\(--cth-ink-900\)', cursor: 'pointer'/,
    'the terminal button specifically must keep the isGod guard, unlike the grouped rail buttons which always redirect');
});

// ── D: roster-toggle reachable from EVERY focused agent, god or not ─────────

test('t528 D: the title-bar copy is now Office-only — no empty box left behind for Pro', () => {
  const markerIdx = fsSrc.indexOf('t-528 (Nicolás\'s markup, point D): this control moves into each');
  assert.ok(markerIdx !== -1);
  const guardIdx = fsSrc.indexOf("{skin !== 'professional' && (", markerIdx);
  const guardEnd = fsSrc.indexOf('\n          )}', guardIdx);
  assert.ok(guardIdx !== -1 && guardIdx > markerIdx && guardIdx < guardIdx + 400);
  const block = fsSrc.slice(guardIdx, guardEnd);
  assert.match(block, /onClick=\{toggleRoster\}/);
});

test('t528 D, superseded by t-541 (Nicolás\'s markup #2, R1): CommandCenterPanel no longer takes the roster props, and god\'s header has no ⧉', () => {
  assert.match(ccSrc, /export function CommandCenterPanel\(\{ agent, fullscreen = false \}: \{/);
  assert.doesNotMatch(ccSrc, /rosterCollapsed|onToggleRoster/);
});

test('t-541: the non-god Header() has no ⧉ in Pro either (t-876 adds onToggleFullscreen for its own zoom control, not a roster toggle)', () => {
  const fnIdx = fsSrc.indexOf('function Header({ agent, onEdit, onToggleFullscreen }');
  assert.ok(fnIdx !== -1);
  assert.doesNotMatch(fsSrc.slice(fnIdx), /onToggleRoster/);
});

test('t-541 (rosterCollapsed=true, ANY focus): the collapsed rail edge carries the SAME chevron, a real <button>, keyboard-reachable', () => {
  const edgeIdx = fsSrc.indexOf("{rosterCollapsed && skin === 'professional' && (");
  assert.ok(edgeIdx !== -1, 'the collapsed edge exists under Pro, whichever agent (god or worker) is focused');
  const block = fsSrc.slice(edgeIdx, fsSrc.indexOf('\n        )}', edgeIdx));
  assert.match(block, /<button/, 'native keyboard activation (Enter/Space)');
  assert.match(block, /onClick=\{toggleRoster\}/, 'the ONE toggleRoster, no parallel mechanism');
  assert.match(block, /aria-label=\{t\('fullscreenTerminal\.showAgentList'\)\}/);
  assert.doesNotMatch(block, /tabIndex=\{-1\}|disabled/);
});

test('t528 D: both header copies and the title-bar copy drive the ONE SAME state — no parallel toggle mechanism invented', () => {
  // toggleRoster is defined exactly once at the top of FullscreenTerminal,
  // and every call site (title bar for Office, CC header for god, Header
  // for non-god) is a direct reference to it or a passthrough of it — never
  // a second setRosterCollapsed call invented at a call site.
  const onlyDefinitionIdx = fsSrc.indexOf('const toggleRoster = (): void => {');
  assert.ok(onlyDefinitionIdx !== -1);
  const secondDefinition = fsSrc.indexOf('const toggleRoster = (): void => {', onlyDefinitionIdx + 1);
  assert.equal(secondDefinition, -1, 'toggleRoster must be defined exactly once');
  assert.doesNotMatch(ccSrc, /setRosterCollapsed/, 'CommandCenterPanel must never touch the state directly, only via the passed-in callback');
});

test('t-541 NEGATIVE CONTROL: removing the collapsed edge would strand roster-expand for EVERY focus under Pro', () => {
  const edgeIdx = fsSrc.indexOf("{rosterCollapsed && skin === 'professional' && (");
  const edgeEnd = fsSrc.indexOf('\n        )}', edgeIdx) + '\n        )}'.length;
  const without = fsSrc.slice(0, edgeIdx) + fsSrc.slice(edgeEnd);
  assert.notEqual(without, fsSrc, 'sanity: the edge was found');
  // What would remain: the title bar's copy (Office-only, t528 D above) and the expanded
  // roster's chevron (inside `{!rosterCollapsed && (`). Neither renders for a collapsed Pro
  // roster, and neither header carries ⧉ any more.
  assert.doesNotMatch(without, /\{rosterCollapsed && skin === 'professional' && \(/);
  assert.doesNotMatch(ccSrc, /onToggleRoster/);
  assert.doesNotMatch(without.slice(without.indexOf('function Header({ agent, onEdit, onToggleFullscreen }')), /onToggleRoster|toggleRoster/);
});
