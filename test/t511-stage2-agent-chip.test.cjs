'use strict';

/**
 * t-511 stage 2 (O3, t510-o3-screen-headers-jim.md §C/§D row 2) — with a tool
 * tab open (skin='professional', tab!=='terminal'), Command Center's agent
 * block compacts to an AgentChip (avatar + name + status dot). Role,
 * description and AgentControlStrip (kept intact) move into the chip's
 * popover. tab='terminal' or skin='office' keep the ORIGINAL header,
 * byte-identical.
 *
 * Per Stanley's plan (stanley-t511-plan-god-001):
 *  B) KnightRiderInfoCard stays byte-identical; the SAME
 *     `fullscreen && hasKnightRiderCard(...)` rule the OLD header used decides
 *     the chip's avatar (KR portrait art vs sprite) — relocated, not re-ruled.
 *     Full card only in the popover, never substituted by a sprite.
 *  C) every new branch gates on skin, never on `fullscreen`.
 *
 * TESTS MUST NEVER SHELL OUT TO GIT (Stanley's B1 on stage 1,
 * stanley-t511s1-god-001 — a git-archive export / built copy has no `.git`).
 * Every "unchanged from before this stage" claim below is pinned as a sha256
 * hash (or, for the PixelBadge markup check, a literal expected string)
 * computed once from the real fa15c1d commit, never read through git here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const root = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }
function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }

const CC_PANEL = 'src/renderer/src/components/CommandCenterPanel.tsx';
const AGENT_CHIP = 'src/renderer/src/components/AgentChip.tsx';
const src = read(CC_PANEL);
const chipSrc = read(AGENT_CHIP);

// ── the header's new branch: correctly gated, nothing removed ──────────────

const guardIdx = src.indexOf("{skin === 'professional' && tab !== 'terminal' ? (");

test('t511 stage2: header branches on skin+tab, AgentChip on the true side', () => {
  assert.ok(guardIdx !== -1, 'expected the exact stage-2 guard');
  const chipCallIdx = src.indexOf('<AgentChip', guardIdx);
  const elseIdx = src.indexOf(') : (', guardIdx);
  assert.ok(chipCallIdx !== -1 && chipCallIdx < elseIdx, 'AgentChip must be on the TRUE branch');
});

// sha256 of fa15c1d's own avatar+title block (the "false-branch" content, as
// it existed right after stage 1, dedented so re-indentation inside the new
// ternary doesn't count as a change) — computed once, hardcoded here.
// t-697: re-pinned, deliberately. The previous value was 083b78fd…; this slice now differs from it by EXACTLY
// +7/-1 lines, all t-697's: one JSX comment and the title column's style gaining
// `overflow: skin === 'professional' ? 'hidden' : undefined`. Checked, not asserted: main's slice and the first
// t-697 commit's slice both hash to 083b78fd…, and running test/t697-source-edits.cjs's undo() over this file
// restores that exact hash. The change is PLANNED for Pro only (the zoom and exit on this row squeezed the title
// column past its status pill, which painted 20px over the Inbox button at ~900px). For Office the rendered
// markup is unchanged because React omits a style value of `undefined`, so what this pin protects —
// that nothing UNPLANNED lands in this branch — still holds.
const PRE_STAGE2_FALSE_BRANCH_DEDENT_SHA256 = 'cd42998a19cb95fb783f1946fd5a31f64aa79a3920ac3164d4c31b58a24ea1f3';

function dedent(s) {
  return s.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

test('t511 stage2: the FALSE branch is exactly the pre-stage-2 header, modulo indentation', () => {
  // The false branch is now wrapped in a `<>...</>` fragment (needed for two
  // sibling elements inside a ternary) — bounded here by the SAME t-502
  // comment that always opened this content, through the fragment's own
  // closing tag, so the comparison excludes the wrapper noise (`<>`/`</>`/`)}`).
  const t502Idx = src.indexOf('{/* t-502: Pro + a Knight Rider card', guardIdx);
  const fragCloseIdx = src.indexOf('\n          </>', t502Idx);
  assert.ok(t502Idx !== -1 && fragCloseIdx !== -1 && t502Idx < fragCloseIdx);
  const newFalseBranch = src.slice(t502Idx, fragCloseIdx);
  assert.equal(sha256(dedent(newFalseBranch)), PRE_STAGE2_FALSE_BRANCH_DEDENT_SHA256,
    'the tab=terminal / skin=office path must render the SAME markup as before this stage, whitespace aside');
});

// sha256 of fa15c1d's own right-controls block (auto + IDE), raw bytes —
// this text sits OUTSIDE the new ternary entirely, so it must be untouched
// byte-for-byte, not just whitespace-equivalent.
//
// Superseded once, deliberately, by t-528 (point D): Nicolás's own markup
// asked for the roster-toggle button to land "after auto/IDE" in this exact
// cluster (the CC header's copy of ⧉, gated on fullscreen+rosterCollapsed so
// it only ever renders in the Pro fullscreen overlay) — so this slice is no
// longer byte-identical to fa15c1d, and the pin below is the new baseline,
// not a relaxation of the rule. What this test still protects is that
// nothing UNPLANNED lands in that cluster next.
// t-524 stage 2 fix: god's "recover…" in CommandCenterPanel: re-pinned (the value differs from HEAD's only by 7
// lines this unit inserts; checked at build time by repinCC).
// t-524 banner: god's StuckBanner in CommandCenterPanel: re-pinned (the value differs from HEAD's only by 2
// lines this unit inserts; checked at build time by repinCC).
// t-541 (Nicolás's markup #2, R1): re-pinned. This slice differs from the previous baseline
// ONLY by the deletion of t-528's ⧉ copy (checked with this test's own markers).
const PRE_STAGE2_RIGHT_CONTROLS_SHA256 = '0f268c3fbe542ba28e417c5e2446e6fa342d119460caba18021b80e5e1bbe5a2';

test('t511 stage2: the right-side controls (auto + IDE + t-528\'s roster toggle) match the current baseline', () => {
  const marker = "{/* v0.3.4: floor-wide auto-delivery lives HERE";
  // t-551: the header is wrapped in `{!automationsView && (...)}`, so `)}` follows its close; the slice (and its pin) is unchanged.
  const closeMarker = '\n      </div>\n      )}\n\n      {/* t-511 stage 1';
  const newSlice = src.slice(src.indexOf(marker), src.indexOf(closeMarker));
  assert.equal(sha256(newSlice), PRE_STAGE2_RIGHT_CONTROLS_SHA256,
    'auto/IDE/roster-toggle cluster must be byte-identical to the t-528 baseline — never touched by this stage');
});

// ── AgentChip itself ────────────────────────────────────────────────────────

test('t511 stage2: AgentChip reuses the SAME fullscreen&&hasKnightRiderCard gate the old header used (relocated, not re-decided)', () => {
  assert.ok(chipSrc.includes('fullscreen && hasKnightRiderCard(drawn)'),
    'must not invent a new rule for when KR art shows (e.g. skin-only) — that would show it somewhere it never did before');
});

test('t511 stage2: the full KnightRiderInfoCard (never a sprite) sits in the popover, gated on the same showKrArt flag', () => {
  const popoverIdx = chipSrc.indexOf('role="dialog"');
  const popoverBlock = chipSrc.slice(popoverIdx);
  assert.ok(popoverBlock.includes('showKrArt ?') && popoverBlock.includes('<KnightRiderInfoCard'),
    'the popover must show the REAL KnightRiderInfoCard component, not a hand-rolled substitute');
});

// ── Stanley's stage-2 review (stanley-t511s2-god-001): 2 real access gaps ──
//
// B1: "Michael maneja el piso" (commandCenter.runsTheFloor) disappeared
// entirely with tab≠terminal — neither the chip nor the popover said it,
// though spec §C puts it in the popover.
// B2: the dot's own role="img"/aria-label sits inside a <button> that ALSO
// has an aria-label, so the button's label wins (accessible-name computation)
// and the dot's own label is never reachable by a screen reader; `title` is
// mouse-only. A test that rendered the dot BY ITSELF (outside a button)
// stayed green despite this — the popover must carry the FULL PixelBadge
// pill (visible text, not just the dot), and the button's own aria-label
// must include the status text directly.

const popoverIdx0 = chipSrc.indexOf('role="dialog"');
const popoverBlock0 = chipSrc.slice(popoverIdx0);

test('t511 stage2 B1 fix: runsTheFloor is rendered in the popover, unconditionally', () => {
  assert.match(popoverBlock0, /t\('commandCenter\.runsTheFloor', \{ name: agent\.name \}\)/,
    '"Michael maneja el piso" must reappear in the popover — spec §C, not silently dropped');
});

test('t511 stage2 B2 fix: the FULL PixelBadge pill (with text, not just the dot) is rendered in the popover', () => {
  assert.match(popoverBlock0, /<PixelBadge status=\{agent\.status\}\s*\/>/,
    'a dot-only badge inside a differently-labeled button is not reachable by a screen reader — the popover needs the real pill');
});

test('t511 stage2 B2 fix: the trigger button aria-label includes the status text, read from the SAME map PixelBadge uses', () => {
  assert.match(chipSrc, /labelKeyByStatus\[agent\.status\]/,
    'must reuse labelKeyByStatus rather than re-deriving `badge.${status}` by hand');
  assert.match(chipSrc, /agentChipAria', \{ name: agent\.name, status: statusLabel \}/,
    'the button\'s own accessible name (which wins over the inner dot\'s) must carry the status');
});

test('t511 stage2 B2 fix NEGATIVE CONTROL: without the status param, the aria-label pin above would not match', () => {
  const withoutStatus = chipSrc.replace(", status: statusLabel", '');
  assert.ok(!/agentChipAria', \{ name: agent\.name, status: statusLabel \}/.test(withoutStatus),
    'sanity: the replace must actually remove the status param');
});

test('t511 stage2 B1 fix NEGATIVE CONTROL: without runsTheFloor in the popover, the B1 pin above would not match', () => {
  const withoutRunsTheFloor = popoverBlock0.replace(/t\('commandCenter\.runsTheFloor'.*?\)\}/s, '');
  assert.ok(!/t\('commandCenter\.runsTheFloor', \{ name: agent\.name \}\)/.test(withoutRunsTheFloor),
    'sanity: the replace must actually remove the runsTheFloor call');
});

test('t511 stage2 B2 fix NEGATIVE CONTROL: a dot-only popover (no pill) would not match the pin above', () => {
  const dotOnlyPopover = popoverBlock0.replace('<PixelBadge status={agent.status} />', '<PixelBadge status={agent.status} dot />');
  assert.ok(!/<PixelBadge status=\{agent\.status\}\s*\/>/.test(dotOnlyPopover),
    'a dot-only badge must NOT satisfy the real "full pill in the popover" pin above');
});

test('t511 stage2: AgentControlStrip is rendered unconditionally inside the popover, unaltered as a component', () => {
  const popoverIdx = chipSrc.indexOf('role="dialog"');
  const popoverBlock = chipSrc.slice(popoverIdx);
  assert.match(popoverBlock, /<AgentControlStrip agentId=\{agent\.id\}\s*\/>/);
});

// sha256 of fa15c1d's own AgentControlStrip.tsx — "kept intact as a
// component" per the dispatch, proven rather than just claimed.
// t-541: re-pinned deliberately. AgentControlStrip gained an ADDITIVE buttonsOnly prop (its
// controls row reused inline in the Pro Header); the default render that Office and this
// chip's popover use is unchanged (test/t541-agent-header-markup.test.cjs renders and pins it).
// t-951: re-pinned deliberately. The strip gained the per-agent "pause until further notice" /
// "resume" button and the PAUSED (why, since) label; the render pin in t541 proves the default
// render is the old one plus exactly that button. Ryan R1 on t-951: the snapshot is re-read while
// mounted (whenVisible poll), so a pause set from ASK ME shows here — same render.
const AGENT_CONTROL_STRIP_SHA256 = 'e23220e127fe0a20e9ff06b17e4577b8ad3cb1bb8c05fb7170a28d3ab2870e50';

test('t511 stage2: AgentControlStrip.tsx itself is untouched by this stage', () => {
  const now = read('src/renderer/src/components/AgentControlStrip.tsx');
  assert.equal(sha256(now), AGENT_CONTROL_STRIP_SHA256,
    'the dispatch says "kept intact as a component" — this proves it, not just claims it');
});

test('t511 stage2: keyboard-reachable — trigger has aria-haspopup/expanded/label, popover has role=dialog + aria-label, Escape closes', () => {
  assert.match(chipSrc, /aria-haspopup="dialog"/);
  assert.match(chipSrc, /aria-expanded=\{open\}/);
  assert.match(chipSrc, /aria-label=\{t\('commandCenter\.agentChipAria'/);
  assert.match(chipSrc, /role="dialog"/);
  assert.match(chipSrc, /aria-label=\{t\('commandCenter\.agentChipPopoverAria'/);
  assert.match(chipSrc, /e\.key === 'Escape'/);
});

// ── PixelBadge's new `dot` mode, rendered for real ──────────────────────────

const STUBS = { 'react-i18next': { useTranslation: () => ({ t: (k) => k }) } };
function loadTsx(rel) {
  const file = path.resolve(root, rel);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => STUBS[r] ?? require(r));
  return mod.exports;
}
const { PixelBadge } = loadTsx('src/renderer/src/components/PixelBadge.tsx');
const html = (el) => renderToStaticMarkup(el);

// The exact markup fa15c1d's own PixelBadge produced for status='idle' with no
// `dot` prop — captured once, hardcoded — so "existing callers unchanged" is
// checked without loading historical source at test time.
const PRE_STAGE2_PIXELBADGE_IDLE_PILL =
  '<span style="display:inline-flex;align-items:center;flex-shrink:0;gap:6px;padding:2px 8px 0;' +
  'background:var(--cth-cream-100);box-shadow:inset 0 0 0 1px var(--cth-status-idle);' +
  'border-radius:var(--cth-radius-badge);font-family:var(--cth-font-ui);' +
  'font-size:var(--cth-text-body-sm);line-height:18px;color:var(--cth-ink-900);user-select:none">' +
  '<span style="width:8px;height:8px;background:var(--cth-status-idle);' +
  'box-shadow:inset 0 0 0 1px var(--cth-ink-300)"></span>badge.idle</span>';

test('t511 stage2: existing PixelBadge callers (dot unset) are pixel-for-pixel unchanged', () => {
  const now = html(React.createElement(PixelBadge, { status: 'idle' }));
  assert.equal(now, PRE_STAGE2_PIXELBADGE_IDLE_PILL,
    'adding the optional dot prop must not change any existing (dot-less) call site');
});

test('t511 stage2: PixelBadge dot mode renders a plain colour dot, no pill/no visible text', () => {
  const pill = html(React.createElement(PixelBadge, { status: 'working' }));
  const dot = html(React.createElement(PixelBadge, { status: 'working', dot: true }));
  assert.notEqual(dot, pill, 'dot mode must render differently from the pill');
  assert.ok(!dot.includes('--cth-radius-badge'), 'dot mode must not draw the pill shape');
  assert.match(dot, /border-radius:50%/);
});

test('t511 stage2: PixelBadge dot mode keeps the status text accessible (aria-label/title), not silently dropped', () => {
  const dot = html(React.createElement(PixelBadge, { status: 'blocked', dot: true }));
  assert.match(dot, /aria-label="badge\.blocked"/);
  assert.match(dot, /title="badge\.blocked"/);
});

// ── NEGATIVE CONTROLS ────────────────────────────────────────────────────────

test('t511 stage2 NEGATIVE CONTROL: both clauses of the guard are present (removing either is the exact regression this stage guards against)', () => {
  const guardSlice = src.slice(guardIdx, guardIdx + 60);
  assert.ok(guardSlice.includes("skin === 'professional'"), 'skin clause must be present');
  assert.ok(guardSlice.includes("tab !== 'terminal'"), 'tab clause must be present');
});

test('t511 stage2 NEGATIVE CONTROL: a tampered false-branch would be caught by the hash pin', () => {
  const t502Idx = src.indexOf('{/* t-502: Pro + a Knight Rider card', guardIdx);
  const fragCloseIdx = src.indexOf('\n          </>', t502Idx);
  const tampered = dedent(src.slice(t502Idx, fragCloseIdx)).replace('commandCenter.title', 'commandCenter.titleX');
  // Prove the hash actually depends on this content (sanity — not the same
  // as the real check above, which uses the untampered text).
  assert.notEqual(sha256(tampered), PRE_STAGE2_FALSE_BRANCH_DEDENT_SHA256);
});
