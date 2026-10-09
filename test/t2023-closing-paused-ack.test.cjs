'use strict';

/**
 * t-2023 — closing time must never wait for an ACK from an agent the HUMAN silenced.
 *
 * MEASURED, not supposed. Three closing times were rejected (hive log, 2026-10-06T01:24,
 * 2026-10-07T04:02, 2026-10-09T00:26) and all three named the same three workers — Pam, Ryan and
 * Toby — while `config.autoDeliveryPausedAgents` held exactly those three ids. A paused agent is
 * never nudged, so god's brief sat unread in its inbox, so its ACK could never arrive. The
 * conclusion check excused only a dead terminal and an archived record, so the pending list stayed
 * non-empty for ever: the app never closed on its own and the human had to force quit, which is
 * precisely the data loss closing time exists to prevent.
 *
 * The flag set is the product's own: `WorkerWakeWatchdog.screenReady` already refuses to nudge on
 * `autoDeliveryPaused || paused || halted`. These tests pin that closing time now agrees with it,
 * at BOTH sites — the roster and the conclusion — and that an exclusion is never silent.
 *
 * The regression test is `the DEADLOCK is gone`: it drives the exact shape of the three logged
 * incidents and would fail on the shipped 0.4.675.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const CT = loadTs('src/main/closingTime.ts');
const ACK = loadTs('src/main/closingAck.ts');
const { ControlRegistry } = loadTs('src/main/control.ts');

/** A floor with the real ControlRegistry, so "paused" means here what it means in the app. */
function floor(t, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-t2023-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sent = [];
  const logged = [];
  const agents = {
    god: { isGod: true, name: 'Michael' },
    'jim-1': { name: 'Jim' },
    'pam-1': { name: 'Pam' },
    'ryan-1': { name: 'Ryan' },
    'toby-1': { name: 'Toby' },
    ...(opts.agents ?? {})
  };
  const hive = {
    root: () => dir,
    registry: () => ({ godId: 'god', agents }),
    send: (m, from) => { sent.push({ ...m, from }); return m; },
    appendLog: (e) => { logged.push(e); }
  };
  const control = new ControlRegistry();
  const availability = { marked: [], mark(id, src) { this.marked.push(`${src}:${id}`); }, clearSource() {} };
  let live = opts.live ?? ['god', 'jim-1', 'pam-1', 'ryan-1', 'toby-1'];
  const concluded = [];
  const ct = new CT.ClosingTimeController(
    hive, () => [...live], () => null, () => concluded.push(Date.now()), control, availability
  );
  // start() arms a 6-minute "taking long" timer and COMPLETE arms the teardown grace; both keep
  // the event loop alive, so a test that leaves one armed makes `node --test` sit for six minutes.
  // cancel() is the module's own cleanup path and clears both.
  t.after(() => { try { ct.cancel(); } catch { /* already closed */ } });
  return {
    ct, control, sent, logged, availability, agents, concluded,
    setLive: (ids) => { live = ids; },
    brief: () => sent.find((m) => m.subject === CT.CLOSING_BRIEF_SUBJECT),
    rejection: () => sent.filter((m) => /conclusion rejected/.test(m.subject)).pop(),
    complete: (from = 'god') => ct.onRouted({ from, subject: 'CLOSING-TIME-COMPLETE' }, ['human']),
    ack: (from) => ct.onRouted({ from, subject: 'CLOSING-TIME-ACK' }, ['god'])
  };
}

// ── the rule itself ─────────────────────────────────────────────────────────

test('ackExcuse names the reason an agent cannot answer, and null when it can', () => {
  assert.equal(ACK.ackExcuse({ live: true }), null);
  assert.equal(ACK.ackExcuse({ live: false }), 'no-terminal');
  assert.equal(ACK.ackExcuse({ live: true, archived: true }), 'archived');
  assert.equal(ACK.ackExcuse({ live: true, autoDeliveryPaused: true }), 'paused');
  assert.equal(ACK.ackExcuse({ live: true, paused: true }), 'paused');
  assert.equal(ACK.ackExcuse({ live: true, halted: true }), 'halted');
  // Precedence keeps the two excuses this module already had ahead of the new ones: a dead
  // terminal is reported as a dead terminal even if the agent was also paused.
  assert.equal(ACK.ackExcuse({ live: false, autoDeliveryPaused: true }), 'no-terminal');
  assert.equal(ACK.ackExcuse({ live: true, archived: true, halted: true }), 'archived');
  // Every excuse can be explained to god.
  for (const why of ['no-terminal', 'archived', 'paused', 'halted']) {
    assert.equal(typeof ACK.ACK_EXCUSE_TEXT[why], 'string');
    assert.ok(ACK.ACK_EXCUSE_TEXT[why].length > 0, why);
  }
});

// ── THE REGRESSION ──────────────────────────────────────────────────────────

