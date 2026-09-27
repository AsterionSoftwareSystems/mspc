'use strict';

/**
 * t-777 (renderer half) — THE TAB ASKS MAIN WHAT IT STILL OWES, AND RECORDS WHAT IT DELIVERS.
 *
 * `askMeNotified.ts` decides what is owed; these cases pin the two places the component has to
 * touch it, because a rule nobody calls is not a feature:
 *
 *   - on mount, the tab rebuilds the pending notices from main — that is what makes the warning
 *     survive a RESTART, where the store starts empty;
 *   - whenever the god is successfully told, the tab records it, so the same notice does not come
 *     back on the next start. Both the first-try success and the retry do this: the retry is the
 *     one that matters, since it is the path a failed notice actually leaves by.
 *
 * The hooks runtime is the one t-774 (Ryan R2) introduced for exactly this component family: it
 * keys state cells by call order and re-runs on a setter, so production code is subject to React's
 * real rule. It is NOT React — no reconciliation, no DOM. Declared, as that file declares it.
 *
 * STUBBED ON PURPOSE, and it matters for what these prove: the kanban's selection helpers
 * (`openQuestion`, `waitsOnHuman`, `useLedgerTasks`) are stubbed, so these cases say nothing about
 * WHICH card is waiting — they are about the notice plumbing. The selection rules have their own
 * tests, and `askMeNotified`'s rules have theirs.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');

const ROOT = path.join(__dirname, '..');
const COMPONENTS = path.join(ROOT, 'src/renderer/src/components');

/** The t-774 R2 runtime, trimmed to what this file drives. */
function mount(fn) {
  const cells = []; let cursor = 0; let result; let depth = 0;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = { v: typeof initial === 'function' ? initial() : initial };
      const cell = cells[i];
      return [cell.v, (next) => { cell.v = typeof next === 'function' ? next(cell.v) : next; run(); }];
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
      const v = factory(); cells[i] = { v, deps }; return v;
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
    createElement: React.createElement, Fragment: React.Fragment
  };
  react.useLayoutEffect = react.useEffect;
  react.default = react;
  function run() { if (depth > 0) return; depth += 1; try { cursor = 0; result = fn(react); } finally { depth -= 1; } }
  run();
  return { get: () => result, rerender: run, unmount: () => { for (const c of cells) if (c && c.cleanup) c.cleanup(); } };
}

