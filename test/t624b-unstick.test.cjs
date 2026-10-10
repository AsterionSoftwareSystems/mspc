'use strict';
/**
 * t-624b: god's UNSTICK action (Nicolás, t-624: both rungs, plus a Settings toggle to opt out of the
 * restart). Jim's design U4/U5 minus the clean rung: hive/research/munder-difflin/t620-roster-availability.md.
 *   U4  the observer + the resend rung + the gates: god only, logged, one rung per cooldown, a re-check of
 *       the stuck signals first (a healthy agent is a no-op plus a note to god);
 *   U5  the restart rung: only after a resend, refused with a reason when the toggle is OFF; the t-620a
 *       "not accepting" marks cleared once a rung ran.
 * Also the two t-620a follow-ups (angela): the closing-time COMPLETE path clears the marks, and a bounce
 * whose sender has no inbox falls back to god.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const U = loadTs('src/main/unstick.ts');
const CT = loadTs('src/main/closingTime.ts');
const A = loadTs('src/main/availability.ts');
const { HiveManager } = loadTs('src/main/hive.ts');
const { ControlRegistry } = loadTs('src/main/control.ts');

const T0 = Date.UTC(2026, 8, 15, 22, 0, 0);
const order = (id, rung, from = 'god', reason = 'still refusing work') =>
  ({ from, subject: `UNSTICK ${id}`, body: JSON.stringify({ rung, reason }) });

/** A controller over fake deps. Pam is stuck (an old closing steer); Jim is healthy. */
function rig(over = {}) {
  const calls = { resend: [], restart: [], cleared: [], notes: [], log: [] };
  let now = T0;
  const st = { restartAllowed: true, closingActive: false, stuck: { pam: ['closingSteer'], jim: [] }, restart: { ok: true }, hold: {}, blocked: {} };
  const u = new U.UnstickController({
    godId: () => 'god',
    isAgent: (id) => ['god', 'pam', 'jim'].includes(id),
    signals: (id) => st.stuck[id] ?? [],
    closingActive: () => st.closingActive,
    resend: (id) => { calls.resend.push(id); return true; },
    restart: async (id) => { calls.restart.push(id); return st.restart; },
    restartAllowed: () => st.restartAllowed,
    operatorHold: (id) => st.hold[id] ?? null,
    spawnBlocked: (id) => st.blocked[id] ?? null,
    clearAvailability: (id) => calls.cleared.push(id),
    notifyGod: (subject, body) => calls.notes.push({ subject, body }),
    log: (e) => calls.log.push(e),
    now: () => now,
    ...over
  });
  return { u, calls, st, tick: (ms) => { now += ms; } };
}

test('U4: only god can unstick; anyone else is logged and refused, with nothing done and no note', async () => {
  const { u, calls } = rig();
  const r = await u.handle(order('pam', 'resend', 'kevin'));
  assert.deepEqual([r.outcome, r.why], ['refused', 'only god can unstick an agent']);
  assert.deepEqual(calls.resend, []);
  assert.deepEqual(calls.notes, [], 'a worker\'s UNSTICK reaches god as ordinary mail; god decides');
  assert.deepEqual(calls.log.map((e) => [e.kind, e.agentId, e.by, e.outcome]), [['unstick', 'pam', 'kevin', 'refused']]);
});

test('U4: a message that is not an UNSTICK order is not ours; a result note never reads back as an order', async () => {
  const { u, calls } = rig();
  for (const subject of ['please unstick pam', 'UNSTICK', 'UNSTICK pam now', 'UNSTICK-RESULT pam resend: done']) {
    assert.equal(await u.handle({ from: 'god', subject, body: '{"rung":"resend"}' }), null, subject);
  }
  await u.handle(order('pam', 'resend'));
  assert.ok(calls.notes[0].subject.startsWith(U.UNSTICK_RESULT_PREFIX + ' pam'));
  assert.equal(await u.handle({ from: 'god', subject: calls.notes[0].subject, body: '{"rung":"resend"}' }), null);
});

