'use strict';

/**
 * t-851: A SLASH COMMAND TYPED INTO A TUI ENDS UP SUBMITTED, OR IS KNOWN NOT TO BE.
 *
 * Measured on 0.4.656 (research/munder-difflin/t851-rootcause-stanley.md):
 *   - 123/123 real `/compact` deliveries came out `outcome: 'unverified', enters: 1` — one Enter,
 *     never checked. For god, its 22 unverified deliveries ARE its 22 compactions.
 *   - the first Enter of this same writer fails 20,2 % of the time fleet-wide (897 of 4441) and
 *     30,3 % for god, and for text that IS verified a retried Enter rescues 388 of them.
 *   - so the trigger is not slash-specific; what was slash-specific is that nothing recovered.
 *   - and `unverified` counted as DELIVERED: the message left the queue, the event logged as a
 *     success, and the compaction latch was written for a command that never ran — which then
 *     froze the token count the latch compares, so no later compaction was ever queued.
 *
 * A slash command fires no UserPromptSubmit, so the hook can never be its evidence. The EMPTY
 * input box is: our text left the prompt and nothing replaced it. These tests pin that, the
 * retry, the refusals that must NOT fire an Enter, and the two log fields that make an episode
 * attributable at all.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const src = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const SV = loadTs('src/shared/submitVerify.ts');
const { deliverVerified } = loadTs('src/renderer/src/hooks/queueDelivery.ts');
// The REAL box reader: what the renderer actually passes as promptBlock (useHive ->
// terminalPromptBlock -> promptBlockFromRows). Tests that invent the box string cannot see what it
// does to a WRAPPED payload, which is the shape the live /compact always has.
const TA = loadTs('src/renderer/src/components/terminalAutomation.ts');

const COMPACT = '/compact Keep the current task, recent decisions, open questions, and file paths in play. Drop resolved tangents.';

/**
 * A fake Claude TUI for a SLASH command, on a fake clock.
 *   absorb   how many Enters land as a newline in the box instead of submitting (the measured
 *            failure: the TUI read the text and its Enter as one chunk).
 *   menuAt   from this Enter on, an interactive menu is on screen.
 * No `submitted` at all — shouldVerifySubmit excludes slash commands, so the real caller passes
 * none, and a test that supplied one would not be testing the shipped path.
 */
function slashTui({ absorb = 0, menuAt = Infinity, box = '' } = {}) {
  const t = { now: 0, writes: [], enterAt: [], box, sent: [], menu: false };
  let left = absorb, enters = 0;
  t.io = {
    write(d) {
      t.writes.push(d);
      if (d !== '\r') { t.box += d; return { ok: true }; }
      enters++;
      t.enterAt.push(t.now);
      if (enters >= menuAt) t.menu = true;
      if (!t.box) return { ok: true };
      if (left > 0) { left--; t.box += '\n'; return { ok: true }; }
      t.sent.push(t.box);
      t.box = '';
      return { ok: true };
    },
    sleep(ms) { t.now += ms; return Promise.resolve(); },
    screen: () => (t.menu ? 'pick one\n  Enter to select · Esc to cancel' : 'a plain input prompt'),
    promptBlock: () => t.box.replace(/\n+$/, '')
  };
  return t;
}

// ---------------------------------------------------------------- 1. the box is the evidence

test('1a. the happy path is UNCHANGED in writes and is now reported submitted, not unverified', async () => {
  const t = slashTui();
  const r = await SV.typeAndSubmit(t.io, COMPACT);
  assert.deepEqual(r, { outcome: 'submitted', enters: 1 });
  assert.deepEqual(t.writes, [COMPACT, '\r'], 'one text, one Enter — the wire is untouched');
  assert.deepEqual(t.sent, [COMPACT], 'and the command really was submitted');
});

