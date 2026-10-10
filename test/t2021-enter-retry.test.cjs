'use strict';

/**
 * t-2021: an agent stuck forever because a nudge was typed but never submitted.
 *
 * Oscar/Stanley/Jim sat stuck ~19h (log.jsonl: deliver-unsubmitted, then nothing) because a
 * plain 'unsubmitted' outcome (typeAndSubmit's own FAST retries exhausted) set a hold
 * (workerWake.unsubmittedAt / terminalPool's automationDraft) that nothing but a hook ever
 * released — and the CLI that absorbed the Enter never fired one again. The human's own call
 * (overriding an earlier bounded-then-alert design): no stuck-agent card, no human
 * intervention — keep pressing ONLY the Enter, unbounded backoff (10s/30s/1m/2m then every
 * 2m, forever), until there is evidence of a submit (a hook) or the prompt is empty. Never
 * retype the text (the duplication bug this is also about), never type a SECOND message onto
 * a non-empty prompt either (retryUnsubmittedEnter owning the episode blocks that).
 *
 * This file covers: the pure retry loop (submitVerify.ts), the independent "retry owns this
 * agent" hold that survives an unrelated hook (workerWake.ts's `retrying`, terminalPool's
 * `retryingUnsubmitted`), and the wiring in both writers (main's nudgeWorker, the renderer's
 * queue drain) — source-text pins where the module cannot run under node:test (index.ts,
 * terminalPool.ts: see t629c-wiring.test.cjs's header for why).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const SV = loadTs('src/shared/submitVerify.ts');
const TA = loadTs('src/renderer/src/components/terminalAutomation.ts');
const { WorkerWakeWatchdog } = loadTs('src/main/workerWake.ts');

const TEXT = 'You have new hive inbox message(s): read your inbox now.';

/** A fake screen on a fake clock. `box` starts holding our stuck text. `dialogAfterRound`
 *  (1-based) makes blockedBy() report a dialog starting that round, until `dialogUntilRound`
 *  (inclusive) after which the screen goes back to showing the box. `submitAfterRound` flips
 *  the hook on starting that round. `emptyAfterRound` clears the box (no hook) starting that
 *  round, simulating "something else took it" / "the prompt went empty". */
function fakeScreen({ dialogAfterRound, dialogUntilRound, submitAfterRound, emptyAfterRound } = {}) {
  const t = { now: 0, writes: [], round: 0, submitted: false };
  t.io = {
    write(data) {
      t.writes.push(data);
      return { ok: true };
    },
    sleep(ms) { t.now += ms; return Promise.resolve(); },
    submitted: () => t.submitted,
    screen: () => {
      if (dialogAfterRound !== undefined && t.round >= dialogAfterRound
        && (dialogUntilRound === undefined || t.round <= dialogUntilRound)) {
        return 'Enter to select · Esc to cancel';
      }
      if (emptyAfterRound !== undefined && t.round >= emptyAfterRound) return '';
      return `> ${TEXT.slice(-20)}`;
    }
  };
  // Advance round + flip timed flags right after each sleep (mirrors how the real loop checks
  // evidence once per round, right after waiting).
  const realSleep = t.io.sleep;
  t.io.sleep = (ms) => {
    t.round++;
    if (submitAfterRound !== undefined && t.round >= submitAfterRound) t.submitted = true;
    return realSleep(ms);
  };
  return t;
}

// --------------------------------------------------------- retryUnsubmittedEnter (pure loop)

test('resends ONLY the Enter, never the text', async () => {
  const t = fakeScreen({ submitAfterRound: 3 });
  const r = await SV.retryUnsubmittedEnter(t.io, TEXT, { backoffMs: [1, 1, 1, 1] });
  assert.deepEqual(r, { outcome: 'submitted', attempts: 2 });
  assert.ok(t.writes.every((w) => w === '\r'), `every write must be a bare Enter: ${JSON.stringify(t.writes)}`);
  assert.equal(t.writes.length, 2, 'two rounds (1,2) sent an Enter before round 3 found the hook');
});

