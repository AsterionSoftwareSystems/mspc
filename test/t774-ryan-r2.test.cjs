'use strict';

/**
 * t-774 round 2 — the three gaps Ryan found in round 1, each driven through the REAL
 * production handler with state and timing, not through a helper given a fixed input.
 *
 * That distinction is the whole reason these tests exist separately. Round 1's helper
 * tests were not wrong; they were blind in a way a helper test cannot help being. H1 is a
 * STALE CLOSURE: the helper was handed a drafts map and returned a correct new one, and
 * the defect was entirely in WHEN the caller had read that map. Feed the same helper the
 * same input and it passes forever. The only thing that can see it is a caller with a
 * clock — a send that is still in flight while the user keeps typing.
 *
 * So this file mounts the actual hooks and components on a minimal hooks runtime and
 * drives them with deferred and rejecting transports. The runtime below is about forty
 * lines and is NOT React: it keeps state cells in order, re-runs the function on a
 * setter, and runs effects synchronously. What it proves is that the production code's
 * own sequencing is right. What it does not prove is anything about batching, suspense or
 * concurrent rendering, and it should not be read as doing so.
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
const COMPONENTS = path.join(ROOT, 'src/renderer/src/components');
const TRIGGERS = path.join(COMPONENTS, 'triggers');

/* ───────────────────────── a minimal hooks runtime ───────────────────────── */

/**
 * Mount `fn` (a hook, or a component called for its element tree) and re-run it whenever
 * one of its setters fires. State cells are keyed by call order, exactly as React keys
 * them, so the production code is subject to the same rule it is written against.
 */
function mount(fn) {
  const cells = [];
  let cursor = 0;
  let result;
  let depth = 0;

  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = { v: typeof initial === 'function' ? initial() : initial };
      const cell = cells[i];
      return [cell.v, (next) => {
        cell.v = typeof next === 'function' ? next(cell.v) : next;
        run();
      }];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = { v: { current: initial } };
      return cells[i].v;
    },
    useMemo(factory, deps) {
      const i = cursor++;
      const prev = cells[i];
      if (prev && prev.deps && deps && prev.deps.length === deps.length
          && deps.every((d, k) => Object.is(d, prev.deps[k]))) return prev.v;
      const v = factory();
      cells[i] = { v, deps };
      return v;
    },
    useCallback: (cb) => cb,
    useEffect(effect, deps) {
      const i = cursor++;
      const prev = cells[i];
      const changed = !prev || !deps || !prev.deps
        || deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps[k]));
      if (!changed) { cells[i] = prev; return; }
      if (prev && prev.cleanup) prev.cleanup();
      const cleanup = effect();
      cells[i] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : null };
    },
    createElement: React.createElement,
    Fragment: React.Fragment
  };
  react.useLayoutEffect = react.useEffect;
  react.default = react;

  function run() {
    // A setter fired from inside a render would otherwise recurse; React defers, and so
    // do we — the outermost run picks the new state up on its next pass.
    if (depth > 0) return;
    depth += 1;
    try { cursor = 0; result = fn(react); } finally { depth -= 1; }
  }

  run();
  return {
    react,
    get: () => result,
    /** Re-run without any state change, the way a parent re-render would. */
    rerender: () => run(),
    unmount: () => { for (const c of cells) if (c && c.cleanup) c.cleanup(); }
  };
}

/** Let every already-resolved promise settle. */
const settle = async (turns = 6) => { for (let i = 0; i < turns; i += 1) await Promise.resolve(); };

/** A promise whose settlement this test controls. */
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/* ─────────────────────────── module loading ─────────────────────────── */

function loadWith(entry, stubs) {
  const cache = {};
  const load = (abs) => {
    if (cache[abs]) return cache[abs];
    const out = ts.transpileModule(fs.readFileSync(abs, 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: abs
    });
    const mod = { exports: {} }; cache[abs] = mod.exports;
    new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => {
      if (stubs[r]) return stubs[r];
      if (r.startsWith('.')) {
        for (const ext of ['.tsx', '.ts']) {
          const p = path.join(path.dirname(abs), r + ext);
          if (fs.existsSync(p)) return load(p);
        }
      }
      if (r.startsWith('.') || r.startsWith('@')) throw new Error('unstubbed ' + r + ' from ' + path.basename(abs));
      return require(r);
    });
    cache[abs] = mod.exports; return mod.exports;
  };
  return load(entry);
}

/**
 * Borrow `global.window` for the length of ONE test and always give it back.
 *
 * Per-call borrowing (t-775) is not enough here: what is under test is what happens in the
 * `.then` continuation AFTER an await, which runs on its own turn, long outside any
 * wrapper the test could hold open. So the loan is bounded by the test instead — snapshot
 * taken when the test starts, restored by `t.after` however it ends, including on a
 * failure. That keeps the guarantee that matters in a shared process: no file leaves a
 * window behind for the next one.
 */
