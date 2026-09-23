'use strict';

/* t-774: these two IPC wrappers answer a REPLY now and the caller reads it, so a stub
   that returns undefined breaks on `.then` — from inside a debounce timer, which
   surfaces as an uncaught exception that can be blamed on a neighbouring test. A stub
   has to keep the contract of the module it replaces. */

/**
 * t-771, Ryan's M3 — the failed-revoke warning was RETURNED by the hook and rendered
 * nowhere. Both surfaces could reach it and neither drew it, so an operator whose
 * revoke did not land saw the row stay put with no word about why: the endpoint is
 * still answering, and the screen says nothing.
 *
 * A source-level assertion would not have caught that (the string existed, in the
 * hook), so this renders both surfaces for real and looks in the HTML. The note is
 * forced through React's own `useState` rather than by driving a click, because
 * renderToStaticMarkup is one-shot: what is under test is whether a non-empty note
 * REACHES the markup, not how it got into the state.
 *
 * Same harness as test/t551-automations-empty-state.test.cjs.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'src/renderer/src/components/triggers');

const NOTE = 'the server did not shut down cleanly, so it cannot be confirmed gone';

/** Substitute every `useState('')` with the warning, so a note that the component
 *  does render shows up in the HTML. Counted, so a harness that stopped matching
 *  anything fails loudly instead of passing for the wrong reason. */
let substitutions = 0;
const useStateForcingNote = (initial) => {
  if (initial === '') { substitutions += 1; return React.useState(NOTE); }
  return React.useState(initial);
};
const REACT = Object.assign({}, React, { useState: useStateForcingNote, useLayoutEffect: React.useEffect });
REACT.default = REACT;

const realSetInterval = global.setInterval;
global.setInterval = (...a) => { const h = realSetInterval(...a); if (h && h.unref) h.unref(); return h; };

const CTX = { compact: { enabled: true, everyMs: 2400000, minContextPct: 35, minContextPctLargeWindow: 30, message: '' },
  clear: { enabled: false, everyMs: 7200000, minContextPct: 90, minContextPctLargeWindow: 80, message: '' } };
const ORG = { enabled: false, apiKey: '', mode: 'strict' };
const HOOKS = [{ id: 'alpha', name: 'alpha', secret: 'x'.repeat(8), enabled: true, mode: 'strict', schema: '{}', createdAt: 0 }];
const STATE = { agents: [{ id: 'god', name: 'Michael', isGod: true }], webhookTriggers: HOOKS, orgTrigger: ORG,
  // t-787: the editor reads a minted secret from the store, so the stub has to carry the map.
  mintedWebhookSecrets: {}, rememberMintedSecret() {},
  setWebhookTriggers() {}, setOrgTrigger() {} };
const useStore = (sel) => (typeof sel === 'function' ? sel(STATE) : STATE);
useStore.getState = () => STATE;
/**
 * Ryan R2: this used to assign `global.window` at load time and never give it back,
 * which broke all four t546 tests in a shared-process batch — a false regression in
 * the full suite, caused by the harness rather than the product. The window is now
 * installed only for the duration of a render and always restored, so the order the
 * runner happens to pick cannot matter.
 */
const WINDOW = { cth: { listMissions: async () => [], onMissionsUpdated: () => () => {}, saveMissions: async (l) => ({ ok: true, missions: l }),
  getConfig: async () => ({ slackEnabled: false }), copyToClipboard: async () => {} } };
function withWindow(fn) {
  // Snapshot at CALL time, not at load time: in a shared process another test file's
  // module body may install its own window between this file loading and this test
  // running, and restoring a load-time snapshot would delete THAT one instead.
  const had = 'window' in global;
  const prior = global.window;
  global.window = WINDOW;
  try { return fn(); } finally {
    if (had) global.window = prior; else delete global.window;
  }
}

