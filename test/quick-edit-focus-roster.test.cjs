'use strict';

/**
 * t-479 (with god's scope correction) — quick agent edit in FOCUS MODE.
 * Nicolás: normal mode already has an "edit" button (AgentDetailPanel's header)
 * that opens EDIT AGENT; focus mode needs the same. Pinned here:
 *   - double-clicking a roster row's portrait opens EditAgentModal for THAT row's
 *     agent — including while Michael's Command Center is the focused view;
 *   - the button is where normal mode puts it: the focused agent's header edit
 *     button (it already existed, icon-only, workers only) — kept, and now its
 *     tooltip/aria go through i18n; it is the keyboard path (a real <button>);
 *   - NO second edit control in the roster rows;
 *   - the icon next to each row's status chip is the note ✎ — untouched;
 *   - a single click still focuses the row; the 2nd click of a double-click is
 *     dropped instead of re-running select + setFullscreen;
 *   - god's row gets no quick edit (the header's edit already excludes him);
 *   - ONE EditAgentModal in focus mode, at the root, keyed by agent id.
 * Source pins (FullscreenTerminal is read, not mounted). WHAT THIS DOES NOT
 * PROVE: that a real double-click reaches the handler on screen.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const FT = read('src/renderer/src/components/FullscreenTerminal.tsx');

function fn(src, name) {
  const at = src.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} moved — this test's anchor is stale`);
  const end = src.indexOf('\nfunction ', at + 10);
  return src.slice(at, end < 0 ? undefined : end);
}

const PORTRAIT_DBL = /onDoubleClick=\{onEdit \? \(e\) => \{ e\.stopPropagation\(\); onEdit\(\); \} : undefined\}/;
const CLICK_GUARD = /onClick=\{\(e\) => \{ if \(e\.detail > 1\) return; onClick\(\); \}\}/;

test('double-clicking a row\'s portrait opens the editor', () => {
  const row = fn(FT, 'SidebarRow');
  assert.match(row, PORTRAIT_DBL);
  assert.ok(row.search(PORTRAIT_DBL) < row.indexOf('<SpritePortrait'), 'the double-click must sit on the portrait tile');
});

test('a single click still focuses the row; the 2nd click of a double-click is dropped', () => {
  assert.match(fn(FT, 'SidebarRow'), CLICK_GUARD);
});

test('no second edit control in the roster rows — the button lives in the header, as in normal mode', () => {
  assert.doesNotMatch(fn(FT, 'SidebarRow'), /Icon name="edit"/);
});

test('the note ✎ beside the status chip is kept, not repurposed', () => {
  const row = fn(FT, 'SidebarRow');
  const at = row.indexOf("t('agentCard.editNoteAria'");
  assert.ok(at > 0, 'the note button is gone');
  const note = row.slice(row.lastIndexOf('<span', at), row.indexOf('</span>', at));
  assert.match(note, /toggleEditor\(\)/);
  assert.doesNotMatch(note, /onEdit/);
});

test('every worker row wires the double-click to its own agent; god\'s row gets none', () => {
  const rows = (FT.match(/<SidebarRow\b/g) ?? []).length;
  const wired = (FT.match(/onEdit=\{a\.isGod \? undefined : \(\) => setEditAgentId\(a\.id\)\}/g) ?? []).length;
  assert.ok(rows >= 2, 'SidebarRow call sites moved');
  assert.equal(wired, rows);
});

test('the header edit button: kept, workers only, a real button, i18n tooltip + aria', () => {
  const h = fn(FT, 'Header');
  const at = h.indexOf("t('fullscreenTerminal.editTip'");
  assert.ok(at > 0, 'the header edit button\'s tooltip is not through i18n');
  const btn = h.slice(h.lastIndexOf('<PixelButton', at), h.indexOf('</PixelButton>', at));
  assert.match(btn, /onClick=\{onEdit\}/);
  assert.match(btn, /aria-label=\{t\('fullscreenTerminal\.editAria'/);
  assert.match(btn, /<Icon name="edit" \/>/);
  assert.match(h.slice(0, h.lastIndexOf('<PixelButton', at)), /\{!agent\.isGod && \(\s*$/, 'god stays excluded');
  assert.doesNotMatch(h, /data-tip=\{`Edit \$\{agent\.name\}/, 'hard-coded English tooltip is back');
});

test('one dialog, at the root, keyed by id — the header edit opens the focused agent', () => {
  assert.doesNotMatch(FT, /editAgentOpen/, 'the old boolean only ever opened the focused agent');
  // t-528 (point D) had added rosterCollapsed/onToggleRoster here; t-541 (Nicolás's
  // markup #2, R1) took ⧉ out of the Header again, so the call was back to what this
  // test actually cares about: agent + onEdit. t-876/W1 adds one more (onToggleFullscreen,
  // for the Header's own new zoom control) — still one dialog, still keyed by the same id.
  assert.match(FT, /<Header agent=\{agent\} onEdit=\{\(\) => setEditAgentId\(agent\.id\)\} onToggleFullscreen=\{\(\) => setFullscreen\(null\)\} \/>/);
  assert.match(FT, /agents\.find\(\(x\) => x\.id === editAgentId\)/);
  assert.equal((FT.match(/<EditAgentModal /g) ?? []).length, 1);
  assert.match(FT, /if \(addAgentOpen \|\| editAgentId\) return;/, 'Esc with the dialog open must not also leave focus mode');
});

test('copy is i18n: all four locales, es-AR in voseo, ar/zh-CN declared pending', () => {
  const loc = (l) => JSON.parse(read(`src/renderer/src/i18n/locales/${l}.json`)).fullscreenTerminal;
  const en = loc('en'), es = loc('es-AR');
  for (const k of ['editTip', 'editAria']) {
    for (const l of ['en', 'es-AR', 'ar', 'zh-CN']) assert.ok(loc(l)[k], `${l} is missing fullscreenTerminal.${k}`);
    assert.notEqual(es[k], en[k], `es-AR fullscreenTerminal.${k} is still English`);
  }
  assert.match(es.editTip, /^Editá /, 'voseo imperative');
  for (const f of ['test/arabic-ui.test.cjs', 'test/zh-cn-ui.test.cjs']) {
    assert.match(read(f), /'fullscreenTerminal\.editTip', 'fullscreenTerminal\.editAria'/, `${f} must declare them PENDING_HUMAN`);
  }
});

test('control: the pre-fix shapes fail the pins', () => {
  const oldRow = "function SidebarRow({ agent }) {\n        onClick={onClick}\n        <div style={{\n          width: scale.portrait,\n          <SpritePortrait />\n}\nfunction X() {}";
  assert.doesNotMatch(fn(oldRow, 'SidebarRow'), CLICK_GUARD);
  assert.doesNotMatch(fn(oldRow, 'SidebarRow'), PORTRAIT_DBL);
  assert.match("data-tip={`Edit ${agent.name}: their name`}", /data-tip=\{`Edit \$\{agent\.name\}/, 'sanity: the hard-coded-English detector fires on the old tooltip');
});
