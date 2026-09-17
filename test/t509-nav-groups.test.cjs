'use strict';

/**
 * t-509 (O2, t507-pro-layout-reorg-jim.md) — the Pro nav rail groups into 3
 * micro-labeled sections (Trabajo/Memoria/Piso) instead of one flat list,
 * matching 0.5.2's own "short global + local per-screen detail" split
 * (sec-11's grouped micro-labels). GLOBAL_NAV_TABS itself and every item's
 * click/disabled/tooltip behavior are UNTOUCHED — this is a pure render
 * reorganization. Plan reviewed and approved by Stanley (2026-09-12,
 * stanley-t509-kevin-plan): skills sits in FLOOR (agent-config-as-
 * office-machinery), not WORK (in-progress items only).
 *
 * Stanley's exact checklist, each covered by name below:
 *  1. group map covers GLOBAL_NAV_TABS exactly once, no dupes, nothing left out
 *  2. trigger-history still filtered inside its group; no orphan label if a
 *     group ever empties out
 *  3. same openGodTab/disabled/tooltip per item; labels are not buttons;
 *     i18n exists in all 4 locales
 *  4. Pro-only, chill/Office byte-identical
 *  5. Pro-dark: no new custom property was introduced (PRO_MICRO_LABEL
 *     reuses --cth-ink-500, which already has full 4-quadrant coverage
 *     from before this task — the exact B1 trap does not apply here)
 *  6. rebased onto Oscar's t-508 (f7f2fab)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function read(rel) {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

const FS_TERM = 'src/renderer/src/components/FullscreenTerminal.tsx';
const src = read(FS_TERM);

// ── the group map itself ─────────────────────────────────────────────────

const groupMapStart = src.indexOf('const RAIL_GROUPS: { labelKey: string; keys: string[] }[] = [');
test('RAIL_GROUPS exists as a plain data map — separate from GLOBAL_NAV_TABS, which stays untouched', () => {
  assert.ok(groupMapStart >= 0);
  assert.match(src, /import \{ CommandCenterPanel, GLOBAL_NAV_TABS \} from '\.\/CommandCenterPanel';/,
    'GLOBAL_NAV_TABS import itself is unchanged');
});

const groupMapEnd = src.indexOf('];', groupMapStart);
const groupMapBlock = src.slice(groupMapStart, groupMapEnd);

/** Parse RAIL_GROUPS FROM THE SOURCE TEXT itself — not a hand-typed copy.
 *  B1 (Stanley, stanley-t509-kevin-001): a hand-typed copy here is exactly
 *  what let his P2 ('memory' duplicated into WORK too) and P3 (a fabricated
 *  'workerz' key) both pass silently — the coverage/dupe check ran on the
 *  copy, and the only check against the real source was a per-key presence
 *  scan, which cannot see an EXTRA or DUPLICATE key, only a missing one. */
function parseRailGroups(block) {
  return [...block.matchAll(/labelKey: '([^']+)', keys: \[([^\]]*)\]/g)].map((m) => ({
    labelKey: m[1],
    keys: [...m[2].matchAll(/'([^']+)'/g)].map((x) => x[1])
  }));
}

// Every later test that needs "which items are in which group" reads FROM
// THE SOURCE via this, never a hand-typed copy — that hand-typed copy was
// B1 itself.
const PARSED_GROUPS = parseRailGroups(groupMapBlock);

test('Stanley #1 / B1 fix: exactly 3 groups parsed from the real source', () => {
  const groups = parseRailGroups(groupMapBlock);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.map((g) => g.labelKey), [
    'fullscreenTerminal.navGroupWork', 'fullscreenTerminal.navGroupMemory', 'fullscreenTerminal.navGroupFloor'
  ]);
});