test('the default backoff is 10s, 30s, 1m, 2m, then every 2m — unbounded', () => {
  assert.deepEqual(SV.UNSUBMITTED_RETRY_BACKOFF_MS, [10_000, 30_000, 60_000, 120_000]);
});

test('keeps retrying past the named schedule — the 5th+ round reuses the last (2m) step forever', async () => {
  const t = fakeScreen({ submitAfterRound: 7 });
  const r = await SV.retryUnsubmittedEnter(t.io, TEXT, { backoffMs: [10, 20, 30, 40] });
  assert.equal(r.outcome, 'submitted');
  assert.equal(r.attempts, 6, 'six Enters (rounds 1-6) before round 7 finds the hook');
  // rounds: 1->10, 2->20, 3->30, 4->40, 5->40, 6->40 (reused past the named schedule)
  const delays = [];
  let waited = 0;
  for (const w of [10, 20, 30, 40, 40, 40]) { waited += w; delays.push(waited); }
  assert.equal(t.now, delays[delays.length - 1] + 40, 'the wait before the FINAL (submitted) check too');
});

test('a dialog/menu on screen: that round sends NOTHING and the loop keeps going, not giving up', async () => {
  const t = fakeScreen({ dialogAfterRound: 2, dialogUntilRound: 3, submitAfterRound: 5 });
  const r = await SV.retryUnsubmittedEnter(t.io, TEXT, { backoffMs: [1, 1, 1, 1, 1] });
  assert.equal(r.outcome, 'submitted');
  // round 1: Enter sent. rounds 2,3: dialog, skipped. round 4: Enter sent. round 5: hook found.
  assert.equal(t.writes.length, 2, `rounds 2 and 3 must send nothing while the dialog is up: ${JSON.stringify(t.writes)}`);
});

test('the text leaving the screen with no hook ends the retry as \'empty\', not \'submitted\'', async () => {
  const t = fakeScreen({ emptyAfterRound: 3 });
  const r = await SV.retryUnsubmittedEnter(t.io, TEXT, { backoffMs: [1, 1, 1, 1] });
  assert.equal(r.outcome, 'empty');
  assert.equal(r.attempts, 2, 'rounds 1 and 2 sent an Enter; round 3 found the box empty and stopped BEFORE sending another');
});

test('onRound reports every round, marking the skipped (dialog) ones', async () => {
  const t = fakeScreen({ dialogAfterRound: 2, dialogUntilRound: 2, submitAfterRound: 4 });
  const rounds = [];
  await SV.retryUnsubmittedEnter({ ...t.io, onRound: (info) => rounds.push(info) }, TEXT, { backoffMs: [1, 1, 1, 1] });
  assert.equal(rounds.length, 3, 'rounds 1, 2 (skipped), 3 are reported; round 4 ends the loop before another report');
  assert.equal(rounds[0].skippedReason, undefined);
  assert.equal(rounds[0].enters, 1);
  assert.ok(rounds[1].skippedReason, 'round 2 (the dialog) must carry a reason');
  assert.equal(rounds[1].enters, 1, 'a skipped round does not advance the Enter count');
  assert.equal(rounds[2].enters, 2);
});

test('onRound never breaks the retry if it throws', async () => {
  const t = fakeScreen({ submitAfterRound: 2 });
  const r = await SV.retryUnsubmittedEnter({ ...t.io, onRound: () => { throw new Error('boom'); } }, TEXT, { backoffMs: [1, 1] });
  assert.equal(r.outcome, 'submitted');
});

test('an unreadable screen fails OPEN toward retrying (never silently stuck, never a blind skip)', async () => {
  const t = fakeScreen({ submitAfterRound: 3 });
  t.io.screen = () => { throw new Error('no screen'); };
  const r = await SV.retryUnsubmittedEnter(t.io, TEXT, { backoffMs: [1, 1, 1] });
  assert.equal(r.outcome, 'submitted');
  assert.equal(r.attempts, 2);
});

