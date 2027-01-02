'use strict';

/**
 * t-951 — the human got 158 "terminal is stuck" cards (angela 39, Andy 108) for ONE cause: an
 * unpaid Kimi subscription. t-758 keyed each card by its episode's `firstAt`, and every episode
 * restart (app restart, compaction, an unverified delivery whose draft a TUI "consumed" while
 * printing an error) opened a new card; answering or dismissing one silenced nothing.
 *
 * Drives the REAL code, extracted from src/main/index.ts by AST (the t-758 / t-802 technique):
 * noteBlockedDelivery, askAboutTerminalWedge, adoptableWedgeCard, resolveTerminalWedgeAsk,
 * setDeliveryPause, sanitizePauseInfo and the four IPC handlers that feed them (hive:deliveryLog,
 * hive:patchTask, hive:deleteTask, control:autoDelivery) — against the real WedgeAskBook,
 * WorkerWakeWatchdog, ControlRegistry and AvailabilityBook. Only the ledger and the config file are
 * in-memory stand-ins.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const loadTs = require('./load-ts.cjs');

const root = path.join(__dirname, '..');
const INDEX_FILE = path.join(root, 'src/main/index.ts');
const { isWedged } = loadTs('src/shared/deliveryBackoff.ts');
const { AvailabilityBook, resolveAvailability, availabilityFields, availabilitySourceFields } = loadTs('src/main/availability.ts');
const { sanitizeDeliveryLog } = loadTs('src/shared/submitVerify.ts');
const { WorkerWakeWatchdog, WORKER_WAKE_IDLE_MS } = loadTs('src/main/workerWake.ts');
const { ControlRegistry, DELIVERY_PAUSE_TEXT, isDeliveryPauseReason } = loadTs('src/main/control.ts');
const { WedgeAskBook, wedgeCardText, wedgeCardAgent, humanWedgeResponse, WEDGE_CARD_PREFIX } = loadTs('src/main/wedgeAsk.ts');
const { hasOpenAsk } = loadTs('src/shared/humanQA.ts');

const FNS = ['noteBlockedDelivery', 'askAboutTerminalWedge', 'adoptableWedgeCard', 'resolveTerminalWedgeAsk', 'setDeliveryPause', 'sanitizePauseInfo'];
const CHANNELS = { 'hive:deliveryLog': 'deliveryLog', 'hive:patchTask': 'patchTaskIpc', 'hive:deleteTask': 'deleteTaskIpc', 'control:autoDelivery': 'autoDeliveryIpc' };
const DEPS = ['workerWake', 'availability', 'isWedged', 'hive', 'sanitizeDeliveryLog', 'control', 'wedgeAsks', 'wedgeCardText',
  'wedgeCardAgent', 'humanWedgeResponse', 'WEDGE_CARD_PREFIX', 'readConfig', 'writeConfig', 'DELIVERY_PAUSE_TEXT', 'isDeliveryPauseReason', 'liveWebContents',
  // t-2006: adoptableWedgeCard now asks the floor's one open-ask rule instead of
  // inlining the predicate, so the slice needs it injected. The REAL function, not
  // a stub — the pile's "is this card still open" behaviour is exactly what these
  // tests are about, and a stub would quietly answer for it.
  'hasOpenAsk',
  // t-2160: a new, side-effecting (fs/pty) call noteBlockedDelivery now makes — stubbed,
  // never real (this fixture has no real pty or hive root to write a screen.txt into).
  'captureAgentScreen'];

/** `mutate` edits the extracted source text — the mutants below prove each test can fail. */
function load(mutate) {
  const src = fs.readFileSync(INDEX_FILE, 'utf8');
  const sf = ts.createSourceFile('index.ts', src, ts.ScriptTarget.Latest, true);
  const found = {};
  const handlers = {};
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && FNS.includes(node.name.text)) found[node.name.text] = node;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'handle'
      && node.arguments.length >= 2 && ts.isStringLiteral(node.arguments[0]) && Object.hasOwn(CHANNELS, node.arguments[0].text)) {
      handlers[CHANNELS[node.arguments[0].text]] = node.arguments[1];
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  for (const n of FNS) assert.ok(found[n], `${n} not found by AST`);
  for (const n of Object.values(CHANNELS)) assert.ok(handlers[n], `handler ${n} not found by AST`);
  let text = FNS.map((n) => found[n].getText(sf)).join('\n') + '\n'
    + Object.entries(handlers).map(([n, h]) => `const ${n} = ${h.getText(sf)};`).join('\n');
  if (mutate) text = mutate(text);
  const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...DEPS, `${js};return { ${[...FNS, ...Object.values(CHANNELS)].join(', ')} };`);
}

