'use strict';

/**
 * t-758 root cause #3 (confirmed: research/munder-difflin/t758-root-cause-ryan.md §3, reproduced
 * by Ryan's own blocked.cjs probe before this fix): `noteBlockedDelivery`'s whole dependency chain
 * (BlockedBackoff + AvailabilityBook) marks a sustained terminal wedge NOT ACCEPTING and stops
 * retrying, but nothing in that chain ever creates an ASK ME item — a wedged terminal was a dead
 * end nobody heard about.
 *
 * "removal-red conductual": drives the REAL `noteBlockedDelivery` / `askAboutTerminalWedge` /
 * `resolveTerminalWedgeAsk`, extracted from the real source by AST (Ryan's technique in
 * blocked.cjs, extended here to the two new functions), against a real `BlockedBackoff` and
 * `AvailabilityBook` — no stub of the decision logic itself, only of `hive` (the disk-backed task
 * ledger writer, which has its own tests elsewhere).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');
const INDEX_FILE = path.join(root, 'src/main/index.ts');
const { BlockedBackoff, isWedged } = loadTs('src/shared/deliveryBackoff.ts');
const { AvailabilityBook, resolveAvailability, availabilityFields } = loadTs('src/main/availability.ts');
const { WedgeAskBook, wedgeCardText, wedgeCardAgent, WEDGE_CARD_PREFIX } = loadTs('src/main/wedgeAsk.ts');

/** A minimal in-memory stand-in for HiveManager's task ledger — just enough of addTask/patchTask/
 *  tasks/registry's real (idempotent-by-id, merge-not-replace) contract to prove the CALLS this
 *  fix makes are correct, not to re-test hive.ts's own disk-write logic (covered elsewhere). */
function fakeHive() {
  const store = new Map();
  const calls = { tasks: 0, tasksShared: 0, patchTask: 0 };
  return {
    registry: () => ({ agents: { fixture: { name: 'Fixture' } } }),
    addTask: (t) => { if (store.has(t.id)) return false; store.set(t.id, t); return true; },
    patchTask: (id, patch) => { calls.patchTask++; if (!store.has(id)) return false; store.set(id, { ...store.get(id), ...patch }); return true; },
    tasks: () => { calls.tasks++; return { tasks: [...store.values()] }; },
    // t-802 N2: resolveTerminalWedgeAsk reads the CACHED ledger, not tasks()'s fresh parse.
    tasksShared: () => { calls.tasksShared++; return { tasks: [...store.values()] }; },
    _store: store,
    _calls: calls
  };
}

/** The real noteBlockedDelivery + askAboutTerminalWedge + resolveTerminalWedgeAsk, extracted
 *  together (noteBlockedDelivery calls the other two by name, so they must be defined in the same
 *  scope) from the real AST — same technique as Ryan's blocked.cjs, extended to three functions.
 *  `mutate` lets the control below delete the fix's own call and prove the test catches it. */
function loadFns(mutate) {
  const src = fs.readFileSync(INDEX_FILE, 'utf8');
  const sourceFile = ts.createSourceFile('index.ts', src, ts.ScriptTarget.Latest, true);
  // t-951: + adoptableWedgeCard, which askAboutTerminalWedge now calls by name.
  const names = ['noteBlockedDelivery', 'askAboutTerminalWedge', 'resolveTerminalWedgeAsk', 'adoptableWedgeCard'];
  const found = {};
  for (const stmt of sourceFile.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && names.includes(stmt.name.text)) found[stmt.name.text] = stmt;
  }
  for (const n of names) assert.ok(found[n], `${n} not found by AST — has it moved or been renamed?`);
  let text = names.map((n) => found[n].getText(sourceFile)).join('\n');
  if (mutate) text = mutate(text);
  const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  // `Date` is deliberately NOT a parameter here: askAboutTerminalWedge/resolveTerminalWedgeAsk
  // construct `new Date(...)`, and a plain {now: () => now} stand-in (fine for Date.now()) is not
  // a constructor. Leaving `Date` unbound resolves it through the real global, and the tests below
  // control time by patching Date.now itself for the duration of each call.
  // t-951: the per-agent book, the pause flag and the card text are the fix's own dependencies —
  // the REAL WedgeAskBook (in memory) and the real text helpers, with a pause stub that says "not
  // paused" unless a test passes its own `control`.
  // t-2160: captureAgentScreen is a new, side-effecting (fs/pty) call noteBlockedDelivery now
  // makes alongside askAboutTerminalWedge — stubbed here like control/wedgeAsks above, never
  // the real one (this fixture has no real pty or hive root to write a screen.txt into).
  const f = new Function('workerWake', 'availability', 'isWedged', 'hive', 'control', 'wedgeAsks', 'wedgeCardText', 'wedgeCardAgent', 'WEDGE_CARD_PREFIX', 'captureAgentScreen',
    `${js};return { noteBlockedDelivery, askAboutTerminalWedge, resolveTerminalWedgeAsk };`);
  return (workerWake, availability, isWedged, hive, deps = {}) => f(workerWake, availability, isWedged, hive,
    deps.control ?? { isAutoDeliveryPaused: () => false },
    deps.wedgeAsks ?? new WedgeAskBook({ load: () => null, save: () => {} }),
    wedgeCardText, wedgeCardAgent, WEDGE_CARD_PREFIX,
    deps.captureAgentScreen ?? (() => {}));
}

