'use strict';

/**
 * t-517b (S3, hive/research/munder-difflin/t512-backlog-jim.md item 7) — a
 * row of chips above the kanban board: todos + one per live agent + Archived
 * (sec-01), filtering by `assignee` (already present on every normalized
 * task). Column counters and the empty-state already existed
 * (TasksKanban.tsx, t-511 stage 3's own taskCounts) — this stage feeds them
 * the FILTERED set instead of building a second display. Both skins: this
 * board has never branched on skin (only TaskCard/TaskDetail do), and the
 * chip tokens (`--cth-chip-active`/`--cth-chip-inactive`, t-505 stage 1)
 * were defined ahead of exactly this use with full Pro-dark coverage via
 * alias — no new token.
 *
 * Search and a Board/List/Cards view switcher are NOT built (honest gaps,
 * same call t-510 already made for its own huecos).
 *
 * TESTS MUST NEVER SHELL OUT TO GIT (stanley-t511s1-god-001) — the baseline
 * below is a sha256 computed once from the real HEAD commit at build time,
 * hardcoded.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { makeReplaceOnce } = require('./replace-once.cjs'); // t-681: the shared reconstruction guard

const root = path.join(__dirname, '..');
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }
function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }

const KANBAN = 'src/renderer/src/components/TasksKanban.tsx';
const src = read(KANBAN);

// ── the filter state and derived visibleTasks ───────────────────────────────

test('t517b: filterAgent state exists, defaulting to \'all\'', () => {
  assert.match(src, /const \[filterAgent, setFilterAgent\] = useState<'all' \| 'archived' \| string>\('all'\);/);
});

// t-517c (Stanley's review) pulled the filter logic out of this inline
// ternary into an exported `filterTasksByAgent` — the ORIGINAL regex here
// matched loosely enough that a mutant dropping unassigned cards from 'all'
// stayed green. The structural check stays (the call site must exist); the
// actual BEHAVIOR (including that exact mutant) is now proven for real
// against real task data in test/t517c-chip-a11y-fixes.test.cjs.
test('t517b: visibleTasks is derived by calling the exported filterTasksByAgent — see t517c for the behavioral proof', () => {
  assert.match(src, /const visibleTasks = filterTasksByAgent\(tasks, agents, filterAgent\);/);
});

test('t517b: column counts and cards both read visibleTasks, not the raw ledger — a chip moves counters and cards together', () => {
  assert.match(src, /const counts = taskCounts\(visibleTasks\);/);
  assert.match(src, /const cards = visibleTasks\.filter\(\(t\) => t\.status === col\.key\);/);
});

test('t517b: the toolbar\'s own total count is untouched — still the raw ledger, not the filtered view', () => {
  assert.match(src, /\{t\('kanban\.count', \{ count: tasks\.length \}\)\}/);
});

// ── the chip row itself ──────────────────────────────────────────────────────

const rowStart = src.indexOf('{/* t-517b: agent-filter chips');
const rowEnd = src.indexOf('{/* Columns */}');

test('t517b: the chip row exists, sits between the toolbar and the columns', () => {
  assert.ok(rowStart !== -1 && rowEnd !== -1 && rowStart < rowEnd);
});

const chipRow = src.slice(rowStart, rowEnd);

test('t517b: the row is an accessible group, not bare clickable divs', () => {
  assert.match(chipRow, /role="group"/);
  assert.match(chipRow, /aria-label=\{t\('kanban\.filterGroupAria'\)\}/);
});

