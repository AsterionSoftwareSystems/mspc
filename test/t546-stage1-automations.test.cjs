'use strict';

/* t-774: these two IPC wrappers answer a REPLY now and the caller reads it, so a stub
   that returns undefined breaks on `.then` — from inside a debounce timer, which
   surfaces as an uncaught exception that can be blamed on a neighbouring test. A stub
   has to keep the contract of the module it replaces. */

/**
 * t-546 stage 1 (Jim's plan hive/research/munder-difflin/t546-automations-jim.md §D;
 * reference: Nicolás's capture of 0.5.2's Automations, 2026-09-12): under Pro the
 * Triggers tab is ONE filterable list of every automation kind, built from the
 * EXISTING rows and the SAME data hooks the Office sections use; Office keeps its
 * four stacked sections exactly as before.
 *
 * Every component is RENDERED: a tiny hook harness drives the effects with fixed
 * data (two schedules, the context pair, one webhook, the organisation setting),
 * then react-dom/server serialises the result. Office's renders are compared with
 * the sha256 of the SAME renders taken from 231f52a, before t-546.
 *
 * NOT PROVEN here: how it looks. Nobody has seen it rendered in the app.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'src/renderer/src/components/triggers');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

let H = null;
const hook = (n) => (...a) => (H ? H[n] : React[n])(...a);
const REACT = Object.assign({}, React, { useState: hook('useState'), useEffect: hook('useEffect'), useLayoutEffect: hook('useEffect'), useCallback: hook('useCallback'), useMemo: hook('useMemo'), useRef: hook('useRef') });
REACT.default = REACT;
const realSetInterval = global.setInterval;
global.setInterval = (...a) => { const h = realSetInterval(...a); if (h && h.unref) h.unref(); return h; };

const MISSIONS = [
  { id: 'm1', label: 'Hourly ops standup', intervalMs: 3600000, to: 'god', body: 'Review every agent.', enabled: true, lastFiredAt: 0 },
  { id: 'm2', label: 'Floor heartbeat', intervalMs: 120000, to: 'pam', body: 'Heartbeat.', enabled: false, kind: 'heartbeat' }
];
const CTX = { compact: { enabled: true, everyMs: 2400000, minContextPct: 35, minContextPctLargeWindow: 30, message: '' },
  clear: { enabled: false, everyMs: 7200000, minContextPct: 90, minContextPctLargeWindow: 80, message: '' } };
const HOOKS = [{ id: 'wh1', name: 'CI', secret: 's', enabled: true, mode: 'strict', schema: '{}', createdAt: 0 }];
// t-829: the org doors answer an OrgTriggerView — presence, never the key. A fixture still
// shaped like the old config is a harness modelling a contract that no longer exists.
const ORG = { enabled: false, mode: 'strict', hasApiKey: false };
const STATE = { agents: [{ id: 'god', name: 'Michael', isGod: true }, { id: 'pam', name: 'Pam' }], webhookTriggers: HOOKS, orgTrigger: ORG, setWebhookTriggers() {}, setOrgTrigger() {},
  // t-829: the typed key lives beside the disk fact now, so a store stub carries both.
  enteredOrgKey: '', setEnteredOrgKey() {},
  // t-787: the webhook editor reads a just-minted secret from the store (main never
  // hands a stored one back), so every store stub that renders it carries the map.
  mintedWebhookSecrets: {}, rememberMintedSecret() {} };
const useStore = (sel) => (typeof sel === 'function' ? sel(STATE) : STATE);
useStore.getState = () => STATE;
let saved = [];
let skin = 'office';
global.window = { cth: { listMissions: async () => MISSIONS, onMissionsUpdated: () => () => {}, saveMissions: async (l) => { saved.push(l); return { ok: true, missions: l }; },
  getConfig: async () => ({ slackEnabled: false }), copyToClipboard: async () => {} } };
const passthrough = (tag) => (p) => React.createElement(tag, { 'data-stub': tag, disabled: p.disabled }, p.children ?? null);
const STUBS = { react: REACT, 'react-i18next': { useTranslation: () => ({ t: (k, o) => (o ? k + JSON.stringify(o) : k) }) }, '@/store/store': { useStore, triggerHistoryVisible: (st) => st.webhookTriggers.length > 0 || st.orgTrigger.hasApiKey },
  '../ProPageHeader': { ProPageHeader: (p) => React.createElement('div', Object.fromEntries(Object.entries(p).filter(([k]) => k.startsWith('data-'))), p.title, p.subtitle, p.children) }, // t-582: AutomationsScreen's new local import
  '../PixelButton': { PixelButton: passthrough('button') }, '../Icon': { Icon: (p) => React.createElement('i', { 'data-icon': p.name }) }, '@/i18n/useDirection': { useRtl: () => false }, '@/design/skin': { useAppSkin: () => skin },
  './api': { getContextTrigger: async () => CTX, async setContextTrigger(c) { return { ok: true, config: c }; }, listWebhooks: async () => HOOKS, saveWebhooks: async (l) => l, deleteWebhook: async () => HOOKS,
    webhooksStatus: async () => ({ running: true, endpoints: [{ id: 'wh1', url: 'https://x/wh1' }] }), generateWebhookSecret: async () => 's',
    newWebhook: (s, i) => ({ id: 'n' + i, name: '', secret: s, enabled: false, mode: 'strict', schema: '{}', createdAt: 0 }), getOrgTrigger: async () => ORG, async setOrgTrigger() { return ORG; } },
  '@shared/triggers': loadTs('src/shared/triggers.ts'), '@shared/weeklySchedule': loadTs('src/shared/weeklySchedule.ts') };
const cache = {};
function load(abs) {
  if (cache[abs]) return cache[abs];
  const out = ts.transpileModule(fs.readFileSync(abs, 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: abs });
  const mod = { exports: {} }; cache[abs] = mod.exports;
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => {
    if (STUBS[r]) return STUBS[r];
    if (r.startsWith('./')) { // t-771: .ts too — a sibling helper need not be a component to be real here
      for (const ext of ['.tsx', '.ts']) { const p = path.join(DIR, r.slice(2) + ext); if (fs.existsSync(p)) return load(p); } }
    if (r.startsWith('.') || r.startsWith('@')) throw new Error('unstubbed ' + r);
    return require(r);
  });
  cache[abs] = mod.exports; return mod.exports;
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
  // walk every prop that holds elements (children, and slots like SubHeader's `right`)
  for (const v of Object.values(node.props)) if (v && typeof v === 'object') findAll(v, pred, out);
  return out;
}
const comp = (file, name) => load(path.join(DIR, file + '.tsx'))[name];

// sha256 of each Office render taken from 231f52a's files (before t-546), same harness and data.
// t-590 S8: WebhooksSection, OrgSection and TriggersTab (which renders both) re-pinned — the mode picker shows
// t(labelKey)/t(blurbKey) and the org hint t('orgSection.cloneNodeBlurb'), which the key-echo stub renders as
// the key; with those pointed back at the old English, all five old hashes match.
const OFFICE_SHA256 = {"SchedulesSection": "843e291e86c98782c148274bdce2c5131b41175fe4d5c3ec2b2ceeb99c104c9f", "ContextSection": "bb3ccbc97d8d435bdadc395095a0606f7084b0241f39f27d0d0b7e3138e60d83", "WebhooksSection": "d34497b07cadf3492bca733ee66c35a6e382c151dd1ad52509b64415dab804ec", "OrgSection": "aaa9eac4c213ad4b282ccda060389d2e0a113c795f2656a789d0b0979cf799cc", "TriggersTab": "6fadbf5fd4c43d9c6b2940040dda4a2d8c9ea6e326519c2edb9de0c31b7b3555"};

test('Office is byte-identical: each section and the Office tab render exactly what they did before t-546', async () => {
  skin = 'office';
  for (const [file, name] of [['SchedulesSection', 'SchedulesSection'], ['ContextSection', 'ContextSection'], ['WebhooksSection', 'WebhooksSection'], ['OrgSection', 'OrgSection'], ['TriggersTab', 'TriggersTab']]) {
    const m = mount(comp(file, name), { onSummary() {} });
    await settle(m);
    assert.equal(sha(html(m.tree)), OFFICE_SHA256[name], `${name}: its Office render moved`);
  }
});

async function pro() {
  skin = 'professional';
  const tab = mount(comp('TriggersTab', 'TriggersTab'), {});
  const screenEl = tab.tree;
  assert.equal(screenEl.type.name, 'AutomationsScreen', 'under Pro the tab IS the Automations screen');
  const s = mount(screenEl.type, screenEl.props);
  await settle(s);
  return s;
}
const kinds = (tree) => findAll(tree, (el) => el.props['data-automation-kind']).map((el) => el.props['data-automation-kind']);

test('Pro: one list of every kind, from the existing rows: 2 schedules + the context pair + 1 webhook + the organisation row', async () => {
  const s = await pro();
  assert.deepEqual(kinds(s.tree), ['scheduled', 'scheduled', 'context', 'context', 'webhooks', 'organisation']);
  // t-546 stage 3: every row is the compact line (icon, name, descriptor, stamp, on/off); the editors sit in the detail panel.
  const rowTypes = findAll(s.tree, (el) => el.props['data-automation-kind']).map((el) => findAll(el, (c) => typeof c.type === 'function' && c.type.name === 'AutomationRow')[0].props.line.icon);
  assert.deepEqual(rowTypes, ['clock', 'clock', 'activity', 'activity', 'web', 'workers'], 'one compact row per automation, with its kind icon');
  const bar = findAll(s.tree, (el) => el.props.role === 'tablist')[0];
  assert.deepEqual(findAll(bar, (el) => el.props['data-automation-filter']).map((el) => el.props['data-automation-filter']), ['all', 'scheduled', 'context', 'webhooks', 'organisation']);
  // t-546 stage 4: adding moved behind "New automation" (test/t546-stage4-history-new.test.cjs), so nothing sits under the list.
  assert.equal(findAll(s.tree, (el) => el.type && (el.type.name === 'AddScheduleForm' || el.type.name === 'AddWebhookButton')).length, 0);
});

test('Pro: each filter shows exactly its kind', async () => {
  const s = await pro();
  const tab = (key) => findAll(s.tree, (el) => el.props['data-automation-filter'] === key)[0];
  const expect = { scheduled: ['scheduled', 'scheduled'], context: ['context', 'context'], webhooks: ['webhooks'], organisation: ['organisation'] };
  for (const [key, want] of Object.entries(expect)) {
    tab(key).props.onClick(); s.render();
    assert.deepEqual(kinds(s.tree), want, key);
    assert.equal(findAll(s.tree, (el) => el.props['aria-selected'] === true)[0].props['data-automation-filter'], key);
  }
  tab('all').props.onClick(); s.render();
  assert.equal(kinds(s.tree).length, 6);
});

test('Pro: a row\'s toggle writes through the SAME path its Office section uses (saveMissions, the flipped mission)', async () => {
  const s = await pro();
  saved = [];
  const row = findAll(s.tree, (el) => el.props['data-automation-kind'] === 'scheduled')[0];
  const rowEl = findAll(row, (c) => typeof c.type === 'function' && c.type.name === 'AutomationRow')[0]; // stage 3: the compact line
  const r = mount(rowEl.type, rowEl.props);
  const toggle = findAll(r.tree, (el) => el.type && el.type.name === 'Toggle')[0];
  toggle.props.onClick();
  await settle(s);
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].map((m) => [m.id, m.enabled]), [['m1', false], ['m2', false]], 'm1 flipped off, m2 untouched');
});
