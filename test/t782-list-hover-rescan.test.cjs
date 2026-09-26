'use strict';

/**
 * t-782 — HOVERING A ROW RE-SORTED THE WHOLE BOARD TO CHANGE ONE BUTTON'S OPACITY.
 *
 * `TasksListPro` keeps `hot` (the hovered row) in state. `hot` is read in exactly ONE place: the
 * opacity of that row's ✕. Every write of it re-ran the component body, and the body did three
 * linear scans of its inputs:
 *
 *   - the sort, whose comparator called `rank` twice, and `rank` was `columns.findIndex`;
 *   - a per-row `columns.find` for the status dot;
 *   - a per-row `agents.find` / `restorableAgents.find` for the assignee name.
 *
 * Measured against the live board before the fix (911 tasks, 20 agents, 4 columns:
 * research/munder-difflin/t782-measure-oscar.md): 38,329 array ELEMENTS visited per render —
 * 28,411 inside the sort, 3,443 and 6,475 in the two per-row lookups. Moving the pointer from one
 * row to the next fires mouseleave then mouseenter, so up to twice that per row crossed.
 *
 * WHAT THIS TEST PINS, and it is the property rather than the shape: on a re-render where the DATA
 * IS UNCHANGED and only the hovered row differs, the number of elements those scans visit is ZERO.
 * It counts elements and not calls because `find`/`findIndex` are linear — counting calls would
 * understate the work, which is the error the measurement report was written to avoid.
 *
 * WHAT IT DOES NOT PIN, said plainly:
 *   - Not wall-clock. No milliseconds are measured here or in the report; 38k visits of a 4-element
 *     array is not automatically a dropped frame.
 *   - Not React's reconciliation of 911 rows, which is untouched by this card and may well be the
 *     larger cost. Making a hover re-render one row instead of all of them needs stable callbacks
 *     from the CALLER, which is outside this card's boundary.
 *   - Not that the two `setHot` writes fail to coalesce; the report leaves that unverified too.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const React = require('react');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const COLUMNS = [
  { key: 'todo', label: 'To do', color: '#1' },
  { key: 'doing', label: 'Doing', color: '#2' },
  { key: 'blocked', label: 'Blocked', color: '#3' },
  { key: 'done', label: 'Done', color: '#4' }
];

/** The live board's shape, at its measured scale: mostly `done`, which is what makes V8's TimSort
 *  cheap and is therefore part of the measurement rather than an incidental detail. */
function board(n) {
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const status = i < n * 0.9 ? 'done' : ['todo', 'doing', 'blocked'][i % 3];
    out.push({ id: `t-${i}`, title: `task ${i}`, status, priority: 3, assignee: `agent-${i % 20}` });
  }
  return out;
}
const AGENTS = Array.from({ length: 20 }, (_, i) => ({ id: `agent-${i}`, name: `Agent ${i}`, character: 'jim' }));

/** Wrap the scanning methods so what is counted is ELEMENTS VISITED, not invocations. */
function counted(arr, tally, key) {
  const c = arr.slice();
  c.find = function (pred) {
    for (let i = 0; i < this.length; i += 1) { tally[key] += 1; if (pred(this[i], i, this)) return this[i]; }
    return undefined;
  };
  c.findIndex = function (pred) {
    for (let i = 0; i < this.length; i += 1) { tally[key] += 1; if (pred(this[i], i, this)) return i; }
    return -1;
  };
  return c;
}

/** Load the module with a react whose hooks we drive: `useState` returns what this render should
 *  see, and `useMemo` is React's real contract — recompute only when a dep changes by Object.is. */
