'use strict';

/**
 * t-887 (P0, 0.4.658) — the trigger the human hit: discovery paired failed, so they turned
 * discovery off, then turned the whole "LAN Teams" layer off, and the app went black. god's own
 * measurement pinned the root CLASS (no error boundary anywhere) but named CommandCenterPanel's
 * TeamsPage / TeamsSettings.tsx / TeamsSidebarSection.tsx as the candidate throw sites.
 *
 * These render the THREE real components (react-dom/server, the t772b "compile one .tsx against
 * stubs" idiom — this repo has no jsdom) against every snapshot shape a disable sequence can hand
 * them, including the RACY ones a backend answering slower than the UI expects would produce: a
 * snapshot that says `enabled:false` while `self`/`peers`/`candidates`/`pending`/`offload`/
 * `convergence` are still the STALE values from a moment ago, not yet cleared. If any of these
 * throws, it throws here too — no live LAN pairing needed to prove it.
 *
 * Together with the error boundary (t887-error-boundary.test.cjs) this is the two-part fix the
 * card asked for: the boundary is the backstop for whatever throws NEXT; this is proof that,
 * today, disabling Teams/discovery specifically does not throw at all in any of these three
 * components — so if the human's build still blanks on this exact action, the cause is not a
 * still-open null-deref in the code these tests exercise.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const ROOT = path.join(__dirname, '..');

/** Compile one .tsx against stubs (t772b's helper, copied — each test file in this repo owns its
 *  harness rather than sharing one, matching t508/t709b/t772b's own precedent). */
function component(relative, stubs) {
  const file = path.join(ROOT, relative);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (request) => {
    if (request === 'react') return React;
    if (request === 'react/jsx-runtime') return require('react/jsx-runtime');
    if (request in stubs) return stubs[request];
    return require(request);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}

/** Compile ONE exported function out of CommandCenterPanel.tsx (TeamsPage), t772b's other helper —
 *  the whole panel does not transpile standalone (it reaches the office scene / browser-only
 *  modules), so only the named function's source slice is compiled, against a supplied scope. */
function compileFunction(relative, name, scope) {
  const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
  const marker = `export function ${name}(`;
  const from = source.indexOf(marker);
  assert.ok(from >= 0, `${name} is exported from ${relative}`);
  const rest = source.slice(from);
  const end = rest.indexOf('\n}\n');
  assert.ok(end > 0, `${name} has a top-level closing brace`);
  const body = rest.slice(0, end + 2).replace(`export function ${name}`, `function ${name}`);
  const out = ts.transpileModule(`${body}\nmodule.exports = ${name};`, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: path.join(ROOT, relative)
  });
  const mod = { exports: {} };
  const names = ['useState', 'useEffect', 'useRef', 'useMemo', 'useCallback', ...Object.keys(scope)];
  const values = [React.useState, React.useEffect, React.useRef, React.useMemo, React.useCallback, ...Object.values(scope)];
  new Function('module', 'exports', 'require', ...names, out.outputText)(
    mod, mod.exports, (request) => (request === 'react/jsx-runtime' ? require('react/jsx-runtime') : require(request)), ...values);
  return mod.exports;
}

const passthrough = (tag) => (p) => React.createElement(tag, null, p.children ?? p.label ?? null);
const t = (key) => key;

global.window = global.window ?? { cth: {}, addEventListener() {}, removeEventListener() {} };

// ── the snapshot matrix: every shape a disable sequence can hand the UI ──────

const FULL_PEER = {
  team_id: 'peer-1', team_name: 'Stamford', codename: 'Quiet Stapler', host_name: 'inspiron',
  fingerprint: 'a'.repeat(64), role: 'normal', pairedAt: 1000, last_seen: Date.now(),
  orchestrationConsent: true, codeTransferConsent: false, shareCapabilities: true, shareResources: false,
  orchestratorConfirmed: false
};
const FULL_CANDIDATE = { team_id: 'cand-1', display: 'Someone New', fingerprint: 'b'.repeat(64), os: 'linux' };
const FULL_PENDING = { team_id: 'pend-1', codename: 'Loud Stapler', fingerprint: 'c'.repeat(64), os: 'win', confirmedByMe: false, hasPeerRecord: true };
const FULL_SELF = { team_id: 'self-1', codename: 'This Machine', team_name: 'My Team', fingerprint: 'd'.repeat(64), host_name: 'here' };
const FULL_OFFLOAD = { proposal_id: 'off-1', revision: 1, objective: 'ship it', state: 'proposed', destination_team_id: 'peer-1', ceiling: { tokens: 1000 }, digest: 'x' };
const FULL_CONVERGENCE = { identity: { correlation_id: 'c-1', project_id: 'p-1' }, verification: { outcome: 'ok' }, artifacts: [], choice: null, late: false };