/** Replace `anchor` (which must occur exactly once) — a mutant that misses its target proves nothing. */
const swap = (anchor, by) => (text) => {
  assert.equal(text.split(anchor).length - 1, 1, `mutation anchor must match exactly once: ${anchor.slice(0, 60)}`);
  return text.replace(anchor, by);
};

function fakeHive(seed = []) {
  const store = new Map(seed.map((t) => [t.id, t]));
  const log = [];
  return {
    enabled: () => true,
    registry: () => ({ agents: { 'andy-k1': { name: 'Andy' } } }),
    appendLog: (e) => { log.push(e); },
    addTask: (t) => { if (store.has(t.id)) return false; store.set(t.id, t); return true; },
    patchTask: (id, patch) => { if (!store.has(id)) return false; store.set(id, { ...store.get(id), ...patch }); return true; },
    deleteTask: (id) => store.delete(id),
    tasks: () => ({ tasks: [...store.values()] }),
    tasksShared: () => ({ tasks: [...store.values()] }),
    cards: () => [...store.values()].filter((t) => t.id.startsWith(WEDGE_CARD_PREFIX)),
    _log: log
  };
}

const realDateNow = Date.now;
test.after(() => { Date.now = realDateNow; });

const AGENT = 'andy-k1';
const EPISODE = [0, 30000, 120000, 240000, 480000, 960000];

/** One floor. `disk` survives a "restart": pass the previous world's to the next. */
function world({ mutate, disk = { book: null, config: {} }, seed } = {}) {
  // The clock carries over a "restart" (a later world starts an hour after the last read), so a
  // restarted world's episodes never reuse the previous run's timestamps.
  let now = disk.clock ?? 1_800_000_000_000;
  Date.now = () => { disk.clock = now + 3_600_000; return now; };
  const workerWake = new WorkerWakeWatchdog();
  const availability = new AvailabilityBook();
  const control = new ControlRegistry();
  const hive = fakeHive(seed);
  const wedgeAsks = new WedgeAskBook({ load: () => disk.book, save: (s) => { disk.book = JSON.parse(JSON.stringify(s)); } });
  const readConfig = () => JSON.parse(JSON.stringify(disk.config));
  const writeConfig = (patch) => { disk.config = { ...disk.config, ...patch }; return disk.config; };
  // Boot, as main does it: the persisted pauses come back.
  control.replaceAutoDeliveryPauses(disk.config.autoDeliveryPausedAgents ?? []);
  const sent = [];
  const liveWebContents = () => ({ send: (channel, ...args) => sent.push([channel, ...args]) });
  const f = load(mutate)(workerWake, availability, isWedged, hive, sanitizeDeliveryLog, control, wedgeAsks, wedgeCardText,
    wedgeCardAgent, humanWedgeResponse, WEDGE_CARD_PREFIX, readConfig, writeConfig, DELIVERY_PAUSE_TEXT, isDeliveryPauseReason, liveWebContents,
    hasOpenAsk, () => {});
  const w = {
    disk, hive, control, availability, workerWake, sent, ...f,
    at: () => now,
    tick: (ms) => { now += ms; },
    /** One full wedge episode: refusals spread over the back-off, past t-653's wedge threshold. */
    episode() {
      const base = now;
      for (const d of EPISODE) { now = base + d; f.noteBlockedDelivery(AGENT, 'an interactive menu is open'); }
      now += 60_000;
    },
    /** What restarts an episode without the agent being healthy: a renderer delivery whose
     *  outcome was only 'unverified' (Kimi took the draft and printed an error). */
    unverifiedDeliver() {
      f.deliveryLog({}, { kind: 'deliver', agentId: AGENT, messageId: 'q-1', nudge: false, outcome: 'unverified', enters: 1, chars: 40 });
      now += 60_000;
    },
    confirmedDeliver() {
      f.deliveryLog({}, { kind: 'deliver', agentId: AGENT, messageId: 'q-2', nudge: false, outcome: 'submitted', enters: 1, chars: 40 });
      now += 60_000;
    },
    /** Would main's watchdog type into this agent right now? (inbox waiting, idle screen) */
    watchdogNudges() {
      const snap = control.snapshot(AGENT);
      return workerWake.decide([{ agentId: AGENT, ptyId: 'pty-andy', lastOutputAt: now - WORKER_WAKE_IDLE_MS - 1, inboxCount: 2,
        autoDeliveryPaused: snap.autoDeliveryPaused, paused: snap.paused, halted: snap.halted }], now);
    },
    /** AskMe's dismiss: the open humanQA entry gets `dismissedAt`, through hive:patchTask. */
    dismiss(card) {
      const qa = card.humanQA.map((e) => ({ ...e, dismissedAt: new Date(now).toISOString() }));
      return f.patchTaskIpc({}, card.id, { humanQA: qa });
    }
  };
  return w;
}