function borrowWindow(t, cth) {
  const had = 'window' in global;
  const prior = global.window;
  global.window = { cth };
  t.after(() => { if (had) global.window = prior; else delete global.window; });
}

const i18n = { useTranslation: () => ({ t: (k) => k }) };

// ThreadsPanel polls its inbox on a timer; nothing here waits on it, and an alive handle
// would keep the test process up after the last assertion.
const realSetInterval = global.setInterval;
global.setInterval = (...a) => { const h = realSetInterval(...a); if (h && h.unref) h.unref(); return h; };

/** Everything the trigger panels' shared `ui` module reaches for. */
const TRIGGER_SHARED = {
  '@shared/triggers': loadTs('src/shared/triggers.ts'),
  '@shared/weeklySchedule': loadTs('src/shared/weeklySchedule.ts'),
  '@/store/store': { useStore: (sel) => (typeof sel === 'function' ? sel({ agents: [] }) : { agents: [] }) },
  '@/design/skin': { useAppSkin: () => 'office' },
  '@/i18n/useDirection': { useRtl: () => false },
  '../PixelButton': { PixelButton: (p) => React.createElement('button', null, p.children) },
  '../Icon': { Icon: () => null }
};

/** Walk an element tree and collect every node of a given stub type. */
function findAll(node, type, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const n of node) findAll(n, type, out); return out; }
  if (node.type === type) out.push(node);
  if (node.props && node.props.children !== undefined) findAll(node.props.children, type, out);
  return out;
}
/** Every host element of a given tag (the textareas, the note divs). */
function findTag(node, tag, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const n of node) findTag(n, tag, out); return out; }
  if (node.type === tag) out.push(node);
  if (node.props && node.props.children !== undefined) findTag(node.props.children, tag, out);
  return out;
}

/* ══════════════════ RYAN H1 — a failed send and a moving draft ══════════════════ */

const MSG = (conversation, id) => ({
  id, conversation, from: 'god', to: 'stanley', act: 'request',
  subject: conversation, body: 'well?', created_at: '2026-09-21T10:00:00Z'
});
const INBOX = [MSG('conv-7', 'm1'), MSG('conv-9', 'm2')];

/** Mount the real ThreadsPanel and hand back the levers a user has. */
function threadsPanel() {
  const Button = (p) => React.createElement('button', null, p.children);
  const stubs = {
    'react-i18next': i18n,
    '@/hooks/whenVisible': { whenVisible: (f) => f },
    '@/i18n/useDirection': { useRtl: () => false },
    './PixelPanel': { PixelPanel: (p) => React.createElement('section', null, p.children) },
    './PixelButton': { PixelButton: Button }
  };
  let mod;
  const handle = mount((react) => {
    if (!mod) mod = loadWith(path.join(COMPONENTS, 'ThreadsPanel.tsx'), { ...stubs, react });
    return mod.ThreadsPanel({ agentId: 'stanley' });
  });
  const tree = () => handle.get();
  const boxes = () => {
    const found = {};
    for (const ta of findTag(tree(), 'textarea')) {
      // The placeholder carries the sender; the conversation is the panel's own key, so
      // identify each box by the draft it is bound to instead — one per thread, in the
      // order the threads render.
      found[Object.keys(found).length] = ta;
    }
    return findTag(tree(), 'textarea');
  };
  const type = (index, text) => boxes()[index].props.onChange({ target: { value: text } });
  const send = (index) => findAll(tree(), Button)[index].props.onClick();
  const shown = (index) => boxes()[index].props.value;
  const notes = () => findTag(tree(), 'div').filter((d) => d.props['data-thread-reply-note']).map((d) => d.props.children);
  return { handle, boxes, type, send, shown, notes };
}

test('t774 RYAN H1: a refused send that was SLOW does not undo what was typed meanwhile', async (t) => {
  // Ryan's exact reproduction: start a send with A="original" and B="other", edit BOTH
  // while it is pending, then refuse it. Round 1 restored a map captured before the await,
  // so both conversations lost the edits — in the active one AND in an unrelated one.
  const pending = deferred();
  borrowWindow(t, { hiveInbox: async () => INBOX, hiveSend: () => pending.promise });
  const p = threadsPanel();
  await settle();

  assert.equal(p.boxes().length, 2, 'both conversations are on screen');
  p.type(0, 'original');
  p.type(1, 'other');

  const inFlight = p.send(0);
  p.type(0, 'original, now with more');
  p.type(1, 'other, edited too');

  pending.resolve({ ok: false, error: 'refused' });
  await inFlight;
  await settle();

  assert.equal(p.shown(0), 'original, now with more', 'the edit made during the send survives');
  assert.equal(p.shown(1), 'other, edited too', 'and so does the one in a conversation that was never sent');
  assert.deepEqual(p.notes().length, 1, 'and the refusal is reported');
});