test('1b. THE BUG: the Enter was absorbed -> the Enter alone is retried and it submits', async () => {
  const t = slashTui({ absorb: 1 });
  const r = await SV.typeAndSubmit(t.io, COMPACT);
  assert.equal(r.outcome, 'submitted');
  assert.equal(r.enters, 2, 'the second Enter is what submitted it');
  assert.deepEqual(t.writes, [COMPACT, '\r', '\r'], 'the text is typed ONCE: never retyped');
  // The absorbed Enter left a newline INSIDE the box, so what finally goes in carries it — that
  // is the real failure's shape (t-591b), not an artefact of the fake: assert it rather than
  // trim it away, because a trimmed assertion would also pass if the text had been retyped.
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0], COMPACT + '\n');
  assert.equal(t.box, '', 'nothing is left sitting on the prompt');
});

test('1c. a command that never submits is reported unsubmitted — NOT unverified, NOT delivered', async () => {
  const t = slashTui({ absorb: 99 });
  const r = await SV.typeAndSubmit(t.io, COMPACT);
  assert.equal(r.outcome, 'unsubmitted', 'the one outcome the caller refuses to acknowledge');
  assert.equal(r.enters, 1 + SV.ENTER_RETRIES);
  assert.equal(t.writes.filter((w) => w === COMPACT).length, 1, 'no stacking');
  assert.deepEqual(t.sent, [], 'and it genuinely never went in');
});

test('1d. an UNREADABLE box is not evidence either way: no blind Enter, reported unverified', async () => {
  const t = slashTui({ absorb: 99 });
  let reads = 0;
  t.io.promptBlock = () => (reads++ === 0 ? '' : null); // readable-empty before the text, then blind
  const r = await SV.typeAndSubmit(t.io, COMPACT);
  assert.equal(r.outcome, 'unverified', 'we cannot prove a submit, and we must not guess');
  assert.deepEqual(t.writes, [COMPACT, '\r'], 'exactly one Enter — never one we cannot justify');
});

test("1e. someone ELSE's text in the box is not proof our command ran, and never gets an Enter", async () => {
  // t-851 C4 (Jim's delta review): this test USED to pin "empty means submitted, different does not".
  // C1 silently took that away — with a box that never shows our text, the run now exits on the
  // no-echo path and never consults the box-based settle check at all. The test stayed green for a
  // NEW reason, which is the worst kind of green. So it echoes first now, and the distinction it is
  // named for is the one it actually measures.
  const t = slashTui({ absorb: 99 });
  const entered = () => t.writes.includes('\r');
  const typed = () => t.writes.some((w) => w !== '\r');
  t.io.promptBlock = () => (!typed() ? '' : entered() ? 'can you check the failing build' : COMPACT);
  const r = await SV.typeAndSubmit(t.io, COMPACT);
  assert.equal(r.outcome, 'unverified', 'a person may have replaced our text: not a submit');
  assert.deepEqual(t.writes, [COMPACT, '\r'], "no retry Enter onto a person's half-typed line");
});

test('1f. THE REAL PAYLOAD WRAPS: a wrapped command is still OURS, and still gets its retry', async () => {
  // The box is not a string we choose — it is what promptBlockFromRows returns, which joins the
  // box's rows with a space and squashes whitespace. A 113-character /compact wraps at any width
  // below 114, and the wrap can fall mid-word: at 80 columns the real payload reads back as
  // "…and file pat hs in play…" (measured with the real function, below). An equality test calls
  // that someone else's text and refuses to retry — losing exactly the payload this card is about.
  const RULE = '\u2500'.repeat(80);
  const rows = (text, cols) => {
    const body = [];
    const line = '\u276f ' + text;
    for (let i = 0; i < line.length; i += cols) body.push(line.slice(i, i + cols));
    return { screen: ['output above', RULE, ...body, RULE, '? for shortcuts'], cursor: 1 + body.length };
  };
  // First: the premise. The real reader must actually disagree with our text, or this test is moot.
  const { screen, cursor } = rows(COMPACT, 80);
  const realBox = TA.promptBlockFromRows(screen, cursor);
  assert.ok(realBox, 'the box must be readable for this to measure anything');
  assert.notEqual(realBox.trim(), COMPACT.trim(), 'PREMISE: a wrapped payload does NOT equal what we typed');
  assert.ok(realBox.includes('file pat hs'), 'PREMISE: the wrap fell mid-word and inserted a space');

  // Now the behaviour: the retry must still fire, and the text must never be retyped.
  const t = slashTui({ absorb: 99 });
  t.io.promptBlock = () => (t.writes.some((w) => w !== '\r') ? realBox : '');
  const r = await SV.typeAndSubmit(t.io, COMPACT);
  assert.equal(r.outcome, 'unsubmitted', 'a wrapped command still on the prompt is NOT a delivery');
  assert.ok(r.enters > 1, `the Enter is retried on the wrapped box (enters=${r.enters})`);
  assert.equal(t.writes.filter((w) => w === COMPACT).length, 1, 'and the text is never retyped');
});

