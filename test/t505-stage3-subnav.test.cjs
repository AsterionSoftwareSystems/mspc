'use strict';

/**
 * t-505 stage 3 (SUPERSEDED by t-528, Nicolás's markup) — originally: with
 * the Pro nav rail (t-493 fae1ec2) as the primary way to Michael's tools, the
 * CommandCenterPanel tab row was re-dressed as a SUBORDINATE sub-nav (Option
 * 1) rather than removed. Nicolás later marked up a screenshot crossing out
 * that whole row for Pro — it duplicated the rail outright once t-528 also
 * moved 'terminal' onto the rail as its own first item, so there was nothing
 * left the sub-nav uniquely provided. t-528 removes the row from Pro's own
 * render entirely; Office (which has no rail at all) keeps it as its ONLY
 * way in, unconditional and byte-identical to before either stage touched it.
 *
 * This file is kept (not deleted) as the place that documents WHY the sub-nav
 * treatment is gone, and pins the two things that must remain true: Office's
 * copy is untouched, and Pro's copy is a real removal (not just re-styled
 * again) — `visibleTabs`/`setTab`/`TABS` themselves are still untouched by
 * either stage, since neither ever changed what a tab IS, only how many
 * places render it and how it's painted.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function read(rel) {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

const CCP = read('src/renderer/src/components/CommandCenterPanel.tsx');

test('CommandCenterPanel reads useAppSkin', () => {
  assert.match(CCP, /import \{ useAppSkin \} from '@\/design\/skin';/);
  assert.match(CCP, /const skin = useAppSkin\(\);/);
});

test('zero logic changed on the tab STATE itself: visibleTabs/setTab/TABS filter are exactly as before either stage', () => {
  assert.match(CCP, /const visibleTabs = TABS\.filter\(\(t\) => t\.key !== 'trigger-history' \|\| showHistory\);/);
  assert.match(CCP, /const \[tab, setTab\] = useState<CCTab>\('terminal'\);/);
  assert.match(CCP, /onClick=\{\(\) => setTab\(tabDef\.key\)\}/);
});

test('t-528: the tab row itself is gated on skin!==professional — Pro no longer renders it at all', () => {
  assert.match(CCP, /\{skin !== 'professional' && \(\n\s*<div className="cth-tabbar"/,
    'the whole row (not just its styling) must be conditional on skin now');
});

test('t-528: the per-tab style has no Pro branch left — the ternary that used to pick between Pro/Office paint is gone', () => {
  const rowStart = CCP.indexOf('<div className="cth-tabbar"');
  const rowEnd = CCP.indexOf('\n      )}\n\n      {/* Body */}');
  assert.ok(rowStart !== -1 && rowEnd !== -1 && rowStart < rowEnd, 'the tab row markers must be found');
  const row = CCP.slice(rowStart, rowEnd);
  assert.doesNotMatch(row, /skin === 'professional'\s*\n\s*\?/,
    'a Pro/Office style ternary would mean the row still THINKS it might render under Pro');
  assert.match(row, /fontSize: 13/, 'Office\'s own tab style (13px) is what remains, unconditional');
});

test('Office keeps its exact original tab styling — filled box, agent-accent fill, fontSize 13, byte-identical', () => {
  assert.match(CCP, /background: tab === tabDef\.key \? `var\(--cth-\$\{agent\.accent\}\)` : 'var\(--cth-cream-200\)'/);
  assert.match(CCP, /color: tab === tabDef\.key \? 'var\(--cth-on-accent\)' : 'var\(--cth-ink-900\)'/);
  assert.match(CCP, /boxShadow: tab === tabDef\.key\s*\n\s*\? 'inset 0 0 0 1px var\(--cth-ink-300\)'\s*\n\s*: 'inset 0 0 0 1px var\(--cth-ink-100\)'/);
});

test('every Office tab is still rendered and clickable — same Icon + label markup, one render site', () => {
  assert.match(CCP, /<Icon name=\{tabDef\.icon\} \/> \{t\(tabDef\.labelKey\)\}/);
  const mapCount = (CCP.match(/\{visibleTabs\.map\(\(tabDef\) => \(/g) ?? []).length;
  assert.equal(mapCount, 1, 'one render site — the tab set itself was never forked, only its Pro reachability');
});

test('the nav rail (t-493 stage B) and the god-gate are untouched by either stage', () => {
  assert.match(CCP, /export const GLOBAL_NAV_TABS = TABS\.filter\(\(tb\) => tb\.key !== 'terminal'\);/);
  // t-528 (point D) added optional rosterCollapsed/onToggleRoster props —
  // see test/t493-stageb-global-nav.test.cjs for that pin's own update.
  assert.match(CCP, /export function CommandCenterPanel\(\{ agent, fullscreen = false \}: \{/); // t-541 removed t-528's two roster props again
});

// ── NEGATIVE CONTROL ────────────────────────────────────────────────────────

test('NEGATIVE CONTROL: reverting the row back to unconditional (both skins render it) would fail the t-528 pin above', () => {
  const reverted = CCP.replace("{skin !== 'professional' && (\n      <div className=\"cth-tabbar\"", '(\n      <div className="cth-tabbar"');
  assert.notEqual(reverted, CCP, 'sanity: the substitution must actually find something to change');
  assert.doesNotMatch(reverted, /\{skin !== 'professional' && \(\n\s*<div className="cth-tabbar"/,
    'the reverted copy must no longer satisfy the real pin — proving it is load-bearing');
});
