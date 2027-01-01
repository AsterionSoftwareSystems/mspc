'use strict';

/**
 * t-2126 (god, from Oscar's two live sightings — msg 2026-11-06T07-42-00-000Z-oscar-god-breaker):
 * the circuit breaker's no-progress arm (breaker.ts) only ever saw coordination-file mtimes and
 * OTel tool spans. An agent running the shared `bin/heavy` suite (or FIFO-queued behind
 * someone else's) moves neither while the suite runs — doing exactly what the floor rule
 * (t-2063: every suite goes through heavy) requires got Oscar steered mid-run, twice.
 *
 * Fix: src/main/suiteLock.ts's `holdsSuiteSlot` reads bin/heavy's own suite.lock/suite.queue
 * TEXT FORMAT and reuses its own LIVENESS mechanism (a non-blocking flock on the existing file,
 * never a pid — t-817) to say whether an agent currently holds the lock or has a live ticket.
 * index.ts's breaker beat ORs that into `progressing`, the exact same slot the span leg already
 * uses to close an earlier no-progress blind spot (background tool work).
 *
 * This file covers, in order: (1) parseLockAgent's text-format parsing in isolation; (2)
 * holdsSuiteSlot's own decision table with injected fake IO (covering god's three required
 * scenarios: holding/waiting not flagged, a dead/stale ticket still flagged, no ticket
 * unchanged); (3) the full composed round trip through the REAL breaker.ts, including a
 * by-hand CONTROL reproducing the pre-fix behavior to prove it would have tripped; (4) a
 * source pin on index.ts's wiring.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const { parseLockAgent, holdsSuiteSlot } = loadTs('src/main/suiteLock.ts');
const { CircuitBreaker } = loadTs('src/main/breaker.ts');

// suiteLock.ts's default isFlockHeld is a real, non-blocking `flock` on the lock file by design
// (t-817) -- flock does not exist on win32, so the two INTEGRATION tests that exercise the real
// default IO (rather than injected fakes) have nothing to run there (t-2154).
const WIN32_NO_FLOCK = process.platform === 'win32'
  ? 'isFlockHeld is a real POSIX flock by design (t-817); no Windows equivalent is wired up'
  : false;

// --------------------------------------------------------------------- parseLockAgent (pure)

test('parseLockAgent reads bin/heavy\'s held and queued line shapes', () => {
  assert.equal(
    parseLockAgent('agent oscar-mtwysxdo, worktree /w/u2111, since 2026-11-06T07:25:01Z (pid 4049110, namespace-local): npm'),
    'oscar-mtwysxdo'
  );
  assert.equal(
    parseLockAgent('agent kevin-mtwyqtsq, worktree /w/wt-kevin, queued 2026-11-06T08:00:00Z (pid 123, namespace-local): node --test'),
    'kevin-mtwyqtsq'
  );
});

test('parseLockAgent reads a RELEASED lock as nobody, even though the word "agent" still appears in it', () => {
  assert.equal(parseLockAgent('free since 2026-11-06T07:30:00Z (last held by agent oscar-mtwysxdo, released)'), null);
});

test('parseLockAgent: garbage, empty, and missing lines all read as nobody', () => {
  assert.equal(parseLockAgent('not a lock line at all'), null);
  assert.equal(parseLockAgent(''), null);
  assert.equal(parseLockAgent(undefined), null);
});

// ------------------------------------------------------------------- holdsSuiteSlot (pure-ish)

const HELD_LINE = (agentId) => `agent ${agentId}, worktree /w/x, since 2026-11-06T07:00:00Z (pid 1, namespace-local): node --test`;
const TICKET_LINE = (agentId) => `agent ${agentId}, worktree /w/x, queued 2026-11-06T07:00:00Z (pid 2, namespace-local): node --test`;
const RELEASED_LINE = (agentId) => `free since 2026-11-06T06:59:00Z (last held by agent ${agentId}, released)`;

test('scenario (1a): the agent HOLDING the suite lock is reported as holding a slot', () => {
  const readFirstLine = (p) => (p.endsWith('suite.lock') ? HELD_LINE('kevin-mtwyqtsq') : undefined);
  const listTickets = () => [];
  const isHeld = () => true; // the lock really is flocked right now
  assert.equal(holdsSuiteSlot('kevin-mtwyqtsq', '/locks', readFirstLine, listTickets, isHeld), true);
});

test('scenario (1b): the agent WAITING with a live ticket is reported as holding a slot', () => {
  const readFirstLine = (p) => {
    if (p.endsWith('suite.lock')) return HELD_LINE('oscar-mtwysxdo'); // someone else has the lock
    if (p.endsWith('/3')) return TICKET_LINE('kevin-mtwyqtsq');
    return undefined;
  };
  const listTickets = () => ['/locks/suite.queue/3'];
  const isHeld = (p) => p.endsWith('/3'); // the ticket's own flock is still held (waiting, not dead)
  assert.equal(holdsSuiteSlot('kevin-mtwyqtsq', '/locks', readFirstLine, listTickets, isHeld), true);
});

test('scenario (2): a DEAD/STALE ticket (text names this agent, but nobody holds its flock) is NOT a slot — still flagged', () => {
  const readFirstLine = (p) => {
    if (p.endsWith('suite.lock')) return undefined; // nobody holds the lock itself
    if (p.endsWith('/5')) return TICKET_LINE('kevin-mtwyqtsq');
    return undefined;
  };
  const listTickets = () => ['/locks/suite.queue/5'];
  const isHeld = () => false; // flock -n on the ticket SUCCEEDED -> dead waiter, bin/heavy's own cleanup case
  assert.equal(holdsSuiteSlot('kevin-mtwyqtsq', '/locks', readFirstLine, listTickets, isHeld), false);
});

test('scenario (3): an agent with no lock and no ticket at all is unchanged (false, same as before this card)', () => {
  const readFirstLine = () => undefined;
  const listTickets = () => [];
  assert.equal(holdsSuiteSlot('kevin-mtwyqtsq', '/locks', readFirstLine, listTickets, () => true), false);
});

test('a LOCK naming a DIFFERENT agent is never claimed as this agent\'s slot, even if genuinely held', () => {
  const readFirstLine = (p) => (p.endsWith('suite.lock') ? HELD_LINE('oscar-mtwysxdo') : undefined);
  assert.equal(holdsSuiteSlot('kevin-mtwyqtsq', '/locks', readFirstLine, () => [], () => true), false);
});

test('Kelly\'s review B3 (P1): a LIVE TICKET naming a DIFFERENT agent is never claimed either — not just the lock', () => {
  // The mutant that survived: dropping `parseLockAgent(...) === agentId &&` from the ticket
  // loop's condition (leaving only `isHeld(ticket)`) stayed green on every test above, because
  // none of them ever put a GENUINELY ALIVE ticket for someone else in the queue — the lock
  // test above always calls listTickets with an empty array. Without this check, any ONE
  // agent's live ticket would read as EVERY agent "holding a slot": the no-progress exemption
  // meant for the ticket's real owner silently covers a completely idle agent too — exactly
  // the "weaken the breaker for another signal" direction god's boundary forbids.
  const readFirstLine = (p) => (p.endsWith('/4') ? TICKET_LINE('oscar-mtwysxdo') : undefined);
  const listTickets = () => ['/locks/suite.queue/4'];
  const isHeld = () => true; // genuinely alive — oscar really is waiting on this ticket
  assert.equal(holdsSuiteSlot('kevin-mtwyqtsq', '/locks', readFirstLine, listTickets, isHeld), false);
});

test('CONTROL: reproducing Kelly\'s B3 mutant by hand — proves the test above is not vacuous', () => {
  const mutantHoldsSuiteSlot = (agentId, locksDir, readFirstLine, listTickets, isHeld) => {
    const lockPath = locksDir + '/suite.lock';
    if (parseLockAgent(readFirstLine(lockPath)) === agentId && isHeld(lockPath)) return true;
    for (const ticket of listTickets(locksDir + '/suite.queue')) {
      if (isHeld(ticket)) return true; // B3: the agentId check dropped from this loop only
    }
    return false;
  };
  const readFirstLine = (p) => (p.endsWith('/4') ? TICKET_LINE('oscar-mtwysxdo') : undefined);
  assert.equal(mutantHoldsSuiteSlot('kevin-mtwyqtsq', '/locks', readFirstLine, () => ['/locks/suite.queue/4'], () => true), true);
});

test('a RELEASED lock line (correctly parsed as nobody) is never claimed, even if isHeld is stubbed true', () => {
  const readFirstLine = (p) => (p.endsWith('suite.lock') ? RELEASED_LINE('kevin-mtwyqtsq') : undefined);
  // isHeld() => true would be a bug if ever reached; parseLockAgent must already have said null.
  assert.equal(holdsSuiteSlot('kevin-mtwyqtsq', '/locks', readFirstLine, () => [], () => true), false);
});

test('locksDir === null (no hive home configured) is always false, never throws', () => {
  assert.equal(holdsSuiteSlot('kevin-mtwyqtsq', null), false);
});

test('INTEGRATION (real fs + real flock, no injected IO): a genuinely empty locks dir is false, not a throw', { skip: WIN32_NO_FLOCK }, () => {
  // Exercises the REAL default readFirstLine/listTickets/isFlockHeld -- every test above
  // injects fakes for all three, which would stay green even if a default implementation
  // itself were broken. No timing or real flock contention here (deliberately, to keep this
  // deterministic): just the "nothing is there yet" path through the actual fs calls and the
  // actual isFlockHeld bash snippet's own "no such file" exit (3).
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'kevin-t2126-'));
  try {
    assert.equal(holdsSuiteSlot('kevin-mtwyqtsq', dir), false);
    fs.mkdirSync(path.join(dir, 'suite.queue'));
    assert.equal(holdsSuiteSlot('kevin-mtwyqtsq', dir), false, 'an existing but empty queue dir is still false');
    fs.writeFileSync(path.join(dir, 'suite.lock'), HELD_LINE('someone-else') + '\n');
    assert.equal(holdsSuiteSlot('kevin-mtwyqtsq', dir), false, 'a real lock file naming a DIFFERENT agent is false');
    // Names the RIGHT agent, but nobody holds a real flock on this file (it was only written,
    // never flocked) -- the real isFlockHeld must correctly read this as free, same as a dead
    // ticket. Exercises the actual bash/flock snippet's "acquired -> free" branch, not just its
    // "no such file" branch above.
    fs.writeFileSync(path.join(dir, 'suite.lock'), HELD_LINE('kevin-mtwyqtsq') + '\n');
    assert.equal(holdsSuiteSlot('kevin-mtwyqtsq', dir), false, 'the real flock check must see this as free, not held');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Kelly\'s review B5 (P2) — INTEGRATION (real flock from a SEPARATE process): the real default IO reports a GENUINELY held lock as true', { skip: WIN32_NO_FLOCK }, async () => {
  // The mutant that survived: isFlockHeld's held branch (`return true`) flipped to `return
  // false` stayed green, because the integration test above only ever drove isFlockHeld's
  // FREE/missing paths — its one positive case (a lock or ticket really held right now) was
  // never executed for real. A separate bash process opens the lock file read-write and takes
  // a REAL, blocking flock, then signals readiness by creating a marker file only AFTER the
  // flock is actually acquired (so polling for the marker can never observe a false positive).
  const { spawn } = require('node:child_process');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kevin-t2126-real-'));
  const lockPath = path.join(dir, 'suite.lock');
  const readyPath = path.join(dir, 'ready');
  fs.writeFileSync(lockPath, HELD_LINE('kevin-mtwyqtsq') + '\n');
  const holder = spawn(
    'bash',
    ['-c', 'exec 9<"$1"; flock 9; : > "$2"; sleep 30', 'holder', lockPath, readyPath],
    { stdio: 'ignore' }
  );
  try {
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(readyPath)) {
      if (Date.now() > deadline) throw new Error('the holder process never signalled that it acquired the flock');
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(holdsSuiteSlot('kevin-mtwyqtsq', dir), true, 'the real flock mechanism must see this as genuinely held');
  } finally {
    holder.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------- behavioral: the composed round trip (breaker.tick)

const T0 = 1_000_000_000_000;
const BEAT = 30_000;
function sample(agentId, ts, output) {
  return { agentId, sessionId: 's1', ts, input: 1000, output, cacheRead: 0, cacheCreation: 0, model: 'm', usd: 0 };
}
function makeBreaker() {
  return new CircuitBreaker(() => ({ enabled: true, hardStop: false, repeatedToolLimit: 8, errorStormLimit: 5, tokenVelocityPerMin: 60000 }));
}
/** Three beats of steadily-growing output with NO coordination/span progress of any other
 *  kind -- exactly Oscar's shape: busy inside `heavy`, so neither moves. `progressing` is
 *  whatever holdsSuiteSlot (real function) decides for this scenario's fake IO. */