test('U4: a bad body, the clean rung, an unknown agent, god itself and a running closing time are refused with a reason', async () => {
  const { u, st, calls } = rig();
  const cases = [
    [{ from: 'god', subject: 'UNSTICK pam', body: 'resend' }, /body must be JSON/],
    [order('pam', 'clean'), /clean start stays with the human/],
    [order('ghost', 'resend'), /no agent "ghost"/],
    [order('god', 'resend'), /god cannot unstick itself/]
  ];
  for (const [msg, why] of cases) {
    const r = await u.handle(msg);
    assert.equal(r.outcome, 'refused');
    assert.match(r.why, why);
  }
  st.closingActive = true;
  assert.match((await u.handle(order('pam', 'resend'))).why, /closing time is running now/);
  assert.deepEqual(calls.resend, []);
  assert.equal(calls.notes.length, 5, 'god is told why each time');
});

test('U4: main re-checks the stuck signals; a healthy agent is a no-op plus a note, and no cooldown starts', async () => {
  const { u, st, calls } = rig();
  const r = await u.handle(order('jim', 'resend'));
  assert.equal(r.outcome, 'noop');
  assert.deepEqual(calls.resend, []);
  assert.match(calls.notes[0].body, /shows no stuck signal now, so nothing was done/);
  st.stuck.jim = ['haltedSilent'];
  assert.equal((await u.handle(order('jim', 'resend'))).outcome, 'done', 'a no-op is not a rung: no cooldown');
});

test('U4: the resend rung runs, is logged with who and why, clears the not-accepting marks and tells god', async () => {
  const { u, calls } = rig();
  const r = await u.handle(order('pam', 'resend'));
  assert.equal(r.outcome, 'done');
  assert.deepEqual(calls.resend, ['pam']);
  assert.deepEqual(calls.cleared, ['pam']);
  assert.deepEqual(calls.log, [{ kind: 'unstick', agentId: 'pam', rung: 'resend', by: 'god', outcome: 'done', why: r.why, reason: 'still refusing work' }]);
  assert.match(calls.notes[0].body, /stuck signals: closingSteer; the new shift was sent as an inbox note AND a steer/);
});

test('U4: one rung per agent per cooldown; another agent is not held up by it', async () => {
  const { u, st, tick, calls } = rig();
  st.stuck.jim = ['closingInbox'];
  await u.handle(order('pam', 'resend'));
  tick(U.UNSTICK_COOLDOWN_MS - 1);
  const again = await u.handle(order('pam', 'resend'));
  assert.equal(again.outcome, 'refused');
  assert.match(again.why, /^cooldown: the last rung \(resend\) ran at 2026-09-15T22:00:00\.000Z; the next is allowed from 2026-09-15T22:05:00\.000Z$/);
  assert.equal((await u.handle(order('jim', 'resend'))).outcome, 'done');
  tick(1);
  assert.equal((await u.handle(order('pam', 'resend'))).outcome, 'done');
  assert.deepEqual(calls.resend, ['pam', 'jim', 'pam']);
});

test('U5: restart only after a resend, and only after the cooldown; then it runs and clears the marks', async () => {
  const { u, tick, calls } = rig();
  assert.match((await u.handle(order('pam', 'restart'))).why, /restart comes only after a resend/);
  await u.handle(order('pam', 'resend'));
  assert.match((await u.handle(order('pam', 'restart'))).why, /^cooldown/);
  tick(U.UNSTICK_COOLDOWN_MS);
  const r = await u.handle(order('pam', 'restart'));
  assert.equal(r.outcome, 'done');
  assert.deepEqual(calls.restart, ['pam']);
  assert.deepEqual(calls.cleared, ['pam', 'pam']);
  tick(U.UNSTICK_COOLDOWN_MS);
  assert.match((await u.handle(order('pam', 'restart'))).why, /restart comes only after a resend/, 'each restart needs its own resend');
});

test('U5: the Settings toggle OFF refuses the restart with a readable reason; the resend still works', async () => {
  const { u, st, tick, calls } = rig();
  st.restartAllowed = false;
  await u.handle(order('pam', 'resend'));
  tick(U.UNSTICK_COOLDOWN_MS);
  const r = await u.handle(order('pam', 'restart'));
  assert.equal(r.outcome, 'refused');
  assert.match(r.why, /the human turned OFF "Michael can restart a stuck agent" in Settings; the resend rung still works/);
  assert.deepEqual(calls.restart, []);
  assert.equal((await u.handle(order('pam', 'resend'))).outcome, 'done');
});