test('1g. a whitespace-only box is empty, recognised AT ONCE — not after burning the verify window', async () => {
  // Every one of these is "the box is empty", and the outcome alone cannot tell them apart: the
  // retry loop re-checks emptiness too, so a version that only ignored whitespace THERE would also
  // report 'submitted' with one Enter — just 1.5 s later, on every compaction, fleet-wide. The
  // clock is the only thing that distinguishes them, so the clock is what this asserts.
  const elapsed = {};
  for (const box of ['', '   ', '\n', ' \n ']) {
    const t = slashTui();
    // The ECHO first (C1): before the Enter the box must show our command, otherwise its emptiness
    // afterwards proves nothing. Only then is `box` the post-submit reading under test.
    const entered = () => t.writes.some((w) => w === '\r');
    t.io.promptBlock = () => (entered() ? box : (t.writes.some((w) => w !== '\r') ? COMPACT : ''));
    const r = await SV.typeAndSubmit(t.io, COMPACT);
    assert.equal(r.outcome, 'submitted', `box=${JSON.stringify(box)} is empty and means submitted`);
    assert.equal(r.enters, 1);
    assert.equal(t.writes.filter((w) => w === '\r').length, 1, 'and no extra Enter fires');
    elapsed[JSON.stringify(box)] = t.now;
  }
  const times = Object.values(elapsed);
  assert.ok(times.every((n) => n === times[0]),
    `a whitespace-only box must settle as fast as an empty one, not a verify window later: ${JSON.stringify(elapsed)}`);
  assert.ok(times[0] < SV.SUBMIT_VERIFY_MS,
    `the submit is seen on the first check, before the ${SV.SUBMIT_VERIFY_MS} ms window elapses (got ${times[0]} ms)`);
});

/**
 * An ASYNCHRONOUS TUI, which is the only kind that can show C1. The box is xterm's buffer: it
 * changes when pty OUTPUT arrives, not when we write. A fake that appends to the box inside write()
 * is a TUI that echoes instantly, and no such fake can see a stall — which is why my first cut of
 * this fix passed its own tests while reporting success for a command that never went in.
 *   drawAfterMs: when the TUI gets round to drawing what we typed.
 */
function asyncTui({ drawAfterMs = 0, submitOnEnter = true } = {}) {
  const t = { now: 0, writes: [], box: '', sent: [], typedAt: null };
  t.io = {
    write(d) {
      t.writes.push(d);
      if (d !== '\r') { t.typedAt = t.now; return { ok: true }; }
      // An Enter submits only what the TUI has actually taken in (i.e. what it has drawn).
      if (submitOnEnter && t.box) { t.sent.push(t.box); t.box = ''; }
      return { ok: true };
    },
    sleep(ms) {
      t.now += ms;
      if (t.typedAt !== null && t.now >= t.typedAt + drawAfterMs) t.box = t.writes.find((w) => w !== '\r') ?? '';
      return Promise.resolve();
    },
    screen: () => 'a plain input prompt',
    promptBlock: () => t.box
  };
  return t;
}

test('1h. C1: the Enter waits for the ECHO, so it cannot be read in the same chunk as the text', async () => {
  // A TUI that draws 300 ms after we type — longer than the 140 ms gap, which is the measured
  // 20-30 % case. Before C1 this reported submitted/enters=1 with NOTHING sent (Jim's probe).
  const t = asyncTui({ drawAfterMs: 300 });
  const r = await SV.typeAndSubmit(t.io, COMPACT);
  assert.equal(r.outcome, 'submitted');
  assert.deepEqual(t.sent, [COMPACT], 'the command actually went in');
  const enterAt = t.now;
  assert.ok(enterAt >= 300, `the Enter waited for the echo (${enterAt} ms), it did not fire at the 140 ms gap`);
});