const realDateNow = Date.now;
function world() {
  let now = 0;
  Date.now = () => now;
  const backoff = new BlockedBackoff();
  const availability = new AvailabilityBook();
  const hive = fakeHive();
  // The extracted noteBlockedDelivery calls `workerWake.noteBlocked`, not a bare `backoff` — match
  // that exact call shape (Ryan's own probe did the same).
  const fns = loadFns()({ noteBlocked: (id) => backoff.blocked(id, now), blockedState: (id) => backoff.state(id) }, availability, isWedged, hive);
  return { backoff, availability, hive, tick: (ms) => { now = ms; }, ...fns };
}
test.after(() => { Date.now = realDateNow; });

test('t758 #3: six refused blocks (t-653\'s own wedge threshold) create ONE ASK ME card naming the agent', () => {
  const w = world();
  w.noteBlockedDelivery('fixture', 'interactive menu');
  for (const ms of [30000, 120000, 240000, 480000, 960000]) { w.tick(ms); w.noteBlockedDelivery('fixture', 'interactive menu'); }
  const status = availabilityFields(resolveAvailability(w.availability.marksFor('fixture'), false));
  assert.equal(status.accepting, false, 'sanity: the pre-existing t-653 behaviour is unchanged');
  const cards = w.hive.tasks().tasks;
  assert.equal(cards.length, 1, 'exactly one card for this episode');
  assert.equal(cards[0].status, 'blocked');
  assert.match(cards[0].humanQA[0].q, /Fixture/, 'the ask names the agent by its registry label');
  assert.match(cards[0].humanQA[0].q, /interactive menu/, 'the ask carries the actual reason the app saw');
});

test('t758 #3: the SAME ongoing episode never duplicates its card (addTask is idempotent by id)', () => {
  const w = world();
  for (let i = 0; i < 10; i++) { w.tick(i * 30000); w.noteBlockedDelivery('fixture', 'interactive menu'); }
  assert.equal(w.hive.tasks().tasks.length, 1, 'ten blocks, one card');
});

test('t758 #3: delivery succeeding again resolves the card ("preserve queued work, clear it when readiness returns")', () => {
  const w = world();
  for (const ms of [0, 30000, 120000, 240000, 480000, 960000]) { w.tick(ms); w.noteBlockedDelivery('fixture', 'interactive menu'); }
  assert.equal(w.hive.tasks().tasks[0].status, 'blocked');
  w.resolveTerminalWedgeAsk('fixture');
  assert.equal(w.hive.tasks().tasks[0].status, 'done', 'the card is resolved once delivery is healthy again');
});

test('t758 #3: a LATER, separate wedge (after the first resolved) gets its OWN new card, not the old one reopened', () => {
  const w = world();
  const blocksAt = (base) => { for (const d of [0, 30000, 120000, 240000, 480000, 960000]) { w.tick(base + d); w.noteBlockedDelivery('fixture', 'interactive menu'); } };
  blocksAt(0);
  const firstId = w.hive.tasks().tasks[0].id;
  // The real success path resolves the card FIRST, then clears the backoff (t-802 N2: reading
  // blockedState after the clear would always see "never blocked" and skip resolving anything) —
  // a healthy delivery in between is what makes this a genuinely SEPARATE later episode, not a
  // continuation of the same one.
  w.resolveTerminalWedgeAsk('fixture');
  w.backoff.clear('fixture');
  blocksAt(10_000_000);
  const cards = w.hive.tasks().tasks;
  assert.equal(cards.length, 2, 'two episodes, two cards');
  assert.notEqual(cards[1].id, firstId, 'the new episode is a NEW card id');
  assert.equal(cards[0].status, 'done', 'the old, resolved episode stays resolved — never reopened');
  assert.equal(cards[1].status, 'blocked');
});

test('t758 #3: a transient block that never reaches the wedge threshold creates no card at all', () => {
  const w = world();
  w.noteBlockedDelivery('fixture', 'interactive menu');
  assert.equal(w.hive.tasks().tasks.length, 0, 'isWedged is false before t-653\'s own threshold; no ask yet');
});