test('U5: a restart refused before any stop starts no cooldown; one that stopped the tree does, even when it failed', async () => {
  const { u, st, tick, calls } = rig();
  await u.handle(order('pam', 'resend'));
  tick(U.UNSTICK_COOLDOWN_MS);
  st.restart = { ok: false, error: 'no app window is open to respawn it' };
  const r = await u.handle(order('pam', 'restart'));
  assert.deepEqual([r.outcome, r.why], ['failed', 'stuck signals: closingSteer; no app window is open to respawn it']);
  assert.deepEqual(calls.cleared, ['pam'], 'only the resend cleared the marks');
  st.restart = { ok: false, stopped: true, error: '1 process(es) of this agent survived SIGKILL' };
  assert.equal((await u.handle(order('pam', 'restart'))).outcome, 'failed', 'no cooldown after the refused one');
  assert.match((await u.handle(order('pam', 'restart'))).why, /^cooldown: the last rung \(restart\)/);
});

test('U5: two orders for the same agent do not run two restarts at once', async () => {
  let release;
  const { u, tick, calls } = rig({ restart: (id) => { calls.restart.push(id); return new Promise((r) => { release = () => r({ ok: true }); }); } });
  await u.handle(order('pam', 'resend'));
  tick(U.UNSTICK_COOLDOWN_MS);
  const first = u.handle(order('pam', 'restart'));
  await new Promise((r) => setImmediate(r));
  assert.match((await u.handle(order('pam', 'restart'))).why, /a rung is already running for this agent/);
  release();
  assert.equal((await first).outcome, 'done');
  assert.deepEqual(calls.restart, ['pam']);
});

test('U5 (Kelly §0): the human\'s pause or halt refuses the restart before any stop; the resend still runs', async () => {
  const { u, st, tick, calls } = rig();
  st.stuck.jim = ['haltedSilent'];
  for (const [id, hold] of [['pam', 'paused'], ['jim', 'halted']]) {
    st.hold[id] = hold;
    assert.equal((await u.handle(order(id, 'resend'))).outcome, 'done', `${id}: a note plus a steer lifts nothing`);
  }
  tick(U.UNSTICK_COOLDOWN_MS);
  for (const [id, hold] of [['pam', 'paused'], ['jim', 'halted']]) {
    const r = await u.handle(order(id, 'restart'));
    assert.equal(r.outcome, 'refused', id);
    assert.equal(r.why, `the human ${hold} it; restarting would lift that, so it stays with the human (the Recover button); the resend rung still works`);
  }
  assert.deepEqual(calls.restart, [], 'no stop was attempted');
  st.hold = {};
  assert.equal((await u.handle(order('pam', 'restart'))).outcome, 'done', 'the refusal started no cooldown; once the human lifts it, god may restart');
});

/** makeRestart over fake ports: which window, and what is refused before any stop. */
function ports(over = {}) {
  const c = { stops: [], sent: [] };
  const win = (name, dead = false) => ({ name, isDestroyed: () => dead, send: (ch, p) => c.sent.push([name, ch, p]) });
  const p = {
    ptyFor: (id) => ({ pam: 'pty-pam', kev: 'pty-kev', wt: 'pty-wt' })[id],
    isWorker: (ptyId) => ptyId === 'pty-kev',
    hasWorktree: (ptyId) => ptyId === 'pty-wt',
    ownerOf: () => win('floor-2'),
    forceStop: async (ptyId) => { c.stops.push(ptyId); return { ok: true }; },
    ...over
  };
  return { restart: U.makeRestart(p), c, win };
}

test('t-637: while the claude config is invalid the restart is refused before any stop; the resend still runs; allowed once it clears', async () => {
  const { u, st, tick, calls } = rig();
  st.blocked.pam = 'the claude config is invalid';
  assert.equal((await u.handle(order('pam', 'resend'))).outcome, 'done', 'a note plus a steer needs no new claude');
  tick(U.UNSTICK_COOLDOWN_MS);
  const r = await u.handle(order('pam', 'restart'));
  assert.equal(r.outcome, 'refused');
  assert.equal(r.why, 'the claude config is invalid; a respawn could not start, so the restart is refused (the resend rung still works)');
  assert.deepEqual(calls.restart, [], 'no stop was attempted');
  st.blocked = {};
  assert.equal((await u.handle(order('pam', 'restart'))).outcome, 'done', 'the refusal started no cooldown');
});