// ── (1) one card per agent ───────────────────────────────────────────────────

test('t951 (1): three wedge episodes in a row with no confirmed delivery between them → ONE card', () => {
  const w = world();
  w.episode();
  w.unverifiedDeliver();
  w.episode();
  w.unverifiedDeliver();
  w.episode();
  const cards = w.hive.cards();
  assert.equal(cards.length, 1, 'one cause, one card — t-758 opened three');
  assert.equal(cards[0].status, 'blocked');
  assert.equal(cards[0].humanQA.length, 1, 'the count goes on the card, not as more questions');
  assert.match(cards[0].title, /3 times since /, '(4) the card says how many times');
  assert.match(cards[0].description, /refused 3 times since \d{4}-\d\d-\d\dT/, '(4) and since when');
});

test('t951 (1): the same through main\'s path (unverified + noteDelivered) and an app restart in between', () => {
  const w1 = world();
  w1.episode();
  // App restart: back-off and control are in memory and start empty; the book and config do not.
  const w2 = world({ disk: w1.disk, seed: w1.hive.cards() });
  w2.episode();
  w2.resolveTerminalWedgeAsk(AGENT, false); // main's draft-consumed path: NOT confirmed
  w2.workerWake.noteDelivered(AGENT);
  w2.episode();
  assert.equal(w2.hive.cards().length, 1, 'a restart is not a recovery');
  assert.match(w2.hive.cards()[0].title, /3 times/);
});

test('t951 (1): a CONFIRMED delivery re-arms — the next, separate wedge gets its own card', () => {
  const w = world();
  w.episode();
  const first = w.hive.cards()[0].id;
  w.confirmedDeliver();
  assert.equal(w.hive.cards()[0].status, 'done', 'a confirmed delivery resolves the card');
  w.episode();
  const cards = w.hive.cards();
  assert.equal(cards.length, 2, 'a new story, a new card');
  assert.notEqual(cards[1].id, first);
  assert.equal(cards[0].status, 'done', 'the old one is not reopened');
});

test('t951 (1): a card closed WITHOUT a confirmed delivery is reused and reopened, not duplicated', () => {
  const w = world();
  w.episode();
  const id = w.hive.cards()[0].id;
  w.hive.patchTask(id, { status: 'done' }); // god closed it in the ledger; the agent never recovered
  w.unverifiedDeliver();
  w.episode();
  assert.equal(w.hive.cards().length, 1);
  assert.equal(w.hive.cards()[0].status, 'blocked');
  assert.match(w.hive.cards()[0].title, /2 times/);
});

test('t951 (1): the cards already in the ledger are adopted — the 159th is never opened', () => {
  const old = [1, 2, 3].map((i) => ({
    id: `${WEDGE_CARD_PREFIX}${AGENT}-${1_700_000_000_000 + i}`, title: 'Andy\'s terminal is stuck', status: 'blocked',
    dependsOn: [], priority: 2, createdAt: '2026-09-30T00:00:00Z', humanQA: [{ q: 'stuck?', askedAt: '2026-09-30T00:00:00Z' }]
  }));
  // Another agent whose id merely STARTS with this one's must not be counted as this one's.
  old.push({ ...old[0], id: `${WEDGE_CARD_PREFIX}${AGENT}-x-1700000000009` });
  const w = world({ seed: old });
  w.episode();
  const mine = w.hive.cards().filter((c) => wedgeCardAgent(c.id) === AGENT);
  assert.equal(mine.length, 3, 'no new card');
  const newest = mine.find((c) => c.id.endsWith('3'));
  assert.match(newest.title, /4 times since /, 'the newest open one carries the count: 3 old + this one');
});

// ── (2) the human's answer or dismissal pauses the agent ─────────────────────