test('t774 RYAN H1 (control): a CONFIRMED send clears that box and no other', async (t) => {
  const pending = deferred();
  borrowWindow(t, { hiveInbox: async () => INBOX, hiveSend: () => pending.promise });
  const p = threadsPanel();
  await settle();

  p.type(0, 'sent for real');
  p.type(1, 'untouched');
  const inFlight = p.send(0);

  pending.resolve({ ok: true });
  await inFlight;
  await settle();

  assert.equal(p.shown(0), '', 'the sent draft is gone');
  assert.equal(p.shown(1), 'untouched', 'the other conversation is not this send\'s business');
  assert.equal(p.notes().length, 0, 'and nothing is reported');
});

test('t774 RYAN H1: a success does not eat the NEXT reply typed while it was in flight', async (t) => {
  // The reason the clear is conditional and not just functional. Someone who fires one
  // reply and immediately starts the next would otherwise have the new text deleted by
  // the old send landing.
  const pending = deferred();
  borrowWindow(t, { hiveInbox: async () => INBOX, hiveSend: () => pending.promise });
  const p = threadsPanel();
  await settle();

  p.type(0, 'the first one');
  const inFlight = p.send(0);
  p.type(0, 'and already the second');

  pending.resolve({ ok: true });
  await inFlight;
  await settle();

  assert.equal(p.shown(0), 'and already the second', 'the newer text stands');
});

/* ══════════════ RYAN M2 — a rejected bridge must not leave OFF on screen ══════════════ */

const MISSION = (enabled) => ({
  id: 'ops-standup', label: 'Hourly ops standup', to: 'god', body: '',
  intervalMs: 3_600_000, enabled
});

function missionsHook() {
  let mod;
  return mount((react) => {
    if (!mod) mod = loadWith(path.join(TRIGGERS, 'SchedulesSection.tsx'), {
      ...TRIGGER_SHARED, react, 'react-i18next': i18n
    });
    return mod.useMissions();
  });
}

test('t774 RYAN M2: a REJECTED save does not leave the optimistic OFF standing', async (t) => {
  // The switch was flipped off, the bridge died, and round 1 showed the warning while
  // leaving OFF on screen — over a mission that is still armed. That is the exact
  // fail-open this card exists to close, reappearing in the rejection branch.
  let listCalls = 0;
  borrowWindow(t, {
    listMissions: async () => { listCalls += 1; return [MISSION(true)]; },
    onMissionsUpdated: () => () => {},
    saveMissions: async () => { throw new Error('bridge is gone'); }
  });
  const h = missionsHook();
  await settle();
  assert.equal(h.get().missions[0].enabled, true, 'it starts armed');

  h.get().persist([MISSION(false)]);
  assert.equal(h.get().missions[0].enabled, false, 'optimistic, as it should be');

  await settle();
  assert.equal(h.get().missions[0].enabled, true,
    'reconciled against what is actually stored — the switch goes back to armed');
  assert.equal(h.get().save.status, 'failed');
  assert.ok(listCalls >= 2, 'it went and ASKED rather than guessing');
});

test('t774 RYAN M2: when it can neither write nor read, it says so instead of claiming OFF', async (t) => {
  // The honest third state. Showing the requested OFF here would be asserting something
  // nobody checked; showing the old value alone would imply it had been confirmed.
  let allowRead = true;
  borrowWindow(t, {
    listMissions: async () => { if (!allowRead) throw new Error('bridge is gone'); return [MISSION(true)]; },
    onMissionsUpdated: () => () => {},
    saveMissions: async () => { throw new Error('bridge is gone'); }
  });
  const h = missionsHook();
  await settle();
  allowRead = false;

  h.get().persist([MISSION(false)]);
  await settle();

  assert.equal(h.get().save.status, 'unknown', 'not "failed" — nobody knows what is running');
  assert.equal(h.get().missions[0].enabled, true, 'and it falls back to the last thing main confirmed');
});

test('t774 RYAN M2: an older failure cannot overwrite a newer edit', async (t) => {
  // Two writes in flight, the first one slow and doomed. Without the ticket, its late
  // reconcile would reach in and undo the second edit the user has already made.
  const first = deferred();
  const second = deferred();
  const saves = [() => first.promise, () => second.promise];
  let n = 0;
  borrowWindow(t, {
    listMissions: async () => [MISSION(true)],
    onMissionsUpdated: () => () => {},
    saveMissions: () => saves[n++]()
  });
  const h = missionsHook();
  await settle();

  h.get().persist([MISSION(false)]);   // ticket 1
  h.get().persist([MISSION(true)]);    // ticket 2 — the user changed their mind
  second.resolve({ ok: true, missions: [MISSION(true)] });
  await settle();

  first.reject(new Error('bridge is gone')); // the stale one lands late
  await settle();

  assert.equal(h.get().missions[0].enabled, true, 'the newer edit stands');
  assert.equal(h.get().save.status, 'ok', 'and a stale failure raises no alarm about it');
});