test('1i. C1: a TUI that NEVER echoes is never reported submitted, and never latches', async () => {
  const t = asyncTui({ drawAfterMs: 10_000 });   // far beyond ECHO_WAIT_MS
  const r = await SV.typeAndSubmit(t.io, COMPACT);
  assert.equal(r.outcome, 'unverified', 'no echo means the box is not evidence, in either direction');
  assert.deepEqual(t.sent, [], 'and nothing was submitted, which is what makes "submitted" a lie here');
  assert.equal(t.writes.filter((w) => w === COMPACT).length, 1, 'still typed once');
  // The whole point of the outcome: with C2 this can never write the compaction latch.
  assert.notEqual(r.outcome, 'submitted');
});

test('1j. C1 costs the happy path nothing: a TUI that echoes at once still sends one Enter', async () => {
  const t = asyncTui({ drawAfterMs: 0 });
  const r = await SV.typeAndSubmit(t.io, COMPACT);
  assert.deepEqual(r, { outcome: 'submitted', enters: 1 });
  assert.ok(t.now <= SV.ENTER_GAP_MS + SV.SUBMIT_POLL_MS,
    `an instant echo must not add a poll cycle beyond the gap (took ${t.now} ms)`);
});

test("1k. the loop's empty-box branch is REACHABLE: the box can empty between the last poll and the guard", async () => {
  // Jim flagged this branch as dead. It is not — but my first attempt to show that FAILED (the
  // mutant survived), because I guessed the read index and flipped the box one read too early,
  // inside the verify window, where `settled` catches it and the guard is never reached. So the
  // index is DERIVED from the constants rather than guessed:
  //   read 1            the pre-check, before the text is typed
  //   read 2            the echo wait (C1)
  //   reads 3 .. 2+N    `settled`, polled N = verifyMs/pollMs + 1 times across the verify window
  //   read 3+N          the retry guard — the first read AFTER that window, with no sleep between
  // In production the gap between those last two reads is real time in which pty output can land,
  // so a command that submitted just barely too late lands exactly here. Without the branch, that
  // success is reported 'unverified', because an empty box does not `include` our text.
  const POLLS = SV.SUBMIT_VERIFY_MS / SV.SUBMIT_POLL_MS + 1;
  const GUARD_READ = 2 + POLLS + 1;
  let reads = 0;
  const t = slashTui({ absorb: 99 });
  t.io.promptBlock = () => {
    reads++;
    if (!t.writes.some((w) => w !== '\r')) return '';   // before the text: the empty prompt
    return reads >= GUARD_READ ? '' : COMPACT;           // ours through the window, empty at the guard
  };
  const r = await SV.typeAndSubmit(t.io, COMPACT);
  assert.equal(reads, GUARD_READ, 'PREMISE: the run must stop exactly at the guard read, or this measures the wrong branch');
  assert.equal(r.outcome, 'submitted', 'a box that emptied late is a submit, not an unknown');
  assert.equal(t.writes.filter((w) => w === '\r').length, 1, 'and no retry Enter fired onto the empty box');
});

