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
// t-551: the guard gained `&& !automationsView` (the Pro Automations screen draws its own header).
const guardIdx = src.indexOf("{skin === 'professional' && tab !== 'terminal' && !automationsView && (", markerIdx);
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

// Superseded by stage 3 (t511-stage3-live-subtitles.test.cjs owns the detail
// now): the raw `commandCenter.screenSubtitle.${tab}` template moved into a
// `screenSubtitle()` helper that ALSO covers the 4 live screens — this test
// only checks the render still calls that helper, not its own internals.
test('t511 stage1: the subtitle renders through a helper, keyed by the live tab (see stage 3 for its internals)', () => {
  assert.ok(block.includes('{screenSubtitle()}'),
    'the header must call the tab-aware subtitle helper, not inline a fixed string');
});

// ── i18n: every non-terminal screen has a subtitle, in en.json's real data ──

const GLOBAL_NAV_KEYS = ['floor', 'tasks', 'human', 'triggers', 'trigger-history', 'memory', 'graph', 'activity', 'skills', 'workers'];

function loadLocale(name) {
  return JSON.parse(read(`src/renderer/src/i18n/locales/${name}.json`));
}

// t-511 stage 3 added one extra key alongside the 10 (`floorBreakerArmedSuffix`,
// a conditional suffix for the 'floor' screen's live subtitle, appended in
// code rather than being a screen of its own) — allow-listed here rather than
// silently widening GLOBAL_NAV_KEYS, which stays the canonical 10 screens.
const STAGE3_EXTRA_SUBTITLE_KEYS = ['floorBreakerArmedSuffix'];

test('t511 stage1: en.json has a screenSubtitle entry for every GLOBAL_NAV_TABS key, and no UNEXPECTED extras', () => {
  const en = loadLocale('en');
  const subtitles = en.commandCenter && en.commandCenter.screenSubtitle;
  assert.ok(subtitles, 'commandCenter.screenSubtitle must exist in en.json');
  const got = Object.keys(subtitles).sort();
  const expected = [...GLOBAL_NAV_KEYS, ...STAGE3_EXTRA_SUBTITLE_KEYS].sort();
  assert.deepEqual(got, expected,
    'screenSubtitle must cover exactly the 10 GLOBAL_NAV_TABS keys plus the allow-listed stage-3 extras — no more, no less');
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
//
// Stanley's non-blocking note on the ORIGINAL version of this test
// (stanley-t511s1-kevin-001): it built a `new Function` from `skin==='professional'`
// alone, never referencing `block`, so it always returned true and could never
// fail — a tautology. Replaced with a real one-sided check: removing the
// clause from the REAL block text must leave no trace of it (this is honest
// about what it proves — the two "gated on..." presence tests above are what
// actually pins the guard being present today).

test('t511 stage1 NEGATIVE CONTROL: removing the tab!==terminal guard leaves no trace of it in the block', () => {
  const buggy = block.replace(" && tab !== 'terminal'", '');
  assert.ok(block.includes("tab !== 'terminal'"), 'sanity: the real block has the clause before the replace');
  assert.ok(!buggy.includes("tab !== 'terminal'"), 'and none after it — the replace is a real edit, not a no-op');
});

test('t511 stage1: the new block sits as a sibling AFTER the header div closes, never nested inside it', () => {
  // Never nested inside any per-tab conditional, so it cannot affect any
  // OTHER branch's markup — only its own two clauses gate it.
  // t-551: the header is now wrapped in `{!automationsView && (...)}`, so its close is followed by `)}`.
  const headerCloseIdx = src.lastIndexOf('</div>\n      </div>\n      )}\n\n', guardIdx);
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

// Updated for stage 3: the subtitle line is now `{screenSubtitle()}` instead
// of the raw template literal (see the superseded test above).
// t-551: re-pinned deliberately. The block differs from the previous pin ONLY by the guard's
// added `&& !automationsView` clause (removing that clause gives back the old bytes exactly).
// t-559 S1: re-pinned deliberately. Under Pro the monitor tab draws the Agents page header
// instead, so the block differs from the previous pin ONLY by that branch: the 5 lines
// `tab === 'floor' ? ( … <AgentsPageHeader …/> ) : (` before the original title div and the
// `)` after it (removing those 6 lines gives back the old bytes exactly). Every other tab's
// title is the original branch, untouched.
// t-582: re-pinned deliberately. The generic title branch (the original two divs: a display-font title and
// the subtitle under it) is now ONE line, <ProPageHeader pad capitalize title={…TABS…} subtitle={screenSubtitle()} />,
// Automatizaciones' shared header, plus its comment. Same guard, same TABS title, same screenSubtitle().
// t-709 S2: re-pinned deliberately. The 'workers' tab id now opens the EQUIPO page (its content
// changed in this card; the id did not), so the generic title branch reads that page's own name
// instead of the shared TABS label for that one tab. The block differs from the previous pin ONLY
// by that conditional and its 4 comment lines: replacing
//   title={t(tab === 'workers' ? 'fullscreenTerminal.navTeam' : TABS.find(...)?.labelKey ?? '')}
// with the original title={t(TABS.find(...)?.labelKey ?? '')} and dropping the comment gives back
// the old bytes exactly. Same guard, same screenSubtitle(), every other tab's title untouched.
const STAGE1_BLOCK_SHA256 = '860538578eef7da4e84484f1450ec786f475bf14dfb5a567fd1acb72a4cd9ab0';

test('t511 stage1: the block itself has not silently drifted from what was committed', () => {
  assert.equal(sha256(block), STAGE1_BLOCK_SHA256,
    'if this legitimately changed (e.g. stage 3 wires live data into the subtitle), update this pin deliberately rather than treat the change as invisible');
});
