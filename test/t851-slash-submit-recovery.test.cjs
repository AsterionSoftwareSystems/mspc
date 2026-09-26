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
  const t = slashTui({ absorb: 99 });
  let reads = 0;
  t.io.promptBlock = () => (reads++ === 0 ? '' : 'can you check the failing build');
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
    t.io.promptBlock = () => (t.writes.some((w) => w !== '\r') ? box : '');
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
  assert.match(hive, /if \(sent && message\?\.compactUsed !== undefined\) \{\s*\n\s*lastCompactUsed\.current\[a\.id\] = message\.compactUsed;/,
    'the compaction latch must stay behind the delivered check');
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