test('no screen/blockers given at all: still retries on the hook alone', async () => {
  const t = fakeScreen({ submitAfterRound: 3 });
  const { screen, ...io } = t.io;
  const r = await SV.retryUnsubmittedEnter(io, TEXT, { backoffMs: [1, 1, 1] });
  assert.equal(r.outcome, 'submitted');
  assert.equal(r.attempts, 2);
});

// --------------------------------------------- angela R1: a dead pty must not REJECT the retry

test("a failed write (a removed session) resolves 'write-failed', never rejects", async () => {
  const t = fakeScreen({ submitAfterRound: 99 }); // never actually submits
  let round = 0;
  t.io.write = (data) => {
    round++;
    if (round === 2) return { ok: false, error: 'no pty: p1' };
    t.writes.push(data);
    return { ok: true };
  };
  const r = await SV.retryUnsubmittedEnter(t.io, TEXT, { backoffMs: [1, 1, 1] });
  assert.deepEqual(r, { outcome: 'write-failed', attempts: 1, error: 'no pty: p1' });
});

test("a write failure with no .error still resolves 'write-failed' with a usable message", async () => {
  const t = fakeScreen({ submitAfterRound: 99 });
  t.io.write = () => ({ ok: false });
  const r = await SV.retryUnsubmittedEnter(t.io, TEXT, { backoffMs: [1] });
  assert.equal(r.outcome, 'write-failed');
  assert.equal(typeof r.error, 'string');
  assert.ok(r.error.length > 0);
});

// ------------------------------------------------------------- sanitizeDeliveryLog / kinds

test('deliver-enter-retry is a recognized delivery-log kind', () => {
  const ev = SV.sanitizeDeliveryLog({ kind: 'deliver-enter-retry', agentId: 'alice', outcome: 'unsubmitted', enters: 42 }, 'watchdog');
  assert.equal(ev.kind, 'deliver-enter-retry');
  assert.equal(ev.enters, 42);
});

test('enters is widened well past 10 (an unbounded retry can run for a long time) but still rejects an absurd value', () => {
  assert.equal(SV.sanitizeDeliveryLog({ kind: 'nudge', agentId: 'god', enters: 500 }, 'renderer').enters, 500);
  assert.equal(SV.sanitizeDeliveryLog({ kind: 'nudge', agentId: 'god', enters: 1e6 }, 'renderer').enters, undefined);
});

// --------------------------------------------------------------- WorkerWakeWatchdog (main)

/** A permissive fact; tests override the fields they care about (mirrors worker-wake.test.cjs). */
function fact(overrides = {}) {
  return {
    agentId: 'alice', ptyId: 'pty-alice', lastOutputAt: 100_000, inboxCount: 1,
    autoDeliveryPaused: false, paused: false, halted: false, ...overrides
  };
}

test('an Enter-only retry blocks nudging even after an UNRELATED hook clears unsubmittedAt', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-alice', 0);
  const idleOutput = 50_000; // safely idle (> WORKER_WAKE_IDLE_MS) relative to every `now` below
  const now = 300_000;
  w.noteUnsubmitted('alice', now);
  const gen = w.beginUnsubmittedRetry('alice');
  // An unrelated hook (the agent doing something else entirely) fires mid-retry and clears
  // unsubmittedAt the way noteHook always has — this must NOT reopen the door to a second nudge.
  w.noteHook('alice', 'PostToolUse', 'unrelated', now + 1000);
  assert.deepEqual(w.decide([fact({ lastOutputAt: idleOutput })], now + 2000), [], 'retrying still blocks it');
  w.endUnsubmittedRetry('alice', gen);
  assert.deepEqual(
    w.decide([fact({ lastOutputAt: idleOutput })], now + 3000),
    ['alice'],
    'once the retry itself ends, nudging resumes normally'
  );
});

