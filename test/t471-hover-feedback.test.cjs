'use strict';

/**
 * t-471 #5 — Shared hover feedback for the pointer-without-hover gap jim
 * measured against the 0.5.2 reference (70 :hover rules there, 4 here;
 * t468-ui-audit-jim.md #5, appendix lists 20 files).
 *
 * ONE class (`.cth-hoverable`, plus `-dark` for dark grounds), not 20
 * component-local useState hooks. It has to win over each component's own
 * inline `background` (which normally beats any CSS rule of any specificity)
 * — this follows the SAME !important-over-inline trick `.cth-settings-btn`
 * already uses one rule above it in global.css, rather than inventing a new
 * pattern.
 *
 * CodeEditor is the audit's 20th file but is dead code (zero importers,
 * t-395) — skipped, matching the audit's own instruction not to spend time
 * there.
 *
 * Four sites were found and deliberately LEFT OFF the class, because their
 * background IS the information, not decoration — !important-ing it to
 * cream-200 on hover would erase or corrupt that signal:
 *   - AddAgentModal's accent-color swatches (the button's fill IS the color
 *     being picked)
 *   - CommandCenterPanel's per-agent tab strip (the active tab's fill is the
 *     AGENT'S accent color; the inactive fill already equals cream-200, so
 *     the "fix" would be invisible there and would blank the accent on the
 *     active tab)
 *
 * t-644 adds the one strip that is IN despite looking like that exclusion:
 * CommandCenterPanel's Inbox/Terminal pair (ccNav). Its ACTIVE tab is the same
 * agent-accent fill, so it carries the class ONLY while inactive - and its
 * inactive tab is TRANSPARENT, not cream-200, which is the one case the older
 * strip could not offer: the hover is actually visible there. The class is
 * therefore a conditional expression, and the counter below was widened to SEE
 * expressions. It was a static-attribute regex, so the honest fix would have
 * gone uncounted and this file would have reported 86 while 87 shipped - the
 * audit lying about its own scope, which is worse than not auditing.
 *   - CommandCenterPanel's token-limit chip (lemon means "a limit is set")
 *   - CommandCenterPanel's mint checkmark commit button (a state color, not
 *     a neutral chip) and its sibling native <select> (hovering a native
 *     select isn't meaningful, and jim's audit itself refutes styling
 *     selects — 0.5.2 doesn't either)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function read(rel) {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

/**
 * t-644: every hover SITE, whether the class is a static attribute or chosen by an
 * expression (className={active ? undefined : 'cth-hoverable'}). One className attribute
 * counts once, however many elements it is mapped over - the same rule the static form
 * always followed (SkillsTab's Grid|List switch: one literal, two buttons).
 * A fresh regex per call: /g carries lastIndex, and a shared one would miscount.
 *
 * WHAT IT STILL CANNOT SEE (angela, t-644 first pass), so the next conditional does not slip
 * through the way the static form let this one: an expression containing NESTED braces (a
 * template literal with ${...}), double quotes inside the braces, a class list built in a
 * variable and passed in, and anything added at runtime via classList.add. If you reach for one
 * of those, widen this matcher IN THE SAME CARD - an uncounted hover site makes the total below
 * a false statement about the files, which is the one thing this audit must never be.
 */
const hoverRe = () => /className=(?:"cth-hoverable(?:-dark)?"|\{[^{}]*'cth-hoverable(?:-dark)?'[^{}]*\})/g;
const hoverSites = (src) => (src.match(hoverRe()) ?? []).length;

// ── the shared class itself ─────────────────────────────────────────────

