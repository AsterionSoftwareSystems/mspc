'use strict';

/**
 * t-505 stage 3 — Option 1 (t-504 jim §C/§D row 3, Nicolás's pick): with the
 * Pro nav rail (t-493 fae1ec2) as the primary way to Michael's tools, the
 * CommandCenterPanel tab row is re-dressed as a SUBORDINATE sub-nav — no box,
 * a small underline on the active tab, secondary ink at rest (sec-19 style).
 * The rail stays primary. Every tab stays in BOTH places; this is paint only,
 * zero logic — `visibleTabs`/`setTab`/`TABS` are completely untouched.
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

test('zero logic changed: visibleTabs/setTab/TABS filter are exactly as before this stage', () => {
  assert.match(CCP, /const visibleTabs = TABS\.filter\(\(t\) => t\.key !== 'trigger-history' \|\| showHistory\);/);
  assert.match(CCP, /const \[tab, setTab\] = useState<CCTab>\('terminal'\);/);
  assert.match(CCP, /onClick=\{\(\) => setTab\(tabDef\.key\)\}/);
});

const tabButtonStart = CCP.indexOf('style={skin === \'professional\'');
test('the tab button style branches on skin — both branches exist right where the tab renders', () => {
  assert.ok(tabButtonStart >= 0, 'the skin-conditional style must exist on the tab button');
});

const proBranch = CCP.slice(tabButtonStart, CCP.indexOf(': {', tabButtonStart));
const officeBranch = CCP.slice(CCP.indexOf(': {', tabButtonStart), CCP.indexOf('>\n            <Icon name={tabDef.icon}', tabButtonStart));

test('Professional sub-nav: no box (transparent + no boxShadow), underline only on the active tab, secondary ink at rest', () => {
  assert.match(proBranch, /background: 'transparent'/);
  assert.match(proBranch, /boxShadow: 'none'/);
  // t-506: Nicolás said yes to the single global accent here — was
  // per-agent (var(--cth-${agent.accent})) at stage 3, now --cth-accent-primary.
  // See test/t506-single-accent-and-veil.test.cjs for the full guard.
  assert.match(proBranch, /borderBottom: tab === tabDef\.key \? '2px solid var\(--cth-accent-primary\)' : '2px solid transparent'/);
  assert.match(proBranch, /color: tab === tabDef\.key \? 'var\(--cth-ink-900\)' : 'var\(--cth-ink-500\)'/);
  assert.match(proBranch, /fontSize: 12/, 'smaller than Office\'s 13 — a subordinate sub-nav, not a peer nav');
});

test('Office keeps its exact original tab styling — filled box, agent-accent fill, fontSize 13, byte-identical', () => {
  assert.match(officeBranch, /background: tab === tabDef\.key \? `var\(--cth-\$\{agent\.accent\}\)` : 'var\(--cth-cream-200\)'/);
  assert.match(officeBranch, /color: tab === tabDef\.key \? 'var\(--cth-on-accent\)' : 'var\(--cth-ink-900\)'/);
  assert.match(officeBranch, /boxShadow: tab === tabDef\.key\s*\n\s*\? 'inset 0 0 0 1px var\(--cth-ink-300\)'\s*\n\s*: 'inset 0 0 0 1px var\(--cth-ink-100\)'/);
  assert.match(officeBranch, /fontSize: 13/);
});

test('every tab is still rendered and clickable in both skins — same Icon + label markup regardless of branch', () => {
  assert.match(CCP, /<Icon name=\{tabDef\.icon\} \/> \{t\(tabDef\.labelKey\)\}/);
  // Only ONE map/render site exists for the tab row (not a fork into two
  // separate lists per skin) — the style is what branches, not the tab set.
  const mapCount = (CCP.match(/\{visibleTabs\.map\(\(tabDef\) => \(/g) ?? []).length;
  assert.equal(mapCount, 1, 'one render site, one skin-conditional style — not a duplicated tab list');
});

test('the nav rail (t-493 stage B) and the god-gate are untouched by this stage', () => {
  assert.match(CCP, /export const GLOBAL_NAV_TABS = TABS\.filter\(\(tb\) => tb\.key !== 'terminal'\);/);
  assert.match(CCP, /export function CommandCenterPanel\(\{ agent, fullscreen = false \}: \{ agent: Agent; fullscreen\?: boolean \}\)/);
});
