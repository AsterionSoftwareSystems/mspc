'use strict';

/**
 * t-802 — Jim's note N4 on the t-758 review (research/munder-difflin/review-t758-jim.md): only
 * MAIN's delivery path fed the ASK ME writer. The renderer's queue drain (useHive.ts) keeps its own
 * BlockedBackoff and, when a screen refuses a delivery, calls `logDelivery('deliver-blocked')` —
 * whose handler (`ipcMain.handle('hive:deliveryLog')`) appended a line to log.jsonl and did nothing
 * else. `noteBlockedDelivery` was never reached from there, so a wedge that only the renderer ever
 * hit produced NO card: the app stopped typing, stopped retrying, and never told the human why.
 *
 * "removal-red conductual": these drive the REAL handler body and the REAL
 * noteBlockedDelivery / askAboutTerminalWedge / resolveTerminalWedgeAsk, all four extracted from
 * the real source by AST (the technique t758-ask-me-on-wedge.test.cjs uses, extended to the
 * handler), against the REAL sanitizeDeliveryLog, BlockedBackoff and AvailabilityBook. The only
 * stand-in is `hive`, the disk-backed ledger writer, which has its own tests elsewhere. The two
 * controls at the end delete each half of the fix from that source text and prove the suite goes
 * red — a test that passes with the fix removed would be proving nothing.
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
const { sanitizeDeliveryLog } = loadTs('src/shared/submitVerify.ts');
const { WedgeAskBook, wedgeCardText, wedgeCardAgent, WEDGE_CARD_PREFIX } = loadTs('src/main/wedgeAsk.ts');

/** Same minimal ledger stand-in as the t-758 suite: idempotent-by-id addTask, merge-not-replace
 *  patchTask. Enough to prove WHICH calls this fix makes; hive.ts's own disk logic is tested there. */
function fakeHive() {
  const store = new Map();
  const log = [];
  return {
    registry: () => ({ agents: { fixture: { name: 'Fixture' } } }),
    appendLog: (e) => { log.push(e); },
    addTask: (t) => { if (store.has(t.id)) return false; store.set(t.id, t); return true; },
    patchTask: (id, patch) => { if (!store.has(id)) return false; store.set(id, { ...store.get(id), ...patch }); return true; },
    tasks: () => ({ tasks: [...store.values()] }),
    // t-758b: resolveTerminalWedgeAsk reads the CACHED ledger, not a fresh parse.
    tasksShared: () => ({ tasks: [...store.values()] }),
    _log: log
  };
}

/** The REAL `hive:deliveryLog` handler callback plus the three real wedge functions it now calls,
 *  extracted from the real AST and compiled into one scope. The handler is an argument to an
 *  `ipcMain.handle(...)` call expression, so it is found by its CHANNEL NAME rather than by a
 *  declaration name — if the channel is renamed or the callback stops being a function, this
 *  fails loudly instead of silently testing nothing. `mutate` lets the controls delete the fix. */