test('1l. C1 costs the OTHER two writers nothing: no box, no echo wait, no change at all', async () => {
  // The main-process watchdog (index.ts) and the hidden sessions (hiddenClaude.ts) pass `screen` but
  // NOT `promptBlock` — the main process has no rendered grid to read a box from. So the echo wait,
  // which exists only to make the box trustworthy, must not apply to them: otherwise every nudge on
  // those paths would pay up to ECHO_WAIT_MS before its Enter. Measured on the clock, not argued.
  const noBox = () => {
    const t = { now: 0, writes: [], box: '', hook: false };
    t.io = {
      write(d) { t.writes.push(d); if (d === '\r') t.hook = true; return { ok: true }; },
      sleep(ms) { t.now += ms; return Promise.resolve(); },
      screen: () => 'a plain input prompt',
      submitted: () => t.hook
    };
    return t;
  };
  // A nudge (not a slash) — the only thing those two writers send.
  const a = noBox();
  const ra = await SV.typeAndSubmit(a.io, 'You have new hive inbox message(s).');
  assert.deepEqual(ra, { outcome: 'submitted', enters: 1 });
  assert.equal(a.now, SV.ENTER_GAP_MS, 'exactly the old 140 ms gap: not one poll more');
  // And even a slash on such a caller keeps its old path, because without a box there is nothing to
  // wait for and nothing to verify.
  const b = noBox();
  const { submitted: _none, ...io } = b.io;
  const rb = await SV.typeAndSubmit(io, COMPACT);
  assert.equal(rb.outcome, 'unverified', 'no box, no evidence — unchanged');
  assert.equal(b.now, SV.ENTER_GAP_MS, 'and still no echo wait');
  assert.deepEqual(b.writes, [COMPACT, '\r']);
});

// ---------------------------------------------------------------- 2. unverified != delivered

test('2a. a stuck slash reaches the caller as NOT delivered, so it is neither acknowledged nor latched', async () => {
  const t = slashTui({ absorb: 99 });
  let acknowledged = 0;
  const verdict = await deliverVerified(
    () => SV.typeAndSubmit(t.io, COMPACT),
    () => { acknowledged++; }
  );
  assert.equal(verdict, 'unsubmitted');
  assert.equal(acknowledged, 0, 'a command still on the prompt must not be acknowledged');
});

test('2b. and a real submit IS delivered, so the queue and the latch still advance', async () => {
  const t = slashTui();
  let acknowledged = 0;
  const verdict = await deliverVerified(
    () => SV.typeAndSubmit(t.io, COMPACT),
    () => { acknowledged++; }
  );
  assert.equal(verdict, 'delivered');
  assert.equal(acknowledged, 1);
});

