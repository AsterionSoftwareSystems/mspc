'use strict';

/**
 * t-498 — Pro mode (the old "focus mode") is the standard view; the classic
 * floor view is "Chill mode" / "modo chill". Only the LABELS changed: the code
 * still calls it fullscreen/focus mode (fullscreenAgentId, cth.prefersFocusMode).
 * Follow-up (Nicolás): the SKIN FOLLOWS THE VIEW — Pro mode wears Professional,
 * Chill mode wears Office — through the existing skin switch (setAppSkin). The pure rules (fresh → focus, '0' → chill, Michael fallback) are in
 * focus-mode.test.cjs; this file pins that the STORE uses them and that the
 * UI calls the classic view by its new name.
 *
 * The store is not constructed here (zustand + window + IPC); its two call
 * sites are pinned in the source instead — the read at construction and the
 * explicit toggle's write. Together with prefersFocusModeFrom that is the whole
 * round trip: exit → '0' → next launch reads chill.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const STORE = read('src/renderer/src/store/store.ts');
const locale = (l) => JSON.parse(read(`src/renderer/src/i18n/locales/${l}.json`));

/** One store member's source: from `  name:` to the next member at the same
 *  indent, so a one-line member is not read together with its neighbours. */
function body(src, opening) {
  const at = src.indexOf(opening);
  assert.ok(at >= 0, `missing: ${opening}`);
  const next = src.slice(at + opening.length).search(/\n  [A-Za-z_$][\w$]*: /);
  assert.ok(next >= 0, `no member after ${opening}`);
  return src.slice(at, at + opening.length + next);
}

test('the store reads the preference through the focus-by-default rule', () => {
  const init = STORE.slice(STORE.indexOf('const initialPrefersFocusMode'), STORE.indexOf('})();', STORE.indexOf('const initialPrefersFocusMode')));
  assert.match(init, /prefersFocusModeFrom\(window\.localStorage\.getItem\(LS_FOCUS_MODE\)\)/);
  assert.match(init, /return prefersFocusModeFrom\(null\);/, 'unreadable storage falls back to the default, focus');
  assert.doesNotMatch(init, /=== '1'/, "the old rule made a never-set profile open in chill mode");
});

test('only the explicit toggle writes the choice, so chill mode is remembered', () => {
  const setter = body(STORE, '  setFullscreen: (id) =>');
  assert.match(setter, /localStorage\.setItem\(LS_FOCUS_MODE, id \? '1' : '0'\)/);
  const follower = body(STORE, '  refocusFullscreen: (id) =>');
  assert.doesNotMatch(follower, /LS_FOCUS_MODE/, 'the app following the user must not rewrite the choice');
});

test('the two views are named Pro mode and Chill mode, in English and es-AR', () => {
  const en = locale('en'), es = locale('es-AR');
  assert.equal(en.appShell.header.exitFocus, 'Switch to Chill mode (Esc)');
  assert.equal(en.fullscreenTerminal.exitFullscreen, 'Switch to Chill mode (Esc)');
  assert.equal(en.appShell.header.focusMode, 'Pro mode');
  assert.equal(en.agentDetail.inFullscreen, 'In Pro mode');
  assert.equal(es.appShell.header.exitFocus, 'Pasar al modo chill (Esc)');
  assert.equal(es.fullscreenTerminal.exitFullscreen, 'Pasar al modo chill (Esc)');
  assert.equal(es.appShell.header.focusMode, 'Modo Pro');
  assert.equal(es.agentDetail.inFullscreen, 'En modo Pro');
  for (const [loc, pro, chill] of [[en, /Pro mode/, /Chill mode/], [es, /modo Pro/, /modo chill/]]) {
    assert.match(loc.appShell.header.toggleFocus, pro);
    assert.match(loc.appShell.header.toggleFocus, chill);
    assert.match(loc.agentDetail.fullscreenDesc, pro);
    assert.match(loc.agentDetail.fullscreenDesc, chill);
    assert.match(loc.commandCenter.terminalFullscreen, pro);
  }
  assert.match(es.agentDetail.fullscreenDesc, /Apretá .* pasá /, 'voseo');
  assert.match(read('src/renderer/src/components/FullscreenTerminal.tsx'), /\{FORK_NAME\.toUpperCase\(\)\} · \{t\('fullscreenTerminal\.proModeTag'\)\}</); // t-590 S9: the tag is a key now
  assert.equal(en.fullscreenTerminal.proModeTag, 'PRO MODE');
  assert.equal(es.fullscreenTerminal.proModeTag, 'MODO PRO');
});

test('no UI string still names the old "focus mode" or calls it fullscreen', () => {
  const flat = (o) => Object.values(o).flatMap((v) => (typeof v === 'object' ? flat(v) : [v]));
  assert.deepEqual(flat(locale('en')).filter((v) => /focus mode|\bfullscreen\b/i.test(v)), []);
  assert.deepEqual(flat(locale('es-AR')).filter((v) => /modo foco|pantalla completa/i.test(v)), []);
  assert.doesNotMatch(read('src/renderer/src/components/FullscreenTerminal.tsx'), /· FOCUS MODE</);
});

// --- the skin follows the view (Nicolás, t-498 follow-up) ------------------
const APP = read('src/renderer/src/App.tsx');
const SETTINGS = read('src/renderer/src/components/SettingsModal.tsx');

