'use strict';

/**
 * t-588h: TriggerHistoryTab.tsx had no test of its own — every other test stubs
 * it — and the Inbox's 'Afuera' body now reuses it verbatim. This file renders
 * the REAL component over a stubbed window.cth (the triggerHistory:list /
 * decide / updated bridge) and checks what a person sees and what a click does:
 * the exchange grouping, the badge per decision, Approve and Reject, the refresh
 * on 'updated', the empty states, and the es-AR copy.
 *
 * No DOM here (jsdom is not a dependency): the tab is called by hand under a tiny
 * hook harness (t520-stage3's), so its effects run and its setters re-render;
 * react-dom/server renders the result to check the text. Translations are the
 * real es-AR.json through a real i18next instance, so an interpolation that
 * breaks shows up as text on screen, as it would in the app.
 *
 * NOT PROVEN here: how it looks, and the clear-history flow (not in t-588h's scope).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const i18next = require('i18next');

const root = path.join(__dirname, '..');
const ES = JSON.parse(fs.readFileSync(path.join(root, 'src/renderer/src/i18n/locales/es-AR.json'), 'utf8'));
const TH = ES.triggerHistory;

const i18n = i18next.createInstance();
i18n.init({
  lng: 'es-AR', fallbackLng: false, initImmediate: false,
  interpolation: { escapeValue: false },
  resources: { 'es-AR': { translation: ES } }
});
const t = i18n.t.bind(i18n);

// Hooks go to the harness while one is driving the tab, else to real React
// (the cards are then rendered by react-dom/server with real hooks).
let H = null;
const hook = (name) => (...a) => (H ? H[name] : React[name])(...a);
const REACT = Object.assign({}, React, {
  useState: hook('useState'), useEffect: hook('useEffect'), useLayoutEffect: hook('useEffect'),
  useCallback: hook('useCallback'), useMemo: hook('useMemo'), useRef: hook('useRef')
});
REACT.default = REACT;

const STATE = { agents: [{ id: 'god', name: 'Michael', isGod: true }] };
const useStore = (selector) => (typeof selector === 'function' ? selector(STATE) : STATE);

// PixelButton keeps what the test drives and reads: onClick, disabled, title.
const PixelButton = (p) => React.createElement('button', {
  onClick: p.onClick, disabled: p.disabled, title: p.title, 'data-variant': p.variant
}, p.children);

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
    // The JSX runtime must be the same React the hooks are patched on.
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
    // Kept by deps as React does: the tab's effect depends on `load`, so an
    // identity useCallback would re-list and re-subscribe on every render.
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
/** The exchange cards, in the order the tab draws them. */
const cards = (tree) => findAll(tree, (el) => el.props && el.props.ex && Array.isArray(el.props.ex.msgs));
/** One card's own tree (ExchangeCard only reads context hooks, so it can be called directly). */
const cardTree = (card) => card.type(card.props);
const buttons = (node, label) => findAll(node, (el) => el.type === PixelButton && el.props.children === label);
const sectionTab = (tree, label) => findAll(tree, (el) => el.type === 'button' && html(el).includes(label))[0];

/* ─────────────────────────────── the bridge ─────────────────────────────── */

let bridge;
function mockCth(rows, { decide } = {}) {
  bridge = { rows, listCalls: 0, decideCalls: [], updated: null, offCalls: 0 };
  global.window = {
    cth: {
      listTriggerHistory: async () => { bridge.listCalls++; return bridge.rows; },
      onTriggerHistoryUpdated: (cb) => { bridge.updated = cb; return () => { bridge.offCalls++; }; },
      decideTriggerHistory: async (arg) => { bridge.decideCalls.push(arg); return decide ? decide(arg) : { ...bridge.rows.find((r) => r.id === arg.id), decision: arg.decision }; },
      clearTriggerHistory: async () => {}
    }
  };
}
/** Mount, then let the first list() resolve and re-render. */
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

/* ─────────────────────────────── grouping ───────────────────────────────── */

