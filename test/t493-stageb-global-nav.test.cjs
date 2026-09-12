'use strict';

/**
 * t-493 stage B — the Pro nav rail: reach the god's Command Center tabs from
 * ANY agent selected. REDIRECT design (Stanley's second, approved review):
 * each click is exactly TaskDetailOverlay's / OfficeFloor's own "jump to
 * Michael on tab X" sequence, now shared as the store's `openGodTab` so
 * nobody has to get the order right by hand — CommandCenterPanel and the
 * god-selected branch are UNCHANGED.
 *
 * The store's own logic is tested against the REAL store (loadTs can load
 * store.ts directly — no pixi/office sprite graph in its import chain), not
 * a mock — `openGodTab` is a real bug class (silently landing on 'terminal'
 * with no error) if its three calls are ever reordered, so the test drives
 * the same zustand instance the app uses. FullscreenTerminal.tsx itself is
 * still source-regex (it pulls in the sprite graph and ERR_REQUIRE_ESMs
 * under plain `node --test`, t493-stage1/2/A precedent).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const { useStore, triggerHistoryVisible } = loadTs('src/renderer/src/store/store.ts');

const GOD = { id: 'god-1', isGod: true, name: 'Michael', character: 'michael', accent: 'lemon', status: 'idle', ptyId: 'pty-god' };
const OTHER = { id: 'stanley-1', isGod: false, name: 'Stanley', character: 'stanley', accent: 'sky', status: 'idle', ptyId: 'pty-stanley' };

/** Reset just the fields these tests touch — the store is a real singleton
 *  shared across this whole test file. */
function resetStore(agents) {
  useStore.setState({
    agents,
    selectedId: agents[0]?.id ?? null,
    fullscreenAgentId: null,
    ccTabRequest: null
  });
}

// ── the store action itself, against the REAL store ─────────────────────────

test('openGodTab: selects god, focuses god, and requests the tab — in that exact end state', () => {
  resetStore([OTHER, GOD]);
  useStore.getState().openGodTab('tasks');
  const s = useStore.getState();
  assert.equal(s.selectedId, GOD.id);
  assert.equal(s.fullscreenAgentId, GOD.id);
  assert.deepEqual(s.ccTabRequest && { tab: s.ccTabRequest.tab }, { tab: 'tasks' });
});

test('openGodTab: works from ANY starting selection — a non-god agent focused, then a nav click', () => {
  resetStore([OTHER, GOD]);
  useStore.getState().select(OTHER.id);
  useStore.getState().setFullscreen(OTHER.id);
  useStore.getState().openGodTab('skills');
  const s = useStore.getState();
  assert.equal(s.fullscreenAgentId, GOD.id, 'must switch focus TO god, away from Stanley');
  assert.equal(s.ccTabRequest?.tab, 'skills');
});

test('openGodTab: a no-op when no god is running — never a click that half-acts', () => {
  resetStore([OTHER]); // no god in the roster at all
  useStore.getState().select(OTHER.id);
  useStore.getState().setFullscreen(OTHER.id);
  useStore.getState().openGodTab('tasks');
  const s = useStore.getState();
  assert.equal(s.selectedId, OTHER.id, 'selection must be untouched');
  assert.equal(s.fullscreenAgentId, OTHER.id, 'focus must be untouched');
  assert.equal(s.ccTabRequest, null, 'no half-request either');
});

// ── why the order matters — negative control on the store's OWN behavior ────

test('NEGATIVE CONTROL: select() really does clear ccTabRequest — request-before-select is the bug openGodTab avoids', () => {
  resetStore([OTHER, GOD]);
  // Reproduce the WRONG order by hand: request first, select second.
  useStore.getState().requestCommandCenterTab('memory');
  assert.equal(useStore.getState().ccTabRequest?.tab, 'memory', 'sanity: the request landed');
  useStore.getState().select(GOD.id);
  assert.equal(useStore.getState().ccTabRequest, null,
    'select() clears the request — this is EXACTLY why openGodTab must call it before requestCommandCenterTab, never after');
});

test('the real openGodTab does NOT fall into that trap — the request survives because it truly runs last', () => {
  resetStore([OTHER, GOD]);
  useStore.getState().openGodTab('memory');
  assert.equal(useStore.getState().ccTabRequest?.tab, 'memory');
});

// ── GLOBAL_NAV_TABS: the exported, shared tab list ──────────────────────────
// Source-regex, not loadTs: CommandCenterPanel.tsx is JSX, which plain
// ts.transpileModule (load-ts.cjs has no `jsx` compiler option set) rejects
// outright ("Unexpected token '<'") — measured, not assumed.

test('GLOBAL_NAV_TABS: every tab except terminal, canonical order preserved', () => {
  const src = read('src/renderer/src/components/CommandCenterPanel.tsx');
  const tabsIdx = src.indexOf('const TABS: {');
  const tabsEnd = src.indexOf('];', tabsIdx);
  const keys = [...src.slice(tabsIdx, tabsEnd).matchAll(/key: '([a-z-]+)'/g)].map((m) => m[1]);
  assert.deepEqual(keys, ['terminal', 'floor', 'tasks', 'human', 'triggers', 'trigger-history', 'memory', 'graph', 'activity', 'skills', 'workers'],
    "TABS' own canonical order — if this drifted, the export below is filtering the wrong list");
  assert.match(src, /export const GLOBAL_NAV_TABS = TABS\.filter\(\(tb\) => tb\.key !== 'terminal'\);/);
});