function load(hotRef, memo) {
  let slot = 0;
  const stubs = {
    react: {
      ...React,
      useState: (init) => {
        const i = slot; slot += 1;
        // slot 0 is `hot`, slot 1 is `focused`.
        return [i === 0 ? hotRef.value : (typeof init === 'function' ? init() : init), () => {}];
      },
      useMemo: (fn, deps) => {
        const i = slot; slot += 1;
        const prev = memo.get(i);
        if (prev && prev.deps.length === deps.length && prev.deps.every((d, k) => Object.is(d, deps[k]))) return prev.value;
        const value = fn();
        memo.set(i, { deps, value });
        return value;
      }
    },
    'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
    '@/store/store': { useStore: (sel) => sel(STATE) },
    './SpritePortrait': { SpritePortrait: (p) => React.createElement('i', p) },
    '@/scene/office/pickableCast': { drawnCharacterFor: () => 'jim' }
  };
  const out = ts.transpileModule(read('src/renderer/src/components/TasksBoardPro.tsx'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => stubs[r] ?? require(r));
  return { mod, reset: () => { slot = 0; } };
}

let STATE = null;

/** Render the list once and return how many elements the three scans visited. */
function renderOnce(ctx, tasks, columns, tally) {
  ctx.reset();
  const el = ctx.mod.exports.TasksListPro({
    tasks, columns, needsYou: () => false, onOpen: () => {}, onDismiss: () => {}
  });
  // Walk the returned tree so every row's body actually runs (the per-row lookups live there).
  JSON.stringify(el, (_k, v) => (typeof v === 'function' ? undefined : v));
  return tally;
}

test('t782: a hover with UNCHANGED data re-scans nothing — 0 elements visited', () => {
  const tasks = board(911);
  const tally = { columns: 0, agents: 0, restorable: 0 };
  const columns = counted(COLUMNS, tally, 'columns');
  const agents = counted(AGENTS, tally, 'agents');
  const restorable = counted([], tally, 'restorable');
  STATE = { agents, restorableAgents: restorable, officeTheme: 'office' };

  const hotRef = { value: null };
  const ctx = load(hotRef, new Map());

  // FIRST render: the scans must run — otherwise a test that asserts "0 on the second" would pass
  // against a component that never sorts at all, which is the way this assertion could lie.
  // The bound is principled rather than fitted: ranking a board visits at least one column element
  // per task, so anything at or below `tasks.length` means the sort did not really happen. (What it
  // actually visits here is ~8.5k, all of it inside the sort: after this card the two per-row scans
  // are gone from the first render too, not just from the hover.)
  renderOnce(ctx, tasks, columns, tally);
  const first = tally.columns + tally.agents + tally.restorable;
  assert.ok(first > tasks.length, `the first render must really do the work; visited ${first}`);

  // SECOND render: same tasks, same columns, same roster — only the hovered row changed.
  tally.columns = 0; tally.agents = 0; tally.restorable = 0;
  hotRef.value = 't-500';
  renderOnce(ctx, tasks, columns, tally);
  const onHover = tally.columns + tally.agents + tally.restorable;

  assert.equal(onHover, 0,
    `hovering must not re-sort or re-scan: ${onHover} elements visited to change one button's opacity`);
});

test('t782: the memo is keyed on the DATA — new tasks still re-sort', () => {
  // The mirror of the case above, and the reason it is here: a memo with the wrong deps would also
  // report 0 on hover, by never recomputing at all. That failure looks identical from the hover
  // side and is far worse, so the recompute is pinned as its own fact.
  const tally = { columns: 0, agents: 0, restorable: 0 };
  const columns = counted(COLUMNS, tally, 'columns');
  const agents = counted(AGENTS, tally, 'agents');
  const restorable = counted([], tally, 'restorable');
  STATE = { agents, restorableAgents: restorable, officeTheme: 'office' };

  const hotRef = { value: null };
  const ctx = load(hotRef, new Map());
  renderOnce(ctx, board(200), columns, tally);

  tally.columns = 0; tally.agents = 0; tally.restorable = 0;
  renderOnce(ctx, board(200), columns, tally); // a NEW array: the board changed
  const after = tally.columns + tally.agents + tally.restorable;
  assert.ok(after > 1000, `a changed board must re-sort and re-scan; visited only ${after}`);
});

test('t782: the assignee name keeps the original precedence — agents win over restorable', () => {
  // The lookup became a Map, and a Map is written in an order. The original searched `agents` first,
  // so `agents` must be written LAST. A hit whose name is missing still resolves to the id, exactly
  // as `?.name ?? id` did on the object that was found.
  const tally = { columns: 0, agents: 0, restorable: 0 };
  const columns = counted(COLUMNS, tally, 'columns');
  const agents = counted([{ id: 'dup', name: 'FromAgents' }, { id: 'noname' }], tally, 'agents');
  const restorable = counted([{ id: 'dup', name: 'FromRestorable' }, { id: 'only', name: 'FromRestorableOnly' }], tally, 'restorable');
  STATE = { agents, restorableAgents: restorable, officeTheme: 'office' };

  const ctx = load({ value: null }, new Map());
  ctx.reset();
  const el = ctx.mod.exports.TasksListPro({
    tasks: [
      { id: 'a', title: 'a', status: 'todo', priority: 1, assignee: 'dup' },
      { id: 'b', title: 'b', status: 'todo', priority: 1, assignee: 'only' },
      { id: 'c', title: 'c', status: 'todo', priority: 1, assignee: 'noname' },
      { id: 'd', title: 'd', status: 'todo', priority: 1, assignee: 'ghost' }
    ],
    columns, needsYou: () => false, onOpen: () => {}, onDismiss: () => {}
  });
  const text = JSON.stringify(el, (_k, v) => (typeof v === 'function' ? undefined : v));
  assert.match(text, /FromAgents/, 'agents wins over restorable, as find-order did');
  assert.doesNotMatch(text, /FromRestorable"/, 'the shadowed restorable entry must not win');
  assert.match(text, /FromRestorableOnly/, 'restorable still answers when agents has no entry');
  assert.match(text, /"noname"/, 'a hit with no name falls back to the id');
  assert.match(text, /"ghost"/, 'an unknown id falls back to the id');
});

test('t782: renaming an agent with the SAME tasks re-reads the roster', () => {
  // Kelly's gate on f859a1535 found a mutant the three cases above let live: the name Map memoised
  // WITHOUT `agents` in its deps. Every case above holds the roster fixed, so a memo that never
  // re-reads it looks identical to one that does. The stale name only appears when the roster
  // changes while `tasks` keeps its identity — which is the ordinary case, since the board and the
  // agent list arrive from different stores and are not re-created together.
  const tally = { columns: 0, agents: 0, restorable: 0 };
  const columns = counted(COLUMNS, tally, 'columns');
  const tasks = [{ id: 'a', title: 'a', status: 'todo', priority: 1, assignee: 'agent-0' }];

  STATE = {
    agents: counted([{ id: 'agent-0', name: 'Before' }], tally, 'agents'),
    restorableAgents: counted([], tally, 'restorable'),
    officeTheme: 'office'
  };
  const ctx = load({ value: null }, new Map());
  const show = () => {
    ctx.reset();
    return JSON.stringify(
      ctx.mod.exports.TasksListPro({ tasks, columns, needsYou: () => false, onOpen: () => {}, onDismiss: () => {} }),
      (_k, v) => (typeof v === 'function' ? undefined : v)
    );
  };

  assert.match(show(), /Before/, 'the first render shows the roster it was given');

  // The SAME `tasks` array object, a NEW roster array: only the names changed.
  STATE = { ...STATE, agents: counted([{ id: 'agent-0', name: 'After' }], tally, 'agents') };
  const text = show();
  assert.match(text, /After/, 'a renamed agent must show its new name on the next render');
  assert.doesNotMatch(text, /Before/, 'the old name must not survive the roster change');
});

/**
 * Angela turned the rule from the case above back on the whole file and found that it had three
 * more dep-drop mutants alive, not one: `nameById` without `restorable`, `rows` without `columns`,
 * `colByStatus` with no deps at all. Her point is the sharp one — the rule is not "add the case for
 * the dep that just bit you", it is per-dependency, and a file that states the rule and then fails
 * it is worse than one that never stated it.
 *
 * Her proposed narrowing was to apply it only where staleness is reachable by a real update path,
 * which would keep the `restorable` case and drop the two `columns` ones (COLUMNS is a module const
 * in today's only caller). I am keeping all of them, for the reason Z7 is written down: "unreachable"
 * is a statement about today's callers, and `columns` is a PROP — accepting it and then ignoring a
 * change to it is a broken contract whoever calls it next. The narrowing is right for deps of
 * internal state; a prop is cheaper to just cover.
 */

test('t782: renaming a RESTORABLE agent with the SAME tasks re-reads that roster too', () => {
  // The mirror of case 4 on the memo's other input: here `agents` keeps its identity and only
  // `restorable` is replaced. This is a real path, not a hypothetical — the two slices come from
  // different parts of the store, and quarantine changes the restorable one on its own.
  const tally = { columns: 0, agents: 0, restorable: 0 };
  const columns = counted(COLUMNS, tally, 'columns');
  const tasks = [{ id: 'a', title: 'a', status: 'todo', priority: 1, assignee: 'gone-0' }];
  const agents = counted([{ id: 'agent-0', name: 'Unchanged' }], tally, 'agents');

  STATE = { agents, restorableAgents: counted([{ id: 'gone-0', name: 'Before' }], tally, 'restorable'), officeTheme: 'office' };
  const ctx = load({ value: null }, new Map());
  const show = () => {
    ctx.reset();
    return JSON.stringify(
      ctx.mod.exports.TasksListPro({ tasks, columns, needsYou: () => false, onOpen: () => {}, onDismiss: () => {} }),
      (_k, v) => (typeof v === 'function' ? undefined : v)
    );
  };

  assert.match(show(), /Before/, 'the first render shows the restorable roster it was given');

  // Same `agents` array object, same `tasks` array object; only the restorable slice is new.
  STATE = { ...STATE, restorableAgents: counted([{ id: 'gone-0', name: 'After' }], tally, 'restorable') };
  const text = show();
  assert.match(text, /After/, 'a renamed restorable agent must show its new name');
  assert.doesNotMatch(text, /Before/, 'the old name must not survive');
});

test('t782: new COLUMNS with the same tasks re-rank the rows and re-colour the dots', () => {
  // One case for both column memos: `rows` (order) and `colByStatus` (what the dot shows). Dropping
  // `columns` from either leaves the previous answer standing, and each is a separate assertion here
  // so a failure says which memo went stale.
  const mk = (order, todoAccent) =>
    order.map((k) => ({ key: k, labelKey: `col.${k}`, accent: k === 'todo' ? todoAccent : '#done' }));
  const tally = { columns: 0, agents: 0, restorable: 0 };
  const tasks = [
    { id: 'zz-todo', title: 'the todo one', status: 'todo', priority: 1 },
    { id: 'aa-done', title: 'the done one', status: 'done', priority: 1 }
  ];
  STATE = { agents: counted([], tally, 'agents'), restorableAgents: counted([], tally, 'restorable'), officeTheme: 'office' };

  const ctx = load({ value: null }, new Map());
  const show = (columns) => {
    ctx.reset();
    return JSON.stringify(
      ctx.mod.exports.TasksListPro({ tasks, columns, needsYou: () => false, onOpen: () => {}, onDismiss: () => {} }),
      (_k, v) => (typeof v === 'function' ? undefined : v)
    );
  };
  const order = (text) => [...text.matchAll(/"data-list-row":"([^"]+)"/g)].map((m) => m[1]);

  const before = show(counted(mk(['todo', 'done'], '#old'), tally, 'columns'));
  assert.deepEqual(order(before), ['zz-todo', 'aa-done'], 'todo ranks first under the first order');
  assert.match(before, /"#old"/, 'the dot uses the accent it was given');

  // Same `tasks` array object; a new columns array that both re-orders and re-colours.
  const after = show(counted(mk(['done', 'todo'], '#new'), tally, 'columns'));
  assert.deepEqual(order(after), ['aa-done', 'zz-todo'], 'a new column order must re-rank the rows');
  assert.match(after, /"#new"/, 'a new accent must reach the dot');
  assert.doesNotMatch(after, /"#old"/, 'the previous accent must not survive');
});