function runThreeBeats(holdsSlot) {
  const b = makeBreaker();
  b.tick([{ agentId: 'a', sample: sample('a', T0, 0), progressing: holdsSlot }], T0);
  b.tick([{ agentId: 'a', sample: sample('a', T0 + BEAT, 500), progressing: holdsSlot }], T0 + BEAT);
  return b.tick([{ agentId: 'a', sample: sample('a', T0 + 2 * BEAT, 1000), progressing: holdsSlot }], T0 + 2 * BEAT)[0];
}

test('D: an agent HOLDING the suite lock never trips no-progress across 3 beats of pure token growth', () => {
  const holdsSlot = holdsSuiteSlot('a', '/locks', (p) => (p.endsWith('suite.lock') ? HELD_LINE('a') : undefined), () => [], () => true);
  assert.equal(holdsSlot, true, 'sanity: the fake IO really does report a held slot');
  const d = runThreeBeats(holdsSlot);
  assert.equal(d.state.level, 'healthy', `reason: ${d.state.reason}`);
});

test('E: an agent WAITING on a live ticket never trips no-progress either', () => {
  const holdsSlot = holdsSuiteSlot(
    'a', '/locks',
    (p) => (p.endsWith('/7') ? TICKET_LINE('a') : undefined),
    () => ['/locks/suite.queue/7'],
    (p) => p.endsWith('/7')
  );
  assert.equal(holdsSlot, true, 'sanity: the fake IO really does report a live ticket');
  const d = runThreeBeats(holdsSlot);
  assert.equal(d.state.level, 'healthy', `reason: ${d.state.reason}`);
});

