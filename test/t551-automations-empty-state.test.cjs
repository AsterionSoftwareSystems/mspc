'use strict';

/* t-774: these two IPC wrappers answer a REPLY now and the caller reads it, so a stub
   that returns undefined breaks on `.then` — from inside a debounce timer, which
   surfaces as an uncaught exception that can be blamed on a neighbouring test. A stub
   has to keep the contract of the module it replaces. */

/**
 * t-551 (Nicolás's markup): the loose "No endpoints yet." stood over a full Automations
 * list (the other kinds' rows under it). An empty state now shows only when the list is
 * truly empty: the Webhooks filter with no endpoint still says "No endpoints yet.", the
 * Scheduled filter with no schedule still says "Nothing scheduled", and a list that has
 * rows shows none of them.
 *
 * Same render harness as test/t546-stage1-automations.test.cjs.
 *
 * NOT PROVEN here: how it looks. Nobody has seen it rendered in the app.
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
const SCREEN = path.join(DIR, 'AutomationsScreen.tsx');

let H = null;
const hook = (n) => (...a) => (H ? H[n] : React[n])(...a);
const REACT = Object.assign({}, React, { useState: hook('useState'), useEffect: hook('useEffect'), useLayoutEffect: hook('useEffect'), useCallback: hook('useCallback'), useMemo: hook('useMemo'), useRef: hook('useRef') });
REACT.default = REACT;
const realSetInterval = global.setInterval;
global.setInterval = (...a) => { const h = realSetInterval(...a); if (h && h.unref) h.unref(); return h; };

let MISSIONS = [];
const CTX = { compact: { enabled: true, everyMs: 2400000, minContextPct: 35, minContextPctLargeWindow: 30, message: '' },
  clear: { enabled: false, everyMs: 7200000, minContextPct: 90, minContextPctLargeWindow: 80, message: '' } };
const ORG = { enabled: false, apiKey: '', mode: 'strict' };
const STATE = { agents: [{ id: 'god', name: 'Michael', isGod: true }], webhookTriggers: [], orgTrigger: ORG, setWebhookTriggers() {}, setOrgTrigger() {} };
const useStore = (sel) => (typeof sel === 'function' ? sel(STATE) : STATE);
useStore.getState = () => STATE;
global.window = { cth: { listMissions: async () => MISSIONS, onMissionsUpdated: () => () => {}, saveMissions: async (l) => ({ ok: true, missions: l }),
  getConfig: async () => ({ slackEnabled: false }), copyToClipboard: async () => {} } };
const passthrough = (tag) => (p) => React.createElement(tag, { 'data-stub': tag, disabled: p.disabled }, p.children ?? null);
const STUBS = { react: REACT, 'react-i18next': { useTranslation: () => ({ t: (k, o) => (o ? k + JSON.stringify(o) : k) }) }, '@/store/store': { useStore, triggerHistoryVisible: (st) => st.webhookTriggers.length > 0 || st.orgTrigger.apiKey.trim() !== '' },
  '../ProPageHeader': { ProPageHeader: (p) => React.createElement('div', Object.fromEntries(Object.entries(p).filter(([k]) => k.startsWith('data-'))), p.title, p.subtitle, p.children) }, // t-582: AutomationsScreen's new local import
  '../PixelButton': { PixelButton: passthrough('button') }, '../Icon': { Icon: (p) => React.createElement('i', { 'data-icon': p.name }) }, '@/i18n/useDirection': { useRtl: () => false }, '@/design/skin': { useAppSkin: () => 'professional' },
  './api': { getContextTrigger: async () => CTX, async setContextTrigger(c) { return { ok: true, config: c }; }, listWebhooks: async () => [], saveWebhooks: async (l) => l, deleteWebhook: async () => [],
    webhooksStatus: async () => ({ running: true, endpoints: [] }), generateWebhookSecret: async () => 's',
    newWebhook: (s, i) => ({ id: 'n' + i, name: '', secret: s, enabled: false, mode: 'strict', schema: '{}', createdAt: 0 }), getOrgTrigger: async () => ORG, setOrgTrigger() {} },
  '@shared/triggers': loadTs('src/shared/triggers.ts'), '@shared/weeklySchedule': loadTs('src/shared/weeklySchedule.ts') };

/** Load a triggers module; `screenSource` replaces AutomationsScreen.tsx's text (for the controls). */
function loader(screenSource) {
  const cache = {};
  const load = (abs) => {
    if (cache[abs]) return cache[abs];
    const text = abs === SCREEN && screenSource ? screenSource : fs.readFileSync(abs, 'utf8');
    const out = ts.transpileModule(text, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: abs });
    const mod = { exports: {} }; cache[abs] = mod.exports;
    new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => {
      if (STUBS[r]) return STUBS[r];
      if (r.startsWith('./')) { // t-771: .ts too — a sibling helper need not be a component to be real here
      for (const ext of ['.tsx', '.ts']) { const p = path.join(DIR, r.slice(2) + ext); if (fs.existsSync(p)) return load(p); } }
      if (r.startsWith('.') || r.startsWith('@')) throw new Error('unstubbed ' + r);
      return require(r);
    });
    cache[abs] = mod.exports; return mod.exports;
  };
  return load(SCREEN).AutomationsScreen;
}
function mount(Comp, props) {
  const slots = [], effects = []; let i = 0, e = 0, dirty = false, tree = null;
  const fake = { useState(init) { const k = i++; if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init; return [slots[k], (v) => { const n = typeof v === 'function' ? v(slots[k]) : v; if (!Object.is(n, slots[k])) { slots[k] = n; dirty = true; } }]; },
    useCallback: (f) => f, useMemo: (f) => f(), useRef(v) { const k = i++; if (!(k in slots)) slots[k] = { current: v }; return slots[k]; },
    useEffect(fn, deps) { const k = e++, prev = effects[k]; if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) effects[k] = { fn, deps, run: true, cleanup: prev && prev.cleanup }; } };
  const render = () => { for (let n = 0; n < 10; n++) { dirty = false; i = 0; e = 0; H = fake; try { tree = Comp(props); } finally { H = null; } for (const ef of effects) if (ef && ef.run) { ef.run = false; if (ef.cleanup) ef.cleanup(); ef.cleanup = ef.fn() || undefined; } if (!dirty) return tree; } throw new Error('render loop'); };
  render(); return { render, get tree() { return tree; } };
}
const settle = async (m) => { for (let k = 0; k < 6; k++) { await new Promise((r) => setImmediate(r)); m.render(); } };
const html = (tree) => renderToStaticMarkup(React.createElement(React.Fragment, null, tree));
function findAll(node, pred, out = []) {
  if (Array.isArray(node)) { for (const n of node) findAll(n, pred, out); return out; }
  if (!node || typeof node !== 'object' || !node.props) return out;
  if (pred(node)) out.push(node);
  for (const v of Object.values(node.props)) if (v && typeof v === 'object') findAll(v, pred, out);
  return out;
}
const rows = (tree) => findAll(tree, (el) => el.props['data-automation-kind']).length;