// ── FullscreenTerminal.tsx source checks (pixi-heavy import chain) ──────────

const FS_TERM = 'src/renderer/src/components/FullscreenTerminal.tsx';

const NAV_CODE_MARKER = "{skin === 'professional' && (\n            <div style={{ display: 'flex', flexDirection: 'column', padding: '4px 6px'";

test('the rail uses openGodTab — not a hand-rolled select/setFullscreen/request sequence that could get the order wrong', () => {
  const src = read(FS_TERM);
  const i = src.indexOf(NAV_CODE_MARKER);
  assert.ok(i >= 0, 'the nav rail code must exist');
  const block = src.slice(i, src.indexOf('\n          )}', i));
  assert.match(block, /onClick=\{\(\) => openGodTab\(tb\.key\)\}/);
  assert.doesNotMatch(block, /\bselect\(/, 'must not hand-roll select() here — go through openGodTab');
  assert.doesNotMatch(block, /setFullscreen\(/, 'must not hand-roll setFullscreen() here — go through openGodTab');
});

test('the rail is Professional-only and disabled with no god running (never a click that does nothing)', () => {
  const src = read(FS_TERM);
  const i = src.indexOf(NAV_CODE_MARKER);
  const block = src.slice(i, src.indexOf('\n          )}', i));
  assert.match(block, /skin === 'professional'/);
  assert.match(block, /disabled=\{!godAgent\}/);
  assert.match(block, /title=\{godAgent \? undefined : t\('fullscreenTerminal\.noGodForNav'\)\}/);
});

test('trigger-history uses the SAME live selector CommandCenterPanel uses — not a duplicated rule', () => {
  const src = read(FS_TERM);
  assert.match(src, /import \{ useStore, triggerHistoryVisible, type Agent \} from '@\/store\/store';/);
  assert.match(src, /const showTriggerHistory = useStore\(triggerHistoryVisible\);/);
  assert.match(src, /\.filter\(\(tb\) => tb\.key !== 'trigger-history' \|\| showTriggerHistory\)/);
});

test('no fake "active" item — the rail never derives a highlight from ccTabRequest or any other proxy', () => {
  const src = read(FS_TERM);
  // Slice from the CODE (the skin gate), not the comment above it — the
  // comment itself says "No 'active' item is highlighted", which would
  // false-positive a word-level check of the whole block.
  const codeStart = src.indexOf(NAV_CODE_MARKER);
  assert.ok(codeStart >= 0, 'the nav rail code must exist');
  const block = src.slice(codeStart, src.indexOf('\n          )}', codeStart));
  assert.doesNotMatch(block, /ccTabRequest/, 'the rail must not read ccTabRequest at all — it cannot know CC\'s own local tab');
  assert.doesNotMatch(block, /isActive|current[Tt]ab|selected[Tt]ab/, 'no active/selected-tab concept introduced in the rail\'s own code');
});

test('CommandCenterPanel and the god-selected branch are untouched — only an additive export', () => {
  const src = read('src/renderer/src/components/CommandCenterPanel.tsx');
  assert.match(src, /export const GLOBAL_NAV_TABS = TABS\.filter\(\(tb\) => tb\.key !== 'terminal'\);/);
  // t-528 (point D) added two OPTIONAL props (rosterCollapsed/onToggleRoster,
  // undefined when docked) — a real, later, intentional signature change,
  // not a regression of this stage. What this stage actually cares about
  // (agent/fullscreen still the first two params, `agent` still required)
  // is what stays pinned.
  assert.match(src, /export function CommandCenterPanel\(\{ agent, fullscreen = false \}: \{\s*\n\s*agent: Agent; fullscreen\?: boolean;/); // t-541 removed t-528's two roster props again
});

test('AgentDetailPanel.tsx (chill) carries no trace of the Pro nav rail — chill is byte-unaffected', () => {
  const src = read('src/renderer/src/components/AgentDetailPanel.tsx');
  assert.doesNotMatch(src, /openGodTab/);
  assert.doesNotMatch(src, /GLOBAL_NAV_TABS/);
});

test('Stanley\'s Knight Rider hunks are undisturbed — the rail sits in the aside, not inside Header() or SidebarRow()', () => {
  const src = read(FS_TERM);
  assert.match(src, /import \{ KnightRiderInfoCard \} from '\.\/KnightRiderInfoCard';/);
  // t-502 (Stanley) routes this row's character through the theme rule — same hunk, new form.
  assert.match(src, /<SpritePortrait character=\{drawnCharacterFor\(officeTheme, agent\)\} scale=\{scale\.portraitScale\} art \/>/);
  assert.match(src, /<KnightRiderInfoCard character=\{agent\.character\} \/>/);
});