test('t951 (2): dismissing the card → the watchdog stops nudging and no new card is opened', () => {
  const w = world();
  w.episode();
  assert.deepEqual(w.watchdogNudges(), [], 'sanity: the back-off already holds it right after an episode');
  assert.deepEqual(w.dismiss(w.hive.cards()[0]), { ok: true });
  assert.equal(w.disk.config.autoDeliveryPauseInfo[AGENT].reason, 'wedge-dismissed');
  assert.equal(w.control.isAutoDeliveryPaused(AGENT), true, 'the dismissal paused the agent');
  // Whatever happens next — the back-off cleared by an unverified delivery, more refusals — nothing.
  for (let i = 0; i < 3; i++) { w.unverifiedDeliver(); assert.deepEqual(w.watchdogNudges(), [], '0 nudges'); w.episode(); }
  assert.equal(w.hive.cards().length, 1, '0 new cards');
  assert.match(w.hive.cards()[0].title, /^Andy's terminal is stuck$/, 'and the answered card is not touched either');
  assert.equal(w.availability.marksFor(AGENT).some((m) => m.source === 'terminal'), false, 'no NOT ACCEPTING for the wedge');
});

test('t951 (2): answering the card (AskMe) pauses too, and so does deleting it off the kanban', () => {
  const a = world();
  a.episode();
  const card = a.hive.cards()[0];
  a.patchTaskIpc({}, card.id, { humanQA: card.humanQA.map((e) => ({ ...e, a: 'Kimi is unpaid, leave it', answeredAt: 'now' })) });
  assert.equal(a.control.isAutoDeliveryPaused(AGENT), true);
  assert.equal(a.disk.config.autoDeliveryPauseInfo[AGENT].reason, 'wedge-answered');
  const d = world();
  d.episode();
  d.deleteTaskIpc({}, d.hive.cards()[0].id);
  assert.equal(d.control.isAutoDeliveryPaused(AGENT), true);
  assert.equal(d.disk.config.autoDeliveryPauseInfo[AGENT].reason, 'wedge-dismissed');
});

test('t951 (2): a patch to an UNRELATED card, or one that answers nothing, pauses nobody', () => {
  const w = world();
  w.episode();
  w.hive.addTask({ id: 't-1', title: 'x', status: 'blocked', dependsOn: [], priority: 1, createdAt: '' });
  w.patchTaskIpc({}, 't-1', { status: 'done' });
  w.patchTaskIpc({}, w.hive.cards()[0].id, { priority: 1 });
  assert.equal(w.control.isAutoDeliveryPaused(AGENT), false);
});

test('t951 (2): the pause survives a restart, with its reason and start', () => {
  const w1 = world();
  w1.episode();
  w1.dismiss(w1.hive.cards()[0]);
  const since = w1.disk.config.autoDeliveryPauseInfo[AGENT].since;
  const w2 = world({ disk: w1.disk, seed: w1.hive.cards() });
  assert.equal(w2.control.isAutoDeliveryPaused(AGENT), true);
  w2.episode();
  assert.equal(w2.hive.cards().length, 1, 'still nothing new after the restart');
  assert.equal(w2.disk.config.autoDeliveryPauseInfo[AGENT].since, since);
});

// ── (3) PAUSED, visible, and resumable ───────────────────────────────────────

test('t951 (3): the roster reads PAUSED (why, since), and the strip\'s snapshot carries both', () => {
  const w = world();
  w.episode();
  w.dismiss(w.hive.cards()[0]);
  const u = resolveAvailability(w.availability.marksFor(AGENT), false);
  assert.deepEqual(availabilityFields(u), { accepting: false, unavailableReason: 'PAUSED — the human dismissed its stuck-terminal card' });
  assert.equal(availabilitySourceFields(u).unavailableSource, 'paused');
  assert.equal(typeof availabilitySourceFields(u).unavailableSince, 'number');
  const snap = w.control.snapshot(AGENT);
  assert.equal(snap.autoDeliveryPause.reason, 'wedge-dismissed');
  assert.equal(typeof snap.autoDeliveryPause.since, 'number');
});

test('t951 (3): "Resume" lifts it — the watchdog may nudge again, and a still-stuck screen gets ONE fresh card', () => {
  const w = world();
  w.episode();
  w.dismiss(w.hive.cards()[0]);
  w.autoDeliveryIpc({}, AGENT, false);
  assert.equal(w.control.isAutoDeliveryPaused(AGENT), false);
  assert.deepEqual(w.watchdogNudges(), [AGENT], 'back-off dropped: it tries again');
  assert.equal(w.availability.marksFor(AGENT).length, 0, 'no PAUSED left on the roster');
  w.episode();
  w.unverifiedDeliver();
  w.episode();
  assert.equal(w.hive.cards().length, 2, 'the old answered card plus exactly one new one');
  assert.match(w.hive.cards()[1].title, /2 times/);
});

test('t951 (3): pausing by hand (the strip\'s button) is the same pause, with its own reason', () => {
  const w = world();
  w.autoDeliveryIpc({}, AGENT, true);
  assert.equal(w.disk.config.autoDeliveryPauseInfo[AGENT].reason, 'human');
  w.episode();
  assert.equal(w.hive.cards().length, 0, 'a paused agent gets no card at all');
  // A second pause (e.g. answering a card later) keeps the original reason and start.
  const since = w.disk.config.autoDeliveryPauseInfo[AGENT].since;
  w.tick(5000);
  w.autoDeliveryIpc({}, AGENT, true);
  assert.equal(w.disk.config.autoDeliveryPauseInfo[AGENT].since, since);
});

// ── pure helpers ─────────────────────────────────────────────────────────────

test('t951: wedgeCardAgent reads dashed ids; humanWedgeResponse knows an answer from noise', () => {
  assert.equal(wedgeCardAgent(`${WEDGE_CARD_PREFIX}stanley-mthkru0l-1790000000000`), 'stanley-mthkru0l');
  assert.equal(wedgeCardAgent('t-951'), null);
  assert.equal(wedgeCardAgent(`${WEDGE_CARD_PREFIX}andy`), null);
  assert.equal(humanWedgeResponse({ status: 'done' }), 'dismissed');
  assert.equal(humanWedgeResponse({ humanQA: [{ q: 'x', dismissedAt: 't' }] }), 'dismissed');
  assert.equal(humanWedgeResponse({ humanQA: [{ q: 'x', a: 'leave it' }] }), 'answered');
  assert.equal(humanWedgeResponse({ humanQA: [{ q: 'x', a: '  ' }] }), null);
  assert.equal(humanWedgeResponse({ humanQA: [{ q: 'x' }] }), null);
  assert.equal(humanWedgeResponse({ status: 'blocked' }), null);
  assert.equal(humanWedgeResponse(null), null);
});

test('t951: the book ignores junk on disk and inherited keys', () => {
  const b = new WedgeAskBook({ load: () => JSON.parse('{"constructor":{"cardId":"x"},"a":{"cardId":"ask-terminal-wedge-a-1","episodes":2,"since":1,"lastEpisode":1}}'), save: () => {} });
  assert.equal(b.entry('constructor'), null);
  assert.equal(b.entry('toString'), null);
  assert.equal(b.entry('a').episodes, 2);
  assert.equal(b.plan('a', 1).kind, 'same', 'the same episode reported again writes nothing');
  assert.equal(b.plan('a', 2).kind, 'update');
});

// ── mutants: each must turn a test above red ─────────────────────────────────

/** Run `body` against a mutated world and require that it throws an AssertionError. */
function red(mutate, body, why) {
  assert.throws(() => body(mutate), (e) => e instanceof assert.AssertionError, why);
}

test('t951 mutant M1: card keyed by episode again (the book bypassed) → 3 cards (red)', () => {
  red(swap("const plan = wedgeAsks.plan(agentId, firstAt, () => adoptableWedgeCard(agentId));",
    "const plan = { kind: 'create', entry: { cardId: `ask-terminal-wedge-${agentId}-${firstAt}`, episodes: 1, since: firstAt, lastEpisode: firstAt, armed: false } };"),
  (m) => { const w = world({ mutate: m }); w.episode(); w.unverifiedDeliver(); w.episode(); w.unverifiedDeliver(); w.episode(); assert.equal(w.hive.cards().length, 1); },
  'without the book, every episode is a new card');
});

test('t951 mutant M2: an unverified delivery counted as confirmed → re-armed, new card (red)', () => {
  red(swap("resolveTerminalWedgeAsk(ev.agentId, ev.outcome === 'submitted' || (ev.late === true && ev.lateVia === 'hook'));", 'resolveTerminalWedgeAsk(ev.agentId, true);'),
    (m) => { const w = world({ mutate: m }); w.episode(); w.unverifiedDeliver(); w.episode(); assert.equal(w.hive.cards().length, 1); },
    'the unpaid-Kimi path must not re-arm');
});

test('t951 mutant M3: resolve ignores `confirmed` → re-armed by main\'s draft-consumed path (red)', () => {
  red(swap('  if (!confirmed) return;\n', ''),
    (m) => { const w = world({ mutate: m }); w.episode(); w.resolveTerminalWedgeAsk(AGENT, false); w.workerWake.noteDelivered(AGENT); w.episode(); assert.equal(w.hive.cards().length, 1); },
    'consumed is not confirmed');
});

test('t951 mutant M4: the patch IPC no longer pauses on an answer (red)', () => {
  red(swap("if (wedged && response) setDeliveryPause(wedged, true, response === 'answered' ? 'wedge-answered' : 'wedge-dismissed');", ''),
    (m) => { const w = world({ mutate: m }); w.episode(); w.dismiss(w.hive.cards()[0]); assert.equal(w.control.isAutoDeliveryPaused(AGENT), true); },
    'a dismissal must pause');
});

test('t951 mutant M5: askAboutTerminalWedge ignores the pause → the paused agent still gets a card (red)', () => {
  red((text) => swap('function askAboutTerminalWedge(agentId: string, reason: string, firstAt: number): void {\n  if (control.isAutoDeliveryPaused(agentId)) return;\n',
    'function askAboutTerminalWedge(agentId: string, reason: string, firstAt: number): void {\n')(
    swap('  const st = workerWake.noteBlocked(agentId);\n  if (control.isAutoDeliveryPaused(agentId)) return;\n', '  const st = workerWake.noteBlocked(agentId);\n')(text)),
  (m) => { const w = world({ mutate: m }); w.autoDeliveryIpc({}, AGENT, true); w.episode(); assert.equal(w.hive.cards().length, 0); },
  'paused means no card');
});

test('t951 mutant M6: noteBlockedDelivery ignores the pause → NOT ACCEPTING (terminal) comes back (red)', () => {
  red(swap('  const st = workerWake.noteBlocked(agentId);\n  if (control.isAutoDeliveryPaused(agentId)) return;\n', '  const st = workerWake.noteBlocked(agentId);\n'),
    (m) => { const w = world({ mutate: m }); w.episode(); w.dismiss(w.hive.cards()[0]); w.unverifiedDeliver(); w.episode();
      assert.equal(w.availability.marksFor(AGENT).some((x) => x.source === 'terminal'), false); },
    'the pause replaces the wedge mark');
});

test('t951 mutant M7: resume without re-arming → a still-stuck screen gets no card at all (red)', () => {
  red(swap('    wedgeAsks.rearm(agentId);\n  }\n  writeConfig(', '  }\n  writeConfig('),
    (m) => { const w = world({ mutate: m }); w.episode(); w.dismiss(w.hive.cards()[0]); w.autoDeliveryIpc({}, AGENT, false); w.episode(); assert.equal(w.hive.cards().length, 2); },
    'resume is the explicit reactivation');
});

test('t951 mutant M8: no adoption → the legacy pile grows by one (red)', () => {
  red(swap('const plan = wedgeAsks.plan(agentId, firstAt, () => adoptableWedgeCard(agentId));', 'const plan = wedgeAsks.plan(agentId, firstAt);'),
    (m) => {
      const seed = [{ id: `${WEDGE_CARD_PREFIX}${AGENT}-1700000000001`, title: 't', status: 'blocked', dependsOn: [], priority: 2, createdAt: '', humanQA: [{ q: 'q' }] }];
      const w = world({ mutate: m, seed }); w.episode(); assert.equal(w.hive.cards().length, 1);
    },
    'the 159th card');
});

test('t951 mutant M9: delete IPC no longer pauses (red)', () => {
  red(swap("if (wedged) setDeliveryPause(wedged, true, 'wedge-dismissed');", ''),
    (m) => { const w = world({ mutate: m }); w.episode(); w.deleteTaskIpc({}, w.hive.cards()[0].id); assert.equal(w.control.isAutoDeliveryPaused(AGENT), true); },
    'a kanban dismissal must pause');
});

// ── wiring pins (things the AST harness does not execute) ────────────────────

test('t951 pins: main\'s confirmed path re-arms; draft-consumed does not; stuck signals and roster read PAUSED', () => {
  const src = fs.readFileSync(INDEX_FILE, 'utf8');
  assert.match(src, /if \(agentId\) \{ resolveTerminalWedgeAsk\(agentId\); workerWake\.noteDelivered\(agentId\);/, 'the submitted branch: confirmed (default true)');
  assert.match(src, /workerWake\.noteUnverifiedSettled\(agentId\);\n(?:\s*\/\/.*\n)*\s*resolveTerminalWedgeAsk\(agentId, false\);/, 'draft consumed: not confirmed');
  assert.match(src, /\.filter\(\(sig\) => !\(paused && sig === 'terminalBlocked'\)\)/, 'UNSTICK and the banner do not call a paused agent stuck');
  const hiveSrc = fs.readFileSync(path.join(root, 'src/main/hive.ts'), 'utf8');
  assert.match(hiveSrc, /a\.unavailableSource === 'paused'/);
  assert.match(hiveSrc, /PAUSED until the human resumes it/);
  assert.match(src, /\.\.\.availabilitySourceFields\(resolveAvailability\(availability\.marksFor\(id\), !!a\.onHold\)\)/, 'fleet.json carries the source');
});

// ── Ryan R1 ──────────────────────────────────────────────────────────────────

test('t951 R1-a: a LATE acknowledgement settled by a released hold, the screen, or a consumed draft is NOT confirmed', () => {
  for (const lateVia of ['released', 'consumed', 'screen', undefined]) {
    const w = world();
    w.episode();
    // What useHive logs on the next drain pass after settleAutomationDraft — which runs on a timeout
    // RELEASE too, so only its provenance tells main whether the agent took the text.
    w.deliveryLog({}, { kind: 'deliver', agentId: AGENT, messageId: 'q-3', nudge: false, late: true, ...(lateVia ? { lateVia } : {}) });
    w.tick(60_000);
    w.episode();
    assert.equal(w.hive.cards().length, 1, `late via ${lateVia}: still one card`);
    assert.match(w.hive.cards()[0].title, /2 times/);
  }
});

test('t951 R1-a: a LATE acknowledgement a submit HOOK settled IS confirmed — real late recovery still re-arms', () => {
  const w = world();
  w.episode();
  w.deliveryLog({}, { kind: 'deliver', agentId: AGENT, messageId: 'q-3', nudge: false, late: true, lateVia: 'hook' });
  assert.equal(w.hive.cards()[0].status, 'done', 'the hook proves the agent took the text');
  w.tick(60_000);
  w.episode();
  assert.equal(w.hive.cards().length, 2, 're-armed: a later wedge is a new story');
});

test('t951 R1-a: the draft settle records WHO settled it, and the drain reads it before taking the item', () => {
  const D = loadTs('src/renderer/src/components/automationDraft.ts');
  const mk = () => { const st = { automationDraft: false }; D.markDraft(st, 'q-9'); return st; };
  let st = mk(); D.settleDraft(st); assert.equal(D.lateVia(st), 'hook', 'the default caller is the submit hook');
  st = mk(); D.settleDraft(st, 'released'); assert.equal(D.lateVia(st), 'released');
  st = mk(); D.settleDraftIfScreenTookIt(st, '>', false); assert.equal(D.lateVia(st), 'screen');
  assert.equal(D.takeLate(st), 'q-9');
  assert.equal(D.lateVia(st), undefined, 'no provenance without an item');
  // Ryan R3: both orders. Generic first, hook before the ack → upgraded to hook (confirmed).
  for (const first of ['screen', 'consumed', 'released']) {
    st = mk();
    if (first === 'screen') D.settleDraftIfScreenTookIt(st, '>', false); else D.settleDraft(st, first);
    D.settleDraft(st); // the UserPromptSubmit hook
    assert.equal(D.lateVia(st), 'hook', `${first} then hook: the hook upgrades it`);
    assert.equal(D.takeLate(st), 'q-9', 'still acknowledged exactly once');
    assert.equal(D.takeLate(st), undefined);
  }
  // Hook first, generic after → never degraded.
  for (const after of ['screen', 'consumed', 'released']) {
    st = mk();
    D.settleDraft(st);
    if (after === 'screen') D.settleDraftIfScreenTookIt(st, '>', false); else D.settleDraft(st, after);
    assert.equal(D.lateVia(st), 'hook', `hook then ${after}: not degraded`);
  }
  // A hook with no pending item invents nothing.
  st = { automationDraft: false }; D.settleDraft(st); assert.equal(D.lateVia(st), undefined);
  assert.equal(st.lateSubmittedVia, undefined);
  const { sanitizeDeliveryLog: S } = loadTs('src/shared/submitVerify.ts');
  assert.equal(S({ kind: 'deliver', agentId: 'a', late: true, lateVia: 'hook' }, 'renderer').lateVia, 'hook');
  assert.equal(S({ kind: 'deliver', agentId: 'a', late: true, lateVia: 'forged' }, 'renderer').lateVia, undefined, 'unknown values dropped');
  const hook = fs.readFileSync(path.join(root, 'src/renderer/src/hooks/useHive.ts'), 'utf8');
  assert.match(hook, /const lateVia = lateSubmittedVia\(target\.ptyId\);\n\s*if \(isLateSubmitted\(takeLateSubmitted\(target\.ptyId\), next\.id\)\)/, 'read before take');
  assert.match(hook, /late: true, \.\.\.\(lateVia \? \{ lateVia \} : \{\}\) \}\);/);
  assert.match(hook, /settleAutomationDraft\(ptyId, consumed \? 'consumed' : 'released'\);/, 'the t-896 hold says which');
  // t-2021: an UNRELATED hook must not settle a draft an Enter-only retry owns — see
  // test/t2021-enter-retry.test.cjs for the behavioural coverage of that gate.
  assert.match(hook, /if \(e\.event && SUBMIT_EVIDENCE_EVENTS\.has\(e\.event\) && self\.ptyId && !isRetryingUnsubmitted\(self\.ptyId\)\) \{\s*settleAutomationDraft\(self\.ptyId\);\s*\}/, 'the hook path keeps the default: hook');
});