test('t774 RYAN M2 (positive control): a healthy save keeps the new state and stays quiet', async (t) => {
  borrowWindow(t, {
    listMissions: async () => [MISSION(true)],
    onMissionsUpdated: () => () => {},
    saveMissions: async (list) => ({ ok: true, missions: list })
  });
  const h = missionsHook();
  await settle();

  h.get().persist([MISSION(false)]);
  await settle();

  assert.equal(h.get().missions[0].enabled, false, 'the disable stands');
  assert.equal(h.get().save.status, 'ok');
});

function contextHook() {
  let mod;
  return mount((react) => {
    if (!mod) mod = loadWith(path.join(TRIGGERS, 'ContextSection.tsx'), {
      ...TRIGGER_SHARED, react, 'react-i18next': i18n
    });
    return mod.useContextTriggerConfig();
  });
}

const CADENCE = (everyMs) => ({
  compact: { enabled: true, everyMs, minContextPct: 35, minContextPctLargeWindow: 30, message: '' },
  clear: { enabled: false, everyMs: 7_200_000, minContextPct: 90, minContextPctLargeWindow: 80, message: '' }
});

test('t774 RYAN M2: a LOST context reply is reconciled, not displayed as the new cadence', async (t) => {
  // `setContextTrigger` answers null when the call is lost, so there is nothing in the
  // reply to roll back to. Round 1 therefore left the new numbers on screen.
  const stored = CADENCE(2_400_000);
  borrowWindow(t, {
    getContextTrigger: async () => stored,
    setContextTrigger: async () => { throw new Error('bridge is gone'); }
  });
  const h = contextHook();
  await settle();
  assert.equal(h.get().cfg.compact.everyMs, 2_400_000);

  h.get().patch('compact', { everyMs: 60_000 });
  assert.equal(h.get().cfg.compact.everyMs, 60_000, 'optimistic while the debounce runs');

  await new Promise((r) => setTimeout(r, 450));
  await settle();

  assert.equal(h.get().cfg.compact.everyMs, 2_400_000, 'back to the cadence the timers are really on');
  assert.equal(h.get().save.status, 'failed');
});

test('t774 RYAN M2: a context write that can neither save nor re-read reports UNKNOWN', async (t) => {
  let allowRead = true;
  borrowWindow(t, {
    getContextTrigger: async () => { if (!allowRead) throw new Error('bridge is gone'); return CADENCE(2_400_000); },
    setContextTrigger: async () => { throw new Error('bridge is gone'); }
  });
  const h = contextHook();
  await settle();
  allowRead = false;

  h.get().patch('compact', { everyMs: 60_000 });
  await new Promise((r) => setTimeout(r, 450));
  await settle();

  assert.equal(h.get().save.status, 'unknown');
  assert.equal(h.get().cfg.compact.everyMs, 2_400_000, 'falling back to the last confirmed cadence');
});

test('t774 RYAN M2 (positive control): a healthy cadence write is kept and stays quiet', async (t) => {
  borrowWindow(t, {
    getContextTrigger: async () => CADENCE(2_400_000),
    setContextTrigger: async (cfg) => ({ ok: true, config: cfg })
  });
  const h = contextHook();
  await settle();

  h.get().patch('compact', { everyMs: 600_000 });
  await new Promise((r) => setTimeout(r, 450));
  await settle();

  assert.equal(h.get().cfg.compact.everyMs, 600_000);
  assert.equal(h.get().save.status, 'ok');
});

/* ═══════ RYAN H3 — the retry must survive ordinary tab navigation ═══════ */

/** A store that behaves like the real one for the slice under test. */
function fakeStore() {
  const state = {
    agents: [], restorableAgents: [], answerDrafts: {}, pendingAnswerNotices: {},
    setAnswerDraft(id, text) { state.answerDrafts = { ...state.answerDrafts, [id]: text }; },
    rememberAnswerNotice(n) { state.pendingAnswerNotices = { ...state.pendingAnswerNotices, [n.id]: n }; },
    forgetAnswerNotice(id) {
      const next = { ...state.pendingAnswerNotices };
      delete next[id];
      state.pendingAnswerNotices = next;
    },
    openTaskDetail() {}
  };
  return state;
}

const TASK = {
  id: 't-901', title: 'Approve the vendor account', status: 'blocked',
  humanQA: [{ q: 'Which plan should we buy?' }]
};

