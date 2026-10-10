'use strict';

/**
 * t-566 S4 fix (Kelly's review of 33eba14): Board, List and Cards show EXACTLY the same set, the
 * active chip and then the search. The REAL TasksKanban is rendered under Pro with a chip and a query
 * seeded into its state. Its three views are stubbed to record the ids (and "Nothing matches") they
 * are given.
 * Named controls (mut492), each turning a test here red:
 *  - M1, List fed the whole ledger;
 *  - M2, Cards ignoring the search;
 *  - M3, the Board ignoring the chip.
 *
 * NOT PROVEN here: the look of the three views (t566-s2/s4 render those components themselves).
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
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const SRC = read('src/renderer/src/components/TasksKanban.tsx');
const { whenVisible } = loadTs('src/renderer/src/hooks/whenVisible.ts');

// The two seed points: the chip and the query start from the test's values instead of 'all' and ''.
const CHIP = "useState<'all' | 'archived' | string>('all')";
const QUERY = "const [query, setQuery] = useState('')";
function seeded(src) {
  for (const s of [CHIP, QUERY]) assert.equal(src.split(s).length - 1, 1, `seed point: ${s}`);
  return src.replace(CHIP, "useState<'all' | 'archived' | string>(__SEED.chip)").replace(QUERY, 'const [query, setQuery] = useState(__SEED.query)');
}

const TASKS = [
  { id: 't-a', title: 'fix the export', status: 'todo', assignee: 'jim-1' },
  { id: 't-b', title: 'write the docs', status: 'doing', assignee: 'jim-1' },
  { id: 't-c', title: 'fix the login', status: 'todo' },
  { id: 't-d', title: 'fix the tests', status: 'done', assignee: 'jim-1' }
];
const VIEWS = ['board', 'list', 'cards'];

/** Render TasksKanban under Pro; returns what each rendered view was given. */
async function render({ view, chip, query }) {
  const seen = [];
  const rec = (name) => (p) => { seen.push({ name, ids: p.tasks.map((t) => t.id).sort(), nothingMatches: !!p.nothingMatches }); return null; };
  globalThis.window = { cth: { hiveTasks: async () => ({ tasks: TASKS }) } };
  const STATE = { agents: [{ id: 'jim-1', name: 'Jim' }], restorableAgents: [], openTaskDetail: () => {} };
  const STUBS = {
    react: { ...React, useSyncExternalStore: (_sub, get) => get() }, // a server render reads the ledger snapshot
    'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
    './PixelPanel': {}, './PixelButton': {}, './PixelBadge': {}, './Icon': {},
    '@/store/store': { useStore: (sel) => sel(STATE) }, '@/markdown/MarkdownPreview': {},
    '@/i18n/useDirection': { useRtl: () => false }, '@/design/skin': { useAppSkin: () => 'professional' },
    '@/hooks/whenVisible': { whenVisible },
    './TasksHeaderRow': { TasksHeaderRow: () => null },
    './TasksBoardPro': { TasksBoardPro: rec('board'), TasksListPro: rec('list'), TasksCardsPro: rec('cards') },
    './tasksView': { readTasksView: () => view, writeTasksView: () => {}, browserStorage: () => null }
  };
  const out = ts.transpileModule(seeded(SRC), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const mod = { exports: {} };
  // t-2006: resolve the '@shared/' alias to the REAL module, the way
  // art-credit-invariant.test.cjs and schedules-title-prop.test.cjs already do. The
  // fallback is plain require(), which knows nothing about the app's path aliases, so
  // the first @shared import inside the component under test broke this whole file at
  // load. Generic on purpose: the next one costs nothing, and it loads the real module
  // rather than a stub, so the test keeps exercising real code.
  new Function('module', 'exports', 'require', '__SEED', out.outputText)(mod, mod.exports, (r) => (STUBS[r] ?? (r.startsWith('@shared/')
      ? require('./load-ts.cjs')(`src/shared/${r.slice('@shared/'.length)}.ts`)
      : require(r))), { chip, query });
  await mod.exports.refreshHiveTasks();
  renderToStaticMarkup(React.createElement(mod.exports.TasksKanban));
  return seen;
}

// chip "Jim" + search "fix": t-b is Jim's but has no "fix"; t-c has "fix" but is not Jim's.
const JIM_FIX = { chip: 'jim-1', query: 'fix' };
const one = (name, ids, nothingMatches = false) => [{ name, ids, nothingMatches }];

test('Board shows exactly the chip, then the search (M3: the Board ignoring the chip → red)', async () => {
  assert.deepEqual(await render({ view: 'board', ...JIM_FIX }), one('board', ['t-a', 't-d']));
});

test('List shows exactly the chip, then the search (M1: List fed the whole ledger → red)', async () => {
  assert.deepEqual(await render({ view: 'list', ...JIM_FIX }), one('list', ['t-a', 't-d']));
});

test('Cards shows exactly the chip, then the search (M2: Cards ignoring the search → red)', async () => {
  assert.deepEqual(await render({ view: 'cards', ...JIM_FIX }), one('cards', ['t-a', 't-d']));
});

test('the three views agree with only a chip, only a search, and neither', async () => {
  const cases = [
    [{ chip: 'jim-1', query: '' }, ['t-a', 't-b', 't-d']],
    [{ chip: 'all', query: 'FIX' }, ['t-a', 't-c', 't-d']],
    [{ chip: 'all', query: '' }, ['t-a', 't-b', 't-c', 't-d']]
  ];
  for (const [seed, ids] of cases) {
    for (const view of VIEWS) assert.deepEqual(await render({ view, ...seed }), one(view, ids), `${view} ${JSON.stringify(seed)}`);
  }
});

test('"Nothing matches" is the same in all three views: a search that finds nothing, not an empty chip', async () => {
  for (const view of VIEWS) {
    assert.deepEqual(await render({ view, chip: 'jim-1', query: 'zzz' }), one(view, [], true), `${view}: search`);
    assert.deepEqual(await render({ view, chip: 'asks', query: '' }), one(view, [], false), `${view}: empty chip`);
  }
});

test('it starts from the remembered view: exactly that one renders', async () => {
  for (const view of VIEWS) assert.deepEqual((await render({ view, chip: 'all', query: '' })).map((s) => s.name), [view]);
});