test('one invariant in App: the skin follows the chosen view, after onboarding', () => {
  const at = APP.indexOf('const want = skinForView(prefersFocusMode);');
  assert.ok(at >= 0, 'App must derive the skin from the chosen view');
  const effect = APP.slice(APP.lastIndexOf('useEffect(() => {', at), APP.indexOf('}, [', at) + 60);
  assert.match(effect, /if \(!config\?\.onboardingComplete\) return;/, 'the wizard renders as before');
  assert.match(effect, /if \(skin !== want\) setAppSkin\(want\);/, 'the existing skin switch, only when it differs');
  assert.match(effect, /\}, \[config\?\.onboardingComplete, prefersFocusMode, skin\]\);/,
    'reacts to the view AND to a skin arriving from elsewhere (config, a floor package)');
  assert.match(APP, /const prefersFocusMode = useStore\(s => s\.prefersFocusMode\);/);
  // Exactly one place sets the skin in the shell.
  assert.equal((APP.match(/setAppSkin\(/g) || []).length, 1);
});

test('switching the view never goes through the office-THEME switch (it stops and archives every agent)', () => {
  const setView = body(STORE, '  setViewMode: (mode) =>');
  for (const src of [setView, APP.slice(APP.indexOf('const want = skinForView'), APP.indexOf('const want = skinForView') + 200)]) {
    assert.doesNotMatch(src, /switchOfficeTheme|killPty|archiveAgent/);
  }
});

test('Settings → Default view is kept, and it chooses the VIEW (the skin follows)', () => {
  const at = SETTINGS.indexOf("(['office', 'professional'] as const).map((id) => (");
  assert.ok(at >= 0, 'both options are still rendered');
  const control = SETTINGS.slice(at, SETTINGS.indexOf('))}', at));
  assert.match(control, /onClick=\{\(\) => setViewMode\(id === 'professional' \? 'pro' : 'chill'\)\}/);
  assert.doesNotMatch(control, /setAppSkin/, 'a direct skin click would be undone by the invariant at once');
  assert.match(control, /variant=\{skin === id \? 'primary' : 'secondary'\}/, 'the highlight shows the current view (the skin follows it)');
  assert.match(SETTINGS, /const setViewMode = useStore\(\(s\) => s\.setViewMode\);/);
  const en = locale('en').settings.general, es = locale('es-AR').settings.general;
  assert.deepEqual(en.view, { office: 'Chill mode', professional: 'Pro mode' });
  assert.deepEqual(es.view, { office: 'Modo chill', professional: 'Modo Pro' });
  assert.match(en.defaultViewDesc, /The look follows the view/);
  assert.doesNotMatch(en.defaultViewDesc, /only the look changes/, 'the old promise is false now: Pro mode is its own layout');
  assert.match(es.defaultViewDesc, /El aspecto sigue a la vista/);
});

test('entering Chill mode yields the Office skin and therefore the bottom-strip render site, never the left column', () => {
  const { skinForView } = require('./load-ts.cjs')('src/renderer/src/store/focusMode.ts');
  // The two roster render sites, read out of App.tsx and evaluated — not re-typed here.
  const vAt = APP.indexOf('<AgentStrip config={config} orientation="vertical" />');
  assert.ok(vAt >= 0, 'the Pro left column');
  const colAnd = APP.lastIndexOf('&& (', vAt);
  const colCond = APP.slice(APP.lastIndexOf('{', colAnd) + 1, colAnd).trim();
  const strip = APP.match(/\{([^{}]+?) && <AgentStrip config=\{config\} \/>\}/);
  assert.ok(strip, 'the bottom strip');
  const gate = (cond) => new Function('skin', 'prefersFocusMode', `return Boolean(${cond});`);
  const column = gate(colCond), bottom = gate(strip[1]);
  // Chill's steady state: the Office skin, so the bottom strip.
  const chillSkin = skinForView(false);
  assert.equal(chillSkin, 'office');
  assert.equal(bottom(chillSkin, false), true, 'Chill shows the bottom strip');
  assert.equal(column(chillSkin, false), false, 'Chill never shows the left column');
  // The frame where the skin has not caught up yet (switching to Chill, or a stored Professional
  // skin at launch): still the bottom strip — Chill + Professional must not reach the column.
  assert.equal(column('professional', false), false);
  assert.equal(bottom('professional', false), true);
  // Pro mode in its skin gets the column; and every combination renders exactly ONE roster.
  assert.equal(column('professional', true), true);
  for (const skin of ['office', 'professional']) for (const pro of [false, true]) {
    assert.equal(column(skin, pro) + bottom(skin, pro), 1, `${skin} / ${pro ? 'Pro' : 'Chill'}: one roster site`);
  }
});

test('choosing a view from Settings goes through the explicit toggle', () => {
  const setView = body(STORE, '  setViewMode: (mode) =>');
  assert.match(setView, /if \(mode === 'chill'\) \{ s\.setFullscreen\(null\); return; \}/, "chill = the same exit as Esc (writes '0')");
  assert.match(setView, /const id = restoreFocus\(true, null, s\.agents, s\.selectedId\);/, 'pro = the launch target: selected, Michael, anyone live');
  assert.match(setView, /if \(id\) \{ s\.setFullscreen\(id\); return; \}/);
  assert.match(setView, /localStorage\.setItem\(LS_FOCUS_MODE, '1'\)/, 'nothing live yet: the choice is still recorded');
});

test("the terminal's own exit button is labelled through i18n, not hard-coded English", () => {
  const src = read('src/renderer/src/components/PtyTerminalView.tsx');
  assert.doesNotMatch(src, /title="Exit focus mode/);
  assert.match(src, /title=\{t\('fullscreenTerminal\.exitFullscreen'\)\}/);
  assert.match(src, /const \{ t \} = useTranslation\(\);/);
});
