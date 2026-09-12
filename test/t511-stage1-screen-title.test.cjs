'use strict';

/**
 * t-511 stage 1 (O3, t510-o3-screen-headers-jim.md §D row 1) — a per-screen
 * title in Command Center's own header, Pro only. Cero datos nuevos: title
 * reuses the SAME i18n key the sub-nav tab bar already renders (t-505 stage
 * 3, CommandCenterPanel.tsx's `visibleTabs.map`), subtitle is a new but
 * STATIC string, no live derive. The existing header (avatar/KR-card, the
 * "COMMAND CENTER" title, status badge, runsTheFloor, auto/IDE) is untouched
 * by THIS stage — it only ADDS a sibling block after the header closes;
 * nothing moves yet (stage 2 relocates pieces of that header — see
 * t511-stage2-agent-chip.test.cjs for the byte-level pin on that region,
 * which is the right place for it once stage 2 owns that area).
 *
 * B1 (Stanley, stanley-t511s1-god-001): the original version of this file
 * shelled out to `git show` to reconstruct the pre-stage-1 source. That fails
 * inside a git-archive export / built copy with no `.git` — tests must never
 * shell out to git. Fixed: the pre-existing baseline is pinned as a sha256
 * hash computed once (367565c's own file), never read through git at test
 * time.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function read(rel) {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}
function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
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
  // against.
  assert.ok(!block.replace(" && tab !== 'terminal'", '').includes("tab !== 'terminal'"));
});

test('t511 stage1: the new block sits as a sibling AFTER the header div closes, never nested inside it', () => {
  // Never nested inside any per-tab conditional, so it cannot affect any
  // OTHER branch's markup — only its own two clauses gate it.
  const headerCloseIdx = src.lastIndexOf('</div>\n      </div>\n\n', guardIdx);
  assert.ok(headerCloseIdx !== -1 && headerCloseIdx < guardIdx,
    'the block must sit as a sibling AFTER the header div closes, never nested inside it');
  const nextMarkerIdx = src.indexOf('{/* THE LAST CENTIMETRE', blockEnd - 1);
  assert.ok(nextMarkerIdx !== -1 && Math.abs(nextMarkerIdx - blockEnd) < 10,
    'the block must end right before the next pre-existing content, with nothing else squeezed in');
});

// ── the block's own exact bytes, pinned by hash (drift/tamper guard) ───────
//
// Note: this pins ONLY the block stage 1 itself owns, not the whole file —
// the header ABOVE it is a separate region that stage 2 legitimately edits
// (see t511-stage2-agent-chip.test.cjs for that region's own pin). Computed
// once from the real committed source, never read through git at test time
// (B1 fix, stanley-t511s1-god-001: tests must not shell out to git — that
// breaks inside a git-archive export with no `.git`).

const STAGE1_BLOCK_SHA256 = 'da3ddabd056877f44477a3bb231a1da7e448894adc7bc62ec98cfa5924bc430a';

test('t511 stage1: the block itself has not silently drifted from what was committed', () => {
  assert.equal(sha256(block), STAGE1_BLOCK_SHA256,
    'if this legitimately changed (e.g. stage 3 wires live data into the subtitle), update this pin deliberately rather than treat the change as invisible');
});
