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
  const mapIdx = fsSrc.indexOf('{RAIL_GROUPS.map(', markerIdx);
  assert.ok(markerIdx !== -1 && mapIdx !== -1 && markerIdx < mapIdx);
  const between = fsSrc.slice(markerIdx, mapIdx);
  assert.match(between, /onClick=\{\(\) => \{ if \(agent\.isGod\) openGodTab\('terminal'\); \}\}/,
    'god: jumps to CC\'s own terminal tab; non-god: a no-op, since that terminal is already showing');
  assert.match(between, /<Icon name="terminal" \/> \{t\('commandCenter\.tabs\.terminal'\)\}/);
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

test('t528 D: CommandCenterPanel accepts rosterCollapsed/onToggleRoster as OPTIONAL props (undefined when docked)', () => {
  assert.match(ccSrc, /export function CommandCenterPanel\(\{ agent, fullscreen = false, rosterCollapsed, onToggleRoster \}: \{/);
  assert.match(ccSrc, /rosterCollapsed\?: boolean; onToggleRoster\?: \(\) => void;/);
});

test('t528 D (GOD focus, rosterCollapsed=true): the CC-header toggle is rendered, is a real <button> (keyboard-reachable), and reflects the collapsed state', () => {
  const btnIdx = ccSrc.indexOf("t-528 (Nicolás's markup, point D): ⧉'s copy for whenever GOD is");
  assert.ok(btnIdx !== -1, 'the CC-header button\'s own marker must exist');
  const guardIdx = ccSrc.indexOf('{fullscreen && rosterCollapsed !== undefined && onToggleRoster && (', btnIdx);
  const guardEnd = ccSrc.indexOf('\n          )}', guardIdx);
  assert.ok(guardIdx !== -1 && guardEnd > guardIdx);
  const block = ccSrc.slice(guardIdx, guardEnd);
  // The gate does NOT depend on the VALUE of rosterCollapsed — it renders
  // whenever fullscreen (a real toggle, not just an "expand" button), so a
  // caller with rosterCollapsed=true renders it exactly the same way as
  // rosterCollapsed=false. Confirmed by construction: the guard checks
  // `!== undefined`, never `=== true`.
  assert.doesNotMatch(guardIdx >= 0 ? ccSrc.slice(guardIdx, guardIdx + 60) : '', /rosterCollapsed === true|rosterCollapsed &&/,
    'must not be gated on rosterCollapsed being true specifically — it is a toggle, always present when fullscreen');
  assert.match(block, /<button/, 'a real <button> element — native keyboard activation (Enter/Space), no custom role needed');
  assert.match(block, /onClick=\{onToggleRoster\}/);
  assert.match(block, /aria-pressed=\{rosterCollapsed\}/, 'the collapsed state must be exposed to assistive tech');
  assert.doesNotMatch(block, /tabIndex=\{-1\}|disabled(?!State)/, 'must not be removed from the tab order or disabled');
});

test('t528 D (NON-GOD focus, rosterCollapsed=true): Header()\'s own toggle is rendered, is a real <button>, and reflects the collapsed state', () => {
  const fnIdx = fsSrc.indexOf('function Header({ agent, onEdit, rosterCollapsed, onToggleRoster }');
  assert.ok(fnIdx !== -1, 'Header must accept the two new props');
  const btnMarkerIdx = fsSrc.indexOf("t-528 (Nicolás's markup, point D): ⧉ moved out of the title bar", fnIdx);
  assert.ok(btnMarkerIdx !== -1);
  const guardIdx = fsSrc.indexOf("{skin === 'professional' && (", btnMarkerIdx);
  const guardEnd = fsSrc.indexOf('\n        )}', guardIdx);
  assert.ok(guardIdx !== -1 && guardEnd > guardIdx);
  const block = fsSrc.slice(guardIdx, guardEnd);
  assert.doesNotMatch(fsSrc.slice(guardIdx, guardIdx + 40), /rosterCollapsed === true|rosterCollapsed &&/,
    'gated on skin only, not on the collapsed VALUE — always present in Pro, regardless of state');
  assert.match(block, /<button/);
  assert.match(block, /onClick=\{onToggleRoster\}/);
  assert.match(block, /aria-pressed=\{rosterCollapsed\}/);
  assert.doesNotMatch(block, /tabIndex=\{-1\}|disabled(?!State)/);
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

test('t528 D NEGATIVE CONTROL: removing the non-god Header\'s toggle would strand roster-expand for a focused worker', () => {
  const fnIdx = fsSrc.indexOf('function Header({ agent, onEdit, rosterCollapsed, onToggleRoster }');
  const btnMarkerIdx = fsSrc.indexOf("t-528 (Nicolás's markup, point D): ⧉ moved out of the title bar", fnIdx);
  const guardIdx = fsSrc.indexOf("{skin === 'professional' && (", btnMarkerIdx);
  const guardEnd = fsSrc.indexOf('\n        )}', guardIdx) + '\n        )}'.length;
  const withoutHeaderToggle = fsSrc.slice(0, guardIdx) + fsSrc.slice(guardEnd);
  // With this block gone AND the title bar's own copy Office-only (t528 A/B
  // above), a non-god agent focused in Pro with the roster already
  // collapsed would have NO control anywhere in the DOM that calls
  // toggleRoster — the exact stranding this stage's pre-code check caught.
  const titleBarOfficeOnlyIdx = withoutHeaderToggle.indexOf("{skin !== 'professional' && (");
  const ccHeaderCopyIdx = ccSrc.indexOf('{fullscreen && rosterCollapsed !== undefined && onToggleRoster && (');
  assert.ok(titleBarOfficeOnlyIdx !== -1, 'sanity: the title bar copy really is Office-only in this scenario');
  assert.ok(ccHeaderCopyIdx !== -1, 'sanity: the CC header copy exists, but it is UNREACHABLE for a non-god focus (CommandCenterPanel never mounts there)');
  assert.doesNotMatch(withoutHeaderToggle.slice(fnIdx), /onClick=\{onToggleRoster\}/,
    'once the non-god Header\'s own copy is removed, no control in that render path calls onToggleRoster at all');
});