function askMeTab(store, ledger) {
  const Button = (p) => React.createElement('button', { disabled: p.disabled }, p.children);
  let mod;
  const handle = mount((react) => {
    if (!mod) mod = loadWith(path.join(COMPONENTS, 'AskMeTab.tsx'), {
      react,
      'react-i18next': i18n,
      '@/store/store': { useStore: (sel) => (typeof sel === 'function' ? sel(store) : store) },
      '@/i18n/useDirection': { useRtl: () => false },
      '@/markdown/MarkdownPreview': { MarkdownPreview: (p) => React.createElement('div', null, p.source ?? null) },
      './PixelButton': { PixelButton: Button },
      './PixelBadge': { PixelBadge: (p) => React.createElement('span', null, p.children) },
      './TasksKanban': {
        useLedgerTasks: () => [ledger.tasks, (next) => { ledger.tasks = next; }],
        openQuestion: (t) => (t.humanQA ?? []).find((e) => !e.a && !e.dismissedAt) ?? null,
        waitsOnHuman: (t) => (t.humanQA ?? []).some((e) => !e.a && !e.dismissedAt)
      },
      './askMeOrder': loadTs('src/renderer/src/components/askMeOrder.ts'),
      '@shared/imeGuard': loadTs('src/shared/imeGuard.ts')
    });
    return mod.AskMeTab();
  });
  const tree = () => handle.get();
  const buttons = () => findAll(tree(), Button);
  const banners = () => findTag(tree(), 'div').filter((d) => d.props['data-askme-stranded']);
  return { handle, tree, buttons, banners };
}

test('t774 RYAN H3: the retry survives leaving the tab and coming back', async (t) => {
  // A successful patch followed by a refused notify: the answer is saved, the draft is
  // cleared, the card stops being "waiting". Round 1 kept the retry in the tab's own
  // state, so switching tabs — which unmounts this view — erased the only record that a
  // task was blocked with an answer nobody had been told about.
  const store = fakeStore();
  const ledger = { tasks: [TASK] };
  let patches = 0;
  let notifyOk = false;
  const cth = {
    hivePatchTask: async () => { patches += 1; return { ok: true }; },
    hiveSend: async () => (notifyOk ? { ok: true } : { ok: false, error: 'god inbox is full' })
  };
  store.answerDrafts = { [TASK.id]: 'The annual one, on the team card.' };

  borrowWindow(t, cth);
  const first = askMeTab(store, ledger);
  await settle();
  // The real send button on the real card.
  const send = first.buttons().find((b) => !b.props.disabled);
  await send.props.onClick();
  await settle();

  assert.equal(patches, 1, 'the answer was written once');
  assert.equal(store.answerDrafts[TASK.id], '', 'and the draft was cleared, which is fine — it IS saved');
  assert.equal(Object.keys(store.pendingAnswerNotices).length, 1, 'the retry is recorded outside the tab');
  assert.equal(first.banners().length, 1, 'and shown');

  // Ordinary navigation: this view unmounts, another tab mounts, then back again.
  first.handle.unmount();
  const second = askMeTab(store, ledger);
  await settle();

  assert.equal(second.banners().length, 1, 'the warning is still there after the round trip');

  notifyOk = true;
  const retry = second.buttons().find((b) => !b.props.disabled);
  await retry.props.onClick();
  await settle();

  assert.equal(second.banners().length, 0, 'a confirmed delivery is the only thing that clears it');
  assert.equal(Object.keys(store.pendingAnswerNotices).length, 0);
  assert.equal(patches, 1, 'and the retry re-sent the NOTICE only — the answer was never written twice');
});

test('t774 RYAN H3 (control): a notify that succeeds first time leaves nothing behind', async (t) => {
  const store = fakeStore();
  const ledger = { tasks: [TASK] };
  let patches = 0;
  const cth = {
    hivePatchTask: async () => { patches += 1; return { ok: true }; },
    hiveSend: async () => ({ ok: true })
  };
  store.answerDrafts = { [TASK.id]: 'The annual one.' };

  borrowWindow(t, cth);
  const tab = askMeTab(store, ledger);
  await settle();
  const send = tab.buttons().find((b) => !b.props.disabled);
  await send.props.onClick();
  await settle();

  assert.equal(patches, 1);
  assert.equal(Object.keys(store.pendingAnswerNotices).length, 0, 'nothing is owed, so nothing is remembered');
  assert.equal(tab.banners().length, 0);
});