test('2c. the latch is still written ONLY behind `sent`, and `sent` only on a delivered verdict', () => {
  const hive = src('src/renderer/src/hooks/useHive.ts');
  // t-851 C2: the latch used to ride `sent` — i.e. "delivery happened" — and `unverified` counts as
  // delivered. After C1 that is an unreadable box or someone else's text, and a person who replaced
  // our /compact inside the verify window would latch a compaction that never ran. The latch now
  // needs the submit itself, which is the one thing that cannot be true while the command sits there.
  assert.match(hive, /if \(submitted && message\?\.compactUsed !== undefined\) \{\s*\n\s*lastCompactUsed\.current\[a\.id\] = message\.compactUsed;/,
    'the compaction latch must sit behind the SUBMIT, not behind delivery');
  assert.match(hive, /submitted: result\?\.outcome === 'submitted'/, 'and dispatch must report it from the outcome');
  assert.equal(/if \(sent && message\?\.compactUsed/.test(hive), false, 'the old `sent`-gated latch must be gone');
  const qd = src('src/renderer/src/hooks/queueDelivery.ts');
  assert.match(qd, /if \(result\.outcome === 'unsubmitted'\) return 'unsubmitted';/,
    "'unsubmitted' must keep returning before acknowledge() — that is what keeps the latch unwritten");
});

// ---------------------------------------------------------------- 3. retry, guarded and backed off

test('3a. the retry NEVER fires under an interactive menu: the Enter would choose an option', async () => {
  const t = slashTui({ absorb: 99, menuAt: 1 }); // the menu is up right after the first Enter
  const r = await SV.typeAndSubmit(t.io, COMPACT);
  assert.equal(r.outcome, 'blocked');
  assert.equal(r.reason, 'an interactive menu is open (an Enter would choose an option)');
  assert.equal(r.typed, true, 'the text had already gone in, so the caller must own the prompt');
  assert.equal(t.writes.filter((w) => w === '\r').length, 1, 'no second Enter under the menu');
});

test('3b. the verification windows BACK OFF instead of spending both retries in one stall', async () => {
  const t = slashTui({ absorb: 99 });
  await SV.typeAndSubmit(t.io, COMPACT);
  const [first, second, third] = t.enterAt;
  assert.equal(second - first, SV.SUBMIT_VERIFY_MS, 'the first Enter keeps its full verify window');
  assert.equal(third - second, SV.ENTER_RETRY_GAP_MS, 'the first retry keeps the old gap');
  // The window AFTER the last retry is the doubled one; it is the last chance the command has.
  assert.equal(t.now - third, SV.ENTER_RETRY_GAP_MS * 2, 'the last window is twice the first retry gap');
});

test('3c. the text is written exactly once no matter how many Enters it takes', async () => {
  for (const absorb of [0, 1, 2, 99]) {
    const t = slashTui({ absorb });
    await SV.typeAndSubmit(t.io, COMPACT);
    assert.equal(t.writes.filter((w) => w === COMPACT).length, 1, `absorb=${absorb}: typed once`);
  }
});

// ---------------------------------------------------------------- 4. giving up is findable

test('4a. the give-up has its OWN log kind, and the sanitizer lets it through', () => {
  const ev = SV.sanitizeDeliveryLog(
    { kind: 'delivery-gave-up', agentId: 'god', outcome: 'blocked', attempts: 6, reason: 'a slash command is already on the prompt', verb: '/compact' },
    'renderer'
  );
  assert.ok(ev, 'the new kind must survive the IPC allowlist or it never reaches log.jsonl');
  assert.equal(ev.kind, 'delivery-gave-up');
  assert.equal(ev.attempts, 6);
  assert.equal(ev.verb, '/compact');
});

test('4b. the give-up event is NOT behind the reason-changed dedupe that hid whole episodes', () => {
  const hive = src('src/renderer/src/hooks/useHive.ts');
  // The block that logs it must sit OUTSIDE the `lastBlocked[...] !== key || st.gaveUp` guard:
  // deliver-blocked is written only when the reason CHANGES, which is why two of the five
  // ask-terminal-wedge cards have no matching log line at all.
  assert.match(hive, /if \(st\.gaveUp\) \{\s*\n\s*logDelivery\(\{\s*\n\s*kind: 'delivery-gave-up'/,
    'the give-up must be logged by its own `if (st.gaveUp)`');
  // And that `if` must sit OUTSIDE the dedupe block. A delimiter that nests is COUNTED, not
  // matched: take the dedupe guard's body by balancing its braces and assert the give-up is not
  // inside it. (An earlier version of this test compared two indexOf results in an expression
  // that was true for every possible tree — it asserted nothing at all.)
  const open = hive.indexOf('if (lastBlocked[target.id] !== key || st.gaveUp) {');
  assert.ok(open > 0, 'the dedupe guard must still be there — this test is about its scope');
  let depth = 0, end = -1;
  for (let i = hive.indexOf('{', open); i < hive.length; i++) {
    if (hive[i] === '{') depth++;
    else if (hive[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
  }
  assert.ok(end > open, 'the dedupe block must be brace-balanced for this measurement to mean anything');
  const dedupeBody = hive.slice(open, end);
  assert.equal(dedupeBody.includes("'delivery-gave-up'"), false,
    'inside the reason-changed dedupe, a give-up whose reason did not change would leave NO record');
  // There are TWO give-up writers now — the boot chain and the queue drain — and the boot one is
  // EARLIER in the file, so a bare indexOf answers about the wrong one. Anchor the search past the
  // dedupe block, and pin the count so a third writer cannot appear unnoticed.
  const all = hive.match(/kind: 'delivery-gave-up'/g) ?? [];
  assert.equal(all.length, 2, 'exactly two: the boot chain and the queue drain');
  assert.ok(hive.indexOf("kind: 'delivery-gave-up'", end) > end, "the drain's one is logged after that block closes");
});

test('4d. the boot give-up names ITS OWN command, since boxVerb is only set on a blocked outcome', () => {
  const hive = src('src/renderer/src/hooks/useHive.ts');
  // Jim's nit: the boot give-up fires on outcome 'unsubmitted', and boxVerb is only ever set when a
  // refusal names a command that was IN THE WAY. So `r.boxVerb` there could never be anything but
  // undefined. The stuck command is ours, so the verb comes from our own text.
  assert.match(hive, /\.\.\.\(slashVerb\(p\.text\) \? \{ verb: slashVerb\(p\.text\) \} : \{\}\)/);
  assert.equal(/kind: 'delivery-gave-up'[\s\S]{0,400}?\.\.\.\(r\.boxVerb/.test(hive), false,
    'the dead spread must be gone, not left beside the working one');
  assert.equal(SV.slashVerb('/remote-control Michael'), '/remote-control', 'and that is what it yields for the boot prompt');
});

test("4c. the boot /remote-control no longer reports a real wedge as 'unverifiable-slash'", () => {
  const hive = src('src/renderer/src/hooks/useHive.ts');
  // The LOG CALL must be gone, not every mention: the comment explaining the change names the old
  // label on purpose. Asserting the bare string would fail on that comment — and would pass if
  // someone re-added the call while deleting the comment.
  assert.equal(/reason: 'unverifiable-slash'/.test(hive), false,
    'while a success and a wedge both read as unsubmitted that label was honest; now the box tells them apart, so it would hide a wedge');
  assert.match(hive, /reason: 'boot slash still on the prompt after its Enter retries'/);
});

// ---------------------------------------------------------------- 5. which command is in the way

test('5a. a refusal names the command occupying the prompt', async () => {
  const t = slashTui({ box: '/compact Keep the current task' }); // already sitting there
  const r = await SV.typeAndSubmit(t.io, 'You have new hive inbox message(s).');
  assert.equal(r.outcome, 'blocked');
  assert.equal(r.reason, 'a slash command is already on the prompt');
  assert.equal(r.boxVerb, '/compact', 'without this, 19+ measured episodes name no command at all');
  assert.deepEqual(t.writes, [], 'and nothing is typed onto it');
});

test('5b. the verb carries no arguments, no control characters, and is bounded', () => {
  assert.equal(SV.slashVerb('/compact Keep the current task, recent decisions'), '/compact');
  assert.equal(SV.slashVerb('/remote-control Michael'), '/remote-control');
  assert.equal(SV.slashVerb('  /clear'), '/clear', 'leading space is not a different command');
  assert.equal(SV.slashVerb('hello /compact'), '', 'only a LEADING slash is a command');
  assert.equal(SV.slashVerb(''), '');
  assert.equal(SV.slashVerb('/comp\u0007act'), '/compact', 'control characters are stripped');
  assert.equal(SV.slashVerb(`/${'a'.repeat(100)}`).length, 32);
});

test('5c. the sanitizer refuses a verb that is not one, so the field cannot become a text leak', () => {
  const keep = SV.sanitizeDeliveryLog({ kind: 'deliver-blocked', agentId: 'god', verb: '/compact' }, 'renderer');
  assert.equal(keep.verb, '/compact');
  for (const bad of ['not a command', '', 'compact', 42, null, { v: 1 }]) {
    const ev = SV.sanitizeDeliveryLog({ kind: 'deliver-blocked', agentId: 'god', verb: bad }, 'renderer');
    assert.ok(ev, 'a bad verb must not sink the whole event');
    assert.equal(ev.verb, undefined, `verb=${JSON.stringify(bad)} must be dropped`);
  }
  const long = SV.sanitizeDeliveryLog({ kind: 'deliver-blocked', agentId: 'god', verb: `/${'a'.repeat(100)}` }, 'renderer');
  assert.equal(long.verb.length, 32, 'bounded on the way in, not only on the way out');
});

test('5d. the renderer actually passes the verb into the blocked event', () => {
  const hive = src('src/renderer/src/hooks/useHive.ts');
  assert.match(hive, /\.\.\.\(result\?\.boxVerb \? \{ verb: result\.boxVerb \} : \{\}\)/,
    'a field the writer never sends is a field the log never has — this is how `typed` stayed invisible');
  const preload = src('src/preload/index.ts');
  assert.match(preload, /verb\?: string;/, 'and the preload type must let it cross the bridge');
  assert.match(preload, /'delivery-gave-up'/);
});
