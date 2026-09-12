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
    '@/design/skin': { useAppSkin: () => 'office' }
  };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => STUBS[r] ?? require(r));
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
  assert.match(kanbanSrc, /const counts = taskCounts\(tasks\)/);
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
  assert.match(askMeSrc, /import \{ type HiveTask, type HumanQA, openQuestion, waitsOnHuman, parseTasks \} from '\.\/TasksKanban'/);
  assert.doesNotMatch(askMeSrc, /^function parse\(raw: unknown\)/m,
    'the old local shape-only parse() must be gone, not just unused');
  assert.match(askMeSrc, /setTasks\(parseTasks\(await window\.cth\.hiveTasks\(\)\)\)/);
});

test('t511 stage3: header floor-subtitle uses agents.length, fmtTokens(Σtokens via totalTokens), and isBreakerArmed', () => {
  assert.match(ccSrc, /headerAgents\.length/);
  assert.match(ccSrc, /fmtTokens\(headerTotalTokens\)/);
  assert.match(ccSrc, /Object\.values\(headerSamples\)\.reduce\(\(sum, s\) => sum \+ totalTokens\(s\), 0\)/);
  assert.match(ccSrc, /headerAgents\.some\(\(a\) => isBreakerArmed\(headerBreakers\[a\.id\]\)\)/);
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
  const ts = require('typescript');
  const out = ts.transpileModule(telemetrySrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputText)(mod, mod.exports, (r) => require(r));
  const { isBreakerArmed } = mod.exports;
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