test('t517b: three kinds of chip — All, one per live agent (from the store, not a hardcoded list), Archived', () => {
  assert.match(chipRow, /<FilterChip active=\{filterAgent === 'all'\} onClick=\{\(\) => setFilterAgent\('all'\)\}>/);
  assert.match(chipRow, /\{t\('kanban\.filterAll'\)\}/);
  assert.match(chipRow, /\{agents\.map\(\(a\) => \(/);
  assert.match(chipRow, /<FilterChip key=\{a\.id\} active=\{filterAgent === a\.id\} onClick=\{\(\) => setFilterAgent\(a\.id\)\}>/);
  assert.match(chipRow, /\{a\.name\}/);
  assert.match(chipRow, /<FilterChip active=\{filterAgent === 'archived'\} onClick=\{\(\) => setFilterAgent\('archived'\)\}>/);
  assert.match(chipRow, /\{t\('kanban\.filterArchived'\)\}/);
});

// ── FilterChip itself ────────────────────────────────────────────────────────

const chipStart = src.indexOf("function FilterChip(");
const chipEnd = src.indexOf('// ─── Card', chipStart);
const chipDef = src.slice(chipStart, chipEnd);

test('t517b: FilterChip is keyboard-reachable (a real <button>) and announces its own state', () => {
  assert.match(chipDef, /<button\s*\n\s*onClick=\{onClick\}\s*\n\s*aria-pressed=\{active\}/);
});

test('t517b: FilterChip reads the active/inactive tokens, never a hardcoded color', () => {
  assert.match(chipDef, /background: active \? 'var\(--cth-chip-active\)' : 'var\(--cth-chip-inactive\)'/);
});

// t-517c (Stanley's review, a11y): the hover class is now withheld from the
// ACTIVE chip (hovering it must not repaint it to look inactive) — see
// t517c-chip-a11y-fixes.test.cjs for the full a11y story. What stays true
// here is that an INACTIVE chip still gets it, same as every other
// clickable chrome control.
test('t517b: an INACTIVE FilterChip still carries the shared hover class (t-471\'s pattern) — see t517c for the active-chip exception', () => {
  assert.match(chipDef, /className=\{active \? undefined : 'cth-hoverable'\}/);
});

// ── i18n plumbing ────────────────────────────────────────────────────────────

test('t517b: the three new kanban.* keys exist in en.json', () => {
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
  assert.equal(typeof en.kanban.filterGroupAria, 'string');
  assert.equal(typeof en.kanban.filterAll, 'string');
  assert.equal(typeof en.kanban.filterArchived, 'string');
});

test('t517b: es-AR carries real translations (not the English placeholder)', () => {
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
  const es = JSON.parse(read('src/renderer/src/i18n/locales/es-AR.json'));
  assert.notEqual(es.kanban.filterAll, en.kanban.filterAll);
  assert.notEqual(es.kanban.filterArchived, en.kanban.filterArchived);
});

// ── Office / chill: this board has never branched on skin, and still doesn't ──

test('t517b (contract changed by t-566 S1): TasksKanban() reads skin ONCE, only for the two t-566 gates (Pro header row / Office toolbar + chip row)', () => {
  const fnStart = src.indexOf('export function TasksKanban()');
  const fnEnd = src.indexOf('\n}\n', fnStart);
  const body = src.slice(fnStart, fnEnd);
  assert.equal(body.split('useAppSkin()').length - 1, 1, 'one read');
  assert.equal((body.match(/skin [!=]== 'professional'/g) || []).length, 3, 'used only by the t-566 gates (S1 header row + its Office wrapper, S2 board)');
});

// ── reconstruction: stripping every t-517b edit reconstructs HEAD byte-for-byte ──

// t-798 moved this pin DELIBERATELY, which is what the assertion below asks for when a later
// legitimate change lands in the same region. What changed in TaskDetail: an optional `onOffload`
// prop and the "Offload to…" button beside Assign, so a card can be proposed to another machine.
// Neither is a t-517b edit, so neither is stripped by reconstructPreT517b() — they are simply part
// of the file now, and the reconstruction of the pre-t-517b text is correspondingly different.
// The guard still does its job: a t-517b edit that went missing would move this hash too.
// f9b19723… -> fdd6e6bd…
const PRE_T517B_SHA256 = 'fdd6e6bd299347d1133b2d6f934e4cfb406968615e0b75635ad416225cca8ed2';

/**
 * t-681 (THIRD consumer of test/replace-once.cjs, after t532's strip() and t517a's
 * reconstructPreT517a()): every verbatim replacement below matches a block of TasksKanban.tsx BY
 * LITERAL TEXT, and a String.replace whose literal stops matching is a SILENT NO-OP - the
 * reconstruction drifts and the only symptom is the sha mismatch at the bottom of this file,
 * pointing nowhere.
 *
 * THE LABEL BELOW IS LOAD-BEARING, not a caption. With three harnesses sharing one implementation,
 * `where` is the only thing that says WHICH reconstruction drifted - and the only witness to a wrong
 * label is one of the OTHER consumers, because a collapse onto this file's own label is invisible to
 * this file. That is why the module's contract requires a new consumer to add its label AND its half
 * of the teeth test in the SAME change, and why the teeth test at the bottom asserts both halves.
 */
const replaceOnce = makeReplaceOnce('t-517b reconstructPreT517b()');

function reconstructPreT517b(source) {
  let s = source;

  // R-1 (t-2006), NEWEST FIRST as the guard's own message demands: this file now
  // imports the floor's one open-ask rule and `openQuestion` delegates to it,
  // instead of restating the three-clause predicate inline. Both edits are
  // outside every t-517b region, so they are undone here to get back to the
  // historical bytes — exactly the way R7 below already undoes t-566's later
  // additions. The pin itself is NOT moved: it still means "pre-t-517b HEAD".
  s = replaceOnce(s, "import { openAskOf } from '@shared/humanQA';\n", '');
  s = replaceOnce(s,
    `/** The card's currently open question for the human, if any.
 *
 *  t-2006: one line over \`shared/humanQA.openAskOf\`, the floor's single rule —
 *  the same function the ASK ME pile, the offload gate and the archiver use, so
 *  this view can no longer disagree with them about what "open" means (it had,
 *  twice). An entry the human dismissed counts as resolved, same as an answered
 *  one, and a card in \`done\` has no open question at all (god's decision). Still
 *  newest-first: the board shows the latest thing the human was asked. */
export function openQuestion(t: HiveTask): HumanQA | undefined {
  return openAskOf<HumanQA>(t);
}`,
    `/** The card's currently open question for the human, if any. An entry the human
 *  dismissed (dismissedAt) counts as resolved, same as an answered one. */
export function openQuestion(t: HiveTask): HumanQA | undefined {
  if (!Array.isArray(t.humanQA)) return undefined;
  for (let i = t.humanQA.length - 1; i >= 0; i--) {
    const e = t.humanQA[i];
    if (e && typeof e.q === 'string' && !e.a && !e.dismissedAt) return e;
  }
  return undefined;
}`);

  // R0 (t-517c): filterTasksByAgent, a pure contiguous addition right after
  // the pre-existing taskCounts, before the pre-existing COLUMNS comment.
  // Added when t-517c pulled t-517b's own inline ternary out into this
  // exported function — pre-t-517b had neither the ternary nor this.
  {
    const start = s.indexOf("/** t-517b's chip filter, pulled out to an exported pure function");
    const end = s.indexOf('// t-505 stage 2: routed through', start);
    assert.ok(start !== -1 && end !== -1 && start < end, 'R0 markers must be found');
    s = s.slice(0, start) + s.slice(end);
  }

  // R1: the filterAgent state (t-517b) plus the roster-leave reset effect
  // (t-517c, added directly after it) — a pure contiguous addition right
  // after the pre-existing `refresh` line, both undone together since the
  // end marker (the next pre-existing comment) is unmoved by either stage.
  {
    const start = s.indexOf("  // t-517b (S3, t512-backlog-jim.md item 7): the agent-filter chips");
    const end = s.indexOf('\n\n  // Dismiss a card off the board', start) + 1;
    assert.ok(start !== -1 && end !== -1 && start < end, 'R1 markers must be found');
    s = s.slice(0, start) + s.slice(end);
  }

  // R2: visibleTasks, a pure contiguous addition right before the pre-
  // existing taskCounts comment, plus the counts line reverting to `tasks`.
  {
    const start = s.indexOf('  // t-517b: the filtered view the chips control.');
    const end = s.indexOf('  // t-511 stage 3: the SAME function', start);
    assert.ok(start !== -1 && end !== -1 && start < end, 'R2 markers must be found');
    s = s.slice(0, start) + s.slice(end);
  }
  s = replaceOnce(s, 
    '  // filters that happen to agree today. Fed the FILTERED set, so a chip\'s\n' +
    '  // per-column counters and empty-states move together with its cards.\n' +
    '  const counts = taskCounts(visibleTasks);',
    '  // filters that happen to agree today.\n' +
    '  const counts = taskCounts(tasks);'
  );

  // R3: the chip row, a pure contiguous addition right before `{/* Columns */}`.
  {
    const start = s.indexOf('      {/* t-517b: agent-filter chips');
    const end = s.indexOf('      {/* Columns */}', start);
    assert.ok(start !== -1 && end !== -1 && start < end, 'R3 markers must be found');
    s = s.slice(0, start) + s.slice(end);
  }

  // R4: cards reverts to reading the raw ledger.
  s = replaceOnce(s, 
    '          const cards = visibleTasks.filter((t) => t.status === col.key);',
    '          const cards = tasks.filter((t) => t.status === col.key);'
  );

  // R5: FilterChip, a pure contiguous addition right before the pre-existing
  // `// ─── Card` section marker.
  {
    const start = s.indexOf('/** t-517b: one agent-filter chip.');
    const end = s.indexOf('// ─── Card', start);
    assert.ok(start !== -1 && end !== -1 && start < end, 'R5 markers must be found');
    s = s.slice(0, start) + s.slice(end);
  }

  // R6 (t-566 S1): the three lines outside the regions above that swap in the Pro header row
  // (the import, the skin read, the Office-only wrapper's opening); its closing and the Pro row
  // itself sit inside R3.
  for (const line of [
    "import { TasksHeaderRow } from './TasksHeaderRow';\n",
    "  const skin = useAppSkin(); // t-566 S1: Pro swaps the toolbar + chip row for one header row\n",
    "      {skin !== 'professional' && (<>\n"
  ]) {
    // t-681: the `assert.ok(s.includes(line))` that used to sit here checked PRESENCE but not
    // COUNT - a line appearing twice passed it, and .replace then silently changed only the first.
    // replaceOnce subsumes it: it throws on 0 matches AND on 2+, and names the literal either way.
    s = replaceOnce(s, line, '');
  }

  // R7 (t-566 S2): the Pro board's import and the Office columns' wrapper closing.
  s = replaceOnce(s, "import { TasksBoardPro, TasksListPro, TasksCardsPro } from './TasksBoardPro';\n", ''); // t-566 S4: + List/Cards
  s = replaceOnce(s, "import { readTasksView, writeTasksView, browserStorage, type TasksView } from './tasksView';\n", ''); // t-566 S4
  s = replaceOnce(s, "        })}\n      </div>\n      </>)}\n    </div>\n  );\n}\n", "        })}\n      </div>\n    </div>\n  );\n}\n");

  return s;
}

test('t-681: reconstructPreT517b() cannot drift silently - a literal that stops matching THROWS, and the throw names THIS harness', () => {
  // The third half of a three-way pin. The guard itself is proven both ways (0 matches and 2+), and
  // then the part that only a SECOND consumer could ever test: the message must name THIS harness and
  // neither of the other two. Measured on t-660/t-661: collapsing every consumer onto one label is
  // INVISIBLE to the file wearing that label - the only witness is another consumer - so each file
  // carries its own half or the seam is open again.
  assert.equal(replaceOnce('abc', 'b', 'B'), 'aBc', 'the normal case still replaces');
  assert.throws(() => replaceOnce('abc', 'zzz', 'x'), /matched 0 times/, 'a literal that stopped matching is LOUD');
  assert.throws(() => replaceOnce('aa', 'a', 'x'), /matched 2 times/, 'an ambiguous literal is LOUD too - the case the old presence-only assert let through');
  assert.throws(() => replaceOnce('abc', 'zzz', 'x'), /newest undo must come first/, 'and it says what usually caused it');
  assert.throws(() => replaceOnce('abc', 'zzz', 'x'), /t-517b reconstructPreT517b\(\)/,
    'the shared guard says WHICH harness drifted - this one');
  assert.throws(() => replaceOnce('abc', 'zzz', 'x'), (e) => !/t-532 strip|t-517a/.test(e.message),
    "and never attributes this file's drift to either of the other two consumers");
  assert.equal(replaceOnce('a-b', '-', '$&'), 'a$&b', 'the replacement is literal, not a $-pattern (function form)');
});

test('t517b: stripping every t-517b edit reconstructs HEAD byte-for-byte (Office/chill untouched)', () => {
  const reconstructed = reconstructPreT517b(src);
  assert.equal(sha256(reconstructed), PRE_T517B_SHA256,
    'if this fails because of a LATER, legitimate change to the same region, update the pin deliberately rather than treat it as a false alarm');
});

// ── NEGATIVE CONTROLS ────────────────────────────────────────────────────────

test('t517b NEGATIVE CONTROL: without visibleTasks, the columns would read the unfiltered ledger regardless of the active chip', () => {
  const tampered = src.replace(
    '          const cards = visibleTasks.filter((t) => t.status === col.key);',
    '          const cards = tasks.filter((t) => t.status === col.key);'
  );
  assert.notEqual(tampered, src, 'sanity: the substitution must find something to change');
  assert.doesNotMatch(tampered, /const cards = visibleTasks\.filter/,
    'the tampered copy must no longer satisfy the real pin — proving it is load-bearing');
});

test('t517b NEGATIVE CONTROL: reconstruction is sensitive to a real edit OUTSIDE the stripped regions (not vacuously true)', () => {
  const tamperedSrc = src.replace(
    "const openTaskDetail = useStore((s) => s.openTaskDetail);",
    "const openTaskDetail = useStore((s) => s.openTaskDetailTAMPERED);"
  );
  const reconstructed = reconstructPreT517b(tamperedSrc);
  assert.notEqual(sha256(reconstructed), PRE_T517B_SHA256,
    'a real change outside the intended edits must NOT reconstruct to the pinned baseline');
});
