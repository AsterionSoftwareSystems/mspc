'use strict';

/* t-774: these two IPC wrappers answer a REPLY now and the caller reads it, so a stub
   that returns undefined breaks on `.then` — from inside a debounce timer, which
   surfaces as an uncaught exception that can be blamed on a neighbouring test. A stub
   has to keep the contract of the module it replaces. */

/**
 * t-546 stage 4 (Jim's plan §D.4): "History" opens the EXISTING trigger history
 * (Command Center's own tab, which exists only once a webhook or an organisation key
 * does, so History shows only then), and "New automation" offers ONLY the kinds that
 * can be created, Scheduled (today's add-schedule form) and Webhook (today's
 * add-webhook). The context pair is fixed and the organisation setting a singleton,
 * so neither is offered. No new IPC.
 *
 * Same hook harness and data as the stage 1-3 tests.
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
const ORG = { enabled: false, apiKey: '', mode: 'strict' };
const STATE = { agents: [{ id: 'god', name: 'Michael', isGod: true }, { id: 'pam', name: 'Pam' }], webhookTriggers: HOOKS, orgTrigger: ORG, setWebhookTriggers() {}, setOrgTrigger() {},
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
const STUBS = { react: REACT, 'react-i18next': { useTranslation: () => ({ t: (k, o) => (o ? k + JSON.stringify(o) : k) }) }, '@/store/store': { useStore, triggerHistoryVisible: (st) => st.webhookTriggers.length > 0 || st.orgTrigger.apiKey.trim() !== '' },
  '../ProPageHeader': { ProPageHeader: (p) => React.createElement('div', Object.fromEntries(Object.entries(p).filter(([k]) => k.startsWith('data-'))), p.title, p.subtitle, p.children) }, // t-582: AutomationsScreen's new local import
  '../PixelButton': { PixelButton: passthrough('button') }, '../Icon': { Icon: (p) => React.createElement('i', { 'data-icon': p.name }) }, '@/i18n/useDirection': { useRtl: () => false }, '@/design/skin': { useAppSkin: () => skin },
  './api': { getContextTrigger: async () => CTX, async setContextTrigger(c) { calls.push(['setContextTrigger', c]); return { ok: true, config: c }; }, listWebhooks: async () => HOOKS, saveWebhooks: async (l) => { calls.push(['saveWebhooks', l]); return l; }, deleteWebhook: async (id) => { calls.push(['deleteWebhook', id]); return HOOKS; },
    webhooksStatus: async () => ({ running: true, endpoints: [{ id: 'wh1', url: 'https://x/wh1' }] }), generateWebhookSecret: async () => 's',
    newWebhook: (s, i) => ({ id: 'n' + i, name: '', secret: s, enabled: false, mode: 'strict', schema: '{}', createdAt: 0 }), getOrgTrigger: async () => ORG, setOrgTrigger(c) { calls.push(['setOrgTrigger', c]); } },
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




let requested = [];
STATE.requestCommandCenterTab = (tab) => requested.push(tab);
// A store that really takes the webhook list back, so a new endpoint shows up and can be selected.
STATE.setWebhookTriggers = (l) => { STATE.webhookTriggers = l; };

async function pro() {
  skin = 'professional';
  const tab = mount(comp('TriggersTab', 'TriggersTab'), {});
  const s = mount(tab.tree.type, tab.tree.props);
  await settle(s);
  return s;
}
const buttons = (tree, label) => findAll(tree, (el) => el.props && el.props['data-stub'] === undefined && el.type && el.type.name === 'PixelButton' || (el.type === 'button' && false)).filter((b) => [].concat(b.props.children).includes(label));
const pixel = (tree, label) => findAll(tree, (el) => typeof el.type === 'function' && el.props && [].concat(el.props.children).includes(label));
const detail = (tree) => findAll(tree, (el) => 'data-automation-detail' in el.props)[0];

test('History shows only while the trigger history exists, and opens Command Center\'s EXISTING tab', async () => {
  let s = await pro();
  const history = pixel(s.tree, 'commandCenter.tabs.history');
  assert.equal(history.length, 1, 'a webhook exists, so the history exists');
  requested = [];
  history[0].props.onClick();
  assert.deepEqual(requested, ['trigger-history'], 'the same tab the rail opens: no new view, no new IPC');
  // No webhook anywhere (the mirror AND disk, which the section seeds an empty mirror from)
  // and no organisation key → no history tab, so no History.
  const keep = STATE.webhookTriggers, keepList = STUBS['./api'].listWebhooks;
  STATE.webhookTriggers = [];
  STUBS['./api'].listWebhooks = async () => [];
  try { s = await pro(); assert.equal(pixel(s.tree, 'commandCenter.tabs.history').length, 0); }
  finally { STATE.webhookTriggers = keep; STUBS['./api'].listWebhooks = keepList; }
});

test('"New automation" offers exactly Scheduled and Webhook, never Context or Organisation; nothing sits under the list', async () => {
  const s = await pro();
  assert.equal(findAll(s.tree, (el) => el.props && el.props['data-new-automation'] !== undefined).length, 0, 'closed until pressed');
  pixel(s.tree, 'triggersTab.newAutomation')[0].props.onClick(); s.render();
  const kinds = findAll(s.tree, (el) => el.props && el.props['data-new-kind']).map((el) => el.props['data-new-kind']);
  assert.deepEqual(kinds, ['scheduled', 'webhooks']);
  assert.equal(findAll(s.tree, (el) => typeof el.type === 'function' && (el.type.name === 'AddScheduleForm' || el.type.name === 'AddWebhookButton')).length, 0, 'the adders moved behind New automation');
});

test('New automation → Scheduled: today\'s add-schedule form, already open, in the detail panel; adding saves through saveMissions', async () => {
  const s = await pro();
  saved = [];
  pixel(s.tree, 'triggersTab.newAutomation')[0].props.onClick(); s.render();
  findAll(s.tree, (el) => el.props && el.props['data-new-kind'] === 'scheduled')[0].props.onClick(); s.render();
  assert.equal(detail(s.tree).props['data-automation-detail'], 'new:scheduled');
  const formEl = findAll(detail(s.tree), (el) => typeof el.type === 'function' && el.type.name === 'AddScheduleForm')[0];
  assert.equal(formEl.props.startAdding, true);
  const f = mount(formEl.type, formEl.props);
  const inputs = () => findAll(f.tree, (el) => el.type === 'input' || el.type === 'textarea');
  inputs()[0].props.onChange({ target: { value: 'Nightly digest' } }); f.render();
  inputs().at(-1).props.onChange({ target: { value: 'Summarise the day.' } }); f.render();
  findAll(f.tree, (el) => el.props && el.props.variant === 'primary')[0].props.onClick();
  await settle(s);
  assert.ok(saved.at(-1).some((m) => m.label === 'Nightly digest' && m.body === 'Summarise the day.'), 'the same saveMissions the Office form uses');
  assert.notEqual(detail(s.tree).props['data-automation-detail'], 'new:scheduled', 'done: the panel goes back to the selection');
});

test('New automation → Webhook: today\'s add-webhook (saveWebhooks with a new, switched-off endpoint), then that endpoint is selected', async () => {
  const s = await pro();
  calls.length = 0;
  const keep = STATE.webhookTriggers;
  try {
    pixel(s.tree, 'triggersTab.newAutomation')[0].props.onClick(); s.render();
    findAll(s.tree, (el) => el.props && el.props['data-new-kind'] === 'webhooks')[0].props.onClick();
    await settle(s);
    const last = calls.filter((c) => c[0] === 'saveWebhooks').at(-1)[1];
    assert.equal(last.length, 2, 'one endpoint added to the existing one');
    assert.equal(last[1].enabled, false, 'a new endpoint starts switched off, as today');
    assert.equal(detail(s.tree).props['data-automation-detail'], 'webhooks:n1', 'the new endpoint is selected, its editor in the panel');
  } finally { STATE.webhookTriggers = keep; }
});