/* ═════ RYAN R2 follow-up — the debounce had its own generation problem ═════ */

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('t774 RYAN R2: an edit made DURING the debounce invalidates a reply already in flight', async (t) => {
  // Ryan's sequence, and the reason "a ticket per write" was not yet enough: round 2
  // allocated the ticket INSIDE the 400ms timeout. While a newer edit sat in the debounce
  // its generation did not exist yet, so an older reply still looked current and wrote its
  // rollback over the number the user had just typed.
  //
  // And it did not end as a flicker. The newer save then landed on the `ok` branch, which
  // only updates `confirmed.current` — so the screen stayed on the OLD cadence, reporting
  // a failure, after both operations had finished. A permanent disagreement between what
  // is stored and what is shown, which is the fault this whole card is about.
  const held = deferred();
  let calls = 0;
  borrowWindow(t, {
    getContextTrigger: async () => CADENCE(1000),
    setContextTrigger: (cfg) => {
      calls += 1;
      return calls === 1 ? held.promise : Promise.resolve({ ok: true, config: cfg });
    }
  });
  const h = contextHook();
  await settle();
  assert.equal(h.get().cfg.compact.everyMs, 1000, 'the stored cadence to begin with');

  // A: edited and dispatched, its reply held open.
  h.get().patch('compact', { everyMs: 2000 });
  await wait(450);
  assert.equal(calls, 1, 'A is in flight');

  // B: edited while A is still out. This is the edit that must win.
  h.get().patch('compact', { everyMs: 3000 });
  assert.equal(h.get().cfg.compact.everyMs, 3000, 'the screen shows what was just typed');

  // A comes back refused, carrying the cadence that was stored before any of this.
  held.resolve({ ok: false, config: CADENCE(1000), error: 'refused' });
  await settle();
  assert.equal(h.get().cfg.compact.everyMs, 3000,
    "a superseded reply may not write over the user's newer edit");
  assert.equal(h.get().save.status, 'ok', 'nor raise an alarm about a cadence nobody is asking for any more');

  // B's own debounce fires and lands.
  await wait(450);
  await settle();
  assert.equal(calls, 2, 'B was dispatched');
  assert.equal(h.get().cfg.compact.everyMs, 3000, 'screen and stored agree once everything has settled');
  assert.equal(h.get().save.status, 'ok');
});

test('t774 RYAN R2 (control): with no newer edit, a refused reply DOES still roll back', async (t) => {
  // The counterfactual that keeps the fix honest. Dropping stale replies must not turn
  // into dropping replies in general — the rollback M2 exists for has to survive.
  borrowWindow(t, {
    getContextTrigger: async () => CADENCE(1000),
    setContextTrigger: async () => ({ ok: false, config: CADENCE(1000), error: 'refused' })
  });
  const h = contextHook();
  await settle();

  h.get().patch('compact', { everyMs: 2000 });
  await wait(450);
  await settle();

  assert.equal(h.get().cfg.compact.everyMs, 1000, 'nothing newer was typed, so the rollback stands');
  assert.equal(h.get().save.status, 'failed');
});

test('t774 RYAN R2: ordinary typing still collapses into ONE write', async (t) => {
  // A ticket per keystroke is fine as long as the debounce still does its job: three
  // quick edits are one dispatch, and it is the last value that goes.
  let sent = [];
  borrowWindow(t, {
    getContextTrigger: async () => CADENCE(1000),
    setContextTrigger: async (cfg) => { sent.push(cfg.compact.everyMs); return { ok: true, config: cfg }; }
  });
  const h = contextHook();
  await settle();

  h.get().patch('compact', { everyMs: 2000 });
  h.get().patch('compact', { everyMs: 3000 });
  h.get().patch('compact', { everyMs: 4000 });
  await wait(450);
  await settle();

  assert.deepEqual(sent, [4000], 'one write, carrying the last thing typed');
  assert.equal(h.get().cfg.compact.everyMs, 4000);
  assert.equal(h.get().save.status, 'ok');
});

/* ═══ KELLY M6 — a presence assertion cannot fail for a DUPLICATION ═══ */

/**
 * The gap Kelly measured, and it is the same family as everything else in this card.
 *
 * Chasing her G2 finding turned up a real defect: the not-saved note stored the copy as a
 * fallback while the render already prefixed it, so with no reason the sentence appeared
 * TWICE on screen. I fixed it — and then every render assertion I own is
 * `assert.match(html, /data-.../)`, which asks whether the note EXISTS. A sentence printed
 * twice exists. Her counterfactual (restore the `outcome.reason || translate(...)`
 * fallback) therefore survives green: the defect I found and fixed is invisible to my own
 * tests, so reverting the fix tomorrow would break nothing.
 *
 * "Is it there" and "is it there once" are different questions, and only the second one
 * can fail for this. So these count.
 *
 * They also have to drive the REAL `sendAnswer`, not force the note into state: the
 * mutant changes what is STORED, not what is drawn, so a test that seeds the state itself
 * would render identically before and after it and let M6 through.
 */

/** How many times `needle` appears in `html`. */
const countOf = (html, needle) => html.split(needle).length - 1;

const NOT_SAVED = 'askMe.answerNotSaved';

