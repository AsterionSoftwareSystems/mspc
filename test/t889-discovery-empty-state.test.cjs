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
const STUBS = {
  'react-i18next': { useTranslation: () => ({ t: translate }) },
  '@/store/store': { useStore: (sel) => sel({ teamsSnapshot: snapshot }) },
  '@/teams/teamsFormat': require('./load-ts.cjs')('src/renderer/src/teams/teamsFormat.ts'),
  '@/teams/applyChange': require('./load-ts.cjs')('src/renderer/src/teams/applyChange.ts'),
  '@/teams/commandLine': require('./load-ts.cjs')('src/renderer/src/teams/commandLine.ts'),
  '@/teams/pairAction': require('./load-ts.cjs')('src/renderer/src/teams/pairAction.ts'),
  '@/teams/pairAddress': require('./load-ts.cjs')('src/renderer/src/teams/pairAddress.ts'),
  '@shared/teamsIpc': {}
};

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

test('t-889 (2) the hint names BOTH machines, the network, the firewall and the way out', () => {
  // Each line answers one of t-888's ranked causes; dropping any of them leaves a real case with
  // no advice at all, so they are pinned by content and not by count.
  const html = render({ ...base, candidates: [], discovery: ON });
  assert.match(html, /ON on BOTH machines/, 'one-sided discovery is the cheapest cause');
  assert.match(html, /same network and subnet/);
  assert.match(html, /UDP \(discovery\) and TCP \(pairing\)/,
    'the port carries two protocols: seeing a peer and pairing with it fail separately');
  assert.match(html, /multicast/);
  assert.match(html, /static peer/, 'the escape hatch that already exists and was never signposted');
});

test('t-889 (3) the firewall line carries the REAL port, not the default', () => {
  // A hint that always says 53318 is wrong for anyone who changed the port — and the person who
  // changed it is exactly the person debugging their own firewall rule.
  const html = render({ ...base, candidates: [], discovery: { ...ON, port: 61000 } });
  assert.match(html, /port 61000/);
  assert.doesNotMatch(html, /53318/);
});

test('t-889 (4) it names the interfaces the announce goes out on', () => {
  // "Wrong network" and "nobody is there" look identical without this line.
  const html = render({ ...base, candidates: [], discovery: { ...ON,
    interfaces: [{ name: 'wlp3s0', address: '192.168.1.34' }, { name: 'enp0s31f6', address: '10.0.0.8' }] } });
  assert.match(html, /wlp3s0 192\.168\.1\.34/);
  assert.match(html, /enp0s31f6 10\.0\.0\.8/);
});

test('t-889 (5) no eligible interface is its own answer, not an empty list', () => {
  const html = render({ ...base, candidates: [], discovery: { ...ON, interfaces: [] } });
  assert.match(html, /No LAN interface was eligible/);
  assert.doesNotMatch(html, /Announcing on/);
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
  assert.match(html, /needs no discovery on either side/,
    'the label has to say WHY this path is different, or it reads as a duplicate of the list');
});

test('t-889 (10) it is not offered when candidates are already listed', () => {
  const html = render({ ...base, discovery: ON,
    candidates: [{ team_id: 't-9', codename: 'red-fox', os: 'linux', fingerprint: 'BB' }] });
  assert.doesNotMatch(html, /data-teams-pair-address=/);
});