function loadHandler(mutate) {
  const src = fs.readFileSync(INDEX_FILE, 'utf8');
  const sourceFile = ts.createSourceFile('index.ts', src, ts.ScriptTarget.Latest, true);
  // t-951: + adoptableWedgeCard, which askAboutTerminalWedge now calls by name.
  const names = ['noteBlockedDelivery', 'askAboutTerminalWedge', 'resolveTerminalWedgeAsk', 'adoptableWedgeCard'];
  const found = {};
  let handler = null;
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) found[node.name.text] = node;
    if (
      ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'handle'
      && node.arguments.length >= 2
      && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'hive:deliveryLog'
    ) handler = node.arguments[1];
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  for (const n of names) assert.ok(found[n], `${n} not found by AST — has it moved or been renamed?`);
  assert.ok(handler, "ipcMain.handle('hive:deliveryLog', ...) not found by AST — has the channel been renamed?");
  assert.ok(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler), 'the deliveryLog handler is expected to be a function');
  let text = `${names.map((n) => found[n].getText(sourceFile)).join('\n')}\nconst deliveryLog = ${handler.getText(sourceFile)};`;
  if (mutate) text = mutate(text);
  const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  // `Date` is left unbound on purpose (the ask functions use `new Date(...)`, which a {now} stub
  // cannot serve); the tests below control time by patching Date.now itself — same as t-758.
  // t-951: the real WedgeAskBook (in memory), the real card text, and a "not paused" stub.
  // t-2160: captureAgentScreen is a new, side-effecting (fs/pty) call noteBlockedDelivery now
  // makes — stubbed, never the real one (this fixture has no real pty or hive root).
  const f = new Function('workerWake', 'availability', 'isWedged', 'hive', 'sanitizeDeliveryLog', 'control', 'wedgeAsks', 'wedgeCardText', 'wedgeCardAgent', 'WEDGE_CARD_PREFIX', 'captureAgentScreen',
    `${js};return { deliveryLog, noteBlockedDelivery, resolveTerminalWedgeAsk };`);
  return (workerWake, availability, isWedged, hive, sanitize) => f(workerWake, availability, isWedged, hive, sanitize,
    { isAutoDeliveryPaused: () => false }, new WedgeAskBook({ load: () => null, save: () => {} }),
    wedgeCardText, wedgeCardAgent, WEDGE_CARD_PREFIX, () => {});
}

const realDateNow = Date.now;
test.after(() => { Date.now = realDateNow; });

function world(mutate) {
  let now = 0;
  Date.now = () => now;
  const backoff = new BlockedBackoff();
  const availability = new AvailabilityBook();
  const hive = fakeHive();
  // Match the real call shapes: noteBlockedDelivery calls `workerWake.noteBlocked`, and the new
  // success half calls `workerWake.noteDelivered` — the same object main passes.
  // t-758b added an early exit to resolveTerminalWedgeAsk keyed on blockedState, so the stand-in
  // has to answer it from the SAME backoff the blocks were recorded in — otherwise the resolve
  // would be skipped for a reason this file never intended to test.
  const workerWake = {
    noteBlocked: (id) => backoff.blocked(id, now),
    noteDelivered: (id) => backoff.clear(id),
    blockedState: (id) => backoff.state(id),
    // t-896: the 'deliver' branch also releases/resets the unverified-hold bookkeeping this
    // file does not otherwise exercise (no test here sends a 'deliver-unsubmitted'/'unverified'
    // event) — no-ops are enough to keep the REAL handler body runnable.
    noteUnsubmitted: () => {},
    settleUnverifiedHold: () => {},
    noteUnverifiedSettled: () => {}
  };
  const fns = loadHandler(mutate)(workerWake, availability, isWedged, hive, sanitizeDeliveryLog);
  /** What the renderer actually sends over this channel: the shape useHive.ts's queue drain logs
   *  under `kind: 'deliver-blocked'` when its verdict is `blocked`. */
  const rendererBlocked = (reason) => fns.deliveryLog({}, {
    kind: 'deliver-blocked', agentId: 'fixture', messageId: 'q-1', nudge: false,
    outcome: 'blocked', enters: 1, chars: 40, reason
  });
  const rendererDelivered = () => fns.deliveryLog({}, {
    kind: 'deliver', agentId: 'fixture', messageId: 'q-1', nudge: false, outcome: 'submitted', enters: 1, chars: 40
  });
  return { backoff, availability, hive, tick: (ms) => { now = ms; }, rendererBlocked, rendererDelivered, ...fns };
}

/** The renderer dedupes its own logging, so one episode reaches this channel as a handful of
 *  events spread over the backoff's waits — not one per attempt. This is that spread. */
const EPISODE = [0, 30000, 120000, 240000, 480000, 960000];

test('t-802: a wedge seen ONLY by the renderer path now reaches ASK ME (the N4 gap)', () => {
  const w = world();
  for (const ms of EPISODE) { w.tick(ms); w.rendererBlocked('an interactive menu is open'); }
  const cards = w.hive.tasks().tasks;
  assert.equal(cards.length, 1, 'the renderer path alone must produce a card — before t-802 it produced none');
  assert.equal(cards[0].status, 'blocked', 'blocked + an unanswered humanQA is what ASK ME shows');
  assert.match(cards[0].humanQA[0].q, /Fixture/, 'the ask names the agent by its registry label');
  assert.match(cards[0].humanQA[0].q, /an interactive menu is open/, 'and carries the reason the RENDERER saw');
  const status = availabilityFields(resolveAvailability(w.availability.marksFor('fixture'), false));
  assert.equal(status.accepting, false, 'the same book also marks it NOT ACCEPTING, exactly as main\'s path does');
});

