'use strict';

/**
 * t-493 stage A (focus-mode retarget): the roster gets zone A's own header —
 * originally a brand line with a collapse chevron beside it (0.5.2 key-003)
 * — instead of relying solely on the title bar's toggle. Professional skin
 * only, and ADDITIVE: nothing is removed. God was explicit after Nicolás's
 * correction ("no quitar nada", 0.5.2 itself keeps a collapse control) — do
 * NOT force rosterCollapsed=false or hide the existing toggle. This only
 * adds a SECOND, in-place way to collapse while the roster is expanded.
 *
 * t-528 (Nicolás's markup) dropped the brand TEXT specifically — it
 * duplicated the title strip's own name, which t-528 moved flush left — but
 * kept the chevron exactly as this stage built it (his own arrow pointed AT
 * it, not through it). The title bar's own toggle is untouched by THIS
 * change (a separate part of t-528 may still move it — tracked elsewhere,
 * not assumed done here); this file only re-verifies the CHEVRON.
 *
 * Source-regex: FullscreenTerminal pulls in the pixi/office sprite graph and
 * ERR_REQUIRE_ESMs under plain `node --test` (t493-stage1/2 precedent).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const FS_TERM = 'src/renderer/src/components/FullscreenTerminal.tsx';

// t-528 (Jim's t528-verdict-kevin-001 review, medium follow-up): the two
// tests below used to assert the title-bar toggle was "untouched" and "never
// hidden by skin" — true when this file was written, FALSIFIED by t-528
// point D, which relocated ⧉ out of the Pro title bar into two new homes
// (CommandCenterPanel's header for god, the non-god Header()'s cluster for
// everyone else) and left only Office with the original title-bar copy. The
// old assertions still passed (any two toggleRoster sites + an aria-pressed
// anywhere satisfy them), but for the wrong reason. Repointed to the real
// invariant Jim named: Office keeps the title-bar ⧉ exactly as before;
// Pro's ⧉ lives in the CC header + the worker Header instead — never both,
// never neither, for a given skin.

test('the title-bar toggle is Office\'s own copy now — same handler, same aria, but skin-gated after t-528 point D', () => {
  const src = read(FS_TERM);
  const gateIdx = src.indexOf("{skin !== 'professional' && (");
  assert.ok(gateIdx >= 0, 'the title-bar toggle must be wrapped in the Office-only gate t-528 added');
  const btnIdx = src.indexOf('onClick={toggleRoster}', gateIdx);
  const closeIdx = src.indexOf('\n          )}', gateIdx);
  assert.ok(btnIdx > gateIdx && btnIdx < closeIdx,
    'onClick={toggleRoster} must be INSIDE the Office-only gate — the same handler, just no longer reachable in Pro');
  const block = src.slice(gateIdx, closeIdx);
  assert.match(block, /aria-pressed=\{rosterCollapsed\}/, 'the same aria-pressed the pre-t-528 button carried');
});

test('Pro re-expands from the rail\'s OWN chevron on the collapsed edge (t-541, Nicolás\'s markup #2 R1), not from ⧉ copies in the headers', () => {
  const ccSrc = read('src/renderer/src/components/CommandCenterPanel.tsx');
  const ftSrc = read(FS_TERM);
  assert.doesNotMatch(ccSrc, /onToggleRoster|rosterCollapsed/, 'CommandCenterPanel carries no roster toggle any more');
  const headerFnStart = ftSrc.indexOf('function Header({ agent, onEdit, onToggleFullscreen }');
  assert.ok(headerFnStart >= 0, 'Header() takes agent + onEdit (+ t-876\'s onToggleFullscreen), never a roster toggle');
  assert.doesNotMatch(ftSrc.slice(headerFnStart), /onToggleRoster/);
  const edgeIdx = ftSrc.indexOf("{rosterCollapsed && skin === 'professional' && (");
  assert.ok(edgeIdx >= 0, 'the collapsed edge must exist under Pro');
  const edge = ftSrc.slice(edgeIdx, ftSrc.indexOf('\n        )}', edgeIdx));
  assert.match(edge, /<button\s*\n\s*onClick=\{toggleRoster\}/, 'a real <button> calling the one toggleRoster');
  assert.match(edge, /aria-label=\{t\('fullscreenTerminal\.showAgentList'\)\}/);
  assert.doesNotMatch(edge, /tabIndex=\{-1\}|disabled/, 'reachable by keyboard');
});

test('NEGATIVE CONTROL: without the collapsed edge, a collapsed Pro roster would have NO way back', () => {
  const ftSrc = read(FS_TERM);
  const edgeIdx = ftSrc.indexOf("{rosterCollapsed && skin === 'professional' && (");
  const edgeEnd = ftSrc.indexOf('\n        )}', edgeIdx) + '\n        )}'.length;
  const without = ftSrc.slice(0, edgeIdx) + ftSrc.slice(edgeEnd);
  assert.notEqual(without, ftSrc, 'sanity: the edge was found and removed');
  // What is left that calls toggleRoster: the title bar's copy (Office-only) and the
  // expanded roster's chevron (inside `{!rosterCollapsed && (`); neither renders for a
  // collapsed Pro roster, and no header carries ⧉ any more.
  const officeOnly = without.indexOf("{skin !== 'professional' && (");
  const expanded = without.indexOf('{!rosterCollapsed && (');
  const calls = [...without.matchAll(/onClick=\{toggleRoster\}/g)].map((m) => m.index);
  assert.ok(calls.length >= 1);
  for (const at of calls) {
    assert.ok((at > officeOnly && at < expanded) || at > expanded,
      'each remaining toggle is the Office-only title-bar copy or sits in the EXPANDED roster');
  }
  assert.doesNotMatch(without, /\{rosterCollapsed && skin === 'professional' && \(/, 'and nothing else renders for a collapsed Pro roster');
});

test('the chevron header is Professional-only and sits INSIDE the expanded aside (t-528: no brand text anymore)', () => {
  const src = read(FS_TERM);
  const asideIdx = src.indexOf('{!rosterCollapsed && (\n        <aside');
  assert.ok(asideIdx >= 0, 'the aside must still be gated on !rosterCollapsed — unchanged collapse behavior');
  const brandIdx = src.indexOf("skin === 'professional' && (\n            <div style={{\n              display: 'flex', alignItems: 'center', justifyContent: 'flex-end',\n              padding: '8px 10px'", asideIdx);
  assert.ok(brandIdx > asideIdx, 'the chevron block must be gated on Pro AND live inside the aside');
  // t-528: the FORK_NAME brand span was dropped here on purpose — it
  // duplicated the title strip's own name. Assert it's REALLY gone, not
  // just moved past this test's old search window.
  const blockEnd = src.indexOf('\n          )}', brandIdx);
  assert.doesNotMatch(src.slice(brandIdx, blockEnd), /\{FORK_NAME\}/,
    't-528 dropped the roster header brand text — it must not reappear here');
});

test('the chevron calls the SAME toggleRoster — no parallel collapse mechanism invented', () => {
  const src = read(FS_TERM);
  const brandIdx = src.indexOf("Pro only (t-493 stage A, brand text dropped in t-528");
  assert.ok(brandIdx >= 0, 'the t-528 marker comment must be present');
  const endIdx = src.indexOf('\n          )}', brandIdx);
  assert.ok(endIdx > brandIdx, 'the Pro-only block must close');
  const block = src.slice(brandIdx, endIdx);
  assert.match(block, /onClick=\{toggleRoster\}/);
  assert.match(block, />‹<\/button>/, 'a collapse chevron, not an expand one — expanding is the title bar\'s job when collapsed');
});

test('rosterCollapsed is never forced false, and no ⧉ copy is ever DISABLED by skin — t-528 relocated, never merely hid, a copy per skin', () => {
  const src = read(FS_TERM);
  assert.doesNotMatch(src, /setRosterCollapsed\(false\)/, 'must not force the roster open — that would remove the collapse function');
  // t-528 point D moved the Pro toggle to two new homes rather than hiding
  // it outright (see the two tests above) — what stays true, in EITHER skin,
  // is that no copy is ever conditionally DISABLED based on skin; a skin
  // either reaches its own toggle through a plain onClick or doesn't render
  // that particular copy at all.
  assert.doesNotMatch(src, /disabled=\{skin/, 'no ⧉ copy in FullscreenTerminal.tsx may be disabled based on skin');
  const ccSrc = read('src/renderer/src/components/CommandCenterPanel.tsx');
  assert.doesNotMatch(ccSrc, /disabled=\{skin/, 'nor may the CC header\'s own copy');
});