test('H (god\'s objective, verbatim): agent A holding the lock is exempt WHILE agent B, with no ticket, is still flagged — in the SAME beat', () => {
  // The exact shape of the B3 concern: does holdsSuiteSlot for ONE agent accidentally make
  // EVERY agent read as progressing? Driven through the real holdsSuiteSlot for BOTH agents
  // against the ONE shared lock dir (only 'a' is named in it), then both fed into the SAME
  // breaker.tick() call across 3 beats, so any floor-wide leak would show up as B staying
  // healthy too.
  const readFirstLine = (p) => (p.endsWith('suite.lock') ? HELD_LINE('a') : undefined);
  const holdsSlotA = holdsSuiteSlot('a', '/locks', readFirstLine, () => [], () => true);
  const holdsSlotB = holdsSuiteSlot('b', '/locks', readFirstLine, () => [], () => true);
  assert.equal(holdsSlotA, true, 'sanity: a really does hold the slot');
  assert.equal(holdsSlotB, false, 'sanity: b has no ticket of its own at all');

  const b = makeBreaker();
  const beat = (ts, outA, outB) => b.tick([
    { agentId: 'a', sample: sample('a', ts, outA), progressing: holdsSlotA },
    { agentId: 'b', sample: sample('b', ts, outB), progressing: holdsSlotB }
  ], ts);
  beat(T0, 0, 0);
  beat(T0 + BEAT, 500, 500);
  const [dA, dB] = beat(T0 + 2 * BEAT, 1000, 1000);

  assert.equal(dA.state.level, 'healthy', `a (holding the slot) must stay healthy — reason: ${dA.state.reason}`);
  assert.equal(dB.state.level, 'steering', 'b (no slot of its own) must still be flagged, proving a\'s exemption does not leak floor-wide');
  assert.match(dB.state.reason, /no-progress/);
});