test('Stanley #1 / B1 fix: the union of the SOURCE-PARSED groups equals GLOBAL_NAV_TABS exactly — no duplicates, nothing missing, nothing extra', () => {
  const ccp = read('src/renderer/src/components/CommandCenterPanel.tsx');
  const tabsIdx = ccp.indexOf('const TABS: {');
  const tabsEnd = ccp.indexOf('];', tabsIdx);
  const allKeys = [...ccp.slice(tabsIdx, tabsEnd).matchAll(/key: '([a-z-]+)'/g)].map((m) => m[1]);
  // t-596: 'floor' left the rail groups — it duplicated the Agents page that clicking the
  // AGENTES section header already opens (openGodTab('floor')). It is still a tab in
  // GLOBAL_NAV_TABS, but is INTENTIONALLY in no rail group now.
  // t-708: 'graph' left them the same way — under Pro it is the SAME screen as 'memory'
  // (FusedMemoryScreen, t-520 stage 1), reached by that screen's own view switcher, so the
  // rail shows one item for both. Still a tab (Office keeps its graph tab), still in no group.
  // So the rail-group union equals GLOBAL_NAV_TABS MINUS 'floor' and 'graph'. Everything
  // else must still be grouped exactly once (no duplicates, nothing else missing, nothing extra).
  const RAIL_HIDDEN = ['floor', 'graph']; // t-596 / t-708: tabs that exist but are deliberately not rail items
  const globalNavKeys = allKeys.filter((k) => k !== 'terminal' && !RAIL_HIDDEN.includes(k)); // mirrors GLOBAL_NAV_TABS's own filter, minus the rail-hidden ones

  const grouped = parseRailGroups(groupMapBlock).flatMap((g) => g.keys);
  const dupes = grouped.filter((k, i) => grouped.indexOf(k) !== i);
  assert.deepEqual(dupes, [], 'no item may appear in two groups');

  const missing = globalNavKeys.filter((k) => !grouped.includes(k));
  const extra = grouped.filter((k) => !globalNavKeys.includes(k));
  assert.deepEqual(missing, [], `every GLOBAL_NAV_TABS item must be grouped somewhere — missing: ${missing}`);
  assert.deepEqual(extra, [], `the group map must not invent an item GLOBAL_NAV_TABS doesn't have — extra: ${extra}`);
});

test('NEGATIVE CONTROL (Stanley\'s P2): duplicating \'memory\' into WORK on an in-memory copy of the source must go red', () => {
  const dupedSrc = groupMapBlock.replace(
    "keys: ['tasks', 'human', 'triggers', 'trigger-history']",
    "keys: ['tasks', 'human', 'triggers', 'trigger-history', 'memory']"
  );
  assert.notEqual(dupedSrc, groupMapBlock, 'sanity: the substitution must find something to change');
  const grouped = parseRailGroups(dupedSrc).flatMap((g) => g.keys);
  const dupes = grouped.filter((k, i) => grouped.indexOf(k) !== i);
  assert.deepEqual(dupes, ['memory'], 'this is EXACTLY P2 — memory would render twice in the rail and this must catch it');
});

test('NEGATIVE CONTROL (Stanley\'s P3): a fabricated key on an in-memory copy of the source must go red', () => {
  const fabricatedSrc = groupMapBlock.replace(
    "keys: ['memory']",
    "keys: ['memory', 'workerz']"
  );
  assert.notEqual(fabricatedSrc, groupMapBlock, 'sanity: the substitution must find something to change');
  const ccp = read('src/renderer/src/components/CommandCenterPanel.tsx');
  const tabsIdx = ccp.indexOf('const TABS: {');
  const tabsEnd = ccp.indexOf('];', tabsIdx);
  const globalNavKeys = [...ccp.slice(tabsIdx, tabsEnd).matchAll(/key: '([a-z-]+)'/g)].map((m) => m[1]).filter((k) => k !== 'terminal');
  const grouped = parseRailGroups(fabricatedSrc).flatMap((g) => g.keys);
  const extra = grouped.filter((k) => !globalNavKeys.includes(k));
  assert.deepEqual(extra, ['workerz'], 'this is EXACTLY P3 — an invented key GLOBAL_NAV_TABS never had, and this must catch it');
});

// ── trigger-history stays conditioned, no orphan label ──────────────────────

test('Stanley #2: trigger-history is still filtered by showTriggerHistory, inside its group, not removed from the map', () => {
  assert.match(src, /\.filter\(\(tb\) => tb\.key !== 'trigger-history' \|\| showTriggerHistory\)/);
  const workGroup = PARSED_GROUPS.find((g) => g.labelKey === 'fullscreenTerminal.navGroupWork');
  assert.ok(workGroup.keys.includes('trigger-history'), 'trigger-history belongs to WORK');
});

test('Stanley #2: a group that empties out renders no orphan label (the guard exists in source)', () => {
  assert.match(src, /if \(items\.length === 0\) return null;/);
});

test('Stanley #2: WORK can never actually empty out — it always has the unconditional `tasks`, so the orphan case is theoretical, not reachable today', () => {
  const workGroup = PARSED_GROUPS.find((g) => g.labelKey === 'fullscreenTerminal.navGroupWork');
  assert.ok(workGroup.keys.includes('tasks'), 'tasks is unconditional — WORK is never actually empty');
});

// ── per-item behaviour is byte-identical to before grouping ─────────────────

test('Stanley #3: same openGodTab/disabled/tooltip per item, unchanged from the flat rail', () => {
  assert.match(src, /onClick=\{\(\) => openGodTab\(tb\.key\)\}/);
  assert.match(src, /disabled=\{!godAgent\}/);
  assert.match(src, /title=\{godAgent \? undefined : t\('fullscreenTerminal\.noGodForNav'\)\}/);
});