test('U5 (Kelly R3): the respawn request goes to the window that OWNS the pty, only after a verified stop', async () => {
  const { restart, c } = ports();
  assert.deepEqual(await restart('pam'), { ok: true });
  assert.deepEqual(c.stops, ['pty-pam']);
  assert.deepEqual(c.sent, [['floor-2', 'agent:unstickRestart', { ptyId: 'pty-pam', agentId: 'pam' }]]);
});

test('U5 (Kelly R3): no terminal, a worker, an isolated worktree, or no owning window are refused before any stop', async () => {
  for (const [id, over, why] of [
    ['ghost', {}, /no live terminal/],
    ['kev', {}, /ephemeral worker/],
    ['wt', {}, /isolated worktree that a stop would remove/],
    ['pam', { ownerOf: () => null }, /no app window is open to respawn it/]
  ]) {
    const { restart, c } = ports(over);
    const r = await restart(id);
    assert.equal(r.ok, false, id);
    assert.ok(!r.stopped, `${id}: no stop, so no cooldown`);
    assert.match(r.error, why);
    assert.deepEqual([c.stops, c.sent], [[], []], id);
  }
  const closed = ports({ ownerOf: () => ({ isDestroyed: () => true, send: () => assert.fail('sent to a closed window') }) });
  assert.match((await closed.restart('pam')).error, /no app window/);
  assert.deepEqual(closed.c.stops, []);
});

test('U5: a stop that fails or a window that closes during it reports stopped (the cooldown applies) and sends nothing', async () => {
  const failed = ports({ forceStop: async () => ({ ok: false, error: '2 process(es) of this agent survived SIGKILL' }) });
  assert.deepEqual(await failed.restart('pam'), { ok: false, stopped: true, error: '2 process(es) of this agent survived SIGKILL' });
  assert.deepEqual(failed.c.sent, []);
  // A closed window is checked, not merely caught: the fake records a send instead of throwing.
  let dead = false;
  const toClosed = [];
  const closing = ports({ ownerOf: () => ({ isDestroyed: () => dead, send: (...a) => toClosed.push(a) }), forceStop: async () => { dead = true; return { ok: true }; } });
  const r = await closing.restart('pam');
  assert.deepEqual([r.ok, r.stopped], [false, true]);
  assert.match(r.error, /window went away before the respawn/);
  assert.deepEqual(toClosed, [], 'nothing is sent to a window that closed during the stop');
});

test('U4 (angela): a dependency that throws still reaches god as a failed result, logged, and frees the agent', async () => {
  const { u, st, tick, calls } = rig({ restart: async () => { throw new Error('kill tree: EPERM'); } });
  st.stuck.jim = ['closingSteer'];
  const boom = rig({ signals: () => { throw new Error('inbox unreadable'); } });
  const r0 = await boom.u.handle(order('pam', 'resend'));
  assert.deepEqual([r0.outcome, r0.rung, r0.why], ['failed', 'resend', 'the harness hit an error: inbox unreadable']);
  assert.equal(boom.calls.notes[0].subject, 'UNSTICK-RESULT pam resend: failed');
  assert.equal(boom.calls.log[0].outcome, 'failed');
  await u.handle(order('pam', 'resend'));
  tick(U.UNSTICK_COOLDOWN_MS);
  const r = await u.handle(order('pam', 'restart'));
  assert.deepEqual([r.outcome, r.why], ['failed', 'the harness hit an error: kill tree: EPERM']);
  assert.equal(calls.notes.at(-1).subject, 'UNSTICK-RESULT pam restart: failed');
  assert.doesNotMatch((await u.handle(order('pam', 'restart'))).why, /already running/, 'the running guard was released');
});

test('t-638: a forced stop that THROWS still starts the cooldown: no second rung inside 5 min, then the ladder starts again at resend', async () => {
  const { u, tick, calls } = rig({ restart: async (id) => { calls.restart.push(id); throw new Error('forceStopPty: EPERM on the scope'); } });
  await u.handle(order('pam', 'resend'));
  tick(U.UNSTICK_COOLDOWN_MS);
  const r = await u.handle(order('pam', 'restart'));
  assert.deepEqual([r.outcome, r.why], ['failed', 'the harness hit an error: forceStopPty: EPERM on the scope']);
  tick(U.UNSTICK_COOLDOWN_MS - 1);
  for (const rung of ['restart', 'resend']) {
    const again = await u.handle(order('pam', rung));
    assert.equal(again.outcome, 'refused', rung);
    assert.match(again.why, /^cooldown: the last rung \(restart\) ran at 2026-09-15T22:05:00\.000Z; the next is allowed from 2026-09-15T22:10:00\.000Z$/, rung);
  }
  assert.deepEqual(calls.restart, ['pam'], 'no second stop was attempted');
  assert.deepEqual(calls.cleared, ['pam', 'pam'], 'the throw counted as a rung that ran, like a failed stop');
  tick(1);
  assert.match((await u.handle(order('pam', 'restart'))).why, /restart comes only after a resend/, 'after the cooldown the ladder restarts at resend');
});

