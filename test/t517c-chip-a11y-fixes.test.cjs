'use strict';

/**
 * t-517c — three additive fixes to t-517b's kanban filter chips, all from
 * Stanley's review (his report, god's relay in
 * 2026-09-12T18-47-44-243Z-a89b9a):
 *
 *   1. TESTABILITY: t-517b's `visibleTasks` derivation was an inline ternary,
 *      pinned only by a source regex — a mutant that dropped unassigned
 *      cards from 'all' (e.g. `tasks.filter((t) => !!t.assignee)`) still
 *      matched no pinned pattern closely enough to fail, so it stayed GREEN.
 *      Fix: the derivation is now an exported pure function
 *      (`filterTasksByAgent`), loaded and called for REAL here with actual
 *      HiveTask data (an unassigned card included) — a behavioral test, not
 *      a regex, so a mutant like the one above fails this file directly.
 *   2. A11Y: active vs inactive chips differed ONLY by fill
 *      (`--cth-chip-active`/`--cth-chip-inactive` measure 1.02-1.13:1
 *      against each other — below the 3:1 non-text contrast floor), and
 *      `.cth-hoverable:hover`'s `!important` background painted the ACTIVE
 *      chip the SAME as an inactive one while hovered, reading as
 *      deselected. Fix: a non-fill cue (inset border + heavier weight, both
 *      token-driven) on the active chip, and the hover class only applies
 *      when NOT active.
 *   3. STALE FILTER: if the filtered agent leaves the roster (archived or
 *      deleted) while its chip is selected, the filter now resets to 'all'
 *      instead of silently pointing at a chip that no longer renders.
 *
 * (1) is proven by loading the real module (t-516's own harness pattern —
 * ts.transpileModule with jsx:ReactJSX and every import stubbed, since
 * TasksKanban.tsx is JSX and load-ts.cjs's plain transpileModule rejects
 * that outright). (2) and (3) are source-regex, like every other React-hook-
 * dependent behavior in this suite (task-id-visible.test.cjs's own note:
 * jsdom is not a dependency here, and adding one is out of scope).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const KANBAN = 'src/renderer/src/components/TasksKanban.tsx';
const src = read(KANBAN);

// ── (1) filterTasksByAgent, loaded and called for real ──────────────────────

function loadKanbanModule() {
  const STUBS = {
    'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
    './PixelPanel': {}, './PixelButton': {}, './PixelBadge': {}, './Icon': {},
    '@/store/store': { useStore: () => [] }, '@/markdown/MarkdownPreview': {},
    '@/i18n/useDirection': { useRtl: () => false }, '@/design/skin': { useAppSkin: () => 'office' },
    './TasksHeaderRow': { TasksHeaderRow: () => null }, // t-566 S1: TasksKanban's new local import
    './TasksBoardPro': { TasksBoardPro: () => null }, // t-566 S2: TasksKanban's new local import
    './tasksView': { readTasksView: () => 'board', writeTasksView: () => {}, browserStorage: () => null }, // t-566 S4: TasksKanban's new local import
    '@/hooks/whenVisible': { whenVisible: (fn) => fn }
  };
  const out = ts.transpileModule(src, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', 'setInterval', 'clearInterval', out.outputText)(
  // t-2006: resolve the '@shared/' alias to the REAL module, the way
  // art-credit-invariant.test.cjs and schedules-title-prop.test.cjs already do. The
  // fallback below is plain require(), which knows nothing about the app's path aliases,
  // so the first @shared import inside the component under test broke this whole file
  // at load. Generic on purpose: the next one costs nothing, and it loads the real
  // module rather than a stub, so the test keeps exercising real code.
    mod, mod.exports, (r) => (STUBS[r] ?? (r.startsWith('@shared/')
      ? require('./load-ts.cjs')(`src/shared/${r.slice('@shared/'.length)}.ts`)
      : require(r))), () => 0, () => {});
  return mod.exports;
}

const { filterTasksByAgent } = loadKanbanModule();

const AGENTS = [{ id: 'stanley-1' }, { id: 'jim-1' }];
const TASKS = [
  { id: 't-1', title: 'assigned to stanley', status: 'todo', assignee: 'stanley-1', dependsOn: [], priority: 3, createdAt: '' },
  { id: 't-2', title: 'unassigned', status: 'todo', dependsOn: [], priority: 3, createdAt: '' },
  { id: 't-3', title: 'assigned to a gone agent', status: 'done', assignee: 'dwight-old', dependsOn: [], priority: 3, createdAt: '' }
];

test('t517c: filterTasksByAgent exists and is exported (real function, not inlined)', () => {
  assert.equal(typeof filterTasksByAgent, 'function');
});

test('t517c: \'all\' returns every task UNCHANGED, unassigned cards included — the exact mutant Stanley named would fail HERE', () => {
  const result = filterTasksByAgent(TASKS, AGENTS, 'all');
  assert.equal(result, TASKS, '\'all\' must be the SAME array reference — no filtering, no copy');
  assert.ok(result.some((t) => !t.assignee), 'sanity: the unassigned card is really in the fixture');
  assert.equal(result.length, 3, 'a mutant like tasks.filter((t) => !!t.assignee) would drop the unassigned card and fail this length check');
});

test('t517c: \'archived\' returns only tasks whose assignee is NOT in the live roster', () => {
  const result = filterTasksByAgent(TASKS, AGENTS, 'archived');
  assert.deepEqual(result.map((t) => t.id), ['t-3']);
});

test('t517c: a specific agent id returns only that agent\'s own tasks', () => {
  const result = filterTasksByAgent(TASKS, AGENTS, 'stanley-1');
  assert.deepEqual(result.map((t) => t.id), ['t-1']);
});

test('t517c: an unassigned task never matches \'archived\' or a specific agent (it has no assignee to compare)', () => {
  assert.equal(filterTasksByAgent(TASKS, AGENTS, 'archived').some((t) => t.id === 't-2'), false);
  assert.equal(filterTasksByAgent(TASKS, AGENTS, 'jim-1').some((t) => t.id === 't-2'), false);
});

// ── (2) a11y: a non-fill cue, and no hover-masking on the active chip ──────

const chipStart = src.indexOf('function FilterChip(');
const chipEnd = src.indexOf('// ─── Card', chipStart);
const chipDef = src.slice(chipStart, chipEnd);

test('t517c: the active chip carries a non-fill cue (inset border) — fill alone is below the 3:1 non-text contrast floor', () => {
  assert.match(chipDef, /boxShadow: active \? 'inset 0 0 0 1px var\(--cth-ink-700\)' : 'none'/);
});

test('t517c: the active chip is also heavier weight — a SECOND non-fill cue, not just the border', () => {
  assert.match(chipDef, /fontWeight: active \? 700 : 400/);
});

test('t517c: the shared hover class is withheld from the active chip — hovering it must not repaint it to look inactive', () => {
  assert.match(chipDef, /className=\{active \? undefined : 'cth-hoverable'\}/);
  assert.doesNotMatch(chipDef, /className="cth-hoverable"/, 'the old unconditional className must be gone, not merely joined with the new one');
});

test('t517c NEGATIVE CONTROL: reverting to the unconditional hover class would let hover mask the active state again', () => {
  const reverted = chipDef.replace("className={active ? undefined : 'cth-hoverable'}", 'className="cth-hoverable"');
  assert.notEqual(reverted, chipDef, 'sanity: the substitution must find something to change');
  assert.doesNotMatch(reverted, /className=\{active \? undefined : 'cth-hoverable'\}/,
    'the reverted copy must no longer satisfy the real pin — proving it is load-bearing');
});

// ── (3) filterAgent resets to 'all' once the selected agent leaves the roster ──

const effectIdx = src.indexOf('useEffect(() => {\n    if (filterAgent !== \'all\' && filterAgent !== \'archived\'');
const effectEnd = src.indexOf('}, [agents, filterAgent]);', effectIdx);

test('t517c: a useEffect resets filterAgent to \'all\' once it stops matching any live agent (and never touches \'all\'/\'archived\')', () => {
  assert.ok(effectIdx !== -1 && effectEnd !== -1, 'the reset effect must exist');
  const block = src.slice(effectIdx, effectEnd);
  assert.match(block, /filterAgent !== 'all' && filterAgent !== 'archived'/, 'must not reset the two non-agent chips');
  assert.match(block, /!agents\.some\(\(a\) => a\.id === filterAgent\)/, 'must check against the LIVE roster, not restorableAgents (archived tasks stay filterable by design)');
  assert.match(block, /setFilterAgent\('all'\)/);
});

test('t517c: the effect depends on [agents, filterAgent] — it must re-check whenever either changes', () => {
  assert.match(src, /\}, \[agents, filterAgent\]\);/);
});

test('t517c NEGATIVE CONTROL: without the leave-check condition, the effect would also reset \'all\'/\'archived\' — the two guard clauses are load-bearing', () => {
  const block = src.slice(effectIdx, effectEnd);
  const tampered = block.replace("filterAgent !== 'all' && filterAgent !== 'archived' && ", '');
  assert.notEqual(tampered, block, 'sanity: the substitution must find something to change');
  assert.doesNotMatch(tampered, /filterAgent !== 'all' && filterAgent !== 'archived'/,
    'the tampered copy must no longer satisfy the real pin — proving the guard clauses are load-bearing, not decorative');
});

// ── Office / chill untouched — this file never branched on skin before, and still doesn't ──

test('t517c (contract changed by t-566 S1): TasksKanban() reads skin only for the two t-566 gates; none of these three fixes is skin-gated', () => {
  const fnStart = src.indexOf('export function TasksKanban()');
  const fnEnd = src.indexOf('\n}\n', fnStart);
  const body = src.slice(fnStart, fnEnd);
  assert.equal(body.split('useAppSkin()').length - 1, 1, 'one read');
  assert.equal((body.match(/skin [!=]== 'professional'/g) || []).length, 3, 'used only by the t-566 gates (S1 header row + its Office wrapper, S2 board)');
});