test('forget() clears the retry hold too, not just unsubmittedAt', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-alice', 0);
  w.noteUnsubmitted('alice', 0);
  w.beginUnsubmittedRetry('alice');
  w.forget('alice', 'pty-alice');
  const now = 200_000;
  assert.deepEqual(w.decide([fact({ lastOutputAt: now - 100_000 })], now), ['alice']);
});

test('beginUnsubmittedRetry/endUnsubmittedRetry do not interfere with an unrelated agent', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('p1', 0);
  w.noteSpawn('p2', 0);
  w.beginUnsubmittedRetry('alice');
  const now = 200_000;
  const out = w.decide([
    fact({ agentId: 'alice', ptyId: 'p1', lastOutputAt: now - 100_000 }),
    fact({ agentId: 'bob', ptyId: 'p2', lastOutputAt: now - 100_000 })
  ], now);
  assert.deepEqual(out, ['bob']);
});

test('angela N1: a STALE retry completion must not clobber a NEWER retry for the same agent', () => {
  const w = new WorkerWakeWatchdog();
  w.noteSpawn('pty-alice', 0);
  const idleOutput = 50_000;
  const now = 300_000;
  const staleGen = w.beginUnsubmittedRetry('alice'); // round 1's retry, for the old process
  // The pty respawned; a NEW retry starts for the same agent before the old one's completion
  // handler ever runs (its own write/stillOurs check against the new screen is what eventually
  // stops it, asynchronously — this test is about the race in between).
  const freshGen = w.beginUnsubmittedRetry('alice');
  assert.notEqual(staleGen, freshGen, 'each begin issues its own generation');
  // The OLD retry's belated completion must be a no-op: the NEW one still owns the hold.
  w.endUnsubmittedRetry('alice', staleGen);
  assert.deepEqual(w.decide([fact({ lastOutputAt: idleOutput })], now), [], 'the fresh retry still blocks nudging');
  // Only the CURRENT generation's own completion actually lifts it.
  w.endUnsubmittedRetry('alice', freshGen);
  assert.deepEqual(w.decide([fact({ lastOutputAt: idleOutput })], now), ['alice']);
});

// ----------------------------------------------------- terminalAutomation.ts (renderer, pure)

test('an Enter-only retry blocks automation exactly like a draft, and outranks nothing it should not', () => {
  const ready = { exited: false, pickerOpen: false, inputDirty: false, settleUntil: 0 };
  assert.equal(TA.terminalAutomationBlock({ ...ready, retryingUnsubmitted: true }, 100), 'draft');
  assert.equal(TA.canAutomateTerminal({ ...ready, retryingUnsubmitted: true }, 100), false);
  // exited/picker still outrank it (a dead pty or an open user menu are their own, more specific
  // reasons), same precedence a plain automationDraft already has relative to those two.
  assert.equal(TA.terminalAutomationBlock({ ...ready, retryingUnsubmitted: true, exited: true }, 100), 'exited');
  assert.equal(TA.terminalAutomationBlock({ ...ready, retryingUnsubmitted: true, pickerOpen: true }, 100), 'picker');
});

test('control: without retryingUnsubmitted (and no other hold) automation is clear', () => {
  const ready = { exited: false, pickerOpen: false, inputDirty: false, settleUntil: 0 };
  assert.equal(TA.terminalAutomationBlock(ready, 100), null);
});

// ------------------------------------------------------------------------- the wiring (main)