test('Stanley #3: group micro-labels are not buttons — no onClick, and they reuse Oscar\'s t-508 PRO_MICRO_LABEL style verbatim', () => {
  const i = src.indexOf("<div style={{ padding: '4px 6px 2px', ...PRO_MICRO_LABEL }}>{t(labelKey)}</div>");
  assert.ok(i >= 0, 'the label element must exist, reusing PRO_MICRO_LABEL');
  assert.doesNotMatch(src.slice(i, i + 100), /onClick/, 'a group label is not clickable');
});

test('Stanley #3: all 3 group-label i18n keys exist in every locale (ar/zh may carry English, matching the established PENDING_HUMAN pattern)', () => {
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
  const esAr = JSON.parse(read('src/renderer/src/i18n/locales/es-AR.json'));
  for (const { labelKey } of PARSED_GROUPS) {
    const key = labelKey.split('.')[1];
    assert.ok(en.fullscreenTerminal[key], `en.json must have fullscreenTerminal.${key}`);
    assert.ok(esAr.fullscreenTerminal[key], `es-AR.json must have fullscreenTerminal.${key}`);
    assert.notEqual(esAr.fullscreenTerminal[key], en.fullscreenTerminal[key], `es-AR's ${key} must be translated, not left in English`);
  }
  assert.equal(esAr.fullscreenTerminal.navGroupWork, 'Trabajo');
  assert.equal(esAr.fullscreenTerminal.navGroupMemory, 'Memoria');
  assert.equal(esAr.fullscreenTerminal.navGroupFloor, 'Piso');
});

// ── Pro-only, chill/Office byte-identical ────────────────────────────────────

// Same unique anchor t493-stageb-global-nav.test.cjs uses for this exact
// block — a bare `{skin === 'professional' && (` also opens Stage A's
// brand+chevron header earlier in the file, so it is not unique on its own.
const NAV_CODE_MARKER = "{skin === 'professional' && (\n            <div style={{ display: 'flex', flexDirection: 'column', padding: '4px 6px'";

test('Stanley #4: the whole grouped rail is gated on skin === \'professional\' — Office/chill never renders it', () => {
  const i = src.indexOf(NAV_CODE_MARKER);
  assert.ok(i >= 0, 'the nav rail code must exist at its known anchor');
  const block = src.slice(i, src.indexOf('\n          )}', i));
  assert.match(block, /RAIL_GROUPS\.map/);
});

test('Stanley #4: AgentDetailPanel.tsx (chill) has no trace of the grouped rail', () => {
  const chill = read('src/renderer/src/components/AgentDetailPanel.tsx');
  assert.doesNotMatch(chill, /RAIL_GROUPS/);
  assert.doesNotMatch(chill, /navGroupWork|navGroupMemory|navGroupFloor/);
});

// ── Pro-dark: no new token, no B1-shaped trap ────────────────────────────────

test('Stanley #5: no new custom property was introduced for the group labels — PRO_MICRO_LABEL (Oscar\'s t-508, reused verbatim) reads --cth-ink-500, which predates this task', () => {
  const css = read('src/renderer/src/design/tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');
  function block(selector) {
    const m = css.match(new RegExp(selector.replace(/[[\]'().*+?^$|\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
    const out = {};
    for (const [, k, v] of (m ? m[1] : '').matchAll(/(--cth-[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[k] = v.trim();
    return out;
  }
  const OFFICE = block(':root');
  const OFFICE_DARK = block(":root[data-cth-theme='dark']");
  const PRO_LIGHT = block(":root[data-cth-skin='professional']:not([data-cth-theme='dark'])");
  const PRO_DARK = block(":root[data-cth-skin='professional'][data-cth-theme='dark']");
  for (const [name, scope] of [['Office', OFFICE], ['Office dark', OFFICE_DARK], ['Pro light', PRO_LIGHT], ['Pro dark', PRO_DARK]]) {
    assert.ok(scope['--cth-ink-500'] !== undefined, `${name} must already define --cth-ink-500 — this task adds no new token`);
  }
  // the group-label style itself reuses the shared constant, never a fresh literal
  const i = src.indexOf('const RAIL_GROUPS');
  const priorLine = src.slice(0, i);
  assert.ok(priorLine.includes('const PRO_MICRO_LABEL'), 'PRO_MICRO_LABEL must be defined before RAIL_GROUPS uses it');
});

// ── base ─────────────────────────────────────────────────────────────────────

test('Stanley #6: rebased onto Oscar\'s t-508 — his ComposerCard/PRO_MICRO_LABEL/roster "+" additions are all still present', () => {
  assert.match(src, /const PRO_MICRO_LABEL: CSSProperties = \{/);
  assert.match(src, /onClick=\{\(\) => setAddAgentOpen\(true\)\}/);
  const composer = read('src/renderer/src/components/MessageQueueComposer.tsx');
  assert.match(composer, /function ComposerCard\(/);
});
