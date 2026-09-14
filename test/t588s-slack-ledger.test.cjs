'use strict';

/**
 * t-588s S1 (Slack messages in the trigger ledger, gated like a webhook) and t-588v
 * (Dwight: a failed Approve must never read as approved).
 *
 * Held here, each for real:
 *   - main/triggerHistory.ts on a temp userData dir (electron's `app` stubbed): a 'slack'
 *     row round-trips with only its ledger fields, a malformed slack row is dropped, and
 *     the cap is PER SOURCE;
 *   - main/slackHistory.ts with the REAL redactSecrets: the gate by mode, the default mode
 *     (allow-all, god's Q1), outbound pairing by thread_ts, the replay an Approve sends;
 *   - main/triggerDecide.ts: every decide outcome, the t-588v failures included;
 *   - slack-trigger.cjs: the sender's user id comes through;
 *   - main/index.ts wiring, read from source: one Slack emitter, the gate's inputs, the
 *     three post sites, decide through decideHeld;
 *   - the REAL TriggerHistoryTab under Dwight's t-588h harness (copied): null, { ok: false }
 *     or a different verdict each roll the optimistic verdict back; Slack is its own section (S2);
 *   - S2: the visibility rule, Settings' mode picker and the new words in all four locales.
 * NOT PROVEN here: a live Slack workspace, Electron's IPC itself, the S2 UI.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const i18next = require('i18next');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');
const USERDATA = fs.mkdtempSync(path.join(os.tmpdir(), 't588s-'));
process.on('exit', () => fs.rmSync(USERDATA, { recursive: true, force: true }));
// triggerHistory.ts keeps its file under app.getPath('userData'): point it at a temp dir.
require.cache[require.resolve('electron')] = {
  id: 'electron', filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => USERDATA } }
};

const TH = loadTs('src/main/triggerHistory.ts');
const SH = loadTs('src/main/slackHistory.ts');
const TD = loadTs('src/main/triggerDecide.ts');
const { redactSecrets } = loadTs('src/main/hive.ts');
const { TRIGGER_HISTORY_LIMIT } = loadTs('src/shared/triggers.ts');

const FILE = path.join(USERDATA, 'trigger-history.json');
const reset = (rows) => { fs.rmSync(FILE, { force: true }); if (rows) fs.writeFileSync(FILE, JSON.stringify(rows)); };
const onDisk = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
const DEPS = { append: TH.appendTriggerHistory, redact: redactSecrets };
const MSG = (over = {}) => ({ text: 'please deploy the site', channel: 'C1', ts: '100.2', thread_ts: '100.1', user: 'U9', ...over });

/* ─────────────────────────── the ledger + the gate ─────────────────────────── */

test('t588s: an allowed Slack message is ONE slack row with its thread coordinates, and may go to god now', () => {
  reset();
  const { entry, dispatch } = SH.recordSlackInbound(MSG({ files: [{ path: '/tmp/a.png', name: 'a.png', mimetype: 'image/png' }] }), 'allow-all', DEPS);
  assert.equal(dispatch, true);
  const rows = TH.listTriggerHistory();
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.id, entry.id);
  assert.deepEqual(
    { source: row.source, sourceId: row.sourceId, direction: row.direction, peer: row.peer, decision: row.decision, correlationId: row.correlationId, body: row.body },
    { source: 'slack', sourceId: 'C1', direction: 'inbound', peer: 'U9', decision: 'auto-allowed', correlationId: '100.1', body: 'please deploy the site' }
  );
  assert.deepEqual(row.slack, { channel: 'C1', thread_ts: '100.1', ts: '100.2', files: [{ path: '/tmp/a.png', name: 'a.png', mimetype: 'image/png' }] });
});

test("t588s: the default mode is allow-all (god's Q1: no silent change); anything unknown falls back to it", () => {
  assert.equal(SH.DEFAULT_SLACK_MODE, 'allow-all');
  for (const v of [undefined, null, '', 'bogus', 3]) assert.equal(SH.slackModeOf(v), 'allow-all', String(v));
  for (const v of ['strict', 'allow-all', 'communication-only']) assert.equal(SH.slackModeOf(v), v);
});

test('t588s: strict holds every message (pending, not dispatched); communication-only holds exactly the directives', () => {
  reset();
  const held = SH.recordSlackInbound(MSG(), 'strict', DEPS);
  assert.equal(held.dispatch, false, 'strict: nothing goes to god');
  assert.equal(TH.listTriggerHistory()[0].decision, 'pending');
  for (const text of ['please deploy the site now', 'thanks, all good here', 'what is the status?']) {
    const r = SH.recordSlackInbound(MSG({ text }), 'communication-only', DEPS);
    assert.equal(r.dispatch, r.entry.kind === 'communication', text);
    assert.equal(r.entry.decision, r.dispatch ? 'auto-allowed' : 'pending', text);
  }
});

