'use strict';
/**
 * t-653: the nudger must not retry a delivery the screen REFUSES, and a menu-wedged agent must
 * say so on the roster. Jim's t-652 audit, re-measured against this hive's log.jsonl:
 *   - 2,425 `nudge` events, 1,422 of them to one agent;
 *   - ONE message id (q-1789515604851-172) accounts for 1,277 of those, over 127 minutes at a
 *     median 6 s gap, every attempt refused with "an interactive menu is open";
 *   - meanwhile fleet.json showed that agent breaker healthy, accepting:true.
 * (a) back-off then give up, shared by both wake paths; (b) a sustained wedge flips accepting:false.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const B = loadTs('src/shared/deliveryBackoff.ts');
const A = loadTs('src/main/availability.ts');
const { WorkerWakeWatchdog, WORKER_WAKE_IDLE_MS, WORKER_WAKE_COOLDOWN_MS } = loadTs('src/main/workerWake.ts');

const T0 = Date.UTC(2026, 8, 16, 0, 0, 0);

// ── (a) the pure rule ───────────────────────────────────────────────────────

test('a1: the first attempt is free; each refusal doubles the wait, capped, then it gives up', () => {
  const b = new B.BlockedBackoff();
  assert.equal(b.ready('k', T0), true, 'nothing refused yet');
  const waits = [];
  let now = T0;
  for (let i = 1; i <= B.BLOCKED_GIVE_UP_AFTER; i++) {
    const st = b.blocked('k', now);
    waits.push(st.until - now);
    assert.equal(st.attempts, i);
    assert.equal(st.firstAt, T0, 'the wedge is dated from its first refusal');
    now = st.until; // the earliest the caller may try again
  }
  assert.deepEqual(waits.slice(0, 5), [30_000, 60_000, 120_000, 240_000, 480_000]);
  assert.ok(waits.every((w) => w <= B.BLOCKED_MAX_WAIT_MS), 'no wait exceeds the cap');
  assert.equal(b.gaveUp('k'), true);
  assert.equal(b.ready('k', now + B.BLOCKED_MAX_WAIT_MS * 100), false, 'given up is not a wait: it never comes ready');
});

test('a2: the wait is respected to the millisecond, and the cap holds for a long wedge', () => {
  const b = new B.BlockedBackoff();
  const st = b.blocked('k', T0);
  assert.equal(b.ready('k', st.until - 1), false);
  assert.equal(b.ready('k', st.until), true);
  const c = new B.BlockedBackoff();
  let now = T0, last = 0;
  for (let i = 0; i < 20; i++) { const s = c.blocked('long', now); last = s.until - now; now = s.until; }
  assert.equal(last, B.BLOCKED_MAX_WAIT_MS, 'a long wedge settles exactly at the cap, never above it');
  assert.equal(c.state('long').attempts, 20, 'attempts keep counting past the give-up');
});

test('a3: a delivery clears the key; keys are independent; clearPrefix drops one agent\'s messages', () => {
  const b = new B.BlockedBackoff();
  b.blocked('pam:m1', T0); b.blocked('pam:m2', T0); b.blocked('jim:m1', T0);
  assert.equal(b.ready('pam:m1', T0), false);
  assert.equal(b.ready('kelly:m9', T0), true, 'an untouched key is unaffected');
  b.clear('pam:m1');
  assert.equal(b.ready('pam:m1', T0), true);
  assert.equal(b.ready('pam:m2', T0), false);
  b.clearPrefix('pam:');
  assert.equal(b.ready('pam:m2', T0), true);
  assert.equal(b.ready('jim:m1', T0), false, 'another agent keeps its state');
});

test('a4: the measured wedge, replayed: 2h07m of 6-second flushes costs 6 attempts, not 1,277', () => {
  const b = new B.BlockedBackoff();
  const FLUSH_MS = 6_000;              // the median gap Jim measured
  const WEDGE_MS = 127 * 60_000;       // 2h07m, the observed span
  let attempts = 0;
  for (let t = T0; t < T0 + WEDGE_MS; t += FLUSH_MS) {
    if (!b.ready('q-1789515604851-172', t)) continue;
    attempts++;
    b.blocked('q-1789515604851-172', t); // the screen refuses every time, as it did
  }
  assert.equal(attempts, B.BLOCKED_GIVE_UP_AFTER);
  assert.equal(attempts, 6);
  assert.ok(attempts < 1277 / 200, 'two orders of magnitude fewer than the measured 1,277');
});

// ── (a) the watchdog side ───────────────────────────────────────────────────

const facts = (over = {}) => ([{
  agentId: 'pam', ptyId: 'pty-pam', lastOutputAt: T0 - WORKER_WAKE_IDLE_MS - 1, inboxCount: 3,
  autoDeliveryPaused: false, paused: false, halted: false, ...over
}]);

test('a5: from the second refusal the back-off outlasts the watchdog\'s own cooldown, and a give-up ends it', () => {
  const w = new WorkerWakeWatchdog();
  const idle = (t) => facts({ lastOutputAt: t - WORKER_WAKE_IDLE_MS - 1 });
  assert.deepEqual(w.decide(facts(), T0), ['pam'], 'first nudge goes');
  let now = T0;
  const st1 = w.noteBlocked('pam', now);
  assert.ok(st1.until - now < WORKER_WAKE_COOLDOWN_MS, 'the first wait is shorter than the cooldown by design');
  now += WORKER_WAKE_COOLDOWN_MS + 1;
  assert.deepEqual(w.decide(idle(now), now), ['pam'], 'so one refusal costs the watchdog nothing extra: its cooldown already paced it');
  // Refusal 2 waits exactly the cooldown (60s); from refusal 3 (120s) the back-off is the longer gate.
  now = w.noteBlocked('pam', now).until;
  assert.deepEqual(w.decide(idle(now), now), ['pam']);
  const st3 = w.noteBlocked('pam', now);
  const soon = now + WORKER_WAKE_COOLDOWN_MS + 1;
  assert.ok(soon < st3.until, 'from here the back-off is the longer of the two');
  assert.deepEqual(w.decide(idle(soon), soon), [], 'the cooldown passed, the back-off has not');
  now = st3.until;
  assert.deepEqual(w.decide(idle(now), now), ['pam'], 'one attempt when the wait is up');
  for (let i = 3; i < B.BLOCKED_GIVE_UP_AFTER; i++) now = w.noteBlocked('pam', now).until;
  assert.equal(w.blockedState('pam').gaveUp, true);
  for (const t of [now, now + 60 * 60_000]) {
    assert.deepEqual(w.decide(idle(t), t), [], 'given up: never again, however long we wait');
  }
});

test('a6: a delivery, or a new PTY, makes the agent nudgeable again', () => {
  const w = new WorkerWakeWatchdog();
  let now = T0;
  for (let i = 0; i < B.BLOCKED_GIVE_UP_AFTER; i++) now = w.noteBlocked('pam', now).until;
  assert.deepEqual(w.decide(facts({ lastOutputAt: now - WORKER_WAKE_IDLE_MS - 1 }), now), []);
  w.noteDelivered('pam');
  assert.equal(w.blockedState('pam'), null);
  assert.deepEqual(w.decide(facts({ lastOutputAt: now - WORKER_WAKE_IDLE_MS - 1 }), now), ['pam']);
  const w2 = new WorkerWakeWatchdog();
  let t = T0;
  for (let i = 0; i < B.BLOCKED_GIVE_UP_AFTER; i++) t = w2.noteBlocked('pam', t).until;
  w2.forget('pam', 'pty-pam');
  assert.equal(w2.blockedState('pam'), null, 'a closed PTY is a new screen');
});

// ── (b) the roster says it ──────────────────────────────────────────────────

test('b1: "terminal" is its own reason, ranked under the human and the config gate', () => {
  const marks = [{ source: 'terminal', reason: 'an interactive menu is open (an Enter would choose an option)', since: T0 }];
  const u = A.resolveAvailability(marks, false);
  assert.equal(u.source, 'terminal');
  assert.deepEqual(A.availabilityFields(u), {
    accepting: false,
    unavailableReason: 'terminal menu open — an interactive menu is open (an Enter would choose an option)'
  });
  // A human hold and a config gate still outrank it; a closing time does not.
  assert.equal(A.resolveAvailability([...marks, { source: 'config', reason: '', since: T0 }], false).source, 'config');
  assert.equal(A.resolveAvailability(marks, true).source, 'hold');
  assert.equal(A.resolveAvailability([...marks, { source: 'closing-time', reason: '', since: T0 }], false).source, 'terminal');
  const book = new A.AvailabilityBook();
  book.mark('pam', 'terminal', 'an interactive menu is open', T0);
  book.mark('pam', 'terminal', 'an interactive menu is open', T0 + 600_000);
  assert.equal(book.marksFor('pam')[0].since, T0, 'the mark keeps the moment the wedge started');
  book.clear('pam', 'terminal');
  assert.deepEqual(book.marksFor('pam'), []);
});

test('b2: main marks it on the SHARED wedge rule, dated from the first refusal, and clears it on delivery', () => {
  const src = read('src/main/index.ts');
  const fn = src.slice(src.indexOf('function noteBlockedDelivery('), src.indexOf('/** Main-process inbox-wake beat'));
  assert.match(fn, /const st = workerWake\.noteBlocked\(agentId\);/);
  assert.match(fn, /if \(isWedged\(st, Date\.now\(\)\)\) \{/, 'the same predicate the stuck-detector uses, not a second copy');
  assert.match(fn, /availability\.mark\(agentId, 'terminal', reason \?\? '[^']+', st\.firstAt\);/, 'dated from the first refusal');
  assert.match(src, /if \(agentId\) noteBlockedDelivery\(agentId, r\.reason\);/);
  // t-758: extended to also resolve any open "terminal wedge" ASK ME card for this agent — see
  // t758-ask-me-on-wedge.test.cjs for that behaviour; this pin only confirms the ORIGINAL clear
  // survives verbatim inside the same line. t-802 N2: resolveTerminalWedgeAsk moved FIRST — it reads
  // workerWake.blockedState, which noteDelivered (right after) clears.
  assert.match(src, /if \(agentId\) \{ resolveTerminalWedgeAsk\(agentId\); workerWake\.noteDelivered\(agentId\); availability\.clear\(agentId, 'terminal'\); \}/);
  assert.match(src, /terminalBlocked: \(id\) => workerWake\.blockedState\(id\), \/\/ t-653: UNSTICK reads the wedge too/);
});

test('b6 (angela R1): a respawn un-parks a given-up queue head — otherwise everything behind it starves', () => {
  // The mechanism the renderer uses: give up on the HEAD, then clear that agent's keys on respawn.
  const b = new B.BlockedBackoff();
  const head = 'pam|src:q-head', behind = 'pam|src:q-2';
  let now = T0;
  for (let i = 0; i < B.BLOCKED_GIVE_UP_AFTER; i++) { b.blocked(head, now); now = b.state(head).until; }
  assert.equal(b.ready(head, now + 60 * 60_000), false, 'given up: no attempt, so no success, so it can never clear itself');
  b.clearPrefix('pam|');
  assert.equal(b.ready(head, now), true, 'the respawn makes the head retryable again');
  assert.equal(b.ready(behind, now), true);
  // …and the renderer really does it, at both points: a delivery to that agent, and its respawn.
  const src = read('src/renderer/src/hooks/useHive.ts');
  const revive = src.slice(src.indexOf('const revive = async (deadId'), src.indexOf('return window.cth.onPowerResume') + 1 || undefined);
  assert.match(revive, /blockedBackoff\.current\.clearPrefix\(`\$\{a\.id\}\|`\);/, 'cleared on a successful respawn');
  const ok = revive.indexOf('if (res.ok) {');
  assert.ok(ok > 0 && ok < revive.indexOf('clearPrefix(`${a.id}|`)'), 'only after the spawn actually succeeded');
});

// ── (b) god's correction: ALL THREE consumers read the one signal ────────────

const wedged = (over = {}) => ({ attempts: 2, firstAt: T0, until: T0 + 60_000, gaveUp: false, ...over });
const stuckFacts = (over = {}) => ({
  agentId: 'pam', now: T0 + B.TERMINAL_WEDGE_MS, halted: false, haltedAt: null, haltEnforced: false,
  lastOutputAt: T0, cwdExists: true, terminalBlocked: null, closingActive: false, steers: [], inboxSubjects: [], marker: null, ...over
});

test('b4: the wedge is ONE rule: a single refusal, or one too recent, is not stuck', () => {
  const S = loadTs('src/main/stuckAgent.ts');
  assert.deepEqual(S.stuckSignals(stuckFacts()), [], 'a screen that takes input');
  assert.deepEqual(S.stuckSignals(stuckFacts({ terminalBlocked: wedged({ attempts: 1 }) })), [], 'one refusal is not a wedge');
  assert.deepEqual(S.stuckSignals(stuckFacts({ now: T0 + B.TERMINAL_WEDGE_MS - 1, terminalBlocked: wedged() })), [], 'not long enough yet');
  assert.deepEqual(S.stuckSignals(stuckFacts({ terminalBlocked: wedged() })), ['terminalBlocked']);
  assert.equal(B.isWedged(wedged(), T0 + B.TERMINAL_WEDGE_MS), true);
  assert.equal(B.isWedged(null, T0 + 10 * B.TERMINAL_WEDGE_MS), false);
});

test('b4b: stuckFactsFor actually READS the wedge from main\'s state (a spy, not a shape)', () => {
  const S = loadTs('src/main/stuckAgent.ts');
  const asked = [];
  const deps = {
    now: () => T0 + B.TERMINAL_WEDGE_MS,
    registeredCwd: () => '/w', expand: (x) => x, exists: () => true,
    halted: () => false, haltInfo: () => ({ haltedAt: null, enforced: false }), lastOutputAt: () => T0,
    closingActive: () => false, steers: () => [], inboxSubjects: () => [], marker: () => null,
    terminalBlocked: (id) => { asked.push(id); return wedged(); },
    unsubmittedSince: () => 0 // t-2077: no hold
  };
  const facts = S.stuckFactsFor('pam', deps);
  assert.deepEqual(asked, ['pam'], 'the gatherer asks for THIS agent');
  assert.deepEqual(facts.terminalBlocked, wedged(), 'and carries the state through, not a placeholder');
  assert.deepEqual(S.stuckSignals(facts), ['terminalBlocked']);
});

test('b5: UNSTICK stops answering "no stuck signal" about a wedged agent (god\'s correction)', async () => {
  const S = loadTs('src/main/stuckAgent.ts');
  const U = loadTs('src/main/unstick.ts');
  const calls = { resend: [], notes: [] };
  let blocked = null;
  const u = new U.UnstickController({
    godId: () => 'god',
    isAgent: (id) => id === 'pam',
    // main's own wiring: the detector reads the watchdog's back-off state.
    signals: (id) => S.stuckSignals(stuckFacts({ agentId: id, terminalBlocked: blocked })),
    closingActive: () => false,
    resend: (id) => { calls.resend.push(id); return true; },
    restart: async () => ({ ok: true }),
    restartAllowed: () => true,
    operatorHold: () => null,
    spawnBlocked: () => null,
    clearAvailability: () => {},
    notifyGod: (subject, body) => calls.notes.push(body),
    log: () => {},
    now: () => T0
  });
  const order = { from: 'god', subject: 'UNSTICK pam', body: '{"rung":"resend","reason":"wedged behind a menu"}' };
  const before = await u.handle(order);
  assert.equal(before.outcome, 'noop', 'this is exactly what god got: a rescue tool blind to the wedge');
  assert.deepEqual(calls.resend, []);
  blocked = wedged();
  const after = await u.handle(order);
  assert.equal(after.outcome, 'done');
  assert.match(after.why, /stuck signals: terminalBlocked/);
  assert.deepEqual(calls.resend, ['pam']);
});

test('b3: the renderer drain waits, records and gives up instead of re-typing every flush', () => {
  const src = read('src/renderer/src/hooks/useHive.ts');
  assert.match(src, /import \{ BlockedBackoff \} from '\.\.\/\.\.\/\.\.\/shared\/deliveryBackoff';/);
  assert.match(src, /const blockedBackoff = useRef\(new BlockedBackoff\(\)\);/, 'hook level, so the respawn path can reach it');
  const drain = src.slice(src.indexOf('const flightKey ='), src.indexOf('// Failed write'));
  const gate = drain.indexOf('if (!blockedBackoff.current.ready(blockedKey, now)) return { sent: false };');
  const typed = drain.indexOf('const typed = withStandingGoal(');
  assert.ok(gate > 0 && gate < typed, 'the back-off is checked BEFORE anything is typed or logged');
  assert.match(drain, /const blockedKey = `\$\{target\.id\}\|\$\{flightKey\}`;/, 'the key carries the target');
  assert.match(drain, /blockedBackoff\.current\.clearPrefix\(`\$\{target\.id\}\|`\);/);
  assert.match(drain, /const st = blockedBackoff\.current\.blocked\(blockedKey, now\);/);
  assert.match(drain, /if \(lastBlocked\[target\.id\] !== key \|\| st\.gaveUp\) \{/, 'the give-up is logged even when the reason repeats');
  assert.match(drain, /given up after \$\{st\.attempts\} blocked attempts/);
});