test('t951 R1-b: resuming tells the renderer (control:deliveryResumed) — pausing does not', () => {
  const w = world();
  w.autoDeliveryIpc({}, AGENT, true);
  assert.deepEqual(w.sent, [], 'a pause sends nothing');
  w.autoDeliveryIpc({}, AGENT, false);
  assert.deepEqual(w.sent, [['control:deliveryResumed', AGENT]]);
  const pre = fs.readFileSync(path.join(root, 'src/preload/index.ts'), 'utf8');
  assert.match(pre, /ipcRenderer\.on\('control:deliveryResumed', listener\);/);
});

test('t951 mutant M10: `late` counted as confirmed again → re-armed by a released hold (red)', () => {
  red(swap("resolveTerminalWedgeAsk(ev.agentId, ev.outcome === 'submitted' || (ev.late === true && ev.lateVia === 'hook'));", "resolveTerminalWedgeAsk(ev.agentId, ev.outcome === 'submitted' || ev.late === true);"),
    (m) => { const w = world({ mutate: m }); w.episode();
      w.deliveryLog({}, { kind: 'deliver', agentId: AGENT, messageId: 'q-3', nudge: false, late: true, lateVia: 'released' }); w.tick(60_000); w.episode();
      assert.equal(w.hive.cards().length, 1); },
    'R1-a');
});

