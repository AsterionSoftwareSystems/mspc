'use strict';

/**
 * t-889 — WHEN NOBODY IS FOUND, THE SCREEN HAS TO SAY SO.
 *
 * t-888 measured the report "discovery is on and it doesn't find the team": there is no code path
 * that hides a reachable peer, but there are four that drop one in silence (multicast filtered,
 * discovery on only one side, a cloned identity ignored as self, a pinned team_id whose
 * fingerprint changed) — and the sidebar rendered the candidate section under
 * `candidates.length > 0`, so ALL of them looked identical to a person: nothing on screen.
 * Discovery ON with zero peers and discovery OFF were pixel-for-pixel the same.
 *
 * These cases pin the state that was missing, and the diagnosis that makes it actionable: the
 * port, and the interfaces the announce actually goes out on ("wrong network" vs "nobody there").
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const ROOT = path.join(__dirname, '..');
const FILE = 'src/renderer/src/components/TeamsSidebarSection.tsx';
const EN = require('../src/renderer/src/i18n/locales/en.json');

/** The real translator over the real en.json, so a missing key or a dropped {{port}} shows up
 *  here as literal text rather than passing as a stub's echo. */
function translate(key, vars) {
  const value = key.split('.').reduce((o, k) => (o == null ? o : o[k]), EN);
  if (typeof value !== 'string') return key;
  return value.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(vars?.[name] ?? `{{${name}}}`));
}

let snapshot = null;
// t-900: the five real modules this file used to load by hand are DERIVED now; what stays here is
// only the behaviour it controls. `@shared/teamsIpc` is gone with them: it is a type-only import in
// the component, so `import type` elides it and nothing ever asks the resolver for it.
const STUBS = require('./teamsSidebarSectionStubs.cjs').teamsSidebarSectionStubs({
  'react-i18next': { useTranslation: () => ({ t: translate }) },
  '@/store/store': { useStore: (sel) => sel({ teamsSnapshot: snapshot }) }
});