// ── the real hive and closing-time controller ──────────────────────────────

async function floor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t624b-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god-1', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'jim-1', name: 'Jim', provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'pam-1', name: 'Pam', provider: 'claude', cwd: home });
  return { home, hive };
}

test('resend rung: closingTime.resendNewShift puts the new shift on both rails and records the agent in the marker', async (t) => {
  const { hive } = await floor(t);
  const control = new ControlRegistry();
  const ct = new CT.ClosingTimeController(hive, () => ['god-1', 'jim-1', 'pam-1'], () => null, () => {}, control);
  const marker = path.join(hive.root(), CT.CLOSING_MARKER);
  fs.writeFileSync(marker, JSON.stringify({ startedAt: '2026-09-14T20:00:00Z', recipients: ['god-1', 'jim-1'], state: 'ended', reason: 'complete', notified: ['god-1', 'jim-1'], steered: ['jim-1'], notifiedAt: '2026-09-14T21:00:00Z' }));
  assert.equal(ct.resendNewShift('pam-1'), true);
  assert.deepEqual(hive.inbox('pam-1').map((m) => [m.subject, m.from]), [[CT.NEW_SHIFT_SUBJECT, 'human']]);
  assert.deepEqual(control.peekSteers('pam-1'), [CT.NEW_SHIFT_BODY]);
  const m = JSON.parse(fs.readFileSync(marker, 'utf8'));
  assert.deepEqual([m.notified, m.steered, m.notifiedAt], [['god-1', 'jim-1', 'pam-1'], ['jim-1', 'pam-1'], '2026-09-14T21:00:00Z']);
  // god asked and main re-checked: an agent already told is told again (unlike settleAgent).
  assert.equal(ct.resendNewShift('jim-1'), true);
  assert.equal(hive.inbox('jim-1').length, 1);
  assert.equal(ct.resendNewShift('ghost'), false);
});

test('resend rung: refused while a closing time runs, and nothing is steered when the note cannot be written', async (t) => {
  const { hive } = await floor(t);
  const control = new ControlRegistry();
  const ct = new CT.ClosingTimeController(hive, () => ['god-1', 'jim-1', 'pam-1'], () => null, () => {}, control);
  t.after(() => ct.cancel());
  assert.equal(ct.start().ok, true);
  control.clearSteers('pam-1');
  assert.equal(ct.resendNewShift('pam-1'), false);
  assert.deepEqual(control.peekSteers('pam-1'), []);
  ct.cancel();
  const failing = new CT.ClosingTimeController({ ...hive, root: () => hive.root(), registry: () => hive.registry(), send: () => { throw new Error('inbox not writable'); } }, () => [], () => null, () => {}, control);
  control.clearSteers('pam-1');
  assert.equal(failing.resendNewShift('pam-1'), false);
  assert.deepEqual(control.peekSteers('pam-1'), []);
});