/** The screen, settled, on `filter`, with `missions` as the schedules. */
async function screen({ filter = 'all', missions = [], source } = {}) {
  MISSIONS = missions;
  const s = mount(loader(source), {});
  await settle(s);
  if (filter !== 'all') {
    findAll(s.tree, (el) => el.props['data-automation-filter'] === filter)[0].props.onClick();
    await settle(s);
  }
  return s;
}
const MISSION = { id: 'm1', label: 'Hourly ops standup', intervalMs: 3600000, to: 'god', body: 'x', enabled: true };

test('All, with rows (context pair + organisation + a schedule) and no webhook: no "No endpoints yet." over the list', async () => {
  const s = await screen({ missions: [MISSION] });
  assert.ok(rows(s.tree) > 0, 'the list has rows');
  assert.ok(!html(s.tree).includes('webhooksSection.noEndpoints'));
});

test('All, with rows and no schedule: no "Nothing scheduled" over the list either', async () => {
  const s = await screen();
  assert.ok(rows(s.tree) > 0);
  assert.ok(!html(s.tree).includes('schedulesSection.nothingScheduled'));
});

test('Webhooks filter with no endpoint (truly nothing): the empty state stays', async () => {
  const s = await screen({ filter: 'webhooks' });
  assert.equal(rows(s.tree), 0);
  assert.ok(html(s.tree).includes('webhooksSection.noEndpoints'));
});

test('Scheduled filter with no schedule (truly nothing): its empty state stays', async () => {
  const s = await screen({ filter: 'scheduled' });
  assert.equal(rows(s.tree), 0);
  assert.ok(html(s.tree).includes('schedulesSection.nothingScheduled'));
});

// ── NEGATIVE CONTROLS ──
const REAL = fs.readFileSync(SCREEN, 'utf8');

test('CONTROL: the empty lines without the "list is empty" guard → "No endpoints yet." is back over the full list', async () => {
  const loose = REAL.split('{rows.length === 0 && ').join('{');
  assert.notEqual(loose, REAL, 'the control really edits the source');
  const s = await screen({ missions: [MISSION], source: loose });
  assert.ok(rows(s.tree) > 0);
  assert.ok(html(s.tree).includes('webhooksSection.noEndpoints'));
});

test('CONTROL: empty states removed outright → the truly-empty Webhooks filter goes silent', async () => {
  const gone = REAL.replace("{rows.length === 0 && shows('webhooks') && webhooks.hooks.length === 0 && <Muted>{t('webhooksSection.noEndpoints')}</Muted>}", '');
  assert.notEqual(gone, REAL);
  const s = await screen({ filter: 'webhooks', source: gone });
  assert.ok(!html(s.tree).includes('webhooksSection.noEndpoints'));
});