test('t951 R1-b/c/d pins: renderer drops its back-off on resume; the strip re-reads; voice uses the same pause', () => {
  const src = fs.readFileSync(INDEX_FILE, 'utf8');
  assert.match(src, /controlAutoDelivery: \(id, paused\) => setDeliveryPause\(id, paused, 'human'\),/, 'R1-d: voice sets the full pause, not a bare flag');
  const hook = fs.readFileSync(path.join(root, 'src/renderer/src/hooks/useHive.ts'), 'utf8');
  assert.match(hook, /useEffect\(\(\) => window\.cth\.onDeliveryResumed\?\.\(\(agentId\) => blockedBackoff\.current\.clearPrefix\(`\$\{agentId\}\|`\)\), \[\]\);/,
    'R1-b: an explicit resume event un-parks a head given up before the pause, whenever the drain runs');
  const strip = fs.readFileSync(path.join(root, 'src/renderer/src/components/AgentControlStrip.tsx'), 'utf8');
  assert.match(strip, /const iv = setInterval\(whenVisible\(read\), 5000\);/, 'R1-c: re-read while mounted');
  assert.match(strip, /return \(\) => \{ alive = false; clearInterval\(iv\); \};/);
});

test('t951 mutant M11: resume without telling the renderer (red)', () => {
  red(swap("    try { liveWebContents()?.send('control:deliveryResumed', agentId); } catch { /* window gone */ }\n", ''),
    (m) => { const w = world({ mutate: m }); w.autoDeliveryIpc({}, AGENT, true); w.autoDeliveryIpc({}, AGENT, false);
      assert.deepEqual(w.sent, [['control:deliveryResumed', AGENT]]); },
    'R1-b');
});

test('t951 mutant M12: the hook no longer upgrades a generic settle (red)', () => {
  const file = path.join(root, 'src/renderer/src/components/automationDraft.ts');
  const src = fs.readFileSync(file, 'utf8');
  const anchor = "    if (via === 'hook' && s.lateSubmittedId) s.lateSubmittedVia = 'hook';\n";
  assert.equal(src.split(anchor).length - 1, 1);
  const js = ts.transpileModule(src.replace(anchor, ''), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} };
  new Function('module', 'exports', js)(mod, mod.exports);
  const D = mod.exports;
  const st = { automationDraft: false };
  D.markDraft(st, 'q-9'); D.settleDraft(st, 'released'); D.settleDraft(st);
  assert.throws(() => assert.equal(D.lateVia(st), 'hook'), (e) => e instanceof assert.AssertionError, 'R3: generic then hook');
});