test('routing: god\'s UNSTICK to "human" reaches the observer, not god\'s own inbox; the result comes back as an inform', async (t) => {
  const { hive } = await floor(t);
  const control = new ControlRegistry();
  const book = new A.AvailabilityBook();
  book.mark('pam-1', 'closing-time', '');
  book.mark('pam-1', 'budget', 'cost cap: floor');
  const ct = new CT.ClosingTimeController(hive, () => ['god-1', 'jim-1', 'pam-1'], () => null, () => {}, control, book);
  const u = new U.UnstickController({
    godId: () => hive.registry().godId,
    isAgent: (id) => !!hive.registry().agents[id],
    signals: (id) => (id === 'pam-1' ? ['closingSteer'] : []),
    closingActive: () => ct.isActive(),
    resend: (id) => ct.resendNewShift(id),
    restart: async () => ({ ok: true }),
    restartAllowed: () => true,
    operatorHold: () => null,
    spawnBlocked: () => null,
    clearAvailability: (id) => { book.clear(id, 'closing-time'); book.clear(id, 'directive'); },
    notifyGod: (subject, body) => { hive.send({ to: 'god', act: 'inform', subject, body }, 'harness'); },
    log: (e) => hive.appendLog(e),
    now: () => T0
  });
  hive.setRoutedObserver((msg, targets) => { ct.onRouted(msg, targets); u.onRouted(msg); });
  hive.send({ to: 'human', act: 'request', subject: 'UNSTICK pam-1', body: '{"rung":"resend","reason":"refusing work since the closing time"}' }, 'god-1');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(hive.inbox('pam-1').map((m) => m.subject), [CT.NEW_SHIFT_SUBJECT]);
  assert.deepEqual(control.peekSteers('pam-1'), [CT.NEW_SHIFT_BODY]);
  assert.deepEqual(hive.inbox('god-1').map((m) => [m.subject, m.from, m.act]), [['UNSTICK-RESULT pam-1 resend: done', 'harness', 'inform']]);
  const [e] = hive.logTail(200).filter((x) => x.kind === 'unstick');
  assert.deepEqual([e.agentId, e.rung, e.by, e.outcome, e.reason], ['pam-1', 'resend', 'god-1', 'done', 'refusing work since the closing time']);
  assert.deepEqual(book.marksFor('pam-1').map((m) => m.source), ['budget'], 'closing time cleared; the breaker beat owns the budget mark');
});

// ── wiring, toggle, docs ───────────────────────────────────────────────────