test('CONTROL: reproducing Kelly\'s B3 mutant at the SAME two-agent composition — b would wrongly go healthy too', () => {
  const mutantHoldsSuiteSlot = (agentId, locksDir, readFirstLine, listTickets, isHeld) => {
    const lockPath = locksDir + '/suite.lock';
    // B3 applied to the LOCK path too, for this control: once ANYONE'S lock is held, isHeld()
    // alone (no agent match) marks every agent as progressing -- the floor-wide leak god's
    // boundary forbids, shown directly on the breaker, not just on holdsSuiteSlot's return value.
    if (isHeld(lockPath)) return true;
    for (const ticket of listTickets(locksDir + '/suite.queue')) if (isHeld(ticket)) return true;
    return false;
  };
  const readFirstLine = (p) => (p.endsWith('suite.lock') ? HELD_LINE('a') : undefined);
  const holdsSlotA = mutantHoldsSuiteSlot('a', '/locks', readFirstLine, () => [], () => true);
  const holdsSlotB = mutantHoldsSuiteSlot('b', '/locks', readFirstLine, () => [], () => true);
  assert.equal(holdsSlotB, true, 'the mutant wrongly reports b as holding a slot too');

  const b = makeBreaker();
  const beat = (ts, outA, outB) => b.tick([
    { agentId: 'a', sample: sample('a', ts, outA), progressing: holdsSlotA },
    { agentId: 'b', sample: sample('b', ts, outB), progressing: holdsSlotB }
  ], ts);
  beat(T0, 0, 0);
  beat(T0 + BEAT, 500, 500);
  const [, dB] = beat(T0 + 2 * BEAT, 1000, 1000);
  assert.equal(dB.state.level, 'healthy', 'under the mutant, b wrongly rides a\'s exemption and never gets flagged');
});