test('.cth-hoverable and .cth-hoverable-dark exist with a transition and an !important hover background', () => {
  const css = read('src/renderer/src/design/global.css');
  assert.match(css, /\.cth-hoverable\s*\{\s*transition:\s*background/);
  assert.match(css, /\.cth-hoverable:hover\s*\{\s*background:\s*var\(--cth-cream-200\)\s*!important;\s*\}/);
  assert.match(css, /\.cth-hoverable-dark\s*\{\s*transition:\s*background/);
  assert.match(css, /\.cth-hoverable-dark:hover\s*\{\s*background:\s*var\(--cth-ink-700\)\s*!important;\s*\}/);
});

// ── the 20 files (audit's 20, minus the dead CodeEditor, plus t-876's TerminalZoomControl) ─

const SITES = [
  ['CommandBar', 'src/renderer/src/components/CommandBar.tsx', 1],
  ['FileTree', 'src/renderer/src/components/FileTree.tsx', 2],
  ['GitTab', 'src/renderer/src/components/GitTab.tsx', 1],
  ['McpDefaultsSettings', 'src/renderer/src/components/McpDefaultsSettings.tsx', 1],
  ['AddAgentModal', 'src/renderer/src/components/AddAgentModal.tsx', 15], // +1: t-481's Claude account picker
  ['AiEnginesSettings', 'src/renderer/src/components/AiEnginesSettings.tsx', 2],
  ['SkillsTab', 'src/renderer/src/components/SkillsTab.tsx', 17], // t-769 +2: the curated row's turn on/off switch and its Learn more. // t-762 B6 +2: the on-demand app row's Learn more and the button that opens the pinned file its size came from. // +1 t-535's Grid | List switch (one literal, mapped over 2), +1 the grid card's Open folder; t-616 +3: the official shelf's Install + Learn more (2 literals, mapped over 15 skills) and the Documents group's Learn more (1 literal, mapped over 8 rows)
  ['RealtimeMichaelToggle', 'src/renderer/src/components/RealtimeMichaelToggle.tsx', 2],
  ['MemoryPanel', 'src/renderer/src/components/MemoryPanel.tsx', 2],
  ['ReleaseDrop', 'src/renderer/src/components/ReleaseDrop.tsx', 1],
  ['SidebarTabs', 'src/renderer/src/components/SidebarTabs.tsx', 1],
  ['MessageQueueComposer', 'src/renderer/src/components/MessageQueueComposer.tsx', 11], // t-557 S2: +3 for the font-size − {px} + control relocated from the terminal toolbar into the composer row
  ['FullscreenTerminal', 'src/renderer/src/components/FullscreenTerminal.tsx', 14], // t-559 S5 +1: the worker header's '‹ Agents' way back; t-559 S1 +1: the Pro AGENTS label, now the Agents page's entry button; +1 stage A's chevron, +1 stage B's nav rail (one literal className, mapped over 10 tabs at runtime), +1 t-508's Pro roster "+", +1 t-528's 'terminal' rail item, +1 t-528's roster-toggle copy in the non-god Header (t-541 took that copy out and added the collapsed rail edge's chevron instead: net 0); +1 t-596's nav-section fold toggle (the ▾/▸ chevron pinned to the right of the terminal item)
  ['SetupPanel', 'src/renderer/src/components/SetupPanel.tsx', 1],
  ['CreditsSection', 'src/renderer/src/components/CreditsSection.tsx', 2],
  ['CommandCenterPanel', 'src/renderer/src/components/CommandCenterPanel.tsx', 7], // t-876/W1 −4: the − {px} + zoom AND the exit-fullscreen button (t-644/t-697's own +3/+1 above) moved OUT into TerminalZoomControl, shared with the worker fullscreen Header. t-644 +1: the Inbox/Terminal pair (ccNav), hoverable only while INACTIVE - one conditional className, mounted on two rows (the terminal header and the Inbox page header) and mapped over 2 tabs. t-559 S4 +1: each Pro agent card's Edit toggle; t-559 S2 +1: the Pro orchestrator card's Edit toggle; t-528's roster-toggle copy after auto/IDE was +1; t-541 (Nicolás's markup #2, R1) removed it again
  ['UpdateToast', 'src/renderer/src/components/UpdateToast.tsx', 5],
  ['PtyTerminalView', 'src/renderer/src/components/PtyTerminalView.tsx', 4],
  ['AgentStrip', 'src/renderer/src/components/AgentStrip.tsx', 2],
  // t-876/W1: the − {px} + zoom (3) and the exit-fullscreen button (1) extracted from
  // CommandCenterPanel above, now shared with the worker fullscreen Header too — same 4
  // hover sites, one definition instead of two copies.
  ['TerminalZoomControl', 'src/renderer/src/components/TerminalZoomControl.tsx', 4]
];

for (const [name, rel, expected] of SITES) {
  test(`${name}: exactly ${expected} clickable element(s) carry the hover class`, () => {
    const src = read(rel);
    const found = hoverSites(src);
    assert.equal(found, expected, `${rel}: expected ${expected}, found ${found}`);
  });
}

test('total: 95 hover sites across the 20 live files (the audit\'s 67 + t-481\'s account picker + t-493\'s roster chevron + nav rail + t-508\'s Pro roster "+" + t-528\'s terminal rail item + roster-toggle copies + t-535\'s grid switch and Open folder + t-596\'s nav-section fold toggle + t-616\'s official shelf and Documents group)', () => {
  const total = SITES.reduce((sum, [, , n]) => sum + n, 0);
  assert.equal(total, 95); // t-769 +2 (the curated skill row's on/off switch and its Learn more); t-762 B6 +2 (the on-demand app row's Learn more and the button opening the pinned file its size came from); t-697 +1 (the exit-fullscreen button on the fullscreen command center's header row); t-644 +3 (the terminal zoom relocated onto the Command Center header row; PtyTerminalView keeps its copy for the contexts that still show a toolbar) and +1 (CommandCenterPanel's Inbox/Terminal pair, counted through the new expression-aware matcher); t-559 S5 +1 (the header's way back to the Agents page); t-559 S4 +1 (the agent card's Edit); t-559 S2 +1 (the orchestrator card's Edit);  t-541 removed CC's ⧉ copy (−1); FullscreenTerminal nets 0; t-557 S2 +3 (the composer's relocated font-size control); t-559 S1 +1 (the Pro AGENTS label as the Agents page entry); t-596 +1 (the nav-section fold toggle in FullscreenTerminal); t-616 +3 (the official shelf's Install + Learn more, the Documents group's Learn more)
  let actual = 0;
  for (const [, rel] of SITES) {
    actual += hoverSites(read(rel));
  }
  assert.equal(actual, total, 'the per-file counts above must sum to what is actually in the files');
});

// ── no duplicate className on a single JSX tag (the bug this test would have
//    caught: FullscreenTerminal's own Settings button already carried
//    className="cth-settings-btn" — it has its own dedicated hover already,
//    a second className attribute on the same tag is a TS17001 build error) ──

test('FullscreenTerminal\'s Settings button keeps its OWN existing hover (cth-settings-btn), not the shared class', () => {
  const src = read('src/renderer/src/components/FullscreenTerminal.tsx');
  const i = src.indexOf('className="cth-settings-btn"');
  assert.ok(i >= 0, 'the settings button must still carry its dedicated class');
  const nearby = src.slice(i, i + 300);
  assert.doesNotMatch(nearby, /className="cth-hoverable"/,
    'this button already has a working hover treatment; the shared class must not be stacked onto the same tag');
});

// ── CodeEditor is untouched on purpose (dead code, t-395) ──────────────────

test('CodeEditor is untouched — orphaned since t-395, per the audit\'s own instruction not to spend time there', () => {
  const src = read('src/renderer/src/components/CodeEditor.tsx');
  assert.doesNotMatch(src, /cth-hoverable/);
});

// ── the four deliberate exclusions, proven non-vacuous ──────────────────────

test('AddAgentModal accent-color swatches keep their own solid fill — no hover class', () => {
  const src = read('src/renderer/src/components/AddAgentModal.tsx');
  const i = src.indexOf("onClick={() => setAccent(a)}");
  assert.ok(i >= 0, 'the accent swatch button must still exist');
  const close = src.indexOf('aria-label={a}', i);
  assert.ok(close >= 0 && close - i < 600, 'aria-label={a} must be the self-closing swatch button, close to its onClick');
  const block = src.slice(i, close + 20);
  assert.doesNotMatch(block, /cth-hoverable/,
    'the swatch background IS the color being picked — an !important cream-200 hover would erase it');
});

test('CommandCenterPanel: the agent-accent tab strip, the token-limit chip, and the mint confirm button keep no hover class', () => {
  const src = read('src/renderer/src/components/CommandCenterPanel.tsx');
  for (const anchor of [
    "onClick={() => setTab(tabDef.key)}",
    "setText(value != null ? String(value) : ''); setEditing(true);",
    "onMouseDown={(e) => e.preventDefault()} onClick={commit}"
  ]) {
    const i = src.indexOf(anchor);
    assert.ok(i >= 0, `anchor not found: ${anchor}`);
    const block = src.slice(i, i + 400);
    assert.doesNotMatch(block, /cth-hoverable/, `state-colored control near "${anchor}" must not carry the shared hover class`);
  }
});
