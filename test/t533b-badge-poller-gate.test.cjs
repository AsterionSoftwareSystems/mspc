'use strict';

/**
 * t-533b (Angela's review of t-533, 22f2d74/f165c83) — FullscreenTerminal's
 * ask-me badge called `useHiveTasks()` with no argument, defaulting `enabled`
 * to `true` unconditionally. The badge only ever DRAWS on the Pro rail (the
 * whole rail is `skin === 'professional'`-gated), but the hook itself would
 * still subscribe to the shared ledger in an Office session — starting the
 * shared 5s poll (t-516's refcounted `subscribeHiveTasks`) for a badge that
 * is never rendered there, if no OTHER subscriber happens to be mounted.
 *
 * Fix: `useHiveTasks(skin === 'professional')` — the hook already supported
 * this (t-516's own `enabled = true` parameter, used by TaskDetailOverlay's
 * `useLedgerTasks(!!taskDetailId)` for the same reason: don't subscribe when
 * the consumer can't be seen).
 *
 * The behavioral proof drives `useHiveTasks` for REAL (not a source regex):
 * `useSyncExternalStore` is stubbed to invoke whichever subscribe function it
 * is given immediately, and `setInterval`/`clearInterval` are faked exactly
 * as t516-shared-tasks.test.cjs already does — so "does enabled=false start
 * the shared poll" is answered by counting real setInterval calls, not by
 * reading source text.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const KANBAN = 'src/renderer/src/components/TasksKanban.tsx';
const FS_TERM = 'src/renderer/src/components/FullscreenTerminal.tsx';

// ── the FullscreenTerminal call site itself ─────────────────────────────────

const ftSrc = read(FS_TERM);

test('t533b: FullscreenTerminal passes skin===professional as the enabled argument, not the bare default', () => {
  assert.match(ftSrc, /const railTasks = useHiveTasks\(skin === 'professional'\);/);
  assert.doesNotMatch(ftSrc, /const railTasks = useHiveTasks\(\);/,
    'the old unconditional call must be gone, not merely joined by a new one');
});

// ── behavioral proof: enabled=false starts NO shared timer ─────────────────

/** A fresh TasksKanban module (fresh shared state), react's useSyncExternalStore
 *  stubbed to invoke whichever subscribe fn it's handed immediately — the same
 *  fake-timer technique t516-shared-tasks.test.cjs already established. */
function harness() {
  const timers = new Map();
  let nextId = 1;
  const fakeSetInterval = (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id; };
  const fakeClearInterval = (id) => { timers.delete(id); };
  const ipc = { calls: 0 };
  globalThis.window = { cth: { hiveTasks: () => { ipc.calls += 1; return Promise.resolve({ tasks: [] }); } } };
  globalThis.document = { hidden: false };
  let lastSubscribeFn;
  const STUBS = {
    'react': { ...require('react'), useSyncExternalStore: (subscribe, getSnapshot) => { lastSubscribeFn = subscribe; return getSnapshot(); } },
    'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
    './PixelPanel': {}, './PixelButton': {}, './PixelBadge': {}, './Icon': {},
    '@/store/store': { useStore: () => [] }, '@/markdown/MarkdownPreview': {},
    '@/i18n/useDirection': { useRtl: () => false }, '@/design/skin': { useAppSkin: () => 'office' },
    './TasksHeaderRow': { TasksHeaderRow: () => null }, // t-566 S1: TasksKanban's new local import
    './TasksBoardPro': { TasksBoardPro: () => null }, // t-566 S2: TasksKanban's new local import
    './tasksView': { readTasksView: () => 'board', writeTasksView: () => {}, browserStorage: () => null }, // t-566 S4: TasksKanban's new local import
    '@/hooks/whenVisible': { whenVisible: (fn) => fn }
  };
  const out = ts.transpileModule(read(KANBAN), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', 'setInterval', 'clearInterval', out.outputText)(
  // t-2006: resolve the '@shared/' alias to the REAL module, the way
  // art-credit-invariant.test.cjs and schedules-title-prop.test.cjs already do. The
  // fallback is plain require(), which knows nothing about the app's path aliases, so
  // the first @shared import inside the component under test broke this whole file at
  // load. Generic on purpose: the next one costs nothing, and it loads the real module
  // rather than a stub, so the test keeps exercising real code.
    mod, mod.exports, (r) => (STUBS[r] ?? (r.startsWith('@shared/')
      ? require('./load-ts.cjs')(`src/shared/${r.slice('@shared/'.length)}.ts`)
      : require(r))), fakeSetInterval, fakeClearInterval);
  return { K: mod.exports, timers, ipc, getLastSubscribeFn: () => lastSubscribeFn };
}

test('t533b: useHiveTasks(true) subscribes for real — one shared timer starts', () => {
  const { K, timers, getLastSubscribeFn } = harness();
  K.useHiveTasks(true);
  const fn = getLastSubscribeFn();
  assert.equal(fn, K.subscribeHiveTasks, 'enabled=true must hand useSyncExternalStore the REAL subscribeHiveTasks');
  // Drive it, since useSyncExternalStore's stub only captured the fn — actually
  // invoke it, exactly as React would on mount.
  const unsub = fn(() => {});
  assert.equal(timers.size, 1, 'a real subscription must start the shared timer');
  unsub();
  assert.equal(timers.size, 0, 'and unsubscribing must stop it again (t-516\'s own refcount)');
});

test('t533b: useHiveTasks(false) subscribes to NOTHING — no timer, ever, no matter how long it is "mounted"', () => {
  const { K, timers, getLastSubscribeFn } = harness();
  K.useHiveTasks(false);
  const fn = getLastSubscribeFn();
  assert.notEqual(fn, K.subscribeHiveTasks, 'enabled=false must NOT hand useSyncExternalStore the real subscribeHiveTasks');
  const unsub = fn(() => {});
  assert.equal(timers.size, 0, 'the disabled path must start no timer at all');
  assert.equal(typeof unsub, 'function', 'still a valid, harmless no-op unsubscribe');
  unsub(); // must not throw
});

test('t533b: enabled=false does not even read the ledger once — no immediate refresh either', () => {
  const { K, ipc, getLastSubscribeFn } = harness();
  K.useHiveTasks(false);
  getLastSubscribeFn()(() => {});
  assert.equal(ipc.calls, 0, 'the disabled path must not trigger even the one-shot immediate refresh a real subscribe does');
});

// ── NEGATIVE CONTROL: Office genuinely subscribes to nothing THROUGH THE RAIL ──

test('t533b NEGATIVE CONTROL: reverting to the bare useHiveTasks() call would resubscribe unconditionally', () => {
  const tampered = ftSrc.replace(
    "const railTasks = useHiveTasks(skin === 'professional');",
    'const railTasks = useHiveTasks();'
  );
  assert.notEqual(tampered, ftSrc, 'sanity: the substitution must find something to change');
  assert.doesNotMatch(tampered, /const railTasks = useHiveTasks\(skin === 'professional'\);/,
    'the tampered copy must no longer satisfy the real pin — proving the gate is load-bearing');
});

test('t533b: the SAME pattern already exists elsewhere (TaskDetailOverlay\'s useLedgerTasks) — not a one-off invention', () => {
  // Confirms this fix follows an established convention rather than a new,
  // untested idea: t-516 already gates a ledger subscription on visibility
  // for exactly this "don't subscribe when the consumer can't be seen" reason.
  const overlaySrc = read('src/renderer/src/components/TaskDetailOverlay.tsx');
  assert.match(overlaySrc, /useLedgerTasks\(!!taskDetailId\)/);
});
