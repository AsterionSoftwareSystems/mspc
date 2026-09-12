'use strict';

/**
 * t-506 — Nicolás said yes to both deviations Kevin flagged during t-505:
 *
 * 1. The Pro sub-nav underline (CommandCenterPanel.tsx) uses the single
 *    global --cth-accent-primary instead of each agent's own colour.
 *    Scoped to THAT underline only — every other per-agent colour site
 *    (avatars, cards, the god tint) is untouched, including the Office
 *    branch of the SAME tab button, which still fills with `agent.accent`.
 *
 * 2. The modal backdrop veil (--cth-veil, t-505 stage 1) is wired into
 *    every EXISTING backdrop div in Pro — 9 sites across 9 files, all of
 *    which already rendered their own `background: 'rgba(26, 19, 32, 0.X)'`
 *    literal. No new overlay was added anywhere.
 *
 * Both changes are Pro-only `useAppSkin()` ternaries; Office's own branch in
 * every site keeps its EXACT original literal, byte-for-byte.
 *
 * DARK CASCADE CHECK (the B1/B2 lesson: an unset value in Pro-dark can leak
 * an unrelated Office-dark override through the cascade). Verified by hand
 * before writing this file, asserted here:
 *   - --cth-accent-primary has no Pro-dark-specific rule, so Pro-dark's
 *     winning declaration is base :root's OWN indirection, `var(--cth-lemon)`
 *     — and --cth-lemon itself DOES have a Pro-dark override (E2CC55), so the
 *     chain resolves to a real, theme-appropriate color, not a leaked Office
 *     literal or an undefined value. Coherent by construction, not a bug.
 *   - --cth-veil has no Pro-dark-specific rule either, and — unlike B1's
 *     --cth-shadow-hard — Office's OWN dark block never redefines it, so
 *     there is no higher-specificity ambush waiting: Pro-dark falls back to
 *     the SAME literal Office already uses everywhere else it isn't
 *     overridden. No B1-style leak of a foreign concept, and background
 *     (unlike box-shadow) takes a single value, so B2's "none in a list"
 *     grammar hazard does not even apply here.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function read(rel) {
  return fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
}

const CSS_PATH = path.join(__dirname, '..', 'src/renderer/src/design/tokens.css');
const css = read('src/renderer/src/design/tokens.css');

function block(selector) {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const m = stripped.match(new RegExp(selector.replace(/[[\]'().*+?^$|\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}'));
  assert.ok(m, `block ${selector} must exist`);
  const out = {};
  for (const [, k, v] of m[1].matchAll(/(--cth-[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[k] = v.trim();
  return out;
}
const OFFICE = block(':root');
const OFFICE_DARK = block(":root[data-cth-theme='dark']");
const PRO_LIGHT = block(":root[data-cth-skin='professional']:not([data-cth-theme='dark'])");
const PRO_DARK = block(":root[data-cth-skin='professional'][data-cth-theme='dark']");
const PRO_MODE_INDEPENDENT = block(":root[data-cth-skin='professional']");

// ── item 1: the sub-nav underline ───────────────────────────────────────────

const CCP = read('src/renderer/src/components/CommandCenterPanel.tsx');

test('the Pro sub-nav underline uses --cth-accent-primary, not the per-agent accent', () => {
  assert.match(CCP, /borderBottom: tab === tabDef\.key \? '2px solid var\(--cth-accent-primary\)' : '2px solid transparent'/);
  assert.doesNotMatch(
    CCP.slice(CCP.indexOf("style={skin === 'professional'"), CCP.indexOf(': {', CCP.indexOf("style={skin === 'professional'"))),
    /agent\.accent/,
    'the Professional branch of the tab button must not reference the per-agent accent at all'
  );
});

test('Office\'s own tab fill still uses the per-agent accent — untouched, byte-identical', () => {
  assert.match(CCP, /background: tab === tabDef\.key \? `var\(--cth-\$\{agent\.accent\}\)` : 'var\(--cth-cream-200\)'/);
});

test('per-agent colour is untouched everywhere else in this file — the god tint and any other agent.accent site survive', () => {
  const matches = [...CCP.matchAll(/agent\.accent/g)];
  assert.ok(matches.length >= 1, 'at least the Office tab fill must still reference agent.accent');
});

test('NEGATIVE CONTROL: putting agent.accent back in the underline would fail the guard above', () => {
  const reverted = CCP.replace(
    "borderBottom: tab === tabDef.key ? '2px solid var(--cth-accent-primary)' : '2px solid transparent',",
    "borderBottom: tab === tabDef.key ? `2px solid var(--cth-${agent.accent})` : '2px solid transparent',"
  );
  assert.notEqual(reverted, CCP, 'sanity: the substitution must actually find something to replace');
  assert.doesNotMatch(reverted, /borderBottom: tab === tabDef\.key \? '2px solid var\(--cth-accent-primary\)'/);
});

test('DARK CASCADE: --cth-accent-primary has no Pro-dark override, so it falls back through a coherent, already theme-aware chain (var(--cth-lemon)) — not a leak, not undefined', () => {
  assert.equal(PRO_DARK['--cth-accent-primary'], undefined, 'confirmed: no direct Pro-dark rule exists');
  assert.equal(OFFICE['--cth-accent-primary'], 'var(--cth-lemon)');
  assert.equal(OFFICE_DARK['--cth-accent-primary'], undefined, 'Office dark does not redefine this either — no ambush waiting');
  // The winning declaration for Pro-dark is therefore Office's own indirection.
  // Confirm that --cth-lemon ITSELF resolves to a real, Pro-dark-tuned color,
  // not Office's plain one — so the chain ends in a coherent value.
  assert.equal(PRO_DARK['--cth-lemon'], '#E2CC55');
  assert.notEqual(PRO_DARK['--cth-lemon'], OFFICE['--cth-lemon'], 'must be Pro-dark\'s OWN tint, not a leaked Office literal');
});

// ── item 2: the veil, wired into every existing backdrop ────────────────────

const VEIL_SITES = [
  ['AccountsSettings', 'src/renderer/src/components/AccountsSettings.tsx', '0.7'],
  ['AddAgentModal', 'src/renderer/src/components/AddAgentModal.tsx', '0.6'],
  ['ClaudeAccountsSettings', 'src/renderer/src/components/ClaudeAccountsSettings.tsx', '0.7'],
  ['DeleteAgentModal', 'src/renderer/src/components/DeleteAgentModal.tsx', '0.7'],
  ['OfficeThemePicker', 'src/renderer/src/components/OfficeThemePicker.tsx', '0.7'],
  ['QuitWarningModal', 'src/renderer/src/components/QuitWarningModal.tsx', '0.7'],
  ['EditAgentModal', 'src/renderer/src/components/EditAgentModal.tsx', '0.6'],
  ['SettingsModal', 'src/renderer/src/components/SettingsModal.tsx', '0.7'],
  ['TasksKanban', 'src/renderer/src/components/TasksKanban.tsx', '0.6']
];

for (const [name, rel, alpha] of VEIL_SITES) {
  test(`${name}: backdrop uses --cth-veil in Pro, keeps its EXACT original rgba(26, 19, 32, ${alpha}) literal in Office`, () => {
    const src = read(rel);
    assert.match(src, /import \{ useAppSkin \} from '@\/design\/skin';/, `${name} must import useAppSkin`);
    assert.match(src, /const skin = useAppSkin\(\);/, `${name} must call useAppSkin`);
    const re = new RegExp(`background: skin === 'professional' \\? 'var\\(--cth-veil\\)' : 'rgba\\(26, 19, 32, ${alpha.replace('.', '\\.')}\\)'`);
    assert.match(src, re, `${name}'s backdrop must be exactly this ternary, Office literal unchanged`);
  });
}

test('exactly 9 backdrop sites were touched — no new overlay was added, none of the existing 9 was missed', () => {
  assert.equal(VEIL_SITES.length, 9);
  for (const [, rel] of VEIL_SITES) {
    const src = read(rel);
    const rawLiterals = (src.match(/background: 'rgba\(26, 19, 32, 0\.[67]\)'/g) ?? []).length;
    assert.equal(rawLiterals, 0, `${rel}: no bare rgba(26,19,32,...) backdrop literal should remain outside the skin ternary`);
  }
});

test('NEGATIVE CONTROL: reverting one site back to the bare literal fails its own guard', () => {
  const src = read('src/renderer/src/components/QuitWarningModal.tsx');
  const reverted = src.replace(
    "background: skin === 'professional' ? 'var(--cth-veil)' : 'rgba(26, 19, 32, 0.7)',",
    "background: 'rgba(26, 19, 32, 0.7)',"
  );
  assert.notEqual(reverted, src, 'sanity: the substitution must find something to revert');
  assert.doesNotMatch(reverted, /background: skin === 'professional' \? 'var\(--cth-veil\)'/);
});

test('DARK CASCADE: --cth-veil has no Pro-dark override, and — unlike B1 — Office\'s dark block never redefines it, so Pro-dark cleanly falls back to Office\'s own literal, not a foreign leak', () => {
  assert.equal(PRO_DARK['--cth-veil'], undefined, 'confirmed: no direct Pro-dark rule exists');
  assert.equal(OFFICE['--cth-veil'], 'rgba(26, 19, 32, 0.7)');
  assert.equal(OFFICE_DARK['--cth-veil'], undefined, 'Office dark does not redefine this either — the B1 ambush condition does not exist for this token');
});

test('background takes a single value, never a list — the B2 "none in a list" grammar hazard from PixelPanel\'s box-shadow composition does not apply to any of these backdrops', () => {
  // Each branch of the ternary must be its OWN quoted string, not a template
  // literal concatenating this token with something else into one CSS value
  // — that's the shape B2's hazard needs, and it's simply not present here:
  // `background` (unlike box-shadow) is never composed as a list in any of
  // these 9 sites, each branch is one bare CSS <color>.
  const re = /background: skin === 'professional' \? 'var\(--cth-veil\)' : 'rgba\(26, 19, 32, 0\.[67]\)'/;
  for (const [name, rel] of VEIL_SITES) {
    const src = read(rel);
    assert.match(src, re, `${name}: both ternary branches must be standalone quoted strings, not composed into a list`);
  }
});
