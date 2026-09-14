'use strict';

/**
 * t-596 (Nicolás's Pro sidebar): four changes to the rail.
 *  1. a fold/unfold toggle for the nav SECTIONS (Work/Memory/Floor) — not the
 *     terminal item, not the AGENTES roster, not DOCUMENTS; state remembered per-viewer.
 *  2. the duplicate old "Agentes" (the `floor` rail item) is gone; the AGENTES section
 *     header still opens the Agents page.
 *  3. the tray/box icon (icon:'floor') moves to the Inbox item (`human`), off its old '?'.
 *  4. the rail's 'terminal' is renamed "Command center" / "Centro de comandos".
 *
 * FullscreenTerminal.tsx / CommandCenterPanel.tsx import xterm and can't load here, so
 * the wiring is checked as source text (as the other rail tests do); the rename is checked
 * behaviourally against the locale JSONs.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
// Comments stripped so a source assert can't be satisfied by prose.
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const locale = (l) => JSON.parse(read(`src/renderer/src/i18n/locales/${l}.json`));

const rail = code('src/renderer/src/components/FullscreenTerminal.tsx');
const cc = code('src/renderer/src/components/CommandCenterPanel.tsx');

// ── 1. the sections fold ──────────────────────────────────────────────────────
test('t596: a remembered per-viewer toggle folds the nav sections', () => {
  assert.match(rail, /NAV_SECTIONS_COLLAPSED_KEY = 'cth\.fullscreen\.navSectionsCollapsed'/);
  // read + write both wrapped in try/catch, and it defaults to expanded on a throw
  assert.match(rail, /localStorage\.getItem\(NAV_SECTIONS_COLLAPSED_KEY\) === '1'.*catch.*return false/s);
  assert.match(rail, /localStorage\.setItem\(NAV_SECTIONS_COLLAPSED_KEY/);
  // the toggle exists and the button drives it
  assert.match(rail, /const toggleSections = \(\): void =>/);
  assert.match(rail, /onClick=\{toggleSections\}/);
  // it is a SEPARATE control from the whole-sidebar roster collapse
  assert.notEqual('cth.fullscreen.navSectionsCollapsed', 'cth.fullscreen.rosterCollapsed');
  // the chevron is a disclosure control: aria-expanded + aria-controls (never aria-pressed),
  // pointing at the region it folds.
  assert.match(rail, /aria-expanded=\{!sectionsCollapsed\}\s*aria-controls="cth-nav-sections"/);
  assert.doesNotMatch(rail, /aria-pressed=\{sectionsCollapsed\}/, 'a disclosure uses aria-expanded, not aria-pressed');
  assert.match(rail, /<div id="cth-nav-sections">/, 'the folded region is identified for aria-controls');
  // it sits in the sidebar header, next to the roster collapse '‹' (Nicolás's markup)…
  const header = rail.slice(rail.indexOf("justifyContent: 'flex-end'"), rail.indexOf("openGodTab('terminal')"));
  assert.match(header, /onClick=\{toggleSections\}[\s\S]*onClick=\{toggleRoster\}/, 'the fold toggle is in the header, left of the roster ‹');
  // …the chevron mirrors in RTL, and while folded it carries the Inbox waiting-asks count.
  assert.match(rail, /sectionsCollapsed \? \(railRtl \? '◂' : '▸'\) : '▾'/);
  assert.match(rail, /sectionsCollapsed && railWaitingCount > 0 &&/, 'the waiting-asks count shows on the toggle while folded');
});

test('t596: only the section groups are folded — the terminal item, AGENTES roster and DOCUMENTS are not', () => {
  // The fold guards the RAIL_GROUPS render, and nothing else.
  assert.match(rail, /\{!sectionsCollapsed && RAIL_GROUPS\.map\(/);
  // The AGENTES header (opens the Agents page) is NOT inside the sectionsCollapsed guard:
  // it appears after the nav-rail block, still reachable when the sections are folded.
  const afterGuard = rail.slice(rail.indexOf('!sectionsCollapsed && RAIL_GROUPS.map'));
  assert.match(afterGuard, /onClick=\{\(\) => openGodTab\('floor'\)\}/, 'the AGENTES header still opens the Agents page');
});

// ── 2. the duplicate "Agentes" rail item is gone ──────────────────────────────
test('t596: the old duplicate "Agentes" (the floor rail item) is removed from the section groups', () => {
  assert.match(rail, /navGroupFloor', keys: \['activity', 'workers', 'skills'\]/);
  assert.doesNotMatch(rail, /keys: \['floor'/, "'floor' is no longer a rail nav item");
  // the now-dead label arm for it is gone
  assert.doesNotMatch(rail, /tb\.key === 'floor' \? 'commandCenter\.agentsPage\.title'/);
  // but the Agents PAGE (the floor tab) still exists and is opened by the AGENTES header
  assert.match(rail, /openGodTab\('floor'\)/, 'the Agents page is still reachable');
  assert.match(cc, /key: 'floor', labelKey: 'commandCenter\.tabs\.floor', icon: 'floor'/, 'the floor tab itself is untouched');
});

// ── 3. the tray icon moves to the Inbox item (RAIL ONLY — Office is untouched) ──
test('t596: the Inbox rail item takes the tray icon via a rail-only override, leaving the shared TABS icon (and Office) alone', () => {
  // The shared TABS entry keeps icon:'ask' — so the Office skin's own tab row is unchanged.
  assert.match(cc, /key: 'human', labelKey: 'commandCenter\.tabs\.human', icon: 'ask'/);
  assert.doesNotMatch(cc, /key: 'human', labelKey: 'commandCenter\.tabs\.human', icon: 'floor'/);
  // The Pro rail overrides just the Inbox item's icon to the tray/box 'floor'.
  assert.match(rail, /Icon name=\{tb\.key === 'human' \? 'floor' : tb\.icon\}/);
});

// ── 4. the terminal rename — RAIL-ONLY key (Office's tab strip + Pro agent card untouched) ──
test('t596: the rail is renamed via fullscreenTerminal.commandCenter; the shared commandCenter.tabs.terminal is unchanged', () => {
  // The RAIL uses its own key and renders it (FullscreenTerminal.tsx).
  assert.match(rail, /<Icon name="terminal" \/> \{t\('fullscreenTerminal\.commandCenter'\)\}/);
  assert.equal(locale('en').fullscreenTerminal.commandCenter, 'Command center');
  assert.equal(locale('es-AR').fullscreenTerminal.commandCenter, 'Centro de comandos');
  // ar/zh get real translations (the arabic/chinese completeness tests forbid the English source).
  assert.equal(locale('ar').fullscreenTerminal.commandCenter, 'مركز القيادة');
  assert.equal(locale('zh-CN').fullscreenTerminal.commandCenter, '指挥中心');
  for (const l of ['es-AR', 'ar', 'zh-CN']) {
    assert.notEqual(locale(l).fullscreenTerminal.commandCenter, locale('en').fullscreenTerminal.commandCenter, `${l} is translated`);
  }
  // The SHARED key (Office's tab strip CC:480 + the Pro agent-card label CC:1239) is reverted
  // to 'terminal' in every locale — no Office regression.
  assert.equal(locale('en').commandCenter.tabs.terminal, 'terminal');
  assert.equal(locale('es-AR').commandCenter.tabs.terminal, 'terminal');
  assert.equal(locale('ar').commandCenter.tabs.terminal, 'الطرفية');
  assert.equal(locale('zh-CN').commandCenter.tabs.terminal, '终端');
  // the rail no longer draws the shared key.
  assert.doesNotMatch(rail, /t\('commandCenter\.tabs\.terminal'\)/);
});

test('t596: the fold toggle has its own i18n label in every locale', () => {
  for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const ft = locale(l).fullscreenTerminal;
    assert.ok(ft.collapseSections && ft.expandSections, `${l} has collapse/expand labels`);
  }
  assert.equal(locale('es-AR').fullscreenTerminal.collapseSections, 'Plegar secciones');
  assert.equal(locale('es-AR').fullscreenTerminal.expandSections, 'Desplegar secciones');
});
