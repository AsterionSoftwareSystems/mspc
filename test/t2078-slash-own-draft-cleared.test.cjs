'use strict';

/**
 * t-2078 (Wise Tissue report, aea884; triage research/munder-difflin/t-2076-78-triage-jim.md;
 * policy decided by god): "NOT ACCEPTING ... a slash command is already on the prompt", given
 * up after 6 blocked attempts (BLOCKED_GIVE_UP_AFTER), opening a permanent ASK ME card -- in
 * their case for the harness's OWN standup `/compact`, typed but never submitted. t-851 made
 * the refusal itself deliberate (never type into or over someone else's command); the gap is
 * that nothing distinguished OUR OWN stale leftover from a human's or another tool's, so the
 * fix behind our own forgotten text gave up exactly the same way it would behind a stranger's.
 *
 * FIRST CUT (975fd7c4e) WAS WRONG -- Jim's review, P1: it checked terminalPool's
 * `automationDraft` flag at the refusal, but that flag is read by the SAME drain function's
 * own OUTER gate (`!isTerminalAutomationSafe`, automationDraft has NO staleness expiry by
 * design) a few lines earlier, which already returns before ever reaching the refusal
 * whenever that flag is true -- dead code, proven by executing terminalAutomationBlock at
 * 0h/1h/48h with automationDraft:true and getting 'draft' every time.
 *
 * SECOND CUT (945e9bd32) WAS ALSO WRONG -- Jim's re-check: `isOwnLeftoverOnPrompt(box, typed)`
 * (the comparison function itself, PASSED) is correct, but comparing against THIS attempt's
 * own `typed` assumed a stuck delivery keeps retrying the SAME queue head verbatim. It does
 * not: a typed-but-unsubmitted item gets marked a draft and held (no further attempts reach
 * the refusal at all, per the first cut's own bug), and a confirmed one gets acknowledged and
 * removed. So by the time the slash refusal fires again, the CURRENT head is usually a
 * DIFFERENT message than whatever is actually stuck in the box -- comparing against `typed`
 * would almost always fail to recognize it.
 *
 * THIS VERSION (Jim's own suggested fix): terminalPool.ts tracks `lastAutomationTyped` per
 * pty -- the text of the LAST message automation genuinely wrote, independent of which queue
 * item is at the head right now. Set once a write actually happens (SubmitResult.typed !==
 * false), deliberately NOT cleared by settle/ack (unlike automationDraft/automationPending,
 * which track whether THIS specific message is still unconfirmed) -- only by a human's own
 * keystroke, a respawn, or us clearing it ourselves (clearTerminalDraft). The SAME
 * isOwnLeftoverOnPrompt function is reused as-is (Jim: "your function is reusable as-is"),
 * now compared against this durable record instead of the current attempt's `typed`.
 *
 * isOwnLeftoverOnPrompt itself (submitVerify.ts) is a pure, dependency-free function -- the
 * SAME pattern automationDraft.ts already uses for exactly this reason ("the DECISIONS are
 * unit-testable straight from node; terminalPool cannot be required in a test ... which is
 * exactly why the decision, not just its wiring, must be reachable on its own") -- so it gets
 * a real, executed test (unchanged from the second cut: the function itself was never wrong).
 * useHive.ts and terminalPool.ts cannot run under node:test (Electron/window.cth/xterm side
 * effects at module load -- see t629c-wiring.test.cjs's header and t2021's for the established
 * exception), so their wiring (the record/read/clear call sites) is pinned as source text.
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

// ------------------------------------------------------------- submitVerify.ts (real behaviour)

test('t-2078: "a slash command is already on the prompt" is exported as SLASH_ON_PROMPT_REASON', async () => {
  const io = { write: async () => ({ ok: true }), sleep: async () => {}, promptBlock: async () => '/leftover-draft' };
  const r = await SV.typeAndSubmit(io, 'a fresh nudge, unrelated to the leftover text');
  assert.equal(r.outcome, 'blocked');
  assert.equal(r.typed, false, 'nothing is typed into or over the existing text');
  assert.equal(r.reason, SV.SLASH_ON_PROMPT_REASON, 'the caller must be able to recognize THIS refusal without re-matching the string');
  assert.equal(SV.SLASH_ON_PROMPT_REASON, 'a slash command is already on the prompt');
});

test("t-2078: SLASH_ON_PROMPT_REASON fires even when OUR OWN payload is also a slash command (box isn't empty yet)", async () => {
  // Before any text is typed, a non-empty box is refused regardless of what we are about to
  // send -- distinct from t-851's "the prompt starts with a slash command that is not ours"
  // check, which only runs AFTER typing, right before the Enter.
  const io = { write: async () => ({ ok: true }), sleep: async () => {}, promptBlock: async () => '/compact already sitting there' };
  const r = await SV.typeAndSubmit(io, '/compact a fresh one');
  assert.equal(r.outcome, 'blocked');
  assert.equal(r.reason, SV.SLASH_ON_PROMPT_REASON);
});

// --------------------------------------- isOwnLeftoverOnPrompt (real, executed -- god's ask)

test('t-2078: isOwnLeftoverOnPrompt recognizes OUR OWN leftover text in the box, even wrapped', () => {
  const typed = '/compact Keep the current task, recent decisions, open questions, and file paths in play.';
  // The box reads back with a wrap-induced space inside a word (promptBlockFromRows squashes
  // whitespace runs), the exact shape a real wrapped /compact comes back as (t-851's own
  // measured example). The comparison must still recognize it as ours.
  const box = '/compact Keep the current task, recent decisions, open questions, and file pat hs in play.';
  assert.equal(SV.isOwnLeftoverOnPrompt(box, typed), true);
});

test('t-2078: isOwnLeftoverOnPrompt does NOT match a different (foreign) command', () => {
  assert.equal(SV.isOwnLeftoverOnPrompt('/remote-control Michael', '/compact Keep the current task...'), false, "a stranger's command must never read as ours");
});

test('t-2078: isOwnLeftoverOnPrompt never matches an empty or unreadable box (fail-safe: never clear on uncertain evidence)', () => {
  assert.equal(SV.isOwnLeftoverOnPrompt('', '/compact Keep the current task...'), false, 'an empty box is not evidence either way');
  assert.equal(SV.isOwnLeftoverOnPrompt(null, '/compact Keep the current task...'), false, 'an unreadable box is not evidence either way');
});

test('t-2078: isOwnLeftoverOnPrompt never matches when nothing has been recorded (empty comparison text)', () => {
  assert.equal(SV.isOwnLeftoverOnPrompt('/anything at all', ''), false, 'an empty `typed`/record is never evidence either way -- the useHive.ts caller passes "" when lastAutomationTyped is undefined');
});

test('t-2078: isOwnLeftoverOnPrompt strips the bracketed-paste wrapper before comparing (the real write path wraps payloads in it)', () => {
  const typed = '\x1b[200~/compact Keep the current task, recent decisions, open questions, and file paths in play.\x1b[201~';
  const box = '/compact Keep the current task, recent decisions, open questions, and file paths in play.';
  assert.equal(SV.isOwnLeftoverOnPrompt(box, typed), true, 'the paste markers are not visible text, so they must not break the match');
});

test("t-2078 P3 (Jim's re-check): squashed EQUALITY, not a bounded-tail \"contains\" check -- a box that merely ENDS with our tail but carries a foreign prefix is never ours", () => {
  // Before P3: draftConsumedByScreen/draftTail only checked whether the box's squashed text
  // CONTAINED our bounded 16-char tail -- so a box holding a stranger's prefix glued in front
  // of (a coincidental match of) our own tail would have wrongly cleared it. The box IS the
  // whole prompt here (not t-896's wider output tail, where "contains" is the right call), so
  // full equality is both available and strictly safer.
  const typed = '/compact end-of-a-very-long-message';
  const foreignPrefixedBox = 'some stranger text /compact end-of-a-very-long-message';
  assert.equal(SV.isOwnLeftoverOnPrompt(foreignPrefixedBox, typed), false, 'a foreign prefix sharing the box with our own tail must never read as ours');
  assert.equal(SV.isOwnLeftoverOnPrompt(typed, typed), true, 'sanity: the SAME text, nothing else, still matches');
});

test("t-2078 P3 (Jim's re-check): the empty-record guard is explicit in isOwnLeftoverOnPrompt itself", () => {
  assert.equal(SV.isOwnLeftoverOnPrompt('/model opus', ''), false);
  assert.equal(SV.isOwnLeftoverOnPrompt('/model opus', '   '), false, 'whitespace-only is the same as empty');
});

test("t-2078 N1 (Kelly's review): without the explicit guard, BOTH empty would match by squashed equality -- pin it directly, not just via a non-empty box", () => {
  // Kelly's hand mutant: removing `if (!stripped.trim()) return false;` survives in the real call
  // site's context (a slash-blocked box is never actually empty), but the guard is a real,
  // standalone property of the function -- without it, '' === '' is true.
  assert.equal(SV.isOwnLeftoverOnPrompt('', ''), false, 'an empty box and an empty record must never read as a match, even though they are trivially "equal"');
});

// -------------------------------------------- terminalPool.ts: lastAutomationTyped (pinned)

test('t-2078 (Jim re-check): terminalPool tracks lastAutomationTyped separately from automationDraft/automationPending -- recordAutomationTyped sets it, lastAutomationTyped reads it', () => {
  const pool = code('src/renderer/src/components/terminalPool.ts');
  assert.match(
    pool,
    /export function recordAutomationTyped\(ptyId: string, text: string\): void \{[\s\S]{0,100}?entry\.lastAutomationTyped = text;/,
    'recordAutomationTyped must set the field on the live pool entry'
  );
  assert.match(
    pool,
    /export function lastAutomationTyped\(ptyId: string \| undefined\): string \| undefined \{[\s\S]{0,120}?return pool\.get\(ptyId\)\?\.lastAutomationTyped;/,
    'lastAutomationTyped must read the SAME field, not a private re-derivation'
  );
});

test('t-2078: lastAutomationTyped is cleared by a genuine human keystroke (term.onData), not by anything automation-side settling', () => {
  const pool = code('src/renderer/src/components/terminalPool.ts');
  assert.match(
    pool,
    /entry\.automationPending = undefined;\s*if \(!isTerminalAutoReply\(data\)\) entry\.lastAutomationTyped = undefined; \/\/ t-2078: the user has the prompt now, forget what we typed/,
    "must sit in term.onData's human-input handler, right where automationDraft/automationPending are already cleared for the same reason -- guarded against xterm's own auto-replies (Jim's P2)"
  );
});

test("t-2078 P2 (Jim's re-check): isTerminalAutoReply recognizes xterm's own replies (focus report, CPR, device attributes) and nothing else", () => {
  assert.equal(TA.isTerminalAutoReply('\x1b[I'), true, 'focus in (DECSET 1004)');
  assert.equal(TA.isTerminalAutoReply('\x1b[O'), true, 'focus out (DECSET 1004)');
  assert.equal(TA.isTerminalAutoReply('\x1b[24;80R'), true, 'cursor position report');
  assert.equal(TA.isTerminalAutoReply('\x1b[?1;2c'), true, 'device attributes (DA)');
  assert.equal(TA.isTerminalAutoReply('\x1b[>0;1;0c'), true, 'device attributes (DA2)');
  assert.equal(TA.isTerminalAutoReply('a'), false, 'a genuine keystroke');
  assert.equal(TA.isTerminalAutoReply('\x1b'), false, 'a bare Escape (the user\'s own) must not be swallowed by this');
  assert.equal(TA.isTerminalAutoReply('\r'), false, 'Enter');
});

test('t-2078: lastAutomationTyped is cleared by a respawn (resetTerminal) -- a new process has a clean prompt', () => {
  const pool = code('src/renderer/src/components/terminalPool.ts');
  assert.match(pool, /entry\.lastAutomationTyped = undefined; \/\/ t-2078: a new process has a clean prompt/);
});

test('t-2078: lastAutomationTyped is cleared by clearTerminalDraft -- we just discarded it ourselves', () => {
  const pool = code('src/renderer/src/components/terminalPool.ts');
  assert.match(pool, /entry\.lastAutomationTyped = undefined; \/\/ t-2078: we just discarded it ourselves/);
});

test('t-2078 control: deleting the human-keystroke clear reopens the gap (the pin is not vacuous)', () => {
  const pool = code('src/renderer/src/components/terminalPool.ts');
  const anchor = "entry.lastAutomationTyped = undefined; // t-2078: the user has the prompt now, forget what we typed";
  const count = pool.split(anchor).length - 1;
  assert.equal(count, 1, 'the exact human-keystroke clear line must appear exactly once in the real source');
  const mutated = pool.replace(anchor, '');
  assert.notEqual(mutated, pool, 'the replace must actually have matched something to remove');
});

// ------------------------------------------------------------------- useHive.ts (thin pins)

test('t-2078 (Jim re-check): useHive records a write ONLY when one genuinely happened (SubmitResult.typed !== false), overwriting on every real write', () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  assert.match(
    hive,
    /if \(target\.ptyId && result && result\.typed !== false\) recordAutomationTyped\(target\.ptyId, typed\);/,
    'a refused-before-typing attempt (SLASH_ON_PROMPT_REASON, typed:false) must never overwrite the record with text that was never actually written'
  );
});

test("t-2078: useHive's blocked branch compares the box against lastAutomationTyped(target.ptyId) -- NOT the current attempt's own `typed`, and NOT the unreachable automationDraft flag", () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  assert.doesNotMatch(
    hive,
    /isOwnAutomationDraft/,
    "the first cut's flag check must be gone entirely -- Jim's review proved it can never be true at this point in the function"
  );
  assert.doesNotMatch(
    hive,
    /isOwnLeftoverOnPrompt\(box, typed\)/,
    "the second cut's comparison against THIS attempt's own typed text must be gone -- Jim's re-check: a stuck delivery does not normally retry the same queue head verbatim"
  );
  const guardRe = /const box = target\.ptyId \? terminalPromptBlock\(target\.ptyId\) : null;\s*const ownLeftover = result\?\.reason === SLASH_ON_PROMPT_REASON && target\.ptyId\s*&& isOwnLeftoverOnPrompt\(box, lastAutomationTyped\(target\.ptyId\) \?\? ''\);\s*if \(ownLeftover\) \{\s*const discarded = clearTerminalDraft\(target\.ptyId!\);[\s\S]{0,750}?return \{ sent: false \};\s*\}/;
  assert.match(hive, guardRe, 'the call must compare against lastAutomationTyped (the durable per-pty record), not `typed`, and on a match call clearTerminalDraft and return early');
  const guardAt = hive.search(guardRe);
  const backoffAt = hive.indexOf('blockedBackoff.current.blocked(blockedKey, now);');
  assert.ok(guardAt >= 0 && backoffAt > guardAt, 'the own-leftover clear must come BEFORE the backoff bump, so it is never counted toward the give-up');
  assert.match(hive, /recordAutomationTyped,\s*\n\s*lastAutomationTyped/, 'the import must bring in both real functions');
});

test('t-2078 control: deleting the own-leftover call from the source makes the pin fail (the pin is not vacuous)', () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  const anchor = 'if (result?.typed) markAutomationDraft';
  const mutated = hive.replace(
    /const box = target\.ptyId \? terminalPromptBlock\(target\.ptyId\) : null;[\s\S]{0,750}?return \{ sent: false \};\s*\}\s*(if \(result\?\.typed\) markAutomationDraft)/,
    '$1'
  );
  assert.notEqual(mutated, hive, 'the replace must actually have matched something to remove');
  assert.ok(hive.includes(anchor), 'sanity: the anchor used to bound the removal must exist in the real source');
  assert.doesNotMatch(mutated, /ownLeftover/);
});

test("t-2078 regression guard: the outer isTerminalAutomationSafe gate (automationDraft, no staleness) must still come BEFORE the blocked-branch's own code, and the blocked branch must not re-check that same flag (Jim's P1: that combination is exactly what made the first cut unreachable)", () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  const gateAt = hive.indexOf('if (!isTerminalAutomationSafe(target.ptyId, now)) return { sent: false };');
  const blockedAt = hive.indexOf("if (verdict === 'blocked') {");
  assert.ok(gateAt >= 0 && blockedAt > gateAt, 'the outer gate runs first, same as before this card');
  assert.doesNotMatch(hive.slice(blockedAt), /isOwnAutomationDraft|automationStateOf\(.*\)\.automationDraft/, 'the blocked branch must never re-derive the SAME flag the outer gate already gated on -- that is precisely the dead-code shape Jim\'s review found');
});
