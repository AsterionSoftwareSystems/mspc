'use strict';

/* t-774: these two IPC wrappers answer a REPLY now and the caller reads it, so a stub
   that returns undefined breaks on `.then` — from inside a debounce timer, which
   surfaces as an uncaught exception that can be blamed on a neighbouring test. A stub
   has to keep the contract of the module it replaces. */

/**
 * t-546 stage 2 (Jim's plan §D.2): master-detail. The Pro list shows each
 * automation's EXISTING header line; selecting one puts that kind's EXISTING
 * editor, moved out of its row as it was, in ONE detail panel beside it. The
 * schedule editor there also exposes the mission's existing `autoCompact` field
 * (the 0.5.2 frame's "Compact full terminals when this fires"). Office keeps its
 * rows exactly as they were, open or closed.
 *
 * Same hook harness and data as test/t546-stage1-automations.test.cjs.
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
// t-590 S12: the key S12 introduced in these rows, mapped to the literal the pre-S12 source rendered (triggers/ui.tsx's
// INTERVAL_OPTS `label: 'weekly'`), so the pinned pre-t-546 hashes keep proving Office did not move. The S12 control
// below turns the map off and shows the plain key echo would not reproduce them.
const OLD_WORDS = { 'triggersUi.weekly': 'weekly' };
let oldWords = true;
const STUBS = { react: REACT, 'react-i18next': { useTranslation: () => ({ t: (k, o) => (oldWords && k in OLD_WORDS ? OLD_WORDS[k] : o ? k + JSON.stringify(o) : k) }) }, '@/store/store': { useStore, triggerHistoryVisible: (st) => st.webhookTriggers.length > 0 || st.orgTrigger.hasApiKey },
  '../ProPageHeader': { ProPageHeader: (p) => React.createElement('div', Object.fromEntries(Object.entries(p).filter(([k]) => k.startsWith('data-'))), p.title, p.subtitle, p.children) }, // t-582: AutomationsScreen's new local import
  '../PixelButton': { PixelButton: passthrough('button') }, '../Icon': { Icon: (p) => React.createElement('i', { 'data-icon': p.name }) }, '@/i18n/useDirection': { useRtl: () => false }, '@/design/skin': { useAppSkin: () => skin },
  './api': { getContextTrigger: async () => CTX, // t-774: the real `setContextTrigger` is async and answers `{ ok, config }` — the
    // caller reads that reply now, so a stub returning `undefined` blew up on `.then`.
    // A stub that does not keep its module's contract is a weakened harness, not a
    // passing test.
    async setContextTrigger(c) { calls.push(['setContextTrigger', c]); return { ok: true, config: c }; }, listWebhooks: async () => HOOKS, saveWebhooks: async (l) => l, deleteWebhook: async (id) => { calls.push(['deleteWebhook', id]); return HOOKS; },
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


// sha256 of each Office section's FIRST ROW, OPENED, taken from 231f52a's files (before t-546).
const OFFICE_OPEN_SHA256 = {
  SchedulesSection: 'c12c37e524054f2476800830bb5744d9a931fbe83d8790d29c464e040562709d',
  ContextSection: '048e34edaba1e4c29ad37a757e2961a7839deb918a197ae5a97dbbd8dc3f79b2',
  // t-590 S8: re-pinned — the mode picker renders t(labelKey)/t(blurbKey), which the stub echoes as the key.
  // t-787 R2c: re-pinned again, and this one is a DELIBERATE markup change, not drift. Main no
  // longer hands a stored webhook secret to the renderer, so an opened row with no
  // just-minted secret shows `webhooksSection.secretStored` where it used to show an input
  // bound to `hook.secret` plus reveal/copy buttons. The old hash described a row that
  // displayed a value this process can no longer have.
  WebhooksSection: 'b1eb300a89332801d119207a80045599b823f558b6c858bce7555552faf008ea'
};

test('Office rows are unchanged OPEN too: the editors moved out of them render exactly as before', async () => {
  skin = 'office';
  for (const name of Object.keys(OFFICE_OPEN_SHA256)) {
    const m = mount(comp(name, name), { onSummary() {} });
    await settle(m);
    const rowEl = findAll(m.tree, (el) => typeof el.type === 'function' && ['MissionRow', 'ContextRuleCard', 'WebhookRow'].includes(el.type.name))[0];
    let row = mount(rowEl.type, rowEl.props);
    if (rowEl.type.name === 'ContextRuleCard') { const inner = findAll(row.tree, (el) => typeof el.type === 'function' && el.type.name === 'RuleCard')[0]; row = mount(inner.type, inner.props); }
    const opener = findAll(row.tree, (el) => typeof el.props.onToggleOpen === 'function' || (typeof el.props.onToggle === 'function' && 'open' in el.props))[0];
    (opener.props.onToggleOpen || opener.props.onToggle)(); row.render();
    assert.equal(sha(html(row.tree)), OFFICE_OPEN_SHA256[name], `${name}: its opened row moved`);
    assert.doesNotMatch(html(row.tree), /schedulesSection\.autoCompact/, 'Office never shows the autoCompact box');
  }
});

test('t-590 S12 control: without the old-words map the Schedules row does not reproduce its pinned hash', async () => {
  skin = 'office'; oldWords = false;
  try {
    const m = mount(comp('SchedulesSection', 'SchedulesSection'), { onSummary() {} });
    await settle(m);
    const rowEl = findAll(m.tree, (el) => typeof el.type === 'function' && el.type.name === 'MissionRow')[0];
    const row = mount(rowEl.type, rowEl.props);
    const opener = findAll(row.tree, (el) => typeof el.props.onToggleOpen === 'function' || (typeof el.props.onToggle === 'function' && 'open' in el.props))[0];
    (opener.props.onToggleOpen || opener.props.onToggle)(); row.render();
    assert.notEqual(sha(html(row.tree)), OFFICE_OPEN_SHA256.SchedulesSection);
  } finally { oldWords = true; }
});

async function pro() {
  skin = 'professional';
  const tab = mount(comp('TriggersTab', 'TriggersTab'), {});
  const s = mount(tab.tree.type, tab.tree.props);
  await settle(s);
  return s;
}
const detail = (tree) => findAll(tree, (el) => 'data-automation-detail' in el.props)[0];
const editorIn = (tree) => findAll(detail(tree), (el) => typeof el.type === 'function')[0];
const selectRow = (s, key) => { const row = findAll(s.tree, (el) => el.props['data-automation-key'] === key)[0]; findAll(row, (c) => typeof c.type === 'function' && c.type.name === 'AutomationRow')[0].props.onSelect(); s.render(); }; // stage 3: the compact line's select

test('master-detail: the first row is selected by default and its EXISTING editor is in the one detail panel', async () => {
  const s = await pro();
  assert.equal(detail(s.tree).props['data-automation-detail'], 'scheduled:m1');
  const ed = editorIn(s.tree);
  assert.equal(ed.type.name, 'MissionEditor');
  assert.equal(ed.props.mission.id, 'm1');
  assert.equal(ed.props.showAutoCompact, true, 'the Pro schedule editor exposes autoCompact');
  assert.deepEqual(findAll(s.tree, (el) => el.props['aria-selected'] === true && el.props['data-automation-key']).map((el) => el.props['data-automation-key']), ['scheduled:m1'], 'exactly one row carries the selection');
});

test('selecting a row swaps in that kind\'s editor: context (with the clear caution), webhook, organisation', async () => {
  const s = await pro();
  selectRow(s, 'context:clear');
  assert.equal(detail(s.tree).props['data-automation-detail'], 'context:clear');
  const d = detail(s.tree);
  assert.ok(findAll(d, (el) => typeof el.type === 'function' && el.type.name === 'RuleEditor').length === 1);
  assert.ok(findAll(d, (el) => typeof el.type === 'function' && el.type.name === 'Callout').length === 1, 'the clear rule keeps its caution');
  assert.equal(findAll(d, (el) => el.props && el.props.tone === 'danger').length, 0, 'the fixed pair has no delete');
  selectRow(s, 'webhooks:wh1');
  assert.equal(editorIn(s.tree).type.name, 'WebhookEditor');
  selectRow(s, 'organisation');
  assert.equal(editorIn(s.tree).type.name, 'OrgSection');
});

test('the panel writes through the SAME calls the Office rows use', async () => {
  const s = await pro();
  // a schedule: the editor's save → saveMissions with the edited mission
  saved = [];
  let ed = editorIn(s.tree); let e = mount(ed.type, ed.props);
  findAll(e.tree, (el) => el.type === 'input' && el.props.value === 'Hourly ops standup')[0].props.onChange({ target: { value: 'Hourly standup' } }); e.render();
  findAll(e.tree, (el) => el.props && el.props.variant === 'primary')[0].props.onClick();
  await settle(s);
  assert.equal(saved.at(-1).find((m) => m.id === 'm1').label, 'Hourly standup');
  // a context rule: a field change → setContextTrigger (debounced, as in Office)
  calls.length = 0;
  selectRow(s, 'context:compact');
  const rule = findAll(detail(s.tree), (el) => typeof el.type === 'function' && el.type.name === 'RuleEditor')[0];
  rule.props.onPatch({ minContextPct: 50 });
  await new Promise((r) => setTimeout(r, 450));
  assert.equal(calls.filter((c) => c[0] === 'setContextTrigger').at(-1)[1].compact.minContextPct, 50);
  // a webhook: delete asks first, then deleteWebhook
  selectRow(s, 'webhooks:wh1');
  ed = editorIn(s.tree); e = mount(ed.type, ed.props);
  const danger = () => findAll(e.tree, (el) => el.props && el.props.tone === 'danger');
  danger()[0].props.onClick(); e.render();
  assert.equal(calls.filter((c) => c[0] === 'deleteWebhook').length, 0, 'the first click only asks');
  danger()[0].props.onClick();
  await settle(s);
  assert.deepEqual(calls.filter((c) => c[0] === 'deleteWebhook').map((c) => c[1]), ['wh1']);
  // the organisation row's on/off → setOrgTrigger
  const orgRow = findAll(s.tree, (el) => el.props['data-automation-key'] === 'organisation')[0];
  findAll(orgRow, (el) => typeof el.type === 'function' && el.type.name === 'AutomationRow')[0].props.line.onToggle(); // stage 3: the compact line's on/off
  assert.equal(calls.filter((c) => c[0] === 'setOrgTrigger').at(-1)[1].enabled, true);
});

test('autoCompact: the Pro box shows the mission\'s field and writes it on the spot', async () => {
  const s = await pro();
  saved = [];
  const ed = editorIn(s.tree); const e = mount(ed.type, ed.props);
  const box = findAll(e.tree, (el) => el.type === 'input' && el.props.type === 'checkbox')[0];
  assert.equal(box.props.checked, false, 'm1 has no autoCompact yet');
  box.props.onChange({ target: { checked: true } });
  await settle(s);
  assert.equal(saved.at(-1).find((m) => m.id === 'm1').autoCompact, true);
});
