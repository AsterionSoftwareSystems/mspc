'use strict';

/* t-774: these two IPC wrappers answer a REPLY now and the caller reads it, so a stub
   that returns undefined breaks on `.then` — from inside a debounce timer, which
   surfaces as an uncaught exception that can be blamed on a neighbouring test. A stub
   has to keep the contract of the module it replaces. */

/**
 * t-546 stage 3 (Jim's plan §D.3): each Pro Automations row is the 0.5.2 compact line
 * (kind icon, name, ONE descriptor, a last-fired stamp where one exists, the on/off),
 * and every part of it comes from a field the automation really has. Nothing is
 * invented: context, webhooks and the organisation record no fire time, so they show
 * no stamp; there is no "sends to" except on a schedule. Each row's on/off writes
 * through its own kind's persist path, as the Office row's does.
 *
 * Same hook harness and data as the stage 1 / 2 tests. The translator stub returns
 * the key plus its params, so a descriptor part reads exactly which field fed it.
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
const calls = [];
let skin = 'office';
global.window = { cth: { listMissions: async () => MISSIONS, onMissionsUpdated: () => () => {}, saveMissions: async (l) => { saved.push(l); return { ok: true, missions: l }; },
  getConfig: async () => ({ slackEnabled: false }), copyToClipboard: async () => {} } };
const passthrough = (tag) => (p) => React.createElement(tag, { 'data-stub': tag, disabled: p.disabled }, p.children ?? null);
const STUBS = { react: REACT, 'react-i18next': { useTranslation: () => ({ t: (k, o) => (o ? k + JSON.stringify(o) : k) }) }, '@/store/store': { useStore, triggerHistoryVisible: (st) => st.webhookTriggers.length > 0 || st.orgTrigger.hasApiKey },
  '../ProPageHeader': { ProPageHeader: (p) => React.createElement('div', Object.fromEntries(Object.entries(p).filter(([k]) => k.startsWith('data-'))), p.title, p.subtitle, p.children) }, // t-582: AutomationsScreen's new local import
  '../PixelButton': { PixelButton: passthrough('button') }, '../Icon': { Icon: (p) => React.createElement('i', { 'data-icon': p.name }) }, '@/i18n/useDirection': { useRtl: () => false }, '@/design/skin': { useAppSkin: () => skin },
  './api': { getContextTrigger: async () => CTX, async setContextTrigger(c) { calls.push(['setContextTrigger', c]); return { ok: true, config: c }; }, listWebhooks: async () => HOOKS, saveWebhooks: async (l) => { calls.push(['saveWebhooks', l]); return l; }, deleteWebhook: async (id) => { calls.push(['deleteWebhook', id]); return HOOKS; },
    webhooksStatus: async () => ({ running: true, endpoints: [{ id: 'wh1', url: 'https://x/wh1' }] }), generateWebhookSecret: async () => 's',
    newWebhook: (s, i) => ({ id: 'n' + i, name: '', secret: s, enabled: false, mode: 'strict', schema: '{}', createdAt: 0 }), getOrgTrigger: async () => ORG,
    // t-774's lesson, applied to this door: api.ts:setOrgTrigger now answers
    // Promise<OrgTriggerView|null> and useOrgTrigger.apply() reads that reply with .then,
    // so a sync-void stub blew up on `.then`. A stub that does not keep its module's
    // contract is a weakened harness, not a passing test.
    async setOrgTrigger(c) { calls.push(['setOrgTrigger', c]); return { ...ORG, ...c, hasApiKey: 'apiKey' in c ? c.apiKey.trim() !== '' : ORG.hasApiKey }; } },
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



async function pro() {
  skin = 'professional';
  const tab = mount(comp('TriggersTab', 'TriggersTab'), {});
  const s = mount(tab.tree.type, tab.tree.props);
  await settle(s);
  return s;
}
const lines = (tree) => Object.fromEntries(findAll(tree, (el) => el.props['data-automation-key']).map((row) => [row.props['data-automation-key'], findAll(row, (c) => typeof c.type === 'function' && c.type.name === 'AutomationRow')[0].props.line]));
const fmtInterval = comp('ui', 'fmtInterval');
const modeLabel = (mode) => STUBS['@shared/triggers'].TRIGGER_MODES.find((m) => m.value === mode).labelKey; // t-590: the stub t returns the key

test('every descriptor part is exactly what the automation\'s own fields give (nothing invented)', async () => {
  const L = lines((await pro()).tree);
  assert.deepEqual(L['scheduled:m1'].descriptor, ['triggersTab.filterScheduled', `triggersTab.descEvery${JSON.stringify({ interval: fmtInterval(3600000) })}`, 'Michael'], 'kind · every <intervalMs> · <to>');
  assert.deepEqual(L['scheduled:m2'].descriptor, ['triggersTab.filterScheduled', 'schedulesSection.beat', 'Pam'], 'the heartbeat keeps its own cadence word');
  assert.deepEqual(L['context:compact'].descriptor, ['triggersTab.filterContext', `triggersTab.descChecksEvery${JSON.stringify({ interval: fmtInterval(2400000) })}`, `triggersTab.descFromPct${JSON.stringify({ pct: 35, large: 30 })}`]);
  assert.deepEqual(L['webhooks:wh1'].descriptor, ['triggersTab.filterWebhooks', modeLabel('strict'), 'webhooksSection.reachable']);
  assert.deepEqual(L['organisation'].descriptor, ['triggersTab.filterOrganisation', 'orgSection.noKey', modeLabel('strict')]);
  assert.equal(L['scheduled:m1'].name, 'Hourly ops standup');
  assert.equal(L['webhooks:wh1'].name, 'CI');
});

test('the descriptor FOLLOWS the fields: change them and it changes (not a hard-coded line)', async () => {
  const keep = { i: MISSIONS[0].intervalMs, to: MISSIONS[0].to, pct: CTX.compact.minContextPct, key: ORG.hasApiKey };
  MISSIONS[0].intervalMs = 7200000; MISSIONS[0].to = 'pam'; CTX.compact.minContextPct = 60; ORG.hasApiKey = true;
  try {
    const L = lines((await pro()).tree);
    assert.equal(L['scheduled:m1'].descriptor[1], `triggersTab.descEvery${JSON.stringify({ interval: fmtInterval(7200000) })}`);
    assert.equal(L['scheduled:m1'].descriptor[2], 'Pam');
    assert.match(L['context:compact'].descriptor[2], /"pct":60/);
    assert.deepEqual(L['organisation'].descriptor, ['triggersTab.filterOrganisation', modeLabel('strict')], 'with a key there is no "no key"');
  } finally { MISSIONS[0].intervalMs = keep.i; MISSIONS[0].to = keep.to; CTX.compact.minContextPct = keep.pct; ORG.hasApiKey = keep.key; }
});

test('a stamp only where a fire time exists: schedules; context, webhooks and the organisation show none', async () => {
  const L = lines((await pro()).tree);
  assert.equal(L['scheduled:m1'].stamp, 'schedulesSection.notFired', 'm1 has never fired, and says so with the existing copy');
  for (const k of ['context:compact', 'context:clear', 'webhooks:wh1', 'organisation']) assert.equal(L[k].stamp, undefined, `${k}: no made-up stamp`);
  MISSIONS[0].lastFiredAt = Date.now() - 45 * 60000;
  try { assert.match(lines((await pro()).tree)['scheduled:m1'].stamp, /^schedulesSection\.fired\{"time":"schedulesSection\.ago/); }
  finally { MISSIONS[0].lastFiredAt = 0; }
});

test('each row\'s on/off writes through ITS kind\'s own persist path', async () => {
  const s = await pro();
  saved = []; calls.length = 0;
  let L = lines(s.tree);
  L['scheduled:m1'].onToggle(); await settle(s);
  assert.equal(saved.at(-1).find((m) => m.id === 'm1').enabled, false, 'schedule → saveMissions');
  L = lines(s.tree); L['context:clear'].onToggle();
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(calls.filter((c) => c[0] === 'setContextTrigger').at(-1)[1].clear.enabled, true, 'context → setContextTrigger (debounced)');
  L = lines(s.tree); L['webhooks:wh1'].onToggle(); await settle(s);
  assert.equal(calls.filter((c) => c[0] === 'saveWebhooks').at(-1)[1][0].enabled, false, 'webhook → saveWebhooks');
  L = lines(s.tree); L['organisation'].onToggle();
  assert.equal(calls.filter((c) => c[0] === 'setOrgTrigger').at(-1)[1].enabled, true, 'organisation → setOrgTrigger');
});