test('rows fold into one card per correlationId, messages oldest first; un-correlated rows get a card each', async () => {
  const s = await open([
    // newest first, the ledger's own order
    row({ id: 'out-lone', direction: 'outbound', peer: 'hooks.example.com', body: 'we pinged them', at: NOW - 10_000 }),
    row({ id: 'c1-reply', direction: 'outbound', correlationId: 'c1', body: 'the reply', at: NOW - 20_000 }),
    row({ id: 'c1-ask', correlationId: 'c1', body: 'the question', decision: 'auto-allowed', at: NOW - 30_000 }),
    row({ id: 'in-lone', body: 'nobody answered yet', decision: 'auto-allowed', at: NOW - 40_000 })
  ]);
  const cs = cards(s.tree);
  assert.deepEqual(cs.map((c) => c.props.ex.key), ['e:out-lone', 'c:c1', 'e:in-lone'], 'three cards, newest activity first');
  const c1 = html(cardTree(cs[1]));
  assert.ok(c1.indexOf('the question') < c1.indexOf('the reply'), 'the exchange reads downward, question then reply');
  assert.ok(c1.indexOf(TH.theySent) < c1.indexOf(TH.weReplied), 'labelled ELLOS MANDARON then RESPONDIMOS');
  const lone = html(cardTree(cs[0]));
  assert.match(lone, new RegExp(TH.weSent), 'an outbound with no inbound is MANDAMOS, not RESPONDIMOS');
  assert.match(lone, new RegExp(`${TH.to} hooks\\.example\\.com`), 'and names who we sent it to');
  const unanswered = html(cardTree(cs[2]));
  assert.match(unanswered, new RegExp(`${TH.from} api\\.stripe\\.com`));
  assert.match(unanswered, /Todavía no hay respuesta\. Esto lo tiene Michael\./, 'the tail names the god, interpolated');
});

test('a correlation group of three keeps all three, in time order', async () => {
  const s = await open([
    row({ id: 'r2', direction: 'outbound', correlationId: 'c9', body: 'second reply', at: NOW - 1_000 }),
    row({ id: 'r1', direction: 'outbound', correlationId: 'c9', body: 'first reply', at: NOW - 2_000 }),
    row({ id: 'q', correlationId: 'c9', body: 'the ask', decision: 'auto-allowed', at: NOW - 3_000 })
  ]);
  const cs = cards(s.tree);
  assert.equal(cs.length, 1);
  assert.deepEqual(cs[0].props.ex.msgs.map((m) => m.id), ['q', 'r1', 'r2']);
  const h = html(cardTree(cs[0]));
  assert.ok(h.indexOf('the ask') < h.indexOf('first reply') && h.indexOf('first reply') < h.indexOf('second reply'));
});

test('a held message floats to the top even when it is the oldest, and the section counts it', async () => {
  const s = await open([
    row({ id: 'new', decision: 'auto-allowed', body: 'fresh', at: NOW - 1_000 }),
    row({ id: 'held', decision: 'pending', body: 'old but held', at: NOW - 3_600_000 })
  ]);
  assert.deepEqual(cards(s.tree).map((c) => c.props.ex.key), ['e:held', 'e:new']);
  const page = html(s.tree);
  assert.match(page, new RegExp(TH.heldOne), 'the "one held" banner');
  assert.match(html(sectionTab(s.tree, 'WEBHOOKS')), />1</, 'the Webhooks tab carries the pending count');
});

test('the two sources are switched, not stacked', async () => {
  const s = await open([
    row({ id: 'w', body: 'from a webhook', decision: 'auto-allowed' }),
    row({ id: 'o', source: 'org', sourceName: 'Pam node', peer: 'pam', body: 'from a peer', decision: 'pending' })
  ]);
  assert.deepEqual(cards(s.tree).map((c) => c.props.ex.key), ['e:w'], 'Webhooks shows only webhook rows');
  const org = sectionTab(s.tree, TH.sectionOrg.toUpperCase());
  assert.match(html(org), />1</, 'the Organización tab shows its pending count while closed');
  org.props.onClick();
  s.render();
  assert.deepEqual(cards(s.tree).map((c) => c.props.ex.key), ['e:o'], 'Organización shows only org rows');
});

/* ────────────────────────────── the badges ──────────────────────────────── */

test('each decision state draws its own badge, in its own colour', async () => {
  const cases = [
    ['pending', TH.decisionPending, 'lemon'],
    ['approved', TH.decisionApproved, 'mint'],
    ['rejected', TH.decisionRejected, 'coral'],
    ['auto-allowed', TH.decisionAuto, 'cream']
  ];
  for (const [decision, label, colour] of cases) {
    const s = await open([row({ id: `x-${decision}`, decision })]);
    const h = html(cardTree(cards(s.tree)[0]));
    const badge = h.match(new RegExp(`<span style="([^"]*)">${label}</span>`));
    assert.ok(badge, `${decision} → "${label}" badge, got: ${h.slice(0, 300)}`);
    assert.match(badge[1], new RegExp(`background:var\\(--cth-${colour}`), `${decision} is ${colour}`);
    for (const [other, otherLabel] of cases) {
      if (other !== decision) assert.doesNotMatch(h, new RegExp(`>${otherLabel}<`), `${decision} does not also show "${otherLabel}"`);
    }
  }
});

test('an outbound-only exchange (no verdict to give) has no decision badge', async () => {
  const s = await open([row({ id: 'o1', direction: 'outbound', body: 'we sent it' })]);
  const h = html(cardTree(cards(s.tree)[0]));
  for (const label of [TH.decisionPending, TH.decisionApproved, TH.decisionRejected, TH.decisionAuto]) {
    assert.doesNotMatch(h, new RegExp(`>${label}<`));
  }
  assert.match(h, new RegExp(`>${TH.kindCommunication}<`), 'the kind badge is still there');
});