function loadComponent() {
  const file = path.join(ROOT, FILE);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (r) => {
    if (STUBS[r]) return STUBS[r];
    if (r.startsWith('.') || r.startsWith('@')) throw new Error(`unstubbed import ${r}`);
    return require(r);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports.TeamsSidebarSection;
}
const TeamsSidebarSection = loadComponent();

const render = (next) => { snapshot = next; return renderToStaticMarkup(React.createElement(TeamsSidebarSection)); };
const ON = { on: true, port: 53318, interfaces: [{ name: 'wlp3s0', address: '192.168.1.34' }] };
const base = { enabled: true, self: { team_id: 't-self', codename: 'blue-otter', fingerprint: 'AA' } };

test('t-889 (1) discovery ON with zero candidates says so, instead of rendering nothing', () => {
  // The whole bug in one assertion: this used to be the empty string.
  const html = render({ ...base, candidates: [], discovery: ON });
  assert.match(html, /data-teams-no-candidates/, 'the empty state has to exist at all');
  assert.match(html, /No teams detected yet/);
});

/**
 * t-940 (god's decision 5) — THE CHECKLIST BECAME A BUTTON.
 *
 * t-889's finding is untouched and still pinned by (1) and (8): an empty list must not be a blank
 * space. What changed is the answer to it. Five lines of things to go and check — switch it on over
 * there, same subnet, allow the port, multicast, add a static peer — plus the interfaces we announce
 * on, was what the operator was looking at when they wrote: "quita todo el texto de la seccion
 * Equipos ... 400000 lineas de instrucciones PARA FUNCIONES QUE NO FUNCIONAN". A person staring at
 * an empty list does not want a checklist; they want the app to look again. So the block is one
 * line of fact and the work is done by "Search for teams" (t-940's `teams:scanNow`), which sweeps
 * the /24 and sends a multicast hello on the spot.
 *
 * The lines that were REAL DIAGNOSIS rather than instruction — which interfaces the announce goes
 * out on, and that none was eligible — are not lost in a weaker place: they are what the scan
 * result and `TeamsSnapshot.sweep` report, next to the press that asked for them.
 */
test('t-889 (2) the empty list is one line of fact, not a list of chores', () => {
  const html = render({ ...base, candidates: [], discovery: ON });
  assert.match(html, /data-teams-no-candidates/, 'the empty state still says something');
  for (const chore of ['ON on BOTH machines', 'same network and subnet', 'UDP (discovery) and TCP (pairing)',
    'multicast', 'static peer', 'Announcing on']) {
    assert.equal(html.includes(chore), false, `the sidebar still tells the operator to go and check: ${chore}`);
  }
});

test('t-889 (3,4,5 -> t-940) the answer to an empty list is the button that looks again', () => {
  const html = render({ ...base, candidates: [], discovery: { ...ON, port: 61000, interfaces: [] } });
  assert.match(html, /data-teams-scan-now/, 'and it is offered exactly where the list is empty');
  assert.match(html, /Search for teams/);
  // No port and no interface list on the standing surface: both are facts about a scan, and the
  // scan now reports them when someone asks for one.
  assert.equal(html.includes('61000'), false);
  assert.equal(html.includes('data-teams-announcing'), false);
});

test('t-889 (6) discovery OFF gets NO hint — but still gets the manual path', () => {
  // The hint answers "it is on and finds nobody": with the socket down it would send someone to
  // audit a firewall rule for a socket that never opened. Pairing by address is the opposite —
  // it needs no discovery on either machine, so hiding it behind the switch would hide the one
  // way in from exactly the person who has that switch off.
  const html = render({ ...base, candidates: [], discovery: { on: false, port: 53318, interfaces: [] } });
  assert.doesNotMatch(html, /data-teams-no-candidates/, 'no advice about a socket that is not open');
  assert.doesNotMatch(html, /No teams detected yet/);
  assert.match(html, /data-teams-pair-address=/, 'the path that does not need discovery stays reachable');
});

test('t-889 (11) with no discovery field at all, the manual path is still offered', () => {
  // An older main sends no `discovery`. Pairing by address does not depend on anything it would
  // have carried, so it stays; the hint, which quotes the port and the interfaces, does not.
  const html = render({ ...base, candidates: [] });
  assert.match(html, /data-teams-pair-address=/);
  assert.doesNotMatch(html, /data-teams-no-candidates/);
});

test('t-889 (7) an older main with no discovery field renders no hint and does not throw', () => {
  // The renderer can run against a main that predates this field (packaged upgrade mid-flight).
  // Costing the hint is correct; costing the Teams section is not.
  const html = render({ ...base, candidates: [] });
  assert.doesNotMatch(html, /data-teams-no-candidates/);
  assert.match(html, /blue-otter/, 'the rest of the section still renders');
});

test('t-889 (8) with candidates the list shows and the hint stays away', () => {
  const html = render({ ...base, discovery: ON,
    candidates: [{ team_id: 't-9', codename: 'red-fox', os: 'linux', fingerprint: 'BB' }] });
  assert.match(html, /red-fox/);
  assert.doesNotMatch(html, /data-teams-no-candidates/);
  assert.doesNotMatch(html, /No teams detected yet/);
});

/* ───────────── A2 · pairing by address, the way in when multicast never arrives ───────────── */

test('t-889 (9) the pair-by-address form is offered exactly where nobody was found', () => {
  // t-888: main has accepted {host, port} since t-764 and the renderer never sent it, so the one
  // path that survives a network filtering multicast had no way in. It belongs HERE, next to the
  // empty state, because that is the screen a person is staring at when it matters.
  const html = render({ ...base, candidates: [], discovery: ON });
  assert.match(html, /data-teams-pair-address=/);
  assert.match(html, /Pair by IP address/);
  // t-940 (decision 5): the explanatory line under the title is gone with every other paragraph in
  // this section. The title names the path; the form is two fields and a button. What it must not
  // lose is being OFFERED here, which is what t-889 was about and what the line above pins.
  assert.equal(html.includes('needs no discovery on either side'), false);
});

test('t-889 (10) it is not offered when candidates are already listed', () => {
  const html = render({ ...base, discovery: ON,
    candidates: [{ team_id: 't-9', codename: 'red-fox', os: 'linux', fingerprint: 'BB' }] });
  assert.doesNotMatch(html, /data-teams-pair-address=/);
});