/** Run the real sendAnswer against a failing save, then render what the user would see. */
async function failedSave(t, patchReply) {
  const store = fakeStore();
  const ledger = { tasks: [TASK] };
  borrowWindow(t, {
    hivePatchTask: async () => {
      if (patchReply instanceof Error) throw patchReply;
      return patchReply;
    },
    hiveSend: async () => ({ ok: true })
  });
  store.answerDrafts = { [TASK.id]: 'The annual one, on the team card.' };

  const tab = askMeTab(store, ledger);
  await settle();
  const send = tab.buttons().find((b) => !b.props.disabled);
  await send.props.onClick();
  await settle();

  return renderToStaticMarkup(React.createElement(React.Fragment, null, tab.tree()));
}

test('t774 KELLY M6: with NO reason, the not-saved sentence is printed exactly ONCE', async (t) => {
  // The exact shape the fallback duplicated: a refusal that carries no reason of its own.
  const html = await failedSave(t, { ok: false });

  assert.match(html, /data-askme-save-note/, 'the note is drawn at all');
  assert.equal(countOf(html, NOT_SAVED), 1,
    'once. Printed twice it is still "present", which is why presence could not catch this');
});

test('t774 KELLY M6: a REJECTED save says it once too', async (t) => {
  // A bridge that throws leaves `patch` null, so the reason is empty by a second route.
  // Ryan's two mutants fell on exactly this case and the one above.
  const html = await failedSave(t, new Error('bridge is gone'));

  assert.match(html, /data-askme-save-note/);
  assert.equal(countOf(html, NOT_SAVED), 1);
});

test('t774 KELLY M6: WITH a reason, the copy is still once — and the reason joins it', async (t) => {
  // The control that keeps the assertion honest: counting must not be satisfied by a
  // component that dropped the reason, nor by one that stopped printing the copy.
  const html = await failedSave(t, { ok: false, error: 'task changed underneath' });

  assert.equal(countOf(html, NOT_SAVED), 1, 'the copy once');
  assert.equal(countOf(html, 'task changed underneath'), 1, 'and the reason once, beside it');
});

test('t774 KELLY M6 (control): a save that SUCCEEDS prints the sentence zero times', async (t) => {
  // Without this, a component that never drew the note would pass every count above by
  // way of a different bug.
  const store = fakeStore();
  const ledger = { tasks: [TASK] };
  borrowWindow(t, { hivePatchTask: async () => ({ ok: true }), hiveSend: async () => ({ ok: true }) });
  store.answerDrafts = { [TASK.id]: 'The annual one.' };

  const tab = askMeTab(store, ledger);
  await settle();
  await tab.buttons().find((b) => !b.props.disabled).props.onClick();
  await settle();

  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, tab.tree()));
  assert.equal(countOf(html, NOT_SAVED), 0, 'nothing failed, so nothing is said');
  assert.doesNotMatch(html, /data-askme-save-note/);
});

/* ═══ KELLY M1 — the HEADLINE defect had no removal-red ═══ */

/**
 * The most uncomfortable finding of the card, and she is right.
 *
 * Deleting the call-site guard `if (outcome.sent)` re-introduces the original P1 — the
 * draft is cleared whether or not the send was confirmed — and the whole suite stayed
 * green, 97/97. The reason is subtle and worth naming: every H1 test above edits the
 * draft WHILE the send is in flight, so what saves them is the equality check inside
 * `clearSubmitted`, not the guard. Two defences, and the tests only ever exercised the
 * second one.
 *
 * So this is the PLAIN case, the one a person actually hits: type a reply, press send,
 * it is refused, touch nothing meanwhile. The draft must still be there. Nothing about
 * concurrency, which is exactly why it reaches the guard the other tests walk past.
 *
 * A defect can have two guards and a test suite that only ever proves one of them.
 */

test('t774 KELLY M1: a refused send with NOBODY typing still keeps the draft', async (t) => {
  const pending = deferred();
  borrowWindow(t, { hiveInbox: async () => INBOX, hiveSend: () => pending.promise });
  const p = threadsPanel();
  await settle();

  p.type(0, 'the reply, typed once and then left alone');
  const inFlight = p.send(0);

  // No edit while it is out. This is the ordinary case, and the only one that can reach
  // the call-site guard: with the draft unchanged, `clearSubmitted` WOULD clear it.
  pending.resolve({ ok: false, error: 'refused' });
  await inFlight;
  await settle();

  assert.equal(p.shown(0), 'the reply, typed once and then left alone',
    'a refusal must not touch draft state at all — this is the original P1');
  assert.equal(p.notes().length, 1, 'and the person is told why it is still sitting there');
});