test('t588s: secrets in a Slack message never reach the ledger file — body and title go through the real redactSecrets', () => {
  reset();
  const tok = 'xoxb-1234567890-abcdefghijkl';
  const key = 'sk-ant-abc123def456ghi789jklmno';
  SH.recordSlackInbound(MSG({ text: `use ${tok} and ${key} please` }), 'strict', DEPS);
  SH.recordSlackOutbound({ channel: 'C1', thread_ts: '100.1', text: `done with ${key}` }, DEPS);
  const disk = fs.readFileSync(FILE, 'utf8');
  assert.ok(!disk.includes(tok) && !disk.includes(key), disk);
  const [out, inb] = TH.listTriggerHistory();
  assert.match(inb.body, /\[redacted\]/);
  assert.match(inb.title, /\[redacted\]/);
  assert.match(out.body, /\[redacted\]/);
});

test('t588s: the ledger keeps a well-formed slack row and drops one without its thread (webhook rows untouched)', () => {
  const base = { sourceId: 'C1', sourceName: '#C1', direction: 'inbound', peer: 'U9', body: 'b', kind: 'communication', at: 1 };
  reset([
    { ...base, id: 'ok', source: 'slack', slack: { channel: 'C1', thread_ts: '1.1' } },
    { ...base, id: 'no-thread', source: 'slack', slack: { channel: 'C1' } },
    { ...base, id: 'no-ref', source: 'slack' },
    { ...base, id: 'wh', source: 'webhook' },
    { ...base, id: 'alien', source: 'email' }
  ]);
  assert.deepEqual(TH.listTriggerHistory().map((e) => e.id), ['ok', 'wh']);
});

test('t588s: a slack row is persisted field by field — nothing the caller attached beyond the ledger fields; webhook rows get no slack key', () => {
  reset();
  TH.appendTriggerHistory({
    source: 'slack', sourceId: 'C1', sourceName: '#C1', direction: 'inbound', peer: 'U9', body: 'b', kind: 'communication',
    secret: 'S3CRET',
    slack: { channel: 'C1', thread_ts: '1.1', token: 'T0KEN', files: [{ path: '/p', name: 'n', mimetype: 'm', url_private: 'https://files.slack.com/u' }] }
  });
  const disk = fs.readFileSync(FILE, 'utf8');
  for (const leak of ['S3CRET', 'T0KEN', 'url_private', 'files.slack.com']) assert.ok(!disk.includes(leak), leak);
  assert.deepEqual(onDisk()[0].slack, { channel: 'C1', thread_ts: '1.1', files: [{ path: '/p', name: 'n', mimetype: 'm' }] });
  TH.appendTriggerHistory({ source: 'webhook', sourceId: 'wh', sourceName: 'Stripe', direction: 'inbound', peer: 'api', body: 'x', kind: 'directive' });
  assert.equal('slack' in onDisk()[0], false);
});

test("t588s: the cap is PER SOURCE — a busy Slack channel cannot push a webhook's held row out of the ledger", () => {
  const rows = [];
  for (let i = 0; i < TRIGGER_HISTORY_LIMIT; i++) {
    rows.push({ id: `s${i}`, source: 'slack', sourceId: 'C1', sourceName: '#C1', direction: 'inbound', peer: 'U9', body: 'x', kind: 'communication', decision: 'auto-allowed', at: 10_000 - i, slack: { channel: 'C1', thread_ts: '1.1' } });
  }
  rows.push({ id: 'held', source: 'webhook', sourceId: 'wh', sourceName: 'Stripe', direction: 'inbound', peer: 'api', body: 'y', kind: 'directive', decision: 'pending', at: 1 });
  reset(rows);
  const fresh = SH.recordSlackInbound(MSG(), 'allow-all', DEPS).entry;
  const all = TH.listTriggerHistory();
  assert.ok(all.some((e) => e.id === 'held'), "the webhook's held row survives");
  assert.equal(all.filter((e) => e.source === 'slack').length, TRIGGER_HISTORY_LIMIT, 'slack keeps its own cap');
  assert.equal(all[0].id, fresh.id, 'the new row comes first');
  assert.ok(!all.some((e) => e.id === `s${TRIGGER_HISTORY_LIMIT - 1}`), "what went is slack's own oldest");
});

test('t588s: a post into the thread is an outbound row paired by thread_ts; Approve replays the held inbound as it came', () => {
  reset();
  const held = SH.recordSlackInbound(MSG({ files: [{ path: '/tmp/a.png', name: 'a.png', mimetype: 'image/png' }] }), 'strict', DEPS).entry;
  const out = SH.recordSlackOutbound({ channel: 'C1', thread_ts: '100.1', text: 'on it' }, DEPS);
  assert.equal(out.direction, 'outbound');
  assert.equal(out.correlationId, held.correlationId, 'the tab groups them into one exchange');
  assert.equal(out.decision, undefined);
  assert.deepEqual(SH.slackReplayOf(held), { text: 'please deploy the site', channel: 'C1', thread_ts: '100.1', ts: '100.2', files: [{ path: '/tmp/a.png', name: 'a.png', mimetype: 'image/png' }] });
  assert.equal(SH.slackReplayOf(out), null, 'an outbound row is never replayed');
  assert.equal(SH.slackReplayOf({ ...held, source: 'webhook' }), null, 'nor a webhook row');
});

/* ──────────────────────────────── decide (t-588v) ──────────────────────────── */

