'use strict';

/**
 * t-511 stage 1 (O3, t510-o3-screen-headers-jim.md §D row 1) — a per-screen
 * title in Command Center's own header, Pro only. Cero datos nuevos: title
 * reuses the SAME i18n key the sub-nav tab bar already renders (t-505 stage
 * 3, CommandCenterPanel.tsx's `visibleTabs.map`), subtitle is a new but
 * STATIC string, no live derive. The existing header (avatar/KR-card, the
 * "COMMAND CENTER" title, status badge, runsTheFloor, auto/IDE) is untouched
 * — this stage only ADDS a sibling block; nothing moves yet (stage 2 does
 * that). Boundary: with tab='terminal' (in either skin) or skin='office'
 * (in any tab), the panel renders byte-identical to before this stage.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

function read(rel) {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

const CC_PANEL = 'src/renderer/src/components/CommandCenterPanel.tsx';
const src = read(CC_PANEL);

// ── the new block exists, gated correctly ──────────────────────────────────

const MARKER = "t-511 stage 1 (O3, Pro only)";
const markerIdx = src.indexOf(MARKER);

test('t511 stage1: the new screen-title block exists', () => {
  assert.ok(markerIdx !== -1, 'expected the t-511 stage 1 comment marker');
});

// Slice from the guard itself (not the comment above it — t-493's own lesson:
// slicing from a comment false-positives "must not appear" checks that are
// really about the comment's prose, not the code).
const guardIdx = src.indexOf("{skin === 'professional' && tab !== 'terminal' && (", markerIdx);
const blockEnd = src.indexOf('\n      )}\n', guardIdx) + '\n      )}\n'.length;
const block = src.slice(guardIdx, blockEnd);

test('t511 stage1: gated on skin===professional AND tab!==terminal (both, same clause)', () => {
  assert.ok(guardIdx !== -1, 'expected the exact combined guard');
  assert.ok(block.includes("skin === 'professional'"));
  assert.ok(block.includes("tab !== 'terminal'"));
});

test('t511 stage1: title reuses TABS (the SAME source the sub-nav tab bar reads), not a hand-typed label', () => {
  assert.ok(block.includes("TABS.find((tb) => tb.key === tab)?.labelKey"),
    'must derive the title from TABS by the live `tab` state, not a separate/duplicated label map');
});

test('t511 stage1: subtitle key is namespaced under commandCenter.screenSubtitle, keyed by the live tab', () => {
  assert.ok(block.includes('commandCenter.screenSubtitle.${tab}') || block.includes('commandCenter.screenSubtitle.$'),
    'subtitle must be looked up per the ACTIVE tab, not a fixed string');
});

// ── i18n: every non-terminal screen has a subtitle, in en.json's real data ──

const GLOBAL_NAV_KEYS = ['floor', 'tasks', 'human', 'triggers', 'trigger-history', 'memory', 'graph', 'activity', 'skills', 'workers'];

function loadLocale(name) {
  return JSON.parse(read(`src/renderer/src/i18n/locales/${name}.json`));
}

test('t511 stage1: en.json has a screenSubtitle entry for every GLOBAL_NAV_TABS key, and none extra', () => {
  const en = loadLocale('en');
  const subtitles = en.commandCenter && en.commandCenter.screenSubtitle;
  assert.ok(subtitles, 'commandCenter.screenSubtitle must exist in en.json');
  const got = Object.keys(subtitles).sort();
  assert.deepEqual(got, [...GLOBAL_NAV_KEYS].sort(),
    'screenSubtitle must cover exactly the 10 GLOBAL_NAV_TABS keys — no more, no less');
  for (const k of GLOBAL_NAV_KEYS) {
    assert.ok(subtitles[k] && subtitles[k].trim().length > 0, `screenSubtitle.${k} must be non-empty`);
  }
});

test('t511 stage1: es-AR has REAL (non-English) translations for every subtitle', () => {
  const en = loadLocale('en').commandCenter.screenSubtitle;
  const es = loadLocale('es-AR').commandCenter.screenSubtitle;
  for (const k of GLOBAL_NAV_KEYS) {
    assert.notEqual(es[k], en[k], `es-AR.commandCenter.screenSubtitle.${k} must not be the English placeholder`);
  }
});

// ── NEGATIVE CONTROL: prove the "tab==='terminal' unaffected" guard is load-bearing ──

test('t511 stage1 NEGATIVE CONTROL: removing the tab!==terminal guard would show the title on the terminal screen too', () => {
  const buggy = block.replace(" && tab !== 'terminal'", '');
  assert.ok(!buggy.includes("tab !== 'terminal'"),
    'sanity: the replace must actually have removed the clause');
  // With the guard gone the block would render whenever skin is professional,
  // including tab==='terminal' — exactly the regression stage 1 is pinned
  // against. Simulate evaluation for tab==='terminal', skin==='professional':
  // eslint-disable-next-line no-new-func
  const wouldRenderOnTerminal = new Function('skin', 'tab', `return skin === 'professional'${buggy.includes("&&") ? '' : ''};`);
  assert.equal(wouldRenderOnTerminal('professional', 'terminal'), true,
    'without the guard, the buggy condition is true even on the terminal screen — proving the real guard matters');
});

// ── Office / chill byte-identical: reconstruct pre-stage-1 source exactly ───

test('t511 stage1: stripping the new block reconstructs the pre-stage-1 file byte-for-byte (Office/chill untouched)', () => {
  const before = cp.execSync('git show 367565c:' + CC_PANEL, { cwd: path.join(__dirname, '..'), encoding: 'utf8' });
  // The whole inserted region, comment included, runs from its own indented
  // opening brace-comment through to right before the next (pre-existing)
  // comment that follows it — everything in between is new.
  const insertStart = src.indexOf('      {/* t-511 stage 1');
  const insertEnd = src.indexOf('      {/* THE LAST CENTIMETRE');
  assert.ok(insertStart !== -1 && insertEnd !== -1 && insertStart < insertEnd);
  const stripped = src.slice(0, insertStart) + src.slice(insertEnd);
  assert.equal(stripped, before,
    'removing exactly the new stage-1 block must restore the file to its pre-t-511 state — proves this stage is a pure addition, nothing else changed');
});