test('t774 KELLY M1 (control): the same plain case, CONFIRMED, does clear', async (t) => {
  // Without this, a call site that never cleared anything would pass the test above, and
  // the box would keep a reply that had already gone out.
  const pending = deferred();
  borrowWindow(t, { hiveInbox: async () => INBOX, hiveSend: () => pending.promise });
  const p = threadsPanel();
  await settle();

  p.type(0, 'this one really goes');
  const inFlight = p.send(0);
  pending.resolve({ ok: true });
  await inFlight;
  await settle();

  assert.equal(p.shown(0), '', 'a confirmed send clears it');
  assert.equal(p.notes().length, 0);
});

/* ═══ KELLY M4 — H3 was tested against a hand-written copy of the store ═══ */

/**
 * The other gap, and it is a different shape from M1: the test was not weak, it was
 * pointed at the wrong object. `fakeStore()` above is my own reimplementation of
 * `rememberAnswerNotice` / `forgetAnswerNotice`, written in this file. It proves AskMeTab
 * uses a store correctly. It cannot prove anything about the store the app actually
 * ships — and gutting the real slice left every test green, 280/280.
 *
 * A fake that is faithful today is still a second implementation, and only one of the two
 * gets shipped. So these drive the REAL slice out of store.ts.
 */

const realStore = () => loadTs('src/renderer/src/store/store.ts').useStore;

const NOTICE = (id, over = {}) => ({
  id, title: 'Approve the vendor account', question: 'Which plan?',
  answer: 'The annual one.', reason: 'god inbox is full', ...over
});

test('t774 KELLY M4: the REAL store remembers a pending notice, keyed by task', () => {
  const useStore = realStore();
  const { rememberAnswerNotice, forgetAnswerNotice } = useStore.getState();
  try {
    assert.deepEqual(useStore.getState().pendingAnswerNotices, {}, 'nothing is owed to begin with');

    rememberAnswerNotice(NOTICE('t-901'));
    assert.deepEqual(Object.keys(useStore.getState().pendingAnswerNotices), ['t-901']);
    assert.equal(useStore.getState().pendingAnswerNotices['t-901'].answer, 'The annual one.',
      'the answer is carried, because the retry needs it and the draft is gone');

    // A second card owes something too; they must not overwrite each other.
    rememberAnswerNotice(NOTICE('t-902', { title: 'Buy the domain' }));
    assert.deepEqual(Object.keys(useStore.getState().pendingAnswerNotices).sort(), ['t-901', 't-902']);
  } finally {
    forgetAnswerNotice('t-901'); forgetAnswerNotice('t-902');
  }
});

test('t774 KELLY M4: remembering the SAME task again replaces it — a retry updates its reason', () => {
  const useStore = realStore();
  const { rememberAnswerNotice, forgetAnswerNotice } = useStore.getState();
  try {
    rememberAnswerNotice(NOTICE('t-901', { reason: 'god inbox is full' }));
    rememberAnswerNotice(NOTICE('t-901', { reason: 'bridge is gone' }));

    const all = useStore.getState().pendingAnswerNotices;
    assert.deepEqual(Object.keys(all), ['t-901'], 'one card, one notice — never a growing pile');
    assert.equal(all['t-901'].reason, 'bridge is gone', 'and it carries the LATEST reason');
  } finally { forgetAnswerNotice('t-901'); }
});

test('t774 KELLY M4: forgetting removes only that task, and only on a confirmed delivery', () => {
  const useStore = realStore();
  const { rememberAnswerNotice, forgetAnswerNotice } = useStore.getState();
  try {
    rememberAnswerNotice(NOTICE('t-901'));
    rememberAnswerNotice(NOTICE('t-902'));

    forgetAnswerNotice('t-901');
    assert.deepEqual(Object.keys(useStore.getState().pendingAnswerNotices), ['t-902'],
      'the other card still owes its notice');

    // Forgetting something that was never there must not invent state or throw.
    const before = useStore.getState().pendingAnswerNotices;
    forgetAnswerNotice('t-never');
    assert.equal(useStore.getState().pendingAnswerNotices, before,
      'an unknown id is a no-op, down to the identity of the map');
  } finally { forgetAnswerNotice('t-902'); }
});

test('t774 KELLY M4: the real slice survives an unrelated store write', () => {
  // The point of H3: the notice has to outlive ordinary app activity, because the tab
  // that showed it unmounts on any navigation.
  const useStore = realStore();
  const { rememberAnswerNotice, forgetAnswerNotice, setAnswerDraft } = useStore.getState();
  try {
    rememberAnswerNotice(NOTICE('t-901'));
    setAnswerDraft('t-903', 'half a sentence somewhere else');

    assert.deepEqual(Object.keys(useStore.getState().pendingAnswerNotices), ['t-901'],
      'a write to a neighbouring slice does not disturb it');
    assert.equal(useStore.getState().answerDrafts['t-903'], 'half a sentence somewhere else');
  } finally { forgetAnswerNotice('t-901'); }
});