test('main: nudgeWorker\'s unsubmitted branch owns the retry and never raises a card or gives up', () => {
  const main = code('src/main/index.ts');
  const body = main.slice(main.indexOf('function nudgeWorker('), main.indexOf('function runWorkerWakeBeat('));
  assert.match(body, /workerWake\.noteUnsubmitted\(agentId!\);\s*const retryGeneration = workerWake\.beginUnsubmittedRetry\(agentId!\);/);
  assert.match(body, /void retryUnsubmittedEnter\(\{/);
  assert.match(body, /onRound:\s*\(info\)\s*=>\s*\{[\s\S]{0,200}log\('deliver-enter-retry'/);
  assert.match(body, /workerWake\.endUnsubmittedRetry\(agentId, retryGeneration\)/, 'angela N1: the generation travels with it');
  assert.match(body, /workerWake\.settleUnverifiedHold\(agentId\)/);
  // angela R1: a dead-pty write must still release the hold, logged as a failure not a success.
  assert.match(body, /if \(rr\.outcome === 'write-failed'\) \{\s*log\('deliver-failed'/);
  // The human's explicit call: no card, no give-up, for THIS mechanism.
  const unsubmittedSlice = body.slice(body.indexOf("r.outcome === 'unsubmitted'"), body.indexOf("r.outcome === 'unverified'"));
  assert.doesNotMatch(unsubmittedSlice, /askAboutTerminalWedge/, 'no stuck-agent card for an Enter-only retry');
  assert.doesNotMatch(unsubmittedSlice, /'gave-up'/, 'this path never gives up');
});

test('main: the import brings in retryUnsubmittedEnter from the shared module', () => {
  assert.match(code('src/main/index.ts'), /import \{[^}]*retryUnsubmittedEnter[^}]*\} from '\.\.\/shared\/submitVerify'/);
});

test("main: Kelly T1 — the hold is lifted BEFORE the 'write-failed' branch, not after", () => {
  // The existing regexes (above) each prove BOTH lines exist independently — neither catches a
  // reordering, which is exactly the call-site-level version of angela's R1 bug: an early
  // return on 'write-failed' placed ABOVE endUnsubmittedRetry would skip it again, silently,
  // with the rest of the suite green (Kelly's X3/X4 mutants: this swap survived until this pin).
  const main = code('src/main/index.ts');
  const body = main.slice(main.indexOf('function nudgeWorker('), main.indexOf('function runWorkerWakeBeat('));
  const iEnd = body.indexOf('workerWake.endUnsubmittedRetry(agentId, retryGeneration);');
  const iWriteFailed = body.indexOf("if (rr.outcome === 'write-failed')");
  assert.ok(iEnd >= 0 && iWriteFailed >= 0, 'both lines must be present');
  assert.ok(iEnd < iWriteFailed, 'endUnsubmittedRetry must run before the write-failed check, not after');
});

// --------------------------------------------------------------------- the wiring (renderer)

test('renderer: the drain owns the retry the same way, logs per round, never raises a card', () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  assert.match(hive, /markAutomationDraft\(target\.ptyId, next\.id\);\s*const retryGeneration = markRetryingUnsubmitted\(target\.ptyId\);/);
  assert.match(hive, /void retryUnsubmittedEnter\(\{/);
  assert.match(hive, /onRound:\s*\(info\)\s*=>\s*logDelivery\(\{\s*kind: 'deliver-enter-retry'/);
  assert.match(hive, /clearRetryingUnsubmitted\(ptyId, retryGeneration\)/, 'angela N1: the generation travels with it');
  // angela R1: a dead-pty write must still release the hold, logged as a failure not a success.
  assert.match(hive, /if \(rr\.outcome === 'write-failed'\) \{\s*logDelivery\(\{\s*kind: 'deliver-failed'/);
  assert.doesNotMatch(hive, /askAboutTerminalWedge/, 'the renderer never raises a card for this either (it has none to raise anyway)');
});

test("renderer: Kelly T1 — the hold is lifted BEFORE the 'write-failed' branch, not after", () => {
  // Same call-site-level version of angela's R1 bug, on the renderer's own side.
  const hive = code('src/renderer/src/hooks/useHive.ts');
  const iClear = hive.indexOf('clearRetryingUnsubmitted(ptyId, retryGeneration);');
  const iWriteFailed = hive.indexOf("if (rr.outcome === 'write-failed')");
  assert.ok(iClear >= 0 && iWriteFailed >= 0, 'both lines must be present');
  assert.ok(iClear < iWriteFailed, 'clearRetryingUnsubmitted must run before the write-failed check, not after');
});

test('renderer: the hook listener skips the generic settle while a retry owns the pty', () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  assert.match(hive, /SUBMIT_EVIDENCE_EVENTS\.has\(e\.event\) && self\.ptyId && !isRetryingUnsubmitted\(self\.ptyId\)\) \{\s*settleAutomationDraft\(self\.ptyId\);/);
});

test('renderer: terminalPool exports the three retry-hold functions, wired to the entry field', () => {
  const pool = code('src/renderer/src/components/terminalPool.ts');
  assert.match(pool, /export function markRetryingUnsubmitted\(ptyId: string\): number \{[\s\S]{0,100}entry\.retryingUnsubmitted = true;\s*return entry\.retryGeneration;/);
  assert.match(pool, /export function clearRetryingUnsubmitted\(ptyId: string, generation: number\): void \{[\s\S]{0,100}entry\.retryingUnsubmitted = false;/);
  assert.match(pool, /export function isRetryingUnsubmitted\(ptyId: string\): boolean \{\s*return pool\.get\(ptyId\)\?\.retryingUnsubmitted/);
  assert.match(pool, /retryingUnsubmitted: entry\.retryingUnsubmitted/, 'automationStateOf passes the field through');
  assert.match(pool, /retryingUnsubmitted: false,\s*retryGeneration: 0,\s*lineBuf: ''/, 'the entry constructor initializes both');
});

test('renderer: angela N1 — the respawn reset bumps a DEDICATED counter, never the shared `generation` field (t-593h)', () => {
  const pool = code('src/renderer/src/components/terminalPool.ts');
  assert.match(pool, /entry\.retryingUnsubmitted = false;\s*entry\.retryGeneration\+\+;/, 'resetTerminal bumps it');
  assert.doesNotMatch(
    pool.slice(pool.indexOf('export function resetTerminal'), pool.indexOf('export function resetTerminal') + 1500),
    /\bentry\.generation\+\+/,
    'must not also bump the field restartedPromptGate (t-593h) is gated on — that would silently activate a dormant, differently-designed wait as a side effect of this card'
  );
  assert.match(pool, /clearRetryingUnsubmitted\(ptyId: string, generation: number\): void \{\s*const entry = pool\.get\(ptyId\);\s*if \(!entry \|\| entry\.retryGeneration !== generation\) return;/);
});

test('renderer: the per-tick automationPending settle (a SEPARATE, faster-triggering tracker than automationDraft) is also gated — real incident evidence (log.jsonl: the SAME queued message id fully retyped ~22s apart for oscar/stanley/jim) is consistent with this path, not just the hook-listener race', () => {
  const pool = code('src/renderer/src/components/terminalPool.ts');
  assert.match(pool, /if \(!pending && !entry\.retryingUnsubmitted\) \{\s*settleDraftIfScreenTookIt\(entry, box, pending\);/);
});

test('renderer: a respawned process drops the stale retry flag (its own retry, if any, is self-stopping — see stillOurs)', () => {
  const pool = code('src/renderer/src/components/terminalPool.ts');
  // The anchor text is inside a comment, which `code()` strips — use the last (respawn-site)
  // occurrence of the code line right above it instead; it is not unique (Ctrl-U clears the
  // same field earlier in the file) so lastIndexOf, not indexOf, picks the respawn reset.
  const anchor = pool.lastIndexOf('entry.automationBlockedAt = 0;');
  const respawnSlice = pool.slice(anchor, anchor + 300);
  assert.match(respawnSlice, /entry\.retryingUnsubmitted = false;/);
});