test('t-802: one episode seen by BOTH paths is still ONE card (same book, same dedupe)', () => {
  const w = world();
  // Alternating: main's watchdog refuses, then the renderer's drain refuses, same ongoing wedge.
  for (const [i, ms] of EPISODE.entries()) {
    w.tick(ms);
    if (i % 2 === 0) w.noteBlockedDelivery('fixture', 'an interactive menu is open');
    else w.rendererBlocked('an interactive menu is open');
  }
  assert.equal(w.hive.tasks().tasks.length, 1, 'two writers, one episode, one card — not a second writer with its own id');
});

test('t-802: a renderer delivery that SUCCEEDS resolves the card and clears the back-off', () => {
  const w = world();
  for (const ms of EPISODE) { w.tick(ms); w.rendererBlocked('an interactive menu is open'); }
  assert.equal(w.hive.tasks().tasks[0].status, 'blocked');
  w.tick(1_000_000);
  w.rendererDelivered();
  assert.equal(w.hive.tasks().tasks[0].status, 'done', 'readiness returned, so the ask is resolved');
  assert.equal(w.backoff.ready('fixture', 1_000_000), true, 'and main\'s watchdog is free to nudge this agent again');
  assert.deepEqual(w.availability.marksFor('fixture'), [], 'and it is no longer marked NOT ACCEPTING');
});

test('t-802: a transient renderer block never reaches the wedge threshold, so it asks nothing', () => {
  const w = world();
  w.rendererBlocked('an interactive menu is open');
  w.tick(30000);
  w.rendererBlocked('an interactive menu is open');
  assert.equal(w.hive.tasks().tasks.length, 0, 'two refusals inside 120s is a dialog someone cleared, not a wedge');
});

test('t-802: the log line and the channel\'s own contract are untouched', () => {
  const w = world();
  assert.deepEqual(w.rendererBlocked('an interactive menu is open'), { ok: true });
  assert.deepEqual(w.rendererDelivered(), { ok: true });
  assert.equal(w.hive._log.length, 2, 'every accepted event still reaches log.jsonl — this fix only ADDS a consumer');
  assert.equal(w.hive._log[0].path, 'renderer', 'and the path is still fixed by the caller, never taken from the event');
  assert.deepEqual(w.deliveryLog({}, { kind: 'not-a-kind', agentId: 'fixture' }), { ok: false }, 'an unknown kind is still rejected');
  assert.equal(w.hive._log.length, 2, 'and a rejected event writes nothing');
  assert.equal(w.hive.tasks().tasks.length, 0, 'least of all a card');
});

test('t-802 control: removing the forward reopens the N4 gap (removal-red)', () => {
  const anchor = "if (ev.kind === 'deliver-blocked') noteBlockedDelivery(ev.agentId, ev.reason);";
  const w = world((text) => {
    assert.equal(text.split(anchor).length - 1, 1, 'mutation anchor must match exactly once');
    // Replaced by an empty branch rather than deleted outright: the `else if` below is part of the
    // same chain, and dropping the `if` would leave source TypeScript cannot parse — a control that
    // dies of a syntax error proves nothing about the behaviour. This deletes the CALL and nothing else.
    return text.replace(anchor, "if (ev.kind === 'deliver-blocked') { /* t-802 removed */ }");
  });
  for (const ms of EPISODE) { w.tick(ms); w.rendererBlocked('an interactive menu is open'); }
  assert.equal(w.hive._log.length, EPISODE.length, 'the pre-fix behaviour survives: the line is still logged');
  assert.throws(
    () => assert.equal(w.hive.tasks().tasks.length, 1, 'the renderer path alone must produce a card'),
    (e) => e instanceof assert.AssertionError,
    'with the forward removed, the first test above must fail'
  );
  assert.equal(w.hive.tasks().tasks.length, 0, 'and it is really the pre-t-802 bug: appended to the log, told nobody');
});

