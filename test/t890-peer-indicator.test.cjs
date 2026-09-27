'use strict';

/**
 * t-890 — the peer row, rendered. `t890-link-state` pins the decisions; this pins that the row
 * actually SHOWS them, and that the two halves stay separate on screen.
 *
 * The defect in one line: the dot was `online` (announce freshness) and the operator read it as
 * "we are talking". Measured live by god — announces every 30s with no gaps, dot green, and
 * `peerComm=false` silently blocking every exchange.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const FILE = 'src/renderer/src/components/TeamsSidebarSection.tsx';
const EN = require('../src/renderer/src/i18n/locales/en.json');

function translate(key, vars) {
  const value = key.split('.').reduce((o, k) => (o == null ? o : o[k]), EN);
  if (typeof value !== 'string') return key;
  return value.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(vars?.[name] ?? `{{${name}}}`));
}

let snapshot = null;
const STUBS = {
  'react-i18next': { useTranslation: () => ({ t: translate }) },
  '@/store/store': { useStore: (sel) => sel({ teamsSnapshot: snapshot }) },
  '@/teams/teamsFormat': loadTs('src/renderer/src/teams/teamsFormat.ts'),
  '@/teams/applyChange': loadTs('src/renderer/src/teams/applyChange.ts'),
  '@/teams/commandLine': loadTs('src/renderer/src/teams/commandLine.ts'),
  '@/teams/pairAction': loadTs('src/renderer/src/teams/pairAction.ts'),
  '@/teams/pairAddress': loadTs('src/renderer/src/teams/pairAddress.ts'),
  '@/teams/linkState': loadTs('src/renderer/src/teams/linkState.ts'),
  '@shared/teamsIpc': {}
};

function loadComponent() {
  const file = path.join(ROOT, FILE);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022, esModuleInterop: true },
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

const PEER = {
  team_id: 'peer-1', host_name: 'otherbox', fingerprint: 'BB', role: 'normal',
  last_seen: Date.now() - 1_000, orchestrationConsent: true,
  codeTransferConsent: false, orchestratorConfirmed: false,
  shareCapabilities: false, shareResources: false
};
const snap = (gates, peer = {}) => ({
  enabled: true,
  self: { team_id: 't-self', codename: 'blue-otter', fingerprint: 'AA' },
  peers: [{ ...PEER, ...peer }],
  gates
});
const stateOf = (html) => (/data-teams-link-state="([a-z-]+)"/.exec(html) || [])[1];

test('t-890 (R1) everything open and fresh renders the talking state', () => {
  assert.equal(stateOf(render(snap({ peerComm: true, emergencyStop: false }))), 'talking');
});

test('t-890 (R2) peerComm off renders comm-off — the case that was green before', () => {
  const html = render(snap({ peerComm: false, emergencyStop: false }));
  assert.equal(stateOf(html), 'comm-off');
  assert.match(html, /peer communication is off/i);
});

test('t-890 (R3) the freshness half is still shown, and NOT replaced by the block', () => {
  const html = render(snap({ peerComm: false, emergencyStop: false }));
  assert.match(html, /Online/i, 'the announce IS fresh; hiding that would trade one lie for another');
  assert.match(html, /peer communication is off/i);
});

test('t-890 (R4) a peer without orchestration consent says THAT, not comm-off', () => {
  const html = render(snap({ peerComm: true, emergencyStop: false }, { orchestrationConsent: false }));
  assert.equal(stateOf(html), 'no-consent');
  assert.doesNotMatch(html, /peer communication is off/i);
});

test('t-890 (R5) emergency stop is named ahead of peerComm', () => {
  assert.equal(stateOf(render(snap({ peerComm: false, emergencyStop: true }))), 'emergency-stop');
});

test('t-890 (R6) a silent peer shows no blocking reason — nothing local is in the way', () => {
  const html = render(snap({ peerComm: true, emergencyStop: false },
    { last_seen: Date.now() - 10 * 60_000 }));
  assert.equal(stateOf(html), 'silent');
  assert.doesNotMatch(html, /data-teams-link-reason/);
});

test('t-890 (R7) an OLDER main with no gates field must not invent a block', () => {
  // `gates` is absent exactly like `discovery` is on a pre-t-889 main. Claiming "peer
  // communication is off" because a field is missing would be a new lie in place of the old one.
  const html = render(snap(undefined));
  assert.equal(stateOf(html), 'talking');
  assert.doesNotMatch(html, /data-teams-link-reason/);
});

test('t-890 (R8) the reason is rendered from the locale file, not hardcoded in the component', () => {
  const html = render(snap({ peerComm: false, emergencyStop: false }));
  assert.ok(html.includes(EN.teams.linkCommOff), 'the exact en.json sentence reaches the screen');
});
