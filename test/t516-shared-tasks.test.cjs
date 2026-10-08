'use strict';

/**
 * t-516: two polling fixes from Jim's backlog (t-512 items 1 and 10), after
 * Kevin's t-511 stage 3.
 *
 *   C1  ONE shared hiveTasks ledger. Four components used to run their own 5 s
 *       poll: TasksKanban, AskMeTab, TaskDetailOverlay and the stage-3 Command
 *       Center header. Now one module-level subscription, with a refcounted
 *       interval: the first subscriber starts it, the last one stops it, each new
 *       subscriber gets an immediate refresh, and the latest request wins. It is
 *       the same parsed HiveTask[] for all four.
 *   C2  whenVisible: a tick that fires while the window is hidden is skipped. The
 *       timers keep running. It is applied to the shared ledger and to every
 *       poller Jim listed.
 *
 * The shared ledger is DRIVEN here: TasksKanban is transpiled with a fake
 * setInterval injected into its module scope, a fake window.cth.hiveTasks and a
 * fake document.hidden, and the REAL whenVisible.
 *
 * NOT PROVEN: the optimistic-edit overlay (useLedgerTasks) rendered in React (its
 * logic is pinned in the source); anything on screen; the IPC through a real
 * Electron main.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const code = (p) => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const C = (n) => `src/renderer/src/components/${n}.tsx`;
const { whenVisible } = loadTs('src/renderer/src/hooks/whenVisible.ts');
const flush = () => new Promise((r) => setImmediate(r));

/** A fresh TasksKanban module (fresh shared state) with fake timers and IPC. */
function harness() {
  const timers = new Map();
  let nextId = 1;
  const fakeSetInterval = (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id; };
  const fakeClearInterval = (id) => { timers.delete(id); };
  const ipc = { calls: 0, next: () => Promise.resolve({ tasks: [] }) };
  globalThis.window = { cth: { hiveTasks: () => { ipc.calls += 1; return ipc.next(); } } };
  globalThis.document = { hidden: false };
  const STUBS = {
    'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
    './PixelPanel': {}, './PixelButton': {}, './PixelBadge': {}, './Icon': {},
    '@/store/store': { useStore: () => [] }, '@/markdown/MarkdownPreview': {},
    '@/i18n/useDirection': { useRtl: () => false }, '@/design/skin': { useAppSkin: () => 'office' },
    './TasksHeaderRow': { TasksHeaderRow: () => null }, // t-566 S1: TasksKanban's new local import
    './TasksBoardPro': { TasksBoardPro: () => null }, // t-566 S2: TasksKanban's new local import
    './tasksView': { readTasksView: () => 'board', writeTasksView: () => {}, browserStorage: () => null }, // t-566 S4: TasksKanban's new local import
    '@/hooks/whenVisible': { whenVisible }
  };
  const out = ts.transpileModule(read(C('TasksKanban')), {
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
  const tick = async () => { for (const t of [...timers.values()]) t.fn(); await flush(); };
  return { K: mod.exports, timers, ipc, tick };
}

// ── C1 ───────────────────────────────────────────────────────────────────────

test('C1: four subscribers share ONE interval; each gets an immediate refresh; one tick = one IPC read for all', async () => {
  const { K, timers, ipc, tick } = harness();
  ipc.next = () => Promise.resolve({ tasks: [{ id: 't-1', title: 'no deps field', status: 'todo' }] });
  const seen = [];
  const unsubs = [1, 2, 3, 4].map((i) => K.subscribeHiveTasks(() => seen.push(i)));
  assert.equal(timers.size, 1, 'four subscribers, ONE interval');
  assert.equal([...timers.values()][0].ms, K.POLL_MS, 'at the same 5 s cadence as before');
  await flush();
  assert.equal(ipc.calls, 4, 'each subscriber gets an immediate refresh');
  const before = ipc.calls;
  await tick();
  assert.equal(ipc.calls, before + 1, 'one tick is ONE IPC read, not four');
  const snap = K.getHiveTasksSnapshot();
  assert.deepEqual(snap[0].dependsOn, [], 'the shared ledger holds PARSED cards (parseTasks normalizes)');
  assert.ok(seen.includes(1) && seen.includes(4), 'every subscriber is told');
  unsubs.forEach((u) => u());
});

test('C1: the LAST unsubscribe stops the interval; a new subscriber starts it again', async () => {
  const { K, timers, ipc, tick } = harness();
  const unsubs = [1, 2, 3].map(() => K.subscribeHiveTasks(() => {}));
  unsubs[0](); unsubs[1]();
  assert.equal(timers.size, 1, 'still one subscriber: still polling');
  unsubs[2]();
  assert.equal(timers.size, 0, 'nobody left: no timer');
  await flush();
  const calls = ipc.calls;
  await tick();
  assert.equal(ipc.calls, calls, 'and no reads');
  const again = K.subscribeHiveTasks(() => {});
  assert.equal(timers.size, 1);
  again();
});

test('C1: the latest request wins, so a slow older answer never overwrites a newer one', async () => {
  const { K, ipc } = harness();
  const pending = [];
  ipc.next = () => new Promise((resolve) => pending.push(resolve));
  const first = K.refreshHiveTasks();
  const second = K.refreshHiveTasks();
  pending[1]({ tasks: [{ id: 'newer', title: 'B', status: 'doing' }] });
  await second;
  pending[0]({ tasks: [{ id: 'older', title: 'A', status: 'todo' }] });
  await first;
  assert.deepEqual(K.getHiveTasksSnapshot().map((t) => t.id), ['newer']);
});

test('C1: all four consumers read the shared ledger; exactly ONE hiveTasks read and ONE task poll remain across them', () => {
  const src = Object.fromEntries(['TasksKanban', 'AskMeTab', 'TaskDetailOverlay', 'CommandCenterPanel'].map((f) => [f, code(C(f))]));
  const reads = Object.values(src).reduce((n, s) => n + s.split('window.cth.hiveTasks(').length - 1, 0);
  assert.equal(reads, 1, 'the one read is refreshHiveTasks');
  assert.match(src.TasksKanban, /const next = parseTasks\(await window\.cth\.hiveTasks\(\)\);/);
  assert.match(src.TasksKanban, /if \(!sharedTimer\) sharedTimer = setInterval\(whenVisible\(refreshHiveTasks\), POLL_MS\);/);
  assert.equal(src.TasksKanban.split('setInterval(').length - 1, 1, 'the board has no poll of its own');
  assert.match(src.TasksKanban, /const \[tasks, setTasks\] = useLedgerTasks\(\);/);
  assert.match(src.AskMeTab, /const \[tasks, setTasks\] = useLedgerTasks\(\);/);
  assert.doesNotMatch(src.AskMeTab, /setInterval\(/);
  assert.match(src.TaskDetailOverlay, /const \[tasks, setTasks\] = useLedgerTasks\(!!taskDetailId\);/, 'subscribed only while a card is open');
  assert.doesNotMatch(src.TaskDetailOverlay, /setInterval\(/);
  assert.match(src.CommandCenterPanel, /const headerTasks: HiveTask\[\] = useHiveTasks\(\);/);
  // t-520 stage 1: the Pro Memory screen's message-log poll moved UP from
  // MemoryGraphPanel (Jim's t520 doc §C.5, Graph view only). It is not a task
  // poll, so the task-poll claim above is unchanged; the count now names both.
  assert.match(src.CommandCenterPanel, /setInterval\(whenVisible\(refresh\), 3000\)/, 'the Activity poll');
  assert.match(src.CommandCenterPanel, /setInterval\(whenVisible\(refreshLog\), 5000\)/, 't-520: the Memory screen log poll');
  // t-588 stage 2a: the Inbox screen's EVERYONE feed polls window.cth.hiveRoutedMessagesFeed
  // (a THIRD, distinct source — not the hive-tasks ledger, not the memory-graph
  // log) only while its own tab is mounted; unmounting it (switching away, or
  // leaving Inbox, or the docked panel being covered by a fullscreen overlay —
  // isFullscreenedHere, Kelly's QA B11) clears the interval like every other
  // tab body here.
  assert.match(src.CommandCenterPanel, /setInterval\(whenVisible\(refresh\), 5000\);\n\s*return \(\) => clearInterval\(timer\);\n\s*\}, \[refresh\]\);/, 't-588: the routed-messages feed poll');
  assert.equal(src.CommandCenterPanel.split('setInterval(').length - 1, 3, 'the Activity poll, the Memory screen log poll, and the Inbox routed-messages poll are in the Command Center');
});

test('C1: the optimistic overlay keeps the old per-component semantics (a local edit until the next ledger refresh)', () => {
  const k = code(C('TasksKanban'));
  const i = k.indexOf('export function useLedgerTasks');
  const body = k.slice(i, k.indexOf('export function TasksKanban'));
  assert.match(body, /const tasks = local && local\.base === shared \? local\.tasks : shared;/, 'a new ledger snapshot replaces the local edit');
  assert.match(body, /const base = sharedTasks;\s*const cur = prev && prev\.base === base \? prev\.tasks : base;/);
  assert.match(k, /export function useHiveTasks\(enabled = true\): HiveTask\[\] \{\s*return useSyncExternalStore\(enabled \? subscribeHiveTasks : noSubscribe, getHiveTasksSnapshot\);/);
});

// ── C2 ───────────────────────────────────────────────────────────────────────

test('C2: whenVisible skips a tick while the window is hidden, and runs it (with its arguments) while visible', () => {
  const got = [];
  const wrapped = whenVisible((a, b) => { got.push([a, b]); });
  globalThis.document = { hidden: true };
  wrapped(1, 2);
  assert.deepEqual(got, [], 'hidden: skipped');
  globalThis.document = { hidden: false };
  wrapped(3, 4);
  assert.deepEqual(got, [[3, 4]], 'visible: runs, arguments intact');
  delete globalThis.document;
  wrapped(5, 6);
  assert.equal(got.length, 2, 'no document (tests, SSR): runs');
});

test('C2: the shared ledger skips its tick while hidden and reads again once visible; the timer keeps running', async () => {
  const { K, timers, ipc, tick } = harness();
  const u = K.subscribeHiveTasks(() => {});
  await flush();
  const calls = ipc.calls;
  globalThis.document.hidden = true;
  await tick();
  assert.equal(ipc.calls, calls, 'hidden: no read');
  assert.equal(timers.size, 1, 'but the timer is NOT paused');
  globalThis.document.hidden = false;
  await tick();
  assert.equal(ipc.calls, calls + 1, 'visible again: the next tick reads');
  u();
});

test('C2: every poller Jim listed runs its interval through whenVisible, and nothing else changed in how it is scheduled', () => {
  const sites = [
    ['AgentStrip', /setInterval\(whenVisible\(poll\), 5000\)/],
    ['GitTab', /window\.setInterval\(whenVisible\(refresh\), 4000\)/],
    ['MemoryGraphPanel', /setInterval\(whenVisible\(refresh\), 5000\)/],
    ['MessageQueueComposer', /setInterval\(whenVisible\(read\), 1000\)/],
    ['MessageQueueComposer', /setInterval\(whenVisible\(read\), 2000\)/],
    ['CommandCenterPanel', /setInterval\(whenVisible\(refresh\), 3000\)/],
    ['CommandCenterPanel', /setInterval\(whenVisible\(refresh\), 5000\)/],
    ['ThreadsPanel', /setInterval\(whenVisible\(load\), 3000\)/],
    ['WorkersTab', /setInterval\(whenVisible\(refresh\), POLL_MS\)/],
    ['TasksKanban', /setInterval\(whenVisible\(refreshHiveTasks\), POLL_MS\)/]
  ];
  for (const [f, re] of sites) {
    const s = code(C(f));
    assert.match(s, re, f);
    assert.match(s, /import \{ whenVisible \} from '@\/hooks\/whenVisible';/, `${f} imports the helper`);
    assert.equal(s.split('setInterval(').length - 1, s.split('setInterval(whenVisible(').length - 1, `${f}: every interval is wrapped`);
  }
});
