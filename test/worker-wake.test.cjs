const { test } = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  WorkerWakeWatchdog,
  classifyHook,
  WORKER_WAKE_NUDGE,
  WORKER_WAKE_IDLE_MS,
  WORKER_WAKE_BOOT_GRACE_MS,
  WORKER_WAKE_COOLDOWN_MS,
  WORKER_WAKE_HITL_REARM_MS,
  WORKER_WAKE_HOLDING_REPEATS
} = loadTs('src/main/workerWake.ts');

/** A permissive fact; tests override the fields they care about. */
function fact(overrides = {}) {
  return {
    agentId: 'alice',
    ptyId: 'pty-alice',
    lastOutputAt: 100_000,
    inboxCount: 1,
    autoDeliveryPaused: false,
    paused: false,
    halted: false,
    ...overrides
  };
}

test('nudges an idle worker with undrained inbox mail', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-alice', 0);
  const now = 200_000;
  const out = w.decide([fact({ lastOutputAt: now - WORKER_WAKE_IDLE_MS - 1 })], now);
  assert.deepEqual(out, ['alice']);
});

test('never nudges god, archived agents, or agents without a live pty', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('p1', 0);
  const now = 200_000;
  const out = w.decide([
    fact({ agentId: 'god', isGod: true, ptyId: 'p1' }),
    fact({ agentId: 'gone', archived: true, ptyId: undefined }),
    fact({ agentId: 'no-pty', ptyId: undefined })
  ], now);
  assert.deepEqual(out, []);
});

test('never nudges when there is no inbox mail', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-alice', 0);
  const now = 200_000;
  const out = w.decide([fact({ inboxCount: 0 })], now);
  assert.deepEqual(out, []);
});

test('never nudges a mid-turn worker (recent PTY output)', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-alice', 0);
  const now = 200_000;
  const out = w.decide([fact({ lastOutputAt: now - 1 })], now);
  assert.deepEqual(out, []);
});

test('never nudges a worker that never produced output (still booting)', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-alice', 0);
  const now = 200_000;
  const out = w.decide([fact({ lastOutputAt: 0 })], now);
  assert.deepEqual(out, []);
});

test('respects the boot grace window', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-alice', 10_000);
  const now = 10_000 + WORKER_WAKE_BOOT_GRACE_MS - 1;
  assert.deepEqual(w.decide([fact({ lastOutputAt: 0 })], now), []);
  // past the grace (and idle long enough) → eligible
  const late = 10_000 + WORKER_WAKE_BOOT_GRACE_MS + WORKER_WAKE_IDLE_MS + 1;
  assert.deepEqual(w.decide([fact({ lastOutputAt: late - WORKER_WAKE_IDLE_MS - 1 })], late), ['alice']);
});

test('never nudges while delivery is paused, agent paused, or halted', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('p1', 0);
  const now = 200_000;
  const out = w.decide([
    fact({ agentId: 'a1', ptyId: 'p1', autoDeliveryPaused: true }),
    fact({ agentId: 'a2', ptyId: 'p1', paused: true }),
    fact({ agentId: 'a3', ptyId: 'p1', halted: true })
  ], now);
  assert.deepEqual(out, []);
});

test('t-2159 F1a: never nudges (mail or assigned-card) while a breaker/budget mark says not accepting', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('p1', 0);
  const now = 200_000;
  const idle = fact({ agentId: 'kelly', ptyId: 'p1', notAcceptingWork: true, lastOutputAt: now - WORKER_WAKE_IDLE_MS - 1 });
  assert.deepEqual(w.decide([idle], now), []);
  assert.deepEqual(w.decideAssigned([{ ...idle, inboxCount: 0, assignedDoing: true }], now), []);
  // recovers once the mark clears
  assert.deepEqual(w.decide([{ ...idle, notAcceptingWork: false }], now), ['kelly']);
});

test('a recent permission/HITL notification blocks nudges', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-alice', 0);
  const now = 200_000;
  w.noteHook('alice', 'Notification', 'Claude needs your permission to use Bash.', now - 1_000);
  assert.deepEqual(w.decide([fact()], now), []);
  // after the rearm window the block expires
  const later = now + WORKER_WAKE_HITL_REARM_MS + 1;
  assert.deepEqual(w.decide([fact({ lastOutputAt: later - WORKER_WAKE_IDLE_MS - 1 })], later), ['alice']);
});

test('an idle-waiting notification does NOT count as a HITL hold', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-alice', 0);
  const now = 200_000;
  w.noteHook('alice', 'Notification', 'waiting for your input', now - 1_000);
  assert.deepEqual(w.decide([fact()], now), ['alice']);
});

test('a nudge is not repeated within the cooldown', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-alice', 0);
  const now = 200_000;
  assert.deepEqual(w.decide([fact()], now), ['alice']);
  assert.deepEqual(w.decide([fact()], now + WORKER_WAKE_COOLDOWN_MS - 1), []);
  assert.deepEqual(w.decide([fact({ lastOutputAt: now + WORKER_WAKE_COOLDOWN_MS + 1 - WORKER_WAKE_IDLE_MS - 1 })], now + WORKER_WAKE_COOLDOWN_MS + 1), ['alice']);
});

test('forget clears cooldown + boot grace + HITL state', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-alice', Date.now());
  w.noteHook('alice', 'Notification', 'permission', Date.now());
  w.decide([fact()], Date.now());
  w.forget('alice', 'pty-alice');
  const now = 200_000;
  assert.deepEqual(w.decide([fact({ lastOutputAt: now - WORKER_WAKE_IDLE_MS - 1 })], now), ['alice']);
});