test('the DEADLOCK is gone: three paused workers no longer hold the whole shutdown', (t) => {
  const f = floor(t);
  // The exact shape of the three logged incidents: the human paused delivery to three of the
  // four workers (two of them by dismissing a stuck-terminal card, t-951).
  f.control.pauseAutoDelivery('pam-1', true, { reason: 'human', since: 1 });
  f.control.pauseAutoDelivery('ryan-1', true, { reason: 'wedge-dismissed', since: 2 });
  f.control.pauseAutoDelivery('toby-1', true, { reason: 'wedge-dismissed', since: 3 });

  assert.equal(f.ct.start().ok, true);
  f.ack('jim-1');                       // the one worker that CAN answer, does
  f.complete();                         // god concludes

  assert.equal(f.rejection(), undefined, 'no rejection: nobody reachable is missing');
  assert.equal(f.ct.isActive(), true, 'held through the teardown grace, which is the success state');
  // On 0.4.675 this same sequence produced a rejection naming Pam, Ryan and Toby, for ever.
});

test('the roster and the brief only ever name workers that can answer', (t) => {
  const f = floor(t);
  f.control.pauseAutoDelivery('pam-1', true, { reason: 'human', since: 1 });
  f.control.halt('toby-1');
  f.ct.start();

  const body = f.brief().body;
  assert.match(body, /Current workers: Jim \(jim-1\), Ryan \(ryan-1\)/);
  assert.doesNotMatch(body, /Current workers:[^\n]*Pam/, 'a paused worker is not something to wait for');
  assert.doesNotMatch(body, /Current workers:[^\n]*Toby/, 'nor a halted one');
  // Not silent: named, with the reason, and told not to chase them.
  assert.match(body, /NOT WAITED ON[^\n]*Pam \(pam-1\) — PAUSED by the human/);
  assert.match(body, /NOT WAITED ON[^\n]*Toby \(toby-1\) — HALTED by the operator/);
  assert.match(body, /do NOT wait for an ACK from them and do not chase them/);
});

test('an exclusion is written to the hive log, with its reason', (t) => {
  const f = floor(t);
  f.control.pauseAutoDelivery('pam-1', true, { reason: 'human', since: 1 });
  f.ct.start();
  const entry = f.logged.find((e) => e.kind === 'closing-time-ack-excused');
  assert.deepEqual(entry.agents, [{ id: 'pam-1', reason: 'paused' }]);
});

test('a pause that happens MID-protocol cannot deadlock a shutdown already under way', (t) => {
  const f = floor(t);
  assert.equal(f.ct.start().ok, true);
  assert.match(f.brief().body, /Current workers: Jim \(jim-1\), Pam \(pam-1\), Ryan \(ryan-1\), Toby \(toby-1\)/,
    'control: all four are waited on at start');
  f.ack('jim-1');
  f.ack('ryan-1');
  // Now the human pauses one and closes another's tab, mid-shutdown.
  f.control.pauseAutoDelivery('pam-1', true, { reason: 'human', since: 1 });
  f.setLive(['god', 'jim-1', 'ryan-1', 'pam-1']);   // toby's terminal died
  f.complete();
  assert.equal(f.rejection(), undefined, 'both are excused by the SAME rule, asked again now');
  assert.equal(f.ct.isActive(), true);
  const reasons = f.logged.filter((e) => e.kind === 'closing-time-ack-excused').flatMap((e) => e.agents);
  assert.deepEqual(reasons.sort((a, b) => a.id.localeCompare(b.id)),
    [{ id: 'pam-1', reason: 'paused' }, { id: 'toby-1', reason: 'no-terminal' }]);
});

test('a worker that CAN answer is still waited on, and the rejection says whom not to chase', (t) => {
  const f = floor(t);
  f.control.pauseAutoDelivery('pam-1', true, { reason: 'human', since: 1 });
  f.ct.start();
  f.ack('jim-1'); // ryan and toby stay silent, and they are reachable
  f.complete();

  const rej = f.rejection();
  assert.match(rej.body, /missing a CLOSING-TIME-ACK from: Ryan \(ryan-1\), Toby \(toby-1\)/);
  assert.match(rej.body, /NOT waited on, so do not chase these: Pam \(pam-1\) — PAUSED by the human/);
  assert.equal(f.concluded.length, 0, 'the floor is still open: a reachable worker has not reported');
});

test('an agent the human RESUMES mid-protocol goes BACK into the required set', (t) => {
  const f = floor(t);
  f.control.pauseAutoDelivery('pam-1', true, { reason: 'human', since: 1 });
  f.ct.start();
  assert.doesNotMatch(f.brief().body, /Current workers:[^\n]*Pam/, 'control: excused at start');
  f.ack('jim-1'); f.ack('ryan-1'); f.ack('toby-1');
  // The human lets Pam run again before god concludes. It can save its state now, so shipping the
  // shutdown past it would lose exactly what closing time exists to protect.
  f.control.pauseAutoDelivery('pam-1', false);
  f.complete();
  const rej = f.rejection();
  assert.match(rej.body, /missing a CLOSING-TIME-ACK from: Pam \(pam-1\)/, 'back in the required set');
  assert.doesNotMatch(rej.body, /do not chase these: Pam/, 'and no longer listed as excused');
  assert.match(rej.body, /re-send the closing-time instruction/, 'which is how it gets the brief it never got');
  assert.equal(f.concluded.length, 0);
  // And once it reports, the floor closes.
  f.ack('pam-1');
  f.complete();
  assert.equal(f.sent.filter((m) => /conclusion rejected/.test(m.subject)).length, 1, 'no second rejection');
});