function ledger(rows) {
  const L = { rows: rows.map((r) => ({ ...r })), notified: 0, released: [] };
  L.deps = (release = () => ({ taskId: 't-1' }), update) => ({
    find: (id) => L.rows.find((r) => r.id === id),
    update: update || ((id, patch) => { const r = L.rows.find((x) => x.id === id); if (!r) return null; Object.assign(r, patch); return { ...r }; }),
    release: (e) => { L.released.push(e.id); return release(e); },
    notify: () => { L.notified++; }
  });
  return L;
}
const HELD = { id: 'h', source: 'slack', direction: 'inbound', decision: 'pending', body: 'b', slack: { channel: 'C1', thread_ts: '1.1' } };

test('t588v: decideHeld — the id gone, or nothing dispatched, is an explicit { ok: false } and the tab is told to re-read', () => {
  const L = ledger([HELD]);
  assert.deepEqual(TD.decideHeld('nope', 'approved', L.deps()), { ok: false, error: TD.DECIDE_GONE });
  assert.equal(L.notified, 1);
  assert.deepEqual(TD.decideHeld('h', 'approved', L.deps(() => false)), { ok: false, error: TD.DECIDE_NOT_DISPATCHED });
  assert.equal(L.rows[0].decision, 'pending', 'still held, so it can be approved again');
  assert.equal(L.notified, 2);
});

test('t588v: decideHeld — approve releases ONCE and answers the approved row; reject releases nothing; a decided row is a no-op', () => {
  const L = ledger([HELD, { ...HELD, id: 'r' }]);
  const ok = TD.decideHeld('h', 'approved', L.deps());
  assert.equal(ok.decision, 'approved');
  assert.equal(ok.taskId, 't-1');
  assert.deepEqual(L.released, ['h']);
  assert.equal(TD.decideHeld('h', 'approved', L.deps()).decision, 'approved');
  assert.deepEqual(L.released, ['h'], 'a double-click never dispatches twice');
  assert.equal(TD.decideHeld('r', 'rejected', L.deps()).decision, 'rejected');
  assert.deepEqual(L.released, ['h'], 'reject dispatches nothing');
  assert.equal(TD.decideHeld('r', 'approved', L.deps()).decision, 'rejected', 'decided stays decided');
  const gone = ledger([HELD]);
  assert.equal(TD.decideHeld('h', 'approved', gone.deps(undefined, () => null)).decision, 'approved', 'dispatched, then aged out of the ledger: it DID go');
});

/* ─────────────────────────────── slack-trigger.cjs ─────────────────────────── */

test("t588s: shouldTrigger hands on the sender's user id (the ledger's peer), and adds no key when there is none", () => {
  const ST = require(path.join(root, 'src/main/slack-trigger.cjs'));
  const ev = { type: 'app_mention', text: '<@B1> deploy', user: 'U9', channel: 'C1', ts: '1.1' };
  const r = ST.shouldTrigger(ev, 'B1', undefined, new ST.ActivatedThreads());
  assert.equal(r.trigger, true);
  assert.equal(r.user, 'U9');
  const { user, ...noUser } = ev;
  const r2 = ST.shouldTrigger(noUser, 'B1', undefined, new ST.ActivatedThreads());
  assert.equal(r2.trigger, true);
  assert.equal('user' in r2, false);
});

/* ─────────────────────────────── main/index.ts wiring ──────────────────────── */