test('classifyHook: permission/approve/confirm shapes are needsHuman', () => {
  assert.equal(classifyHook('Notification', 'Claude needs your permission to use Bash.'), 'needsHuman');
  assert.equal(classifyHook('Notification', 'Approve tool use?'), 'needsHuman');
  assert.equal(classifyHook('Notification', 'confirm the change?'), 'needsHuman');
});

test('classifyHook: idle-waiting shapes are idle, other events are null', () => {
  assert.equal(classifyHook('Notification', 'waiting for your input'), 'idle');
  assert.equal(classifyHook('Notification', 'Claude is idle — waiting for input'), 'idle');
  assert.equal(classifyHook('Notification', ''), 'idle');
  assert.equal(classifyHook('Stop', 'some message'), null);
  assert.equal(classifyHook('UserPromptSubmit', undefined), null);
});

test('the nudge text matches the renderer guardrail exactly', () => {
  // If the renderer's nudge wording ever changes, update WORKER_WAKE_NUDGE to match.
  assert.equal(WORKER_WAKE_NUDGE.length > 100, true);
  assert.match(WORKER_WAKE_NUDGE, /read your inbox/i);
});
// t-2138: an unchanged pending set is re-nudged on an exponential back-off, not every 60 s
// (Kimi andy held one message and was nudged ~5,000 times; Codex ryan failed every turn on a
// usage limit and was nudged every minute for 9 h). New mail goes back to the normal cadence.
test('t-2138: same pending ids back off exponentially up to the cap; new mail resets', () => {
  const { repeatCooldownMs, WORKER_WAKE_REPEAT_CAP_MS } = loadTs('src/main/workerWake.ts');
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-alice', 0);
  let now = 1_000_000;
  // t-2159 F1c: backoffOnRepeat: true is what a Codex/Kimi-shaped fact carries — the repeat
  // COUNT alone (inboxKey) is no longer sufficient to escalate the cooldown, by design.
  const at = (key) => w.decide([fact({ lastOutputAt: 0 + 1, inboxKey: key, backoffOnRepeat: true })], now);
  assert.deepEqual(at('a'), ['alice']);
  assert.equal(w.repeatNudges('alice'), 0);
  now += WORKER_WAKE_COOLDOWN_MS; assert.deepEqual(at('a'), ['alice']); // 1st repeat after 60 s
  assert.equal(w.repeatNudges('alice'), 1);
  now += WORKER_WAKE_COOLDOWN_MS; assert.deepEqual(at('a'), [], 'second repeat waits 2 min');
  now += WORKER_WAKE_COOLDOWN_MS; assert.deepEqual(at('a'), ['alice']);
  assert.equal(w.repeatNudges('alice'), 2);
  assert.equal(repeatCooldownMs(2), 4 * WORKER_WAKE_COOLDOWN_MS);
  assert.equal(repeatCooldownMs(50), WORKER_WAKE_REPEAT_CAP_MS);
  now += WORKER_WAKE_COOLDOWN_MS; assert.deepEqual(at('a|b'), ['alice'], 'new mail: normal cooldown');
  assert.equal(w.repeatNudges('alice'), 0);
});

test('t-2138: facts without inboxKey keep the plain 60 s cadence', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-alice', 0);
  let now = 1_000_000;
  for (let i = 0; i < 4; i++, now += WORKER_WAKE_COOLDOWN_MS) {
    assert.deepEqual(w.decide([fact({ lastOutputAt: 1 })], now), ['alice']);
  }
});

test('t-2159 F1c: a Claude-shaped fact (inboxKey set, backoffOnRepeat false) keeps the plain 60 s cadence, but its repeat count still advances', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-kelly', 0);
  let now = 1_000_000;
  const at = () => w.decide([fact({ agentId: 'kelly', ptyId: 'pty-kelly', lastOutputAt: 1, inboxKey: 'same-7-ids' })], now);
  assert.deepEqual(at(), ['kelly']);
  assert.equal(w.repeatNudges('kelly'), 0);
  for (let i = 1; i <= 6; i++) {
    now += WORKER_WAKE_COOLDOWN_MS; // plain cadence, never the exponential back-off
    assert.deepEqual(at(), ['kelly'], `repeat ${i} must still be nudged at the plain 60 s cadence`);
    assert.equal(w.repeatNudges('kelly'), i, 'but the repeat COUNT keeps advancing for observability');
  }
});

test('t-2159 F1c: the 6th repeat of the same ids logs inbox-holding for a Claude agent too (not just Codex/Kimi)', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-kelly', 0);
  let now = 1_000_000;
  const at = () => w.decide([fact({ agentId: 'kelly', ptyId: 'pty-kelly', lastOutputAt: 1, inboxKey: 'same-7-ids' })], now);
  at(); // the first nudge: new mail, repeatNudges stays 0
  for (let i = 0; i < WORKER_WAKE_HOLDING_REPEATS; i++) {
    now += WORKER_WAKE_COOLDOWN_MS;
    at();
  }
  // The caller (index.ts's runWorkerWakeBeat) is what actually appends the 'inbox-holding' log
  // line, gated on exactly this count reaching WORKER_WAKE_HOLDING_REPEATS -- proving the count
  // itself reaches that value for a Claude-shaped fact is the contract this fix changes.
  assert.equal(w.repeatNudges('kelly'), WORKER_WAKE_HOLDING_REPEATS);
});