/* ─────────────────────────── approve and reject ─────────────────────────── */

test('Approve calls decide with the held row\'s id and "approved", lands at once, then refreshes on "updated"', async () => {
  const s = await open([
    row({ id: 'keep', decision: 'auto-allowed', body: 'another one' }),
    row({ id: 'held-7', correlationId: 'c7', kind: 'directive', decision: 'pending', body: 'deploy please' })
  ]);
  const card = cardTree(cards(s.tree)[0]);
  const h = html(card);
  assert.match(h, new RegExp(TH.waitingForYou));
  assert.match(h, /Si lo aprobás, va a Michael, que pone a trabajar a la colmena en esto\./, 'the directive wording, god interpolated');
  const [approve] = buttons(card, TH.approve);
  assert.ok(approve, 'an "aprobar" button');
  assert.equal(approve.props.title, 'Pasale este mensaje a Michael');
  approve.props.onClick();
  s.render();
  assert.deepEqual(bridge.decideCalls, [{ id: 'held-7', decision: 'approved' }]);
  const after = html(cardTree(cards(s.tree).find((c) => c.props.ex.key === 'c:c7')));
  assert.match(after, new RegExp(`>${TH.decisionApproved}<`), 'optimistic: approved before main answers');
  assert.equal(buttons(cardTree(cards(s.tree)[0]), TH.approve).length, 0, 'no buttons left once decided');

  // main pairs the release with a reply and says so
  assert.equal(bridge.listCalls, 1);
  bridge.rows = [
    row({ id: 'held-7-reply', direction: 'outbound', correlationId: 'c7', body: 'on it', at: NOW }),
    ...bridge.rows.map((r) => (r.id === 'held-7' ? { ...r, decision: 'approved' } : r))
  ];
  assert.equal(typeof bridge.updated, 'function', 'the tab subscribed to "updated"');
  bridge.updated();
  await tick();
  s.render();
  assert.equal(bridge.listCalls, 2, '"updated" re-reads the ledger');
  const c7 = html(cardTree(cards(s.tree).find((c) => c.props.ex.key === 'c:c7')));
  assert.match(c7, /on it/, 'the reply main paired shows up');
  assert.match(c7, new RegExp(TH.weReplied));
});

test('Reject calls decide with the held row\'s id and "rejected", and says nothing went to the hive', async () => {
  const s = await open([row({ id: 'held-9', decision: 'pending', body: 'spam?' })]);
  const card = cardTree(cards(s.tree)[0]);
  assert.match(html(card), /Si lo aprobás, lo lee Michael\. Si lo rechazás, se descarta — no corre nada\./);
  const [reject] = buttons(card, TH.reject);
  assert.ok(reject, 'a "rechazar" button');
  assert.equal(reject.props.title, TH.rejectTitle);
  reject.props.onClick();
  s.render();
  assert.deepEqual(bridge.decideCalls, [{ id: 'held-9', decision: 'rejected' }]);
  const after = html(cardTree(cards(s.tree)[0]));
  assert.match(after, new RegExp(`>${TH.decisionRejected}<`));
  assert.match(after, new RegExp(TH.tailRejected));
  assert.doesNotMatch(html(s.tree), new RegExp(TH.heldOne), 'the held banner is gone');
});

test('when both are held, each card\'s buttons decide ITS OWN row', async () => {
  const s = await open([
    row({ id: 'a', decision: 'pending', body: 'first', at: NOW - 1_000 }),
    row({ id: 'b', decision: 'pending', body: 'second', at: NOW - 2_000 })
  ]);
  assert.match(html(s.tree), /Hay 2 mensajes retenidos esperando tu sí o tu no\./);
  const [ca, cb] = cards(s.tree);
  buttons(cardTree(cb), TH.reject)[0].props.onClick();
  buttons(cardTree(ca), TH.approve)[0].props.onClick();
  assert.deepEqual(bridge.decideCalls, [{ id: 'b', decision: 'rejected' }, { id: 'a', decision: 'approved' }]);
});