test('t588s wiring (main/index.ts): ONE Slack emitter, the gate gets the configured mode and the real redactor, three post sites, decide goes through decideHeld', () => {
  const IDX = fs.readFileSync(path.join(root, 'src/main/index.ts'), 'utf8');
  assert.equal((IDX.match(/\.send\('slack:incomingMessage'/g) || []).length, 1, 'one hand-off to the renderer, for live and approved alike');
  assert.equal((IDX.match(/emitSlackMessage\(/g) || []).length, 3, 'its definition, the live path and the Approve replay');
  assert.match(IDX, /recordSlackInbound\(inbound, slackModeOf\(readConfig\(\)\.slackMode\), \{ append: appendTriggerHistoryChecked, redact: redactSecrets \}\)/);
  assert.match(IDX, /if \(!entry && !dispatch\) \{[\s\S]{0,400}console\.error\('\[slack\] a held message could not be written to the trigger history and was NOT delivered/, "Kelly's nit b: an unrecorded hold is loud");
  assert.match(IDX, /if \(dispatch\) emitSlackMessage\(inbound\);/);
  assert.equal((IDX.match(/recordSlackPost\(/g) || []).length, 4, "its definition plus the done-summary, the renderer's ack and the agents' reply server");
  const a = IDX.indexOf("ipcMain.handle('triggerHistory:decide'");
  const decide = IDX.slice(a, IDX.indexOf('\n});\n', a));
  assert.match(decide, /return decideHeld\(id, decision, \{/);
  assert.match(decide, /return \{ ok: false, error: 'id and decision required' \}/);
});

/* ─────────────── the REAL TriggerHistoryTab (Dwight's t-588h harness) ─────────────── */

const ES = JSON.parse(fs.readFileSync(path.join(root, 'src/renderer/src/i18n/locales/es-AR.json'), 'utf8'));
const THK = ES.triggerHistory;
const i18n = i18next.createInstance();
i18n.init({ lng: 'es-AR', fallbackLng: false, initImmediate: false, interpolation: { escapeValue: false }, resources: { 'es-AR': { translation: ES } } });
const t = i18n.t.bind(i18n);

let H = null;
const hook = (name) => (...a) => (H ? H[name] : React[name])(...a);
const REACT = Object.assign({}, React, {
  useState: hook('useState'), useEffect: hook('useEffect'), useLayoutEffect: hook('useEffect'),
  useCallback: hook('useCallback'), useMemo: hook('useMemo'), useRef: hook('useRef')
});
REACT.default = REACT;
const STATE = { agents: [{ id: 'god', name: 'Michael', isGod: true }] };
const useStore = (selector) => (typeof selector === 'function' ? selector(STATE) : STATE);
const PixelButton = (p) => React.createElement('button', { onClick: p.onClick, disabled: p.disabled, title: p.title, 'data-variant': p.variant }, p.children);
const STUBS = {
  react: REACT,
  'react-i18next': { useTranslation: () => ({ t }) },
  '@/i18n/useDirection': { useRtl: () => false },
  '@/store/store': { useStore },
  '../PixelButton': { PixelButton }
};
function loadTsx(relativePath) {
  const file = path.resolve(root, relativePath);
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: file
  });
  const mod = { exports: {} };
  const localRequire = (request) => {
    if (STUBS[request]) return STUBS[request];
    if (request === 'react/jsx-runtime') return require('react/jsx-runtime');
    return require(request);
  };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, localRequire);
  return mod.exports;
}
const { TriggerHistoryTab } = loadTsx('src/renderer/src/components/triggers/TriggerHistoryTab.tsx');

function mount(Comp, props = {}) {
  const slots = [], effects = [];
  let i = 0, e = 0, dirty = false, tree = null;
  const fake = {
    useState(init) {
      const k = i++;
      if (!(k in slots)) slots[k] = typeof init === 'function' ? init() : init;
      return [slots[k], (v) => { const n = typeof v === 'function' ? v(slots[k]) : v; if (!Object.is(n, slots[k])) { slots[k] = n; dirty = true; } }];
    },
    useCallback(f, deps) { return fake.useMemo(() => f, deps); },
    useMemo(f, deps) {
      const k = i++, prev = slots[k];
      if (prev && deps && prev.deps && deps.length === prev.deps.length && deps.every((d, j) => Object.is(d, prev.deps[j]))) return prev.value;
      slots[k] = { value: f(), deps };
      return slots[k].value;
    },
    useRef(v) { const k = i++; if (!(k in slots)) slots[k] = { current: v }; return slots[k]; },
    useEffect(fn, deps) {
      const k = e++, prev = effects[k];
      if (!prev || !deps || deps.some((d, j) => !Object.is(d, prev.deps[j]))) effects[k] = { fn, deps, run: true, cleanup: prev && prev.cleanup };
    }
  };
  const render = () => {
    for (let n = 0; n < 10; n++) {
      dirty = false; i = 0; e = 0;
      H = fake;
      try { tree = Comp(props); } finally { H = null; }
      for (const ef of effects) if (ef && ef.run) { ef.run = false; if (ef.cleanup) ef.cleanup(); ef.cleanup = ef.fn() || undefined; }
      if (!dirty) return tree;
    }
    throw new Error('render loop');
  };
  render();
  return { render, get tree() { return tree; } };
}
function findAll(node, pred, out = []) {
  if (Array.isArray(node)) { for (const n of node) findAll(n, pred, out); return out; }
  if (!node || typeof node !== 'object' || !node.props) return out;
  if (pred(node)) out.push(node);
  findAll(node.props.children, pred, out);
  return out;
}
const tick = () => new Promise((r) => setImmediate(r));
const html = (node) => renderToStaticMarkup(React.createElement(React.Fragment, null, node));
const cards = (tree) => findAll(tree, (el) => el.props && el.props.ex && Array.isArray(el.props.ex.msgs));
const cardTree = (card) => card.type(card.props);
const buttons = (node, label) => findAll(node, (el) => el.type === PixelButton && el.props.children === label);

let bridge;
function mockCth(rows, { decide } = {}) {
  bridge = { rows, listCalls: 0, decideCalls: [], updated: null };
  global.window = {
    cth: {
      listTriggerHistory: async () => { bridge.listCalls++; return bridge.rows; },
      onTriggerHistoryUpdated: (cb) => { bridge.updated = cb; return () => {}; },
      decideTriggerHistory: async (arg) => { bridge.decideCalls.push(arg); return decide ? decide(arg) : { ...bridge.rows.find((r) => r.id === arg.id), decision: arg.decision }; },
      clearTriggerHistory: async () => {}
    }
  };
}
async function open(rows, opts) {
  mockCth(rows, opts);
  const s = mount(TriggerHistoryTab);
  await tick();
  s.render();
  return s;
}
const NOW = Date.now();
const row = (over) => ({
  source: 'webhook', sourceId: 'wh-1', sourceName: 'Stripe', direction: 'inbound', peer: 'api.stripe.com',
  body: 'body', kind: 'communication', at: NOW - 60_000, ...over
});
async function approveFirst(s) {
  buttons(cardTree(cards(s.tree)[0]), THK.approve)[0].props.onClick();
  s.render();
  await tick();
  await tick();
  s.render();
}

test('t588v (the REAL tab): Approve answered with null, { ok: false } or another verdict rolls back — the es-AR error, a re-read, the buttons back', async () => {
  const answers = {
    null: () => null,
    'ok:false': () => ({ ok: false, error: 'not dispatched' }),
    'another verdict': (arg) => ({ ...bridge.rows.find((r) => r.id === arg.id), decision: 'rejected' }),
    // Dwight's case: main before t-588v answered a failed dispatch with the row still pending.
    'the row still pending': (arg) => ({ ...bridge.rows.find((r) => r.id === arg.id), decision: 'pending' })
  };
  for (const [label, answer] of Object.entries(answers)) {
    const s = await open([row({ id: 'held', decision: 'pending' })], { decide: async (arg) => answer(arg) });
    await approveFirst(s);
    assert.deepEqual(bridge.decideCalls, [{ id: 'held', decision: 'approved' }], label);
    // t-588s (Kelly's nit c): decided the other way elsewhere says so; every other miss is a plain failure.
    const want = label === 'another verdict' ? THK.decidedElsewhere : THK.decideFailed;
    assert.ok(html(s.tree).includes(want), `${label}: ${want}`);
    assert.equal(bridge.listCalls, 2, `${label}: re-read after the miss`);
    assert.equal(buttons(cardTree(cards(s.tree)[0]), THK.approve).length, 1, `${label}: still held, the buttons are back`);
  }
});

test('t588v CONTROL (the REAL tab): an answer carrying the asked verdict keeps it — no error, no extra re-read', async () => {
  const s = await open([row({ id: 'held', decision: 'pending' })]);
  await approveFirst(s);
  assert.doesNotMatch(html(s.tree), new RegExp(THK.decideFailed));
  assert.equal(bridge.listCalls, 1);
  assert.equal(buttons(cardTree(cards(s.tree)[0]), THK.approve).length, 0);
});

/* ─────────────────────────────── S2: the Slack section ─────────────────────────── */

const sectionButton = (tree, label) => findAll(tree, (el) => el.type === 'button' && html(el).includes(label))[0];

test('t588s S2 (the REAL tab): Slack is its own section — its held count on the tab, only its rows, and Approve on them', async () => {
  const s = await open([
    row({ id: 'sl', source: 'slack', sourceId: 'C1', sourceName: '#C1', peer: 'U9', decision: 'pending', correlationId: '1.1', body: 'deploy please', slack: { channel: 'C1', thread_ts: '1.1' } }),
    row({ id: 'w', decision: 'auto-allowed' })
  ]);
  assert.deepEqual(cards(s.tree).map((c) => c.props.ex.key), ['e:w'], 'Webhooks shows only its own rows');
  assert.doesNotMatch(html(s.tree), new RegExp(THK.heldOne), "the Slack hold is not counted as a webhook's");
  const slackTab = sectionButton(s.tree, THK.sectionSlack.toUpperCase());
  assert.ok(slackTab, 'a SLACK section');
  assert.match(html(slackTab), />1</, 'carrying its held count while closed');
  slackTab.props.onClick();
  s.render();
  assert.deepEqual(cards(s.tree).map((c) => c.props.ex.key), ['c:1.1'], 'Slack shows only Slack rows');
  assert.match(html(s.tree), new RegExp(THK.heldOne));
  buttons(cardTree(cards(s.tree)[0]), THK.approve)[0].props.onClick();
  assert.deepEqual(bridge.decideCalls, [{ id: 'sl', decision: 'approved' }]);
});

test('t588s S2 (the REAL tab): an empty Slack section has its own es-AR empty state, the god named', async () => {
  const s = await open([]);
  sectionButton(s.tree, THK.sectionSlack.toUpperCase()).props.onClick();
  s.render();
  const out = html(s.tree);
  assert.ok(out.includes(THK.emptySlackTitle), out);
  assert.match(out, /las respuestas de Michael abajo/, 'emptySlackBody, {{godName}} interpolated');
  assert.ok(!out.includes(THK.emptyWebhookTitle), "never the webhook's empty state");
});

test('t588s S2: the history shows once Slack is on — the store rule, fed at load and by Settings save/start/stop', () => {
  const store = fs.readFileSync(path.join(root, 'src/renderer/src/store/store.ts'), 'utf8');
  const a = store.indexOf('export function triggerHistoryVisible(');
  const fnSrc = store.slice(a, store.indexOf('\n}\n', a) + 2).replace('export function', 'function');
  const js = ts.transpileModule(fnSrc + '\nmodule.exports = triggerHistoryVisible;', { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const m = { exports: {} };
  new Function('module', js)(m);
  const visible = m.exports;
  const base = { webhookTriggers: [], orgTrigger: { apiKey: '' } };
  assert.equal(visible({ ...base, slackEnabled: false }), false);
  assert.equal(visible({ ...base, slackEnabled: true }), true, 'Slack alone is enough');
  assert.equal(visible({ ...base, webhookTriggers: [{}] }), true, 'webhooks still are');
  const app = fs.readFileSync(path.join(root, 'src/renderer/src/App.tsx'), 'utf8');
  assert.match(app, /setSlackEnabled\(withTriggers\.slackEnabled === true\)/, 'fed from the config at load');
  const settings = fs.readFileSync(path.join(root, 'src/renderer/src/components/SettingsModal.tsx'), 'utf8');
  assert.equal((settings.match(/useStore\.getState\(\)\.setSlackEnabled\(/g) || []).length, 3, 'save, start and stop keep it honest');
});

test("t588s S2: Settings → Slack picks the gate's mode (default allow-all), saves it with the rest, and states the redaction trade-off", () => {
  const settings = fs.readFileSync(path.join(root, 'src/renderer/src/components/SettingsModal.tsx'), 'utf8');
  assert.match(settings, /useState<TriggerMode>\(\(config as \{ slackMode\?: TriggerMode \}\)\.slackMode \?\? 'allow-all'\)/);
  assert.match(settings, /proactivePosting: slackProactivePosting,\n\s+mode: slackMode\n/, 'slackPatch carries the mode');
  assert.match(settings, /data-slack-mode[\s\S]{0,800}TRIGGER_MODES\.map/, 'the same modes a webhook has');
  assert.match(settings, /t\('settings\.connections\.slackModeHelp'\)/);
  assert.match(JSON.parse(fs.readFileSync(path.join(root, 'src/renderer/src/i18n/locales/en.json'), 'utf8')).settings.connections.slackModeHelp, /redacted/,
    "god's condition: the help text says an approved held message arrives redacted");
});

test('t588s S2: the 5 new words exist in all four locales, translated, with their {{godName}}', () => {
  const loc = (code) => JSON.parse(fs.readFileSync(path.join(root, `src/renderer/src/i18n/locales/${code}.json`), 'utf8'));
  const en = loc('en');
  for (const code of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const d = loc(code);
    for (const k of ['sectionSlack', 'sectionSlackBlurb', 'emptySlackTitle', 'emptySlackBody']) assert.ok(typeof d.triggerHistory[k] === 'string' && d.triggerHistory[k].trim(), `${code}: triggerHistory.${k}`);
    assert.ok(typeof d.settings.connections.slackModeHelp === 'string' && d.settings.connections.slackModeHelp.trim(), `${code}: slackModeHelp`);
    for (const k of ['sectionSlackBlurb', 'emptySlackBody']) assert.match(d.triggerHistory[k], /\{\{godName\}\}/, `${code}: ${k}`);
    if (code === 'en') continue;
    for (const k of ['sectionSlackBlurb', 'emptySlackTitle', 'emptySlackBody']) assert.notEqual(d.triggerHistory[k], en.triggerHistory[k], `${code}: ${k} is translated`);
    assert.notEqual(d.settings.connections.slackModeHelp, en.settings.connections.slackModeHelp, `${code}: slackModeHelp is translated`);
  }
});

test("t588u: es-AR's narrowed empty states name the 300-message window, through real i18next", () => {
  assert.equal(t('inboxScreen.teamEmpty', { name: 'Pam', n: 300 }), 'No hay mensajes de o para Pam entre los últimos 300.');
  assert.equal(t('inboxScreen.searchEmpty', { query: 'zzz', n: 300 }), 'Nada en los últimos 300 mensajes coincide con «zzz».');
});

/* ─────────────── Kelly's nit (b) on 1b98de7: a failed ledger write is reported; an unrecorded hold is never sent on ─────────────── */

test("t588s (Kelly's nit b): a ledger write that fails is REPORTED — the checked append says null, the plain one still returns the row", () => {
  reset();
  fs.mkdirSync(FILE); // trigger-history.json is a directory now: every write under that name fails
  try {
    const input = { source: 'slack', sourceId: 'C1', sourceName: '#C1', direction: 'inbound', peer: 'U9', body: 'b', kind: 'communication', slack: { channel: 'C1', thread_ts: '1.1' } };
    assert.equal(TH.appendTriggerHistoryChecked(input), null, 'not on disk: null');
    assert.equal(TH.appendTriggerHistory(input).body, 'b', 'the plain append keeps its contract (the row, never a throw)');
  } finally {
    fs.rmSync(FILE, { recursive: true, force: true });
  }
  reset();
  assert.equal(TH.appendTriggerHistoryChecked({ source: 'webhook', sourceId: 'wh', sourceName: 'S', direction: 'inbound', peer: 'p', body: 'ok', kind: 'directive' }).body, 'ok', 'a write that lands: the row');
});

test("t588s (Kelly's nit b, god: fail closed + loud): a held message that could not be recorded is never sent on; a live one is never dropped", () => {
  const unrecorded = { append: () => null, redact: redactSecrets };
  assert.deepEqual(SH.recordSlackInbound(MSG(), 'strict', unrecorded), { entry: null, dispatch: false });
  assert.deepEqual(SH.recordSlackInbound(MSG(), 'allow-all', unrecorded), { entry: null, dispatch: true });
});

/* ─────────────── Kelly on 222892c: config:changed refreshes the trigger mirrors ─────────────── */

test("t588s (Kelly on 222892c): a config:changed from another window or a voice toggle refreshes the trigger mirrors; a payload without a field leaves that mirror alone", () => {
  const app = fs.readFileSync(path.join(root, 'src/renderer/src/App.tsx'), 'utf8');
  const open = 'window.cth.onConfigChanged((cfg) => {';
  const a = app.indexOf(open);
  assert.ok(a > 0, 'the trigger-mirror config:changed listener (a second subscriber beside the skin/theme one)');
  const body = app.slice(a + open.length, app.indexOf('\n  }), []);', a));
  const js = ts.transpileModule(`function onChange(cfg) {${body}\n}`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const state = { webhookTriggers: [{ id: 'w' }], orgTrigger: { apiKey: 'k' }, slackEnabled: false };
  const store = { getState: () => ({
    setWebhookTriggers: (l) => { state.webhookTriggers = l; },
    setOrgTrigger: (o) => { state.orgTrigger = o; },
    setSlackEnabled: (on) => { state.slackEnabled = on; }
  }) };
  const noop = () => {};
  const onChange = new Function('setConfig', 'syncSkinWithConfig', 'syncThemeWithConfig', 'useStore', 'DEFAULT_ORG_TRIGGER', `${js}\nreturn onChange;`)(noop, noop, noop, store, { apiKey: '' });
  onChange({ slackEnabled: true });
  assert.equal(state.slackEnabled, true, 'Slack switched on elsewhere: the history shows here too');
  assert.deepEqual(state.webhookTriggers, [{ id: 'w' }], 'no webhookTriggers in the payload: the mirror is left alone');
  assert.deepEqual(state.orgTrigger, { apiKey: 'k' });
  onChange({ slackEnabled: false, webhookTriggers: [], orgTrigger: { apiKey: '' } });
  assert.equal(state.slackEnabled, false);
  assert.deepEqual(state.webhookTriggers, []);
  assert.deepEqual(state.orgTrigger, { apiKey: '' });
});

/* ─────────────── S3c: an unrecorded hold is VISIBLE; 'decided elsewhere'; the help wording ─────────────── */

test('t588s S3c (the REAL tab): a held Slack message main could not record shows in the Slack section, never on the others', async () => {
  mockCth([]);
  global.window.cth.slackStatus = async () => ({ running: true, heldLost: [{ channel: 'C1', ts: '1.1', at: 1 }, { channel: 'C7', ts: '2.2', at: 2 }] });
  const s = mount(TriggerHistoryTab);
  await tick();
  s.render();
  assert.doesNotMatch(html(s.tree), /data-slack-held-lost/, 'not on the Webhooks section');
  sectionButton(s.tree, THK.sectionSlack.toUpperCase()).props.onClick();
  s.render();
  const out = html(s.tree);
  assert.match(out, /data-slack-held-lost/, 'the Slack section says it');
  assert.ok(out.includes(t('triggerHistory.slackHeldLostMany', { count: 2, channel: '#C7' })), out);
  assert.match(out, /NO se entregaron/, 'in es-AR, with the count and the latest channel interpolated');
});

test('t588s S3c (the REAL tab): nothing lost, or no slackStatus in the bridge: no notice and no crash', async () => {
  const s = await open([]);
  sectionButton(s.tree, THK.sectionSlack.toUpperCase()).props.onClick();
  s.render();
  assert.doesNotMatch(html(s.tree), /data-slack-held-lost/);
});

test('t588s S3c wiring: main keeps the unrecorded holds (ids only) and returns them from slack:status; Settings shows them in the Slack note', () => {
  const IDX = fs.readFileSync(path.join(root, 'src/main/index.ts'), 'utf8');
  assert.match(IDX, /const slackHeldLost: \{ channel: string; ts: string; at: number \}\[\] = \[\];/);
  assert.match(IDX, /if \(!entry && !dispatch\) \{[\s\S]{0,700}slackHeldLost\.push\(\{ channel: m\.channel, ts: m\.ts, at: Date\.now\(\) \}\);/, 'recorded on the unrecorded-hold path (never the body)');
  assert.match(IDX, /ipcMain\.handle\('slack:status', \(\) => \(\{ running: slackServer != null, url: lastSlackUrl, heldLost: slackHeldLost\.slice\(\) \}\)\);/);
  const settings = fs.readFileSync(path.join(root, 'src/renderer/src/components/SettingsModal.tsx'), 'utf8');
  assert.match(settings, /if \(s\.heldLost && s\.heldLost\.length > 0\) \{[\s\S]{0,300}t\('triggerHistory\.slackHeldLostOne'[\s\S]{0,200}t\('triggerHistory\.slackHeldLostMany'/);
});

test('t588s S3c: the two new words and the corrected help text in all four locales', () => {
  const loc = (code) => JSON.parse(fs.readFileSync(path.join(root, `src/renderer/src/i18n/locales/${code}.json`), 'utf8'));
  const en = loc('en');
  assert.match(en.settings.connections.slackModeHelp, /^Every Slack message that reaches the hive /, "Kelly's wording: only what reaches the hive is kept");
  for (const code of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const th = loc(code).triggerHistory;
    assert.ok(typeof th.decidedElsewhere === 'string' && th.decidedElsewhere.trim(), `${code}: decidedElsewhere`);
    assert.match(th.slackHeldLostMany, /\{\{count\}\}/, `${code}: slackHeldLostMany counts`);
    for (const k of ['slackHeldLostOne', 'slackHeldLostMany']) assert.match(th[k], /\{\{channel\}\}/, `${code}: ${k} names the channel`);
    assert.equal(th.slackHeldLost, undefined, `${code}: the old '(s)' key is gone`);
    if (code !== 'en') {
      assert.notEqual(th.decidedElsewhere, en.triggerHistory.decidedElsewhere, `${code}: translated`);
      for (const k of ['slackHeldLostOne', 'slackHeldLostMany']) assert.notEqual(th[k], en.triggerHistory[k], `${code}: ${k} translated`);
    }
  }
});

/* ─────────────── Kelly on 507e86a: the same silent drop, webhook side ─────────────── */

test("t588s S3d (Kelly on 507e86a): a held webhook whose row did not reach disk answers the error (null), never { pending: true } for a message that exists nowhere", () => {
  const IDX = fs.readFileSync(path.join(root, 'src/main/index.ts'), 'utf8');
  const a = IDX.indexOf('function handleWebhookMessage(');
  assert.ok(a > 0, 'handleWebhookMessage');
  const fn = IDX.slice(a, IDX.indexOf('\n}\n', a));
  assert.match(fn, /const entry = appendTriggerHistoryChecked\(\{ \.\.\.base, decision: 'pending' \}\);\n\s+if \(!entry\) return null;\n\s+heldTokens\(\)\.set\(tokenHash, entry\.id\);/,
    'the checked append, and null (the caller\'s error reply) before any token points at the row');
  assert.ok(fn.indexOf('if (!entry) return null;') < fn.indexOf('return { token, pending: true };'), 'never pending without a row');
  assert.match(fn, /if \(!dispatchWebhookWork\([\s\S]{0,200}\)\) return null;/, 'null is the same answer a failed dispatch already gives');
});

/* ─────────────── t-588y (Kelly on 064b69e): the notice can be acknowledged; One/Many ─────────────── */

test('t588y (the REAL tab): one lost hold reads as ONE message; Dismiss acknowledges it once and the notice goes', async () => {
  mockCth([]);
  let lost = [{ channel: 'C3', ts: '3.3', at: 3 }];
  let acks = 0;
  global.window.cth.slackStatus = async () => ({ running: true, heldLost: lost });
  global.window.cth.slackAckHeldLost = async () => { acks++; lost = []; return { ok: true }; };
  const s = mount(TriggerHistoryTab);
  await tick();
  s.render();
  sectionButton(s.tree, THK.sectionSlack.toUpperCase()).props.onClick();
  s.render();
  const before = html(s.tree);
  assert.ok(before.includes(t('triggerHistory.slackHeldLostOne', { channel: '#C3' })), before);
  assert.doesNotMatch(before, /mensaje\(s\)/, "no '(s)' any more");
  const notice = findAll(s.tree, (el) => el.props && el.props['data-slack-held-lost'] !== undefined)[0];
  const [dismiss] = buttons(notice, t('common.dismiss'));
  assert.ok(dismiss, 'a Dismiss on the notice');
  dismiss.props.onClick();
  s.render();
  await tick();
  s.render();
  assert.equal(acks, 1, 'main is told once');
  assert.doesNotMatch(html(s.tree), /data-slack-held-lost/, 'the notice is gone');
  bridge.updated();
  await tick();
  s.render();
  assert.doesNotMatch(html(s.tree), /data-slack-held-lost/, 'and stays gone after a re-read (main emptied the list)');
});

test("t588y (Kelly on 741fb8e): the webhook's 500 tells the sender to retry: 'could not record the message; try again', never 'could not create task' for a held message", () => {
  const wh = fs.readFileSync(path.join(root, 'src/main/webhook.ts'), 'utf8');
  assert.equal((wh.match(/json\(res, 500, \{ ok: false, error: 'could not record the message; try again' \}\)/g) || []).length, 2, 'both the throw and the null path');
  assert.doesNotMatch(wh, /could not create task/);
});

test('t588y wiring: slack:ackHeldLost empties the list and tells the tab; clearing Slack (or everything) empties it too; preload exposes it', () => {
  const IDX = fs.readFileSync(path.join(root, 'src/main/index.ts'), 'utf8');
  assert.match(IDX, /ipcMain\.handle\('slack:ackHeldLost', \(\) => \{\n\s+slackHeldLost\.length = 0;\n\s+notifyTriggerHistoryUpdated\(\);/);
  const a = IDX.indexOf("ipcMain.handle('triggerHistory:clear'");
  const clear = IDX.slice(a, IDX.indexOf('\n});\n', a));
  assert.match(clear, /if \(source === 'slack' \|\| source === undefined\) slackHeldLost\.length = 0;/);
  const pre = fs.readFileSync(path.join(root, 'src/preload/index.ts'), 'utf8');
  assert.match(pre, /slackAckHeldLost: \(\): Promise<\{ ok: boolean \}> =>\n\s+ipcRenderer\.invoke\('slack:ackHeldLost'\)/);
});