test('t758 #3 / t-802 N2: a delivery with no open episode never parses the ledger at all', () => {
  const w = world();
  // No noteBlockedDelivery ever ran for this agent: workerWake.blockedState('fixture') is null from
  // the start — the common case on every healthy delivery.
  w.resolveTerminalWedgeAsk('fixture');
  assert.equal(w.hive._calls.tasks, 0, 'the fresh-parse accessor must not run when there is no episode');
  assert.equal(w.hive._calls.tasksShared, 0, 'not even the cached accessor — blockedState alone rules it out');
  assert.equal(w.hive._calls.patchTask, 0);
});

test('t758 #3 / t-802 N2: WITH an open episode, the cached ledger is read, never the fresh-parse one', () => {
  const w = world();
  for (const ms of [0, 30000, 120000, 240000, 480000, 960000]) { w.tick(ms); w.noteBlockedDelivery('fixture', 'interactive menu'); }
  assert.equal(w.hive._calls.tasks, 0, 'sanity: askAboutTerminalWedge itself never reads the fresh-parse ledger, only addTask writes it');
  // t-951: the FIRST wedge for an agent reads the cached ledger once (adoptableWedgeCard, the cards
  // written before the book existed), so the scan is counted from here, not from zero.
  const before = w.hive._calls.tasksShared;
  w.resolveTerminalWedgeAsk('fixture');
  assert.equal(w.hive._calls.tasksShared - before, 1, 'the scan for a matching card uses the CACHED ledger');
  assert.equal(w.hive._calls.tasks, 0, 'never the fresh-parse accessor for the scan itself');
  assert.equal(w.hive._calls.patchTask, 1, 'the actual write still goes through patchTask (always fresh, by construction)');
});

test('t758 #3 / t-802 N2 control: removing the blockedState early-exit makes every delivery parse the ledger again (removal-red)', () => {
  // t-951: the early exit also lets through a card the book just re-armed; removing it entirely is
  // still the N2 regression.
  const anchor = "  if (!rearmed && !workerWake.blockedState(agentId)) return;\n";
  const mutate = (text) => {
    assert.equal(text.split(anchor).length - 1, 1, 'mutation anchor must match exactly once');
    return text.replace(anchor, '');
  };
  let now = 0;
  Date.now = () => now;
  const backoff = new BlockedBackoff();
  const availability = new AvailabilityBook();
  const hive = fakeHive();
  const fn = loadFns(mutate)({ noteBlocked: (id) => backoff.blocked(id, now), blockedState: (id) => backoff.state(id) }, availability, isWedged, hive);
  fn.resolveTerminalWedgeAsk('fixture'); // no episode at all — the case the fix exists to skip
  Date.now = realDateNow;
  assert.throws(
    () => assert.equal(hive._calls.tasksShared, 0, 'the cached accessor must not run when there is no episode'),
    (e) => e instanceof assert.AssertionError,
    'with the early-exit removed, a no-episode delivery must parse the ledger again and the check must fail with its own message'
  );
  assert.equal(hive._calls.tasksShared, 1, 'and it really did parse it — the N2 cost, reopened');
});

test('t758 #3 control: removing the fix\'s own askAboutTerminalWedge call reopens the defect (removal-red)', () => {
  const anchor = "askAboutTerminalWedge(agentId, reason ?? 'its terminal is not at a prompt', st.firstAt);";
  const mutate = (text) => {
    assert.equal(text.split(anchor).length - 1, 1, 'mutation anchor must match exactly once');
    return text.replace(anchor, '');
  };
  let now = 0;
  Date.now = () => now;
  const backoff = new BlockedBackoff();
  const availability = new AvailabilityBook();
  const hive = fakeHive();
  const fn = loadFns(mutate)({ noteBlocked: (id) => backoff.blocked(id, now), blockedState: (id) => backoff.state(id) }, availability, isWedged, hive);
  for (const ms of [0, 30000, 120000, 240000, 480000, 960000]) { now = ms; fn.noteBlockedDelivery('fixture', 'interactive menu'); }
  Date.now = realDateNow;
  const status = availabilityFields(resolveAvailability(availability.marksFor('fixture'), false));
  assert.equal(status.accepting, false, 'the pre-existing t-653 marking must still fire (this control isolates ONLY the ask)');
  assert.throws(
    () => assert.equal(hive.tasks().tasks.length, 1, 'exactly one card for this episode'),
    (e) => e instanceof assert.AssertionError,
    'with the fix removed, no card is ever written and the check must fail with its own message'
  );
  assert.equal(hive.tasks().tasks.length, 0, 'and it is really the pre-fix bug: no ASK ME writer runs at all');
});