const passthrough = (tag) => (p) => React.createElement(tag, { 'data-stub': tag, disabled: p.disabled }, p.children ?? null);
const STUBS = {
  react: REACT,
  'react-i18next': { useTranslation: () => ({ t: (k, o) => (o ? k + JSON.stringify(o) : k) }) },
  '@/store/store': { useStore, triggerHistoryVisible: () => false },
  '../ProPageHeader': { ProPageHeader: (p) => React.createElement('div', null, p.title, p.children) },
  '../PixelButton': { PixelButton: passthrough('button') },
  '../Icon': { Icon: (p) => React.createElement('i', { 'data-icon': p.name }) },
  '@/i18n/useDirection': { useRtl: () => false },
  '@/design/skin': { useAppSkin: () => 'professional' },
  './api': {
    getContextTrigger: async () => CTX, async setContextTrigger(c) { return { ok: true, config: c }; },
    listWebhooks: async () => HOOKS, saveWebhooks: async (l) => l,
    // The failure under discussion: main cannot confirm the endpoint is gone.
    deleteWebhook: async () => ({ ok: false, list: HOOKS, error: NOTE }),
    webhooksStatus: async () => ({ running: true, endpoints: [] }), generateWebhookSecret: async () => 's',
    newWebhook: (s, i) => ({ id: 'n' + i, name: '', secret: s, enabled: false, mode: 'strict', schema: '{}', createdAt: 0 }),
    getOrgTrigger: async () => ORG, setOrgTrigger() {}
  },
  '@shared/triggers': loadTs('src/shared/triggers.ts'),
  '@shared/weeklySchedule': loadTs('src/shared/weeklySchedule.ts')
};

function loadModule(entry) {
  const cache = {};
  const load = (abs) => {
    if (cache[abs]) return cache[abs];
    const out = ts.transpileModule(fs.readFileSync(abs, 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: abs
    });
    const mod = { exports: {} }; cache[abs] = mod.exports;
    new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => {
      if (STUBS[r]) return STUBS[r];
      if (r.startsWith('./')) {
        for (const ext of ['.tsx', '.ts']) { const p = path.join(DIR, r.slice(2) + ext); if (fs.existsSync(p)) return load(p); }
      }
      if (r.startsWith('.') || r.startsWith('@')) throw new Error('unstubbed ' + r);
      return require(r);
    });
    cache[abs] = mod.exports; return mod.exports;
  };
  return load(entry);
}

const render = (el) => withWindow(() => renderToStaticMarkup(React.createElement(React.Fragment, null, el)));

test('t771 RYAN M3: the Office surface RENDERS the failed-revoke warning', () => {
  substitutions = 0;
  const { WebhooksSection } = withWindow(() => loadModule(path.join(DIR, 'WebhooksSection.tsx')));
  const html = render(React.createElement(WebhooksSection, {}));

  assert.ok(substitutions > 0, 'the harness never forced a note — the probe itself is broken');
  assert.match(html, /data-webhook-revoke-note/, 'the warning has a place in the markup');
  assert.ok(html.includes(NOTE), 'and the operator can actually read why the revoke did not land');
});

test('t771 RYAN M3: the Pro surface renders it too', () => {
  substitutions = 0;
  const { AutomationsScreen } = withWindow(() => loadModule(path.join(DIR, 'AutomationsScreen.tsx')));
  const html = render(React.createElement(AutomationsScreen, {}));

  assert.ok(substitutions > 0, 'the harness never forced a note — the probe itself is broken');
  assert.match(html, /data-webhook-revoke-note/);
  assert.ok(html.includes(NOTE));
});

test('t771 RYAN M3 (control): with no note, neither surface shows the warning box', () => {
  // Without this, a component that drew the box unconditionally would pass above.
  const quiet = { ...STUBS, react: Object.assign({}, React, { useLayoutEffect: React.useEffect, default: undefined }) };
  quiet.react.default = quiet.react;
  const saved = STUBS.react;
  STUBS.react = quiet.react;
  try {
    const { WebhooksSection } = withWindow(() => loadModule(path.join(DIR, 'WebhooksSection.tsx')));
    const html = render(React.createElement(WebhooksSection, {}));
    assert.doesNotMatch(html, /data-webhook-revoke-note/, 'no warning when nothing failed');
  } finally { STUBS.react = saved; }
});