test('t-802 control: removing the success half strands the card and the back-off (removal-red)', () => {
  const anchor = "else if (ev.kind === 'deliver') {\n"
    + "      resolveTerminalWedgeAsk(ev.agentId, ev.outcome === 'submitted' || (ev.late === true && ev.lateVia === 'hook'));\n"
    + '      workerWake.noteDelivered(ev.agentId);\n'
    + '      workerWake.settleUnverifiedHold(ev.agentId);\n'
    + '      workerWake.noteUnverifiedSettled(ev.agentId);\n'
    + "      availability.clear(ev.agentId, 'terminal');\n"
    + '    }';
  const w = world((text) => {
    assert.equal(text.split(anchor).length - 1, 1, 'mutation anchor must match exactly once');
    return text.replace(anchor, '');
  });
  for (const ms of EPISODE) { w.tick(ms); w.rendererBlocked('an interactive menu is open'); }
  w.tick(1_000_000);
  w.rendererDelivered();
  assert.throws(
    () => assert.equal(w.hive.tasks().tasks[0].status, 'done', 'readiness returned, so the ask is resolved'),
    (e) => e instanceof assert.AssertionError,
    'without the pair, a recovery the renderer alone saw resolves nothing'
  );
  assert.equal(w.hive.tasks().tasks[0].status, 'blocked', 'the card is stranded open on an agent that is fine');
  assert.equal(w.backoff.ready('fixture', 1_000_000), false, 'and main\'s watchdog stays backed off — the worse half of the lie');
});

// t-951 turned this control around. It used to prove the WRONG order strands the card (the early
// exit on blockedState skipped the resolve). The per-agent book now remembers which card speaks for
// the agent independently of the back-off — which is also what closes it after an app restart, when
// the back-off is empty — so the same mutant no longer strands it. Kept, inverted, as the proof.
test('t-802/t-951: even in the WRONG order, the book still closes the agent\'s card (was a removal-red before t-951)', () => {
  // Not a style point. t-758b made resolveTerminalWedgeAsk return early when the agent has no
  // blocked state, so noteDelivered — which clears exactly that state — must run AFTER it. This
  // mutant keeps all three calls and only swaps their order, which is the mistake a reader who
  // thinks of them as "cleanup, in any order" would make.
  const anchor = "else if (ev.kind === 'deliver') {\n"
    + "      resolveTerminalWedgeAsk(ev.agentId, ev.outcome === 'submitted' || (ev.late === true && ev.lateVia === 'hook'));\n"
    + '      workerWake.noteDelivered(ev.agentId);\n'
    + '      workerWake.settleUnverifiedHold(ev.agentId);\n'
    + '      workerWake.noteUnverifiedSettled(ev.agentId);\n'
    + "      availability.clear(ev.agentId, 'terminal');\n"
    + '    }';
  const swapped = "else if (ev.kind === 'deliver') {\n"
    + '      workerWake.noteDelivered(ev.agentId);\n'
    + '      workerWake.settleUnverifiedHold(ev.agentId);\n'
    + '      workerWake.noteUnverifiedSettled(ev.agentId);\n'
    + "      availability.clear(ev.agentId, 'terminal');\n"
    + "      resolveTerminalWedgeAsk(ev.agentId, ev.outcome === 'submitted' || (ev.late === true && ev.lateVia === 'hook'));\n"
    + '    }';
  const w = world((text) => {
    assert.equal(text.split(anchor).length - 1, 1, 'mutation anchor must match exactly once');
    return text.replace(anchor, swapped);
  });
  for (const ms of EPISODE) { w.tick(ms); w.rendererBlocked('an interactive menu is open'); }
  w.tick(1_000_000);
  w.rendererDelivered();
  assert.equal(w.hive.tasks().tasks[0].status, 'done', 'blockedState is already null, but the re-armed book still names the card');
});