function loadWith(entry, stubs) {
  const cache = {};
  const load = (abs) => {
    if (cache[abs]) return cache[abs];
    const out = ts.transpileModule(fs.readFileSync(abs, 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022, esModuleInterop: true },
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

let PIXEL = null;
const settle = async (turns = 8) => { for (let i = 0; i < turns; i += 1) await Promise.resolve(); };

/** Every node of a given element type in the tree the component returned. */
function findTag(node, tag, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const n of node) findTag(n, tag, out); return out; }
  if (node.type === tag) out.push(node);
  if (node.props && node.props.children !== undefined) findTag(node.props.children, tag, out);
  return out;
}

/** Press the retry button on a stranded notice — the path a failed notice actually leaves by. */
function pressRetry(handle, Pixel) {
  const retry = findTag(handle.get(), Pixel).find((b) => b.props.children === 'askMe.retryNotify');
  assert.ok(retry, 'precondition: the stranded notice offers a retry');
  // Kelly, in the gate: calling onClick on a DISABLED control presses a button no person could.
  // Today the label flips with the state so the finder above would miss it — that is incidental
  // protection, and incidental protection is not a guard. This one is the guard.
  assert.equal(retry.props.disabled, false, 'and a person could actually press it');
  retry.props.onClick();
}

/** Type an answer and press the card's own send button, the way a person would. A PixelButton is
 *  a component, so it is found by its stub's TYPE — searching for the host tag 'button' finds only
 *  the raw ones and would quietly miss every real control on the card. */
function answerAndSend(handle, Pixel, text) {
  const box = findTag(handle.get(), 'textarea')[0];
  assert.ok(box, 'precondition: the open ask has an answer box');
  box.props.onChange({ target: { value: text } });
  handle.rerender();
  const buttons = findTag(handle.get(), Pixel);
  const send = buttons.find((b) => b.props.children === 'askMe.respond');
  assert.ok(send, `precondition: the card has a send button (saw ${buttons.map((b) => JSON.stringify(b.props.children)).join(' | ')})`);
  assert.equal(send.props.disabled, false, 'and a person could actually press it');
  send.props.onClick();
}

const OPEN = { q: 'ship it?', askedAt: '2026-09-26T09:00:00.000Z' };
const TASK = { id: 't-1', title: 'the blocked card', status: 'blocked', humanQA: [OPEN] };

/** Mount AskMeTab over a scripted bridge, and keep every call it makes. */
function askMeTab(t, bridge, task = TASK) {
  const calls = { pending: 0, marked: [], attempted: [], sent: [], patched: [], remembered: [], forgotten: [] };
  const store = {
    agents: [], restorableAgents: [], pendingAnswerNotices: {},
    answerDrafts: {},
    setAnswerDraft: (id, text) => { store.answerDrafts = { ...store.answerDrafts, [id]: text }; },
    openTaskDetail: () => {},
    rememberAnswerNotice: (n) => { calls.remembered.push(n); store.pendingAnswerNotices[n.id] = n; },
    forgetAnswerNotice: (id) => { calls.forgotten.push(id); delete store.pendingAnswerNotices[id]; }
  };
  const had = 'window' in global; const prior = global.window;
  const cth = {
    askMePendingNotices: async () => {
      calls.pending += 1;
      if (bridge.owedFails) throw new Error('main not ready');
      return bridge.owed ?? [];
    },
    askMeMarkNotified: async (id, askedAt, index) => { calls.marked.push([id, askedAt, index]); return { ok: true }; },
    askMeMarkAttempted: async (id, askedAt, index) => { calls.attempted.push([id, askedAt, index]); return { ok: true }; },
    hivePatchTask: async (id, patch) => { calls.patched.push([id, patch]); return bridge.patch ?? { ok: true }; },
    hiveSend: async (msg) => { calls.sent.push(msg); return bridge.send ?? { ok: true }; },
    hiveTasks: async () => ({ tasks: [task] })
  };
  // t-777 R6: an older preload simply does not CARRY these, so they have to be absent before the
  // component mounts. Deleting them afterwards proves nothing — the effect has already run, which
  // is the same trap R3 had and the reason that case now arms its failure before mounting.
  if (bridge.without) {
    delete cth.askMePendingNotices; delete cth.askMeMarkNotified; delete cth.askMeMarkAttempted;
  }
  global.window = { cth };
  t.after(() => { if (had) global.window = prior; else delete global.window; });

  const Button = (p) => React.createElement('button', null, p.children);
  const stubs = {
    'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
    '@/store/store': { useStore: (sel) => sel(store) },
    '@/markdown/MarkdownPreview': { MarkdownPreview: () => null },
    '@shared/imeGuard': { isComposingKey: () => false },
    '@/i18n/useDirection': { useRtl: () => false },
    './PixelButton': { PixelButton: Button },
    './PixelBadge': { PixelBadge: (p) => React.createElement('span', null, p.children) },
    './TasksKanban': {
      useLedgerTasks: () => [[task], () => {}],
      openQuestion: (c) => (c.humanQA ?? []).find((e) => !e.a && !e.dismissedAt) ?? null,
      waitsOnHuman: (c) => (c.humanQA ?? []).some((e) => !e.a && !e.dismissedAt)
    }
  };
  let mod;
  const handle = mount((react) => {
    if (!mod) mod = loadWith(path.join(COMPONENTS, 'AskMeTab.tsx'), { ...stubs, react });
    return mod.AskMeTab({});
  });
  calls.Pixel = Button; PIXEL = Button;
  return { handle, calls, store, Pixel: Button };
}

/* ───────────── R1 · the restart case the card exists for ───────────── */

test('t-777 (R1) on mount the tab rebuilds what main says is still owed', async (t) => {
  const owed = [{ id: 't-9', title: 'stranded card', question: 'go?', answer: 'yes',
    askedAt: '2026-09-25T08:00:00.000Z', index: 2 }];
  const { calls, store } = askMeTab(t, { owed });
  await settle();

  assert.equal(calls.pending, 1, 'it has to ASK — after a restart the store knows nothing');
  assert.deepEqual(calls.remembered, [{ id: 't-9', title: 'stranded card', question: 'go?',
    answer: 'yes', reason: '', askedAt: '2026-09-25T08:00:00.000Z', index: 2 }]);
  assert.deepEqual(Object.keys(store.pendingAnswerNotices), ['t-9']);
});

test('t-777 (R2) the entry identity survives the round trip, so a retry can record itself', async (t) => {
  const owed = [{ id: 't-9', title: 'stranded', question: 'go?', answer: 'yes',
    askedAt: '2026-09-25T08:00:00.000Z', index: 2 }];
  const { calls } = askMeTab(t, { owed });
  await settle();
  const notice = calls.remembered[0];
  assert.equal(notice.askedAt, '2026-09-25T08:00:00.000Z');
  assert.equal(notice.index, 2, 'without these two the marker could only guess which ask it was');
});

test('t-777 (R3) a bridge that REJECTS leaves the board working and remembers nothing', async (t) => {
  // The failure has to be armed BEFORE the mount: the effect runs once, and swapping the bridge
  // afterwards would test nothing — an earlier version of this case did exactly that.
  const { handle, calls } = askMeTab(t, { owedFails: true });
  await settle();

  assert.equal(calls.pending, 1, 'it asked');
  assert.deepEqual(calls.remembered, [], 'and a main that cannot answer invents no notices');
  assert.ok(handle.get(), 'the board still renders: this list is a warning, not the page');
  assert.ok(findTag(handle.get(), 'textarea').length, 'and the open ask is still answerable');
});

test('t-777 (R6) a bridge WITHOUT these methods costs the marker, never the tab', async (t) => {
  // A renderer can load against an older preload while a packaged app is mid-upgrade. Calling a
  // method that is not there throws inside the effect and takes the whole tab down over a warning
  // list — which is exactly what my first version did to t-774's own harness: six red cases in
  // the full suite that no focused run of mine could see, because they mount this component with
  // their own `cth`.
  const { handle, calls, Pixel } = askMeTab(t, { without: true });
  await settle();

  assert.equal(calls.pending, 0, 'there was nothing to call');
  assert.ok(findTag(handle.get(), 'textarea').length, 'the board still renders and still answers');
  answerAndSend(handle, Pixel, 'yes, go');
  await settle(12);
  assert.equal(calls.sent.length, 1, 'the god is still told — only the marker is skipped');
  assert.deepEqual(calls.marked, []);
});

/* ───────────── R4–R5 · recording what was delivered ───────────── */

test('t-777 (R7) a RETRY that lands records the marker with the notice\'s own identity', async (t) => {
  // Angela's R2: nothing pressed this button, so both halves of the retry could have been dead or
  // lying and the suite would not have moved. It is the half that matters — a notice only ever
  // leaves by this door, and if the delivery is not recorded the restart brings it straight back.
  const owed = [{ id: 't-9', title: 'stranded', question: 'go?', answer: 'yes',
    askedAt: '2026-09-25T08:00:00.000Z', index: 2 }];
  const { handle, calls, Pixel } = askMeTab(t, { owed });
  await settle();
  handle.rerender();

  pressRetry(handle, Pixel);
  await settle(12);

  assert.equal(calls.sent.length, 1, 'the notice is re-sent (and only the notice)');
  assert.deepEqual(calls.patched, [], 'the answer is never re-saved');
  assert.deepEqual(calls.marked, [['t-9', '2026-09-25T08:00:00.000Z', 2]],
    "with THIS entry's identity — not the ('', 0) a defaulted notice would send");
  assert.deepEqual(calls.forgotten, ['t-9']);
});

test('t-777 (R8) a RETRY that fails records nothing and keeps the notice', async (t) => {
  const owed = [{ id: 't-9', title: 'stranded', question: 'go?', answer: 'yes',
    askedAt: '2026-09-25T08:00:00.000Z', index: 2 }];
  const { handle, calls, Pixel } = askMeTab(t, { owed, send: { ok: false, error: 'still down' } });
  await settle();
  handle.rerender();

  pressRetry(handle, Pixel);
  await settle(12);

  assert.deepEqual(calls.marked, [], 'marking here is how a still-undelivered notice disappears');
  assert.deepEqual(calls.forgotten, [], 'and it stays on screen');
  assert.equal(calls.remembered.at(-1).reason, 'still down', 'with the reason it failed for');
});

test('t-777 (R4) answering successfully records the marker with this entry\'s identity', async (t) => {
  const { handle, calls, Pixel } = askMeTab(t, { owed: [] });
  await settle();
  answerAndSend(handle, Pixel, 'yes, go');
  await settle(12);

  assert.equal(calls.sent.length, 1, 'the god was told');
  assert.deepEqual(calls.marked, [['t-1', '2026-09-26T09:00:00.000Z', 0]],
    'and the delivery is recorded against THIS entry, so a restart does not resurrect it');
});

test('t-777 (R5) a notify that fails records NOTHING — that is what keeps the notice owed', async (t) => {
  const { handle, calls, Pixel } = askMeTab(t, { owed: [], send: { ok: false, error: 'god unreachable' } });
  await settle();
  answerAndSend(handle, Pixel, 'yes, go');
  await settle(12);

  assert.deepEqual(calls.marked, [], 'marking a failed notice is how the breadcrumb gets lost');
  assert.equal(calls.remembered.length, 1, 'it becomes a pending notice instead');
  assert.equal(calls.remembered[0].askedAt, '2026-09-26T09:00:00.000Z');
  assert.equal(calls.remembered[0].index, 0);
});

/* ───────────── R9 · the attempt is what stops an imported answer becoming a notice ───────────── */

test('t-777 (R9) sending records the ATTEMPT, whether or not the god answers', async (t) => {
  // Kelly's gate finding, on the renderer side. Main decides pending from "answered AND attempted
  // HERE AND not told"; if the tab never records the attempt, a locally answered card that fails
  // to notify stops being owed — the card's whole point — while an imported answer, which never
  // passes through here, correctly stays silent. Both halves ride on this one call.
  const { handle, calls, Pixel } = askMeTab(t, { owed: [], send: { ok: false, error: 'god unreachable' } });
  await settle();
  answerAndSend(handle, Pixel, 'yes, go');
  await settle(12);

  assert.deepEqual(calls.attempted, [['t-1', '2026-09-26T09:00:00.000Z', 0]],
    'the attempt is recorded against THIS entry, with the identity main keys by');
  assert.deepEqual(calls.marked, [], 'and a failed send still records no delivery');
});

test('t-777 (R10) the attempt is recorded even when the send SUCCEEDS', async (t) => {
  // Recorded before the await, not after the reply: a process killed mid-notify has to leave the
  // attempt behind, and "only on failure" would be a rule the code cannot know at the time.
  const { handle, calls, Pixel } = askMeTab(t, { owed: [] });
  await settle();
  answerAndSend(handle, Pixel, 'yes, go');
  await settle(12);

  assert.deepEqual(calls.attempted, [['t-1', '2026-09-26T09:00:00.000Z', 0]]);
  assert.deepEqual(calls.marked, [['t-1', '2026-09-26T09:00:00.000Z', 0]], 'and the delivery too');
});