test('index.ts: the observer runs both, the restart rung refuses before any stop what a stop would break, the toggle is read', () => {
  const src = read('src/main/index.ts');
  assert.match(src, /hive\.setRoutedObserver\(\(msg, targets\) => \{ closingTime\.onRouted\(msg, targets\); unstick\.onRouted\(msg\); \}\);/);
  assert.match(src, /restartAllowed: \(\) => readConfig\(\)\.unstickRestart !== false,/);
  assert.match(src, /signals: \(id\) => agentStuckSignals\(id\),/);
  assert.match(src, /ipcMain\.handle\('agent:stuckSignals', \(_evt, agentId: unknown\) => \(typeof agentId === 'string' \? agentStuckSignals\(agentId\) : \[\]\)\);/);
  assert.match(src, /return forceStopPty\(id\);/);
  // The restart's guards and order live in makeRestart (unit-tested below); main feeds it its real state.
  assert.match(src, /restart: makeRestart\(\{\n\s+ptyFor: ptyForAgent,\n\s+isWorker: \(ptyId\) => liveWorkers\.has\(ptyId\),\n\s+hasWorktree: \(ptyId\) => worktreePaths\.has\(ptyId\),/);
  assert.match(src, /ownerOf: \(ptyId\) => \{ const o = ptyManager\.ownerOf\(ptyId\); return o \? \(o\.isDestroyed\(\) \? null : o\) : liveWebContents\(\); \},\n\s+forceStop: forceStopPty\n\s+\}\),/);
  assert.match(src, /operatorHold: \(id\) => \{ const s = control\.snapshot\(id\); return s\.halted \? 'halted' : s\.paused \? 'paused' : null; \},/);
  assert.match(read('src/main/pty.ts'), /ownerOf\(id: string\): WebContents \| null \{\n\s+return this\.sessions\.get\(id\)\?\.owner \?\? null;/);
  const hook = read('src/renderer/src/hooks/useHive.ts');
  assert.match(hook, /window\.cth\.onUnstickRestart\?\.\(\(e\) => \{\n\s+if \(typeof e\?\.ptyId === 'string'\) void revive\(e\.ptyId, /);
  assert.match(read('src/preload/index.ts'), /ipcRenderer\.on\('agent:unstickRestart', listener\);/);
});

test('the toggle: default ON in main, staged by Settings, labelled in all four locales with {{godName}}', () => {
  assert.match(read('src/main/config.ts'), /\n  unstickRestart: true,\n/);
  const sm = read('src/renderer/src/components/SettingsModal.tsx');
  assert.match(sm, /useState<boolean>\(config\.unstickRestart !== false\)/);
  assert.match(sm, /stage\(\{ unstickRestart: next \}\)/);
  for (const c of ['en', 'es-AR', 'ar', 'zh-CN']) {
    const g = JSON.parse(read(`src/renderer/src/i18n/locales/${c}.json`)).settings.general;
    assert.match(g.unstickRestart, /\{\{godName\}\}/, c);
    assert.match(g.unstickRestartDesc, /\{\{godName\}\}/, c);
  }
});

test('docs: PROTOCOL.md and COMMANDS.md tell god how to send UNSTICK', async (t) => {
  const { hive } = await floor(t);
  const proto = fs.readFileSync(path.join(hive.root(), 'PROTOCOL.md'), 'utf8');
  assert.match(proto, /## Unsticking an agent \(orchestrator only\)/);
  assert.match(proto, /"subject": "UNSTICK <agentId>", "body": "\{\\"rung\\":\\"resend\\",\\"reason\\":\\"why\\"\}"/);
  assert.match(proto, /UNSTICK-RESULT/);
  const cmds = fs.readFileSync(path.join(hive.root(), 'COMMANDS.md'), 'utf8');
  assert.match(cmds, /To UNSTICK an agent that still obeys an old order, send an outbox request to "human" with subject `UNSTICK <agentId>`/);
});

// ── t-620a follow-ups (angela) ─────────────────────────────────────────────

test('t-620a follow-up: the COMPLETE path clears every closing-time mark, not only cancel', async (t) => {
  const { hive } = await floor(t);
  const book = new A.AvailabilityBook();
  // t-2023: the fake stands in for ControlRegistry, and closing time now ASKS it whether an
  // agent can answer at all (ackExcuse). A fake that omits `snapshot` is a fake that lies about
  // the interface, so it gains the real method's shape — reachable by default here.
  // t-2023: a QUEUE-BACKED fake, not no-ops. closingTime now revokes only its OWN steer notes
  // (peekSteers -> clearSteers -> re-steer the survivors), and a fake whose steer() forgets, and
  // whose peekSteers() does not exist, can show that neither working nor broken. It stands in for
  // ControlRegistry, so it behaves like one.
  const steerQ = new Map();
  const control = {
    steer: (id, text) => { void text; if (!steerQ.has(id)) steerQ.set(id, []); steerQ.get(id).push(text); },
    peekSteers: (id) => [...(steerQ.get(id) ?? [])],
    clearSteers: (id) => { steerQ.delete(id); },
    snapshot: () => ({ paused: false, halted: false, autoDeliveryPaused: false, autoDeliveryPause: null, gatedTools: [], pendingSteers: 0 })
  };
  const ct = new CT.ClosingTimeController(hive, () => ['god-1', 'jim-1', 'pam-1'], () => null, () => {}, control, book);
  t.after(() => ct.cancel());
  assert.equal(ct.start().ok, true);
  assert.deepEqual(['jim-1', 'pam-1'].map((id) => book.marksFor(id).length), [1, 1]);
  ct.onRouted({ from: 'jim-1', subject: 'CLOSING-TIME-ACK' }, ['god-1']);
  ct.onRouted({ from: 'god-1', subject: 'CLOSING-TIME-COMPLETE' }, []);
  assert.deepEqual(['jim-1', 'pam-1'].map((id) => book.marksFor(id).length), [1, 1], 'a premature COMPLETE (Pam has not ACKed) keeps the marks');
  ct.onRouted({ from: 'pam-1', subject: 'CLOSING-TIME-ACK' }, ['god-1']);
  ct.onRouted({ from: 'god-1', subject: 'CLOSING-TIME-COMPLETE' }, []);
  assert.deepEqual(['jim-1', 'pam-1'].map((id) => book.marksFor(id).length), [0, 0]);
});

test('t-620a follow-up: a bounce whose sender has no inbox falls back to god', async (t) => {
  const { hive } = await floor(t);
  hive.setAvailabilityProvider((id) => (id === 'jim-1' ? { source: 'closing-time', reason: '', since: T0 } : null));
  fs.rmSync(path.join(hive.root(), 'agents', 'pam-1', 'inbox'), { recursive: true, force: true });
  hive.send({ to: 'jim-1', act: 'request', subject: 'T12 — review this' }, 'pam-1');
  assert.deepEqual(hive.inbox('jim-1'), []);
  const [b] = hive.inbox('god-1');
  assert.equal(b.subject, 'UNDELIVERED: Jim is not accepting work (closing time)');
  assert.equal(b.to, 'pam-1', 'still addressed to the sender; god holds it because the sender could not');
  assert.match(b.body, /Your request "T12 — review this" to jim-1 was NOT delivered/);
});