// ── the god's own reachability ──────────────────────────────────────────────

test('a PAUSED god refuses closing time outright instead of waiting for a brief it cannot read', (t) => {
  const f = floor(t);
  f.control.pauseAutoDelivery('god', true, { reason: 'human', since: 1 });
  const r = f.ct.start();
  assert.equal(r.ok, false);
  assert.match(r.error, /orchestrator is PAUSED by the human/);
  assert.equal(f.ct.isActive(), false, 'nothing started, so the UI falls back to the hard quit');
  assert.equal(f.brief(), undefined, 'no brief was written to an agent that cannot be reached');
});

test('a HALTED god is refused the same way, and a reachable god still starts', (t) => {
  const halted = floor(t);
  halted.control.halt('god');
  assert.match(halted.ct.start().error, /orchestrator is HALTED by the operator/);
  const ok = floor(t);
  assert.equal(ok.ct.start().ok, true, 'control: an unsilenced god starts normally');
});

// ── what must NOT change ────────────────────────────────────────────────────

test('t-524 still holds for an excluded agent: it is a recipient, and cancel tells it', (t) => {
  const f = floor(t);
  f.control.pauseAutoDelivery('pam-1', true, { reason: 'human', since: 1 });
  f.ct.start();
  // Dropped from the ACK set, NOT from the audience: the broadcast order reached it, so the
  // cancel and the new-shift note must too, or it sits for ever under an order nobody revoked.
  assert.ok(f.ct.readMarker().recipients.includes('pam-1'), 'still a recipient');
  f.sent.length = 0;
  f.ct.cancel();
  const told = f.sent.filter((m) => m.subject === 'CLOSING TIME CANCELLED').map((m) => m.to);
  assert.ok(told.includes('pam-1'), 'the paused agent is told the shutdown is off');
});

test('an excluded agent is not marked "not accepting work" — it was never asked to work', (t) => {
  const f = floor(t);
  f.control.pauseAutoDelivery('pam-1', true, { reason: 'human', since: 1 });
  f.ct.start();
  assert.deepEqual(f.availability.marked.sort(), ['closing-time:jim-1', 'closing-time:ryan-1', 'closing-time:toby-1']);
});

test('with EVERY worker silenced, god is told to conclude immediately', (t) => {
  const f = floor(t);
  for (const id of ['jim-1', 'pam-1', 'ryan-1', 'toby-1']) f.control.pauseAutoDelivery(id, true, { reason: 'human', since: 1 });
  f.ct.start();
  assert.match(f.brief().body, /no workers on the floor right now — do steps 3 and 4 immediately/);
  f.complete();
  assert.equal(f.rejection(), undefined);
  assert.equal(f.ct.isActive(), true);
});

test('COMPLETE is still only honoured from the god, excused workers or not', (t) => {
  const f = floor(t);
  f.control.pauseAutoDelivery('pam-1', true, { reason: 'human', since: 1 });
  f.ct.start();
  f.ack('jim-1'); f.ack('ryan-1'); f.ack('toby-1');
  f.complete('jim-1');
  assert.equal(f.concluded.length, 0, 'a worker cannot close the floor');
  assert.equal(f.sent.filter((m) => /conclusion rejected/.test(m.subject)).length, 0);
});

// ── MUTANTS: a correct rule proves nothing about whether the sites call it ──

test('MUTANT — the ROSTER stops asking: god is told to wait for a paused worker again', (t) => {
  const f = floor(t);
  f.control.pauseAutoDelivery('pam-1', true, { reason: 'human', since: 1 });
  const real = ACK.ackExcuse;
  ACK.ackExcuse = () => null;             // nobody is ever excused
  t.after(() => { ACK.ackExcuse = real; });
  f.ct.start();
  assert.match(f.brief().body, /Current workers:[^\n]*Pam \(pam-1\)/,
    'without the rule the brief orders god to wait for an agent that can never answer');
  assert.equal(f.logged.find((e) => e.kind === 'closing-time-ack-excused'), undefined);
});

test('MUTANT — the CONCLUSION stops asking: the shutdown deadlocks exactly as it did', (t) => {
  const f = floor(t);
  f.ct.start();                          // all four reachable at start
  f.ack('jim-1'); f.ack('ryan-1'); f.ack('toby-1');
  f.control.pauseAutoDelivery('pam-1', true, { reason: 'human', since: 1 });
  const real = ACK.ackExcuse;
  ACK.ackExcuse = () => null;
  t.after(() => { ACK.ackExcuse = real; });
  f.complete();
  assert.match(f.rejection().body, /missing a CLOSING-TIME-ACK from: Pam \(pam-1\)/,
    'this is the 0.4.675 behaviour, reproduced by removing the rule');
  assert.equal(f.concluded.length, 0);
});