test('one click decides once: nothing live is left for a double-click to hit, on either button', async () => {
  // A second click can only reach decide through a button that is still there
  // and enabled. Two guards stand in the way: the optimistic verdict takes the
  // row out of 'pending' (so its buttons unmount), and `busy` disables them while
  // main answers. main is idempotent too, but a second IPC call is already a bug.
  for (const [label, verdict] of [[TH.approve, 'approved'], [TH.reject, 'rejected']]) {
    let answer;
    const s = await open([row({ id: `once-${verdict}`, decision: 'pending' })], {
      decide: () => new Promise((r) => { answer = r; }) // main still thinking
    });
    buttons(cardTree(cards(s.tree)[0]), label)[0].props.onClick();
    s.render();
    const live = (tree) => [TH.approve, TH.reject, TH.oneSec]
      .flatMap((l) => buttons(cardTree(cards(tree)[0]), l))
      .filter((b) => !b.props.disabled);
    assert.equal(live(s.tree).length, 0, `${verdict}: no enabled button for that row while decide is in flight`);
    answer({ id: `once-${verdict}`, decision: verdict });
    await tick();
    s.render();
    assert.equal(live(s.tree).length, 0, `${verdict}: nor after main answered`);
    assert.deepEqual(bridge.decideCalls, [{ id: `once-${verdict}`, decision: verdict }], `${verdict}: decide fired exactly once`);
  }
});

test('a failed decide shows the es-AR error and re-reads the ledger (the optimistic verdict is not kept)', async () => {
  const s = await open([row({ id: 'held-f', decision: 'pending' })], { decide: async () => { throw new Error('ipc down'); } });
  buttons(cardTree(cards(s.tree)[0]), TH.approve)[0].props.onClick();
  s.render();
  await tick();
  await tick();
  s.render();
  assert.match(html(s.tree), new RegExp(TH.decideFailed));
  assert.equal(bridge.listCalls, 2, 'reload after the failure');
  assert.equal(buttons(cardTree(cards(s.tree)[0]), TH.approve).length, 1, 'still held: the buttons are back');
});

/* ─────────────────────────────── empty states ───────────────────────────── */

test('an empty ledger: the Webhooks empty state (god named), no clear button, then the Organización one', async () => {
  const s = await open([]);
  assert.equal(cards(s.tree).length, 0);
  const page = html(s.tree);
  assert.match(page, new RegExp(TH.emptyWebhookTitle));
  assert.match(page, /con la respuesta de Michael abajo/, 'emptyWebhookBody interpolates the god');
  assert.doesNotMatch(page, new RegExp(TH.clearHistory), 'nothing to clear');
  assert.doesNotMatch(page, new RegExp(TH.heldOne));
  sectionTab(s.tree, TH.sectionOrg.toUpperCase()).props.onClick();
  s.render();
  const org = html(s.tree);
  assert.match(org, new RegExp(TH.emptyOrgTitle));
  assert.match(org, /La mensajería entre compañeros todavía no está hecha\./);
});

test('no bridge yet (preload not ready): the empty state, no crash', () => {
  global.window = {};
  const s = mount(TriggerHistoryTab);
  assert.match(html(s.tree), new RegExp(TH.emptyWebhookTitle));
});

/* ─────────────────────────────── es-AR copy ─────────────────────────────── */

test('the tab speaks es-AR end to end: no raw keys, no {{placeholders}}, no English', async () => {
  const EN = JSON.parse(fs.readFileSync(path.join(root, 'src/renderer/src/i18n/locales/en.json'), 'utf8')).triggerHistory;
  const s = await open([
    row({ id: 'p', kind: 'directive', decision: 'pending', title: 'Pedido', body: 'x'.repeat(400), taskId: 't-77' }),
    row({ id: 'r', correlationId: 'k', decision: 'rejected', body: 'no' }),
    row({ id: 'k2', correlationId: 'k2', decision: 'approved', body: 'sí' }),
    row({ id: 'k2r', correlationId: 'k2', direction: 'outbound', body: 'hecho' })
  ]);
  const page = [s.tree, ...cards(s.tree).map(cardTree)].map(html).join('\n');
  assert.doesNotMatch(page, /triggerHistory\./, 'no untranslated key reached the screen');
  assert.doesNotMatch(page, /\{\{|\}\}/, 'no raw interpolation');
  for (const s2 of ['WEBHOOKS', 'ORGANIZACIÓN', TH.waitingForYou, TH.kindDirective, TH.approve, TH.reject,
    TH.theySent, TH.weReplied, TH.tailRejected, 'mostrar los 400 caracteres', 'TAREA t-77', TH.clearHistory,
    'Todo lo que llegó a tus endpoints de webhook, al lado de lo que Michael respondió.']) {
    assert.ok(page.includes(s2), `es-AR text "${s2}" on screen`);
  }
  // Every English value that differs from its es-AR one must be absent (short
  // words are skipped: "de"/"a" would match anything).
  for (const [k, en] of Object.entries(EN)) {
    if (typeof en !== 'string' || en === TH[k] || en.replace(/\{\{\w+\}\}/g, '').trim().length < 8) continue;
    const plain = en.split(/\{\{\w+\}\}/)[0].trim();
    if (plain.length >= 8) assert.ok(!page.includes(plain), `English "${plain}" (${k}) must not be on screen`);
  }
});