test('F: CONTROL — a DEAD ticket still trips no-progress (the fix never defeats the breaker for a real stall)', () => {
  const holdsSlot = holdsSuiteSlot(
    'a', '/locks',
    (p) => (p.endsWith('/9') ? TICKET_LINE('a') : undefined),
    () => ['/locks/suite.queue/9'],
    () => false // dead waiter
  );
  assert.equal(holdsSlot, false, 'sanity: a dead ticket must never read as a held slot');
  const d = runThreeBeats(holdsSlot);
  assert.equal(d.state.level, 'steering');
  assert.match(d.state.reason, /no-progress/);
});

test('G: CONTROL — reproducing the PRE-FIX behavior by hand: the same holding agent WOULD have tripped without holdsSuiteSlot', () => {
  // Not extracted from source: this is the OLD `progressing` computation (coordination files OR
  // OTel spans only), run by hand on an agent that is ACTUALLY holding the suite lock the whole
  // time -- exactly Oscar's two live sightings. Proves tests D/E above are not vacuously green
  // because breaker.ts just never trips in this harness; it trips here, without the OR.
  const preFixProgressing = false; // no fresh coordination file, no OTel span -- heavy moves neither
  const d = runThreeBeats(preFixProgressing);
  assert.equal(d.state.level, 'steering', 'without the fix, a busy-but-silent heavy run reads as a stall');
  assert.match(d.state.reason, /no-progress/);
});

// --------------------------------------------------------------------- source pin: the wiring

test('index.ts\'s breaker beat ORs holdsSuiteSlot(id, locksDir) into `progressing` (call site, not executed)', () => {
  const src = read('src/main/index.ts');
  assert.match(src, /import \{ holdsSuiteSlot \} from '\.\/suiteLock';/);
  assert.match(
    src,
    /progressing: now - lastCoordinationAt\(id\) < progressWindowMs \|\| now - lastSpanAt < progressWindowMs\s*\n\s*\|\| holdsSuiteSlot\(id, locksDir\)/,
    'dropping this OR silently reverts to the pre-fix blind spot — the pure-function tests above cannot see that, since they call holdsSuiteSlot directly rather than through this call site'
  );
  assert.match(src, /const locksDir = hiveRoot \? join\(hiveRoot, 'locks'\) : null;/);
});