const SNAPSHOTS = {
  'fully on, discovery on, everything populated': {
    enabled: true, discovery: true, autoRoute: false, self: FULL_SELF, stopFailure: null,
    peers: [FULL_PEER], candidates: [FULL_CANDIDATE], pending: [FULL_PENDING],
    offload: [FULL_OFFLOAD], convergence: [FULL_CONVERGENCE]
  },
  'discovery just turned off, stale candidates/pending still present (the human\'s first click)': {
    enabled: true, discovery: false, autoRoute: false, self: FULL_SELF, stopFailure: null,
    peers: [FULL_PEER], candidates: [FULL_CANDIDATE], pending: [FULL_PENDING],
    offload: [FULL_OFFLOAD], convergence: [FULL_CONVERGENCE]
  },
  'enabled just turned off, backend already cleared everything (the clean case)': {
    enabled: false
  },
  'enabled turned off, RACE: backend answered before flushing self/peers/candidates/pending (the suspect case)': {
    enabled: false, discovery: false, autoRoute: false, self: FULL_SELF, stopFailure: null,
    peers: [FULL_PEER], candidates: [FULL_CANDIDATE], pending: [FULL_PENDING],
    offload: [FULL_OFFLOAD], convergence: [FULL_CONVERGENCE]
  },
  'enabled off, a stopFailure is reported on top': {
    enabled: false, stopFailure: 'the announce socket would not close'
  },
  'snapshot is null (before the first fetch resolves, or after one failed)': null
};

for (const [label, snapshot] of Object.entries(SNAPSHOTS)) {
  test(`t-887: TeamsSettings does not throw — ${label}`, () => {
    const { TeamsSettings } = component('src/renderer/src/components/TeamsSettings.tsx', {
      'react-i18next': { useTranslation: () => ({ t }) },
      './PixelButton': { PixelButton: passthrough('button') },
      '@/store/store': { useStore: (sel) => sel({ teamsSnapshot: snapshot, setTeamsSnapshot: () => {} }) },
      '@/teams/teamsFormat': { shortFingerprint: (fp) => (fp ? fp.slice(0, 8) : '') },
      '@/teams/applyChange': { applyTeamsAction: async () => ({ ok: true }) }
    });
    assert.doesNotThrow(() => renderToStaticMarkup(React.createElement(TeamsSettings, { config: { teams: { enabled: snapshot?.enabled ?? false, discovery: snapshot?.discovery ?? false } } })));
  });

  test(`t-887: TeamsSidebarSection does not throw — ${label}`, () => {
    const { TeamsSidebarSection } = component('src/renderer/src/components/TeamsSidebarSection.tsx', {
      'react-i18next': { useTranslation: () => ({ t }) },
      '@/store/store': { useStore: (sel) => sel({ teamsSnapshot: snapshot }) },
      '@/teams/teamsFormat': { withDuplicateSuffix: (list) => list, shortFingerprint: (fp) => (fp ? fp.slice(0, 8) : '') },
      '@/teams/applyChange': { applyTeamsAction: async () => ({ ok: true }) },
      '@/teams/commandLine': { splitCommandLine: () => [] },
      '@/teams/pairAction': { runPairAction: async () => true },
      // t-881 (merging t-889 into main): t-889 gave TeamsSidebarSection a new import, and this
      // harness re-creates the module environment itself, so it went stale the moment the
      // component grew a dependency -- MODULE_NOT_FOUND, not a throw. The REAL module is loaded
      // rather than stubbed: it is pure (no imports, three functions), so a hand-written stub
      // would add a way for this P0 guard to pass while the component throws.
      '@/teams/pairAddress': loadTs('src/renderer/src/teams/pairAddress.ts')
    });
    assert.doesNotThrow(() => renderToStaticMarkup(React.createElement(TeamsSidebarSection)));
  });

  test(`t-887: CommandCenterPanel's TeamsPage does not throw — ${label}`, () => {
    const TeamsPage = compileFunction('src/renderer/src/components/CommandCenterPanel.tsx', 'TeamsPage', {
      useTranslation: () => ({ t }),
      useStore: (sel) => sel({ teamsSnapshot: snapshot }),
      applyTeamsAction: async () => ({ ok: true }),
      // The page also mounts the sidebar section — out of scope for THIS component's own test above.
      TeamsSidebarSection: () => null
    });
    assert.doesNotThrow(() => renderToStaticMarkup(React.createElement(TeamsPage)));
  });
}
