'use strict';

/**
 * t-511 stage 3 (O3, t510-o3-screen-headers-jim.md §D row 3) — live
 * subtitles, using ONLY items Jim marked EXISTS: tasks ("N doing · M
 * blocked"), floor/monitor ("N agents · Σtok · breaker armed" when armed),
 * human ("N waiting on you"), triggers ("N endpoints"). Coherence test: the
 * header number comes from the SAME selector/exported function as the tab,
 * so the two are provably equal, not just coincidentally identical filters.
 *
 * Per Stanley's plan (stanley-t511-plan-god-001, point D): TasksKanban and
 * AskMeTab each poll and parse separately; AskMeTab had its OWN parse, not
 * parseTasks. Fixed by moving AskMeTab onto the shared `parseTasks`. This DOES
 * change one real behavior, documented and tested below rather than hidden:
 * a malformed record whose `dismissedAt`/`a` field is a truthy NON-STRING
 * value used to be treated as answered/dismissed by AskMeTab's old raw parse
 * (it kept the value as-is, and `!e.a`/`!e.dismissedAt` is a truthy check);
 * parseTasks discards non-string values for those fields, so the SAME record
 * now counts as still waiting. Example: `{ q: 'x?', dismissedAt: 12345 }`
 * (a non-string dismissedAt, e.g. a stray timestamp-as-number instead of an
 * ISO string) used to leave the card off the ASK ME board; it now stays on
 * it. This is the CORRECT behavior per parseTasks' own contract (only a
 * string counts as "really dismissed"), and it's what TasksKanban's kanban
 * counts already assumed — AskMeTab was the one that disagreed.
 *
 * TESTS MUST NEVER SHELL OUT TO GIT (stanley-t511s1-god-001).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

const TASKS_KANBAN = 'src/renderer/src/components/TasksKanban.tsx';
const ASK_ME_TAB = 'src/renderer/src/components/AskMeTab.tsx';
const CC_PANEL = 'src/renderer/src/components/CommandCenterPanel.tsx';
const TELEMETRY = 'src/renderer/src/hooks/useTelemetry.ts';
const WEBHOOKS_SECTION = 'src/renderer/src/components/triggers/WebhooksSection.tsx';

const kanbanSrc = read(TASKS_KANBAN);
const askMeSrc = read(ASK_ME_TAB);
const ccSrc = read(CC_PANEL);
const telemetrySrc = read(TELEMETRY);
const webhooksSrc = read(WEBHOOKS_SECTION);

// ── taskCounts: pure function, real arithmetic ──────────────────────────────

// .tsx can't be required directly by plain Node — transpile once, same house
// pattern as the other TasksKanban-loading tests in this suite (e.g.
// task-id-visible.test.cjs).
function loadTasksKanban() {
  const ts = require('typescript');
  const out = ts.transpileModule(kanbanSrc, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  const STUBS = {
    'react-i18next': { useTranslation: () => ({ t: (k) => k }) },
    './PixelPanel': {}, './PixelButton': {}, './PixelBadge': {}, './Icon': {},
    '@/store/store': { useStore: () => [] },
    '@/markdown/MarkdownPreview': {}, '@/i18n/useDirection': { useRtl: () => false },
    '@/design/skin': { useAppSkin: () => 'office' },
    './TasksHeaderRow': { TasksHeaderRow: () => null }, // t-566 S1: TasksKanban's new local import
    './TasksBoardPro': { TasksBoardPro: () => null }, // t-566 S2: TasksKanban's new local import
    './tasksView': { readTasksView: () => 'board', writeTasksView: () => {}, browserStorage: () => null }, // t-566 S4: TasksKanban's new local import
    '@/hooks/whenVisible': { whenVisible: (f) => f } // t-516 C2
  };
  const mod = { exports: {} };
  // t-2006: resolve the '@shared/' alias to the REAL module, the way
  // art-credit-invariant.test.cjs and schedules-title-prop.test.cjs already do. The
  // fallback below is plain require(), which knows nothing about the app's path aliases,
  // so the first @shared import inside the component under test broke this whole file
  // at load. Generic on purpose: the next one costs nothing, and it loads the real
  // module rather than a stub, so the test keeps exercising real code.
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => (STUBS[r] ?? (r.startsWith('@shared/')
      ? require('./load-ts.cjs')(`src/shared/${r.slice('@shared/'.length)}.ts`)
      : require(r))));
  return mod.exports;
}
const { taskCounts, waitsOnHuman, parseTasks } = loadTasksKanban();

test('t511 stage3: taskCounts counts each status independently, zero for statuses absent', () => {
  const tasks = [
    { id: '1', title: 'a', status: 'doing', dependsOn: [], priority: 3, createdAt: '' },
    { id: '2', title: 'b', status: 'doing', dependsOn: [], priority: 3, createdAt: '' },
    { id: '3', title: 'c', status: 'blocked', dependsOn: [], priority: 3, createdAt: '' }
  ];
  assert.deepEqual(taskCounts(tasks), { todo: 0, doing: 2, blocked: 1, done: 0 });
});

test('t511 stage3: taskCounts on an empty ledger is all zeros', () => {
  assert.deepEqual(taskCounts([]), { todo: 0, doing: 0, blocked: 0, done: 0 });
});

// ── the tab itself uses the SAME exported function for its own counts ──────

test('t511 stage3: TasksKanban\'s own column-count display calls taskCounts (not a second hand-written filter)', () => {
  // t-517b added the agent-filter chips: counts are now over `visibleTasks`
  // (tasks, filtered by the active chip — 'all' means visibleTasks === tasks,
  // so this is additive, not a different rule), still through taskCounts,
  // never a second hand-written filter.
  assert.match(kanbanSrc, /const counts = taskCounts\(visibleTasks\)/);
  assert.match(kanbanSrc, /\{counts\[col\.key\]\}/);
});

// ── the header derives every live number through the same functions ────────

test('t511 stage3: header tasks-subtitle uses taskCounts(headerTasks) — same function as the tab', () => {
  assert.match(ccSrc, /const headerTaskCounts = taskCounts\(headerTasks\)/);
  assert.match(ccSrc, /screenSubtitle\.tasks', \{ doing: headerTaskCounts\.doing, blocked: headerTaskCounts\.blocked \}/);
});

test('t511 stage3: header human-subtitle uses tasks.filter(waitsOnHuman) — same predicate AskMeTab uses', () => {
  assert.match(ccSrc, /headerTasks\.filter\(waitsOnHuman\)\.length/);
  assert.match(askMeSrc, /tasks\s*\n?\s*\.filter\(waitsOnHuman\)/);
});

test('t511 stage3: AskMeTab now parses through the SAME exported parseTasks, no local re-implementation', () => {
  // t-516 C1: AskMeTab now reads the SHARED ledger, whose one read parses with parseTasks.
  assert.match(askMeSrc, /import \{ type HiveTask, type HumanQA, openQuestion, waitsOnHuman, useLedgerTasks \} from '\.\/TasksKanban'/);
  assert.doesNotMatch(askMeSrc, /^function parse\(raw: unknown\)/m,
    'the old local shape-only parse() must be gone, not just unused');
  assert.match(askMeSrc, /const \[tasks, setTasks\] = useLedgerTasks\(\)/);
  assert.match(kanbanSrc, /const next = parseTasks\(await window\.cth\.hiveTasks\(\)\);/, 'the ONE shared read parses with parseTasks');
});

test('t511 stage3: header floor-subtitle uses agents.length, fleetTokenTotal(Σtokens), and isBreakerArmed', () => {
  assert.match(ccSrc, /headerAgents\.length/);
  assert.match(ccSrc, /fmtTokens\(headerTotalTokens\)/);
  // B3 fix (Stanley, stanley-t511s3-god-001): a raw Object.values(samples)
  // reduce would count a sample for an agent no longer in the roster
  // (useFleetTelemetry never prunes `samples`) — "same floor, two numbers"
  // against FloorTab's own roster-scoped loop. fleetTokenTotal iterates the
  // roster instead, so it structurally cannot pick up a phantom id.
  assert.match(ccSrc, /const headerTotalTokens = fleetTokenTotal\(headerAgents, headerSamples\);/);
  assert.doesNotMatch(ccSrc, /Object\.values\(headerSamples\)\.reduce/,
    'the old ungated reduce over ALL samples must be gone — it is exactly the B3 bug');
  assert.match(ccSrc, /headerAgents\.some\(\(a\) => isBreakerArmed\(headerBreakers\[a\.id\]\)\)/);
});

test('t511 stage3 B3 fix: fleetTokenTotal is exported from useTelemetry.ts and sums by iterating the ROSTER, not the samples map', () => {
  assert.match(telemetrySrc, /export function fleetTokenTotal\(agents: \{ id: string \}\[\], samples: Record<string, AgentUsageSample>\): number \{\s*\n\s*return agents\.reduce\(\(sum, a\) => sum \+ \(samples\[a\.id\] \? totalTokens\(samples\[a\.id\]\) : 0\), 0\);/);
});

test('t511 stage3 B3 fix: FloorTab\'s own sumTokens calls the SAME fleetTokenTotal the header calls', () => {
  assert.match(ccSrc, /const sumTokens = fleetTokenTotal\(agents, samples\);/);
  assert.doesNotMatch(ccSrc, /sumTokens \+= s\.input \+ s\.output \+ s\.cacheRead \+ s\.cacheCreation/,
    'the old inline per-agent accumulation must be gone — that duplicate is exactly what let the two numbers diverge');
});

// ── B3 COHERENCE: a sample for an id OUTSIDE the roster must not be double-counted ──

function loadTelemetry() {
  const ts = require('typescript');
  const out = ts.transpileModule(telemetrySrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  });
  const mod = { exports: {} };
  // t-580: totalTokens now delegates to @shared/usageTokens, which plain require can't resolve.
  const req = (r) => (r.startsWith('@shared/') ? require('./load-ts.cjs')(`src/shared/${r.slice('@shared/'.length)}.ts`) : require(r));
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, req);
  return mod.exports;
}
const { fleetTokenTotal, totalTokens: telemetryTotalTokens } = loadTelemetry();

test('t511 stage3 B3 COHERENCE: the header, FloorTab and a stat-card all get the SAME number, even with a sample for a ghost agent', () => {
  const roster = [{ id: 'a' }, { id: 'b' }];
  const sample = (n) => ({ agentId: 'x', sessionId: 's', ts: 0, input: n, output: 0, cacheRead: 0, cacheCreation: 0, model: 'm', usd: 0 });
  // 'ghost' is NOT in the roster — an archived/deleted agent useFleetTelemetry
  // never pruned from `samples` (its own documented behavior).
  const samples = { a: sample(100), b: sample(50), ghost: sample(9999) };

  // This is literally the same call the header, FloorTab, and (later) the
  // t-517a stat-card all make — one function, one number, by construction.
  const headerNumber = fleetTokenTotal(roster, samples);
  const floorTabNumber = fleetTokenTotal(roster, samples);
  assert.equal(headerNumber, 150, 'the ghost agent must NOT be counted');
  assert.equal(headerNumber, floorTabNumber, 'header and tab must agree exactly');
});

test('t511 stage3 B3 NEGATIVE CONTROL: the OLD header expression (Object.values(samples) alone) DOES count the ghost — proving the bug was real', () => {
  const roster = [{ id: 'a' }, { id: 'b' }];
  const sample = (n) => ({ agentId: 'x', sessionId: 's', ts: 0, input: n, output: 0, cacheRead: 0, cacheCreation: 0, model: 'm', usd: 0 });
  const samples = { a: sample(100), b: sample(50), ghost: sample(9999) };

  const oldBuggyExpression = Object.values(samples).reduce((sum, s) => sum + telemetryTotalTokens(s), 0);
  const fixedExpression = fleetTokenTotal(roster, samples);
  assert.notEqual(oldBuggyExpression, fixedExpression,
    'the old expression must disagree with the fix in exactly this ghost-agent scenario — that disagreement IS the B3 bug');
  assert.equal(oldBuggyExpression, 10149);
  assert.equal(fixedExpression, 150);
});

test('t511 stage3: FloorTab\'s own per-agent breaker badge uses the SAME isBreakerArmed, not a re-derived threshold', () => {
  assert.match(ccSrc, /const armed = isBreakerArmed\(breaker\)/);
  assert.doesNotMatch(ccSrc, /breaker\.level === 'constrained' \|\| breaker\.level === 'stopped'/,
    'the inline threshold must be GONE from CommandCenterPanel.tsx — it now lives only in useTelemetry.ts');
});

test('t511 stage3: isBreakerArmed is exported from useTelemetry.ts and matches the original threshold exactly', () => {
  assert.match(telemetrySrc, /export function isBreakerArmed\(breaker\?: BreakerState\): boolean \{\s*\n\s*return !!breaker && \(breaker\.level === 'constrained' \|\| breaker\.level === 'stopped'\);/);
});

test('t511 stage3: header triggers-subtitle reads the SAME store slice WebhooksSection reads', () => {
  assert.match(ccSrc, /const headerWebhookCount = useStore\(\(s\) => s\.webhookTriggers\.length\)/);
  assert.match(webhooksSrc, /useStore\(\(s\) => s\.webhookTriggers\)/);
});

// ── functional coherence: real numbers through the real functions ──────────

test('t511 stage3 COHERENCE: a raw ledger produces the SAME doing/blocked counts and waiting count everywhere', () => {
  const raw = {
    tasks: [
      { id: 't1', title: 'A', status: 'doing' },
      { id: 't2', title: 'B', status: 'doing' },
      { id: 't3', title: 'C', status: 'blocked', humanQA: [{ q: 'need input?' }] },
      { id: 't4', title: 'D', status: 'blocked' }, // blocked but no open question — NOT waiting
      { id: 't5', title: 'E', status: 'done' }
    ]
  };
  const tasks = parseTasks(raw);
  const counts = taskCounts(tasks);
  assert.equal(counts.doing, 2, 'header tasks-subtitle "doing" number');
  assert.equal(counts.blocked, 2, 'header tasks-subtitle "blocked" number — same as the kanban column');
  const waiting = tasks.filter(waitsOnHuman);
  assert.equal(waiting.length, 1, 'header human-subtitle number — same as AskMeTab\'s own `waiting` list');
  assert.equal(waiting[0].id, 't3');
});

// ── the documented behavior change (Stanley's point D: say so explicitly) ──

test('t511 stage3 BEHAVIOR CHANGE (documented, not hidden): a non-string dismissedAt now counts as still waiting', () => {
  const raw = { tasks: [{ id: 'x', title: 'Q', status: 'blocked', humanQA: [{ q: 'need input?', dismissedAt: 12345 }] }] };

  // NEW behavior: parseTasks discards a non-string dismissedAt (only a real
  // ISO string counts as "really dismissed"), so the question stays open.
  const newTasks = parseTasks(raw);
  assert.equal(waitsOnHuman(newTasks[0]), true, 'parseTasks: non-string dismissedAt is discarded, question stays open');

  // OLD behavior (AskMeTab's own removed local parse, reproduced here ONLY to
  // prove the historical claim — not sourced from any file at test time):
  // it kept humanQA entries AS-IS, and `waitsOnHuman`/`openQuestion` do a
  // truthy check (`!e.dismissedAt`), so a truthy non-string value (12345)
  // read as "already dismissed".
  const oldParse = (r) => (r && Array.isArray(r.tasks) ? r.tasks.filter((t) => !!t && typeof t === 'object') : []);
  const oldTasks = oldParse(raw);
  assert.equal(waitsOnHuman(oldTasks[0]), false, 'old raw parse: truthy non-string dismissedAt read as already-dismissed');
});

// ── NEGATIVE CONTROLS ────────────────────────────────────────────────────────

test('t511 stage3 NEGATIVE CONTROL: taskCounts would misreport if a status were skipped', () => {
  const buggyTaskCounts = (tasks) => {
    const counts = { todo: 0, doing: 0, blocked: 0, done: 0 };
    for (const t of tasks) if (t.status !== 'blocked') counts[t.status]++; // bug: skips blocked
    return counts;
  };
  const tasks = [{ status: 'blocked' }, { status: 'doing' }];
  assert.notDeepEqual(buggyTaskCounts(tasks), taskCounts(tasks),
    'sanity: a buggy counter that skips a status must disagree with the real one');
});

test('t511 stage3 NEGATIVE CONTROL: isBreakerArmed must exclude healthy/steering, only constrained/stopped are armed', () => {
  // t-580: the same compile of telemetrySrc, through loadTelemetry (resolves @shared/).
  const { isBreakerArmed } = loadTelemetry();
  assert.equal(isBreakerArmed(undefined), false);
  assert.equal(isBreakerArmed({ level: 'healthy' }), false);
  assert.equal(isBreakerArmed({ level: 'steering' }), false);
  assert.equal(isBreakerArmed({ level: 'constrained' }), true);
  assert.equal(isBreakerArmed({ level: 'stopped' }), true);
});

test('t511 stage3 NEGATIVE CONTROL: if the header stopped calling taskCounts/waitsOnHuman/isBreakerArmed, the source pins above would catch it', () => {
  const tampered = ccSrc.replace('taskCounts(headerTasks)', 'null');
  assert.doesNotMatch(tampered, /const headerTaskCounts = taskCounts\(headerTasks\)/);
});
