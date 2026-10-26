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
 * whenever that flag is true. So the guard could only ever be checked once the flag was
 * ALREADY false -- dead code, unreachable in the real flow, proven by running
 * terminalAutomationBlock at 0h/1h/48h with automationDraft:true and getting 'draft' every
 * time (Jim's own executed check).
 *
 * THIS VERSION (Jim's own fix, per god's follow-up: an EXECUTED flow test, not a source pin):
 * `isOwnLeftoverOnPrompt(box, typed)` (submitVerify.ts) is a pure, dependency-free function --
 * the SAME pattern automationDraft.ts already uses for exactly this reason ("the DECISIONS are
 * unit-testable straight from node; terminalPool cannot be required in a test ... which is
 * exactly why the decision, not just its wiring, must be reachable on its own"). It compares
 * the box's ACTUAL, freshly-read content against the text THIS delivery attempt was about to
 * send (`typed`) -- a renderer-tracked flag can desync from the real screen (t-2021's own
 * hypothesis (ii) about a related desync), but a stuck delivery retries the exact same queue
 * head every flush (nothing acknowledges it on 'blocked'), so if the box still holds what THIS
 * attempt was about to type, that is unambiguously our own leftover, not a stranger's. It reuses
 * draftConsumedByScreen/draftTail (t-896)'s whitespace-squashed, bounded-tail comparison
 * against the INPUT BOX specifically (never a wider output tail, on Jim's recommendation) so a
 * transcript echo elsewhere on screen can never pass for this.
 *
 * useHive.ts cannot run under node:test (Electron/window.cth side effects at module load --
 * see t629c-wiring.test.cjs's header and t2021's for the established exception), so only its
 * THIN call site is pinned as source text (one call, with the right two arguments, before the
 * give-up backoff is ever bumped) -- the DECISION itself is executed directly against the real
 * function below.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const ROOT = path.join(__dirname, '..');
const code = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const SV = loadTs('src/shared/submitVerify.ts');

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

test('t-2078: isOwnLeftoverOnPrompt strips the bracketed-paste wrapper before comparing (the real write path wraps payloads in it)', () => {
  const typed = '\x1b[200~/compact Keep the current task, recent decisions, open questions, and file paths in play.\x1b[201~';
  const box = '/compact Keep the current task, recent decisions, open questions, and file paths in play.';
  assert.equal(SV.isOwnLeftoverOnPrompt(box, typed), true, 'the paste markers are not visible text, so they must not break the match');
});

test('t-2078: isOwnLeftoverOnPrompt matches on the tail even when `typed` carries a long preamble (bounded 16-char tail match, same as t-896)', () => {
  const typed = 'A'.repeat(500) + '/compact end-of-a-very-long-message';
  const box = '/compact end-of-a-very-long-message';
  assert.equal(SV.isOwnLeftoverOnPrompt(box, typed), true);
});

// ------------------------------------------------------------------- useHive.ts (thin pin)

test("t-2078: useHive's blocked branch calls isOwnLeftoverOnPrompt(box, typed) with a freshly-read box -- not the renderer-tracked automationDraft flag Jim's review showed is unreachable here", () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  assert.doesNotMatch(
    hive,
    /isOwnAutomationDraft/,
    "the first-cut's flag check must be gone entirely -- Jim's review proved it can never be true at this point in the function, since the outer isTerminalAutomationSafe gate already returns earlier whenever it would be"
  );
  assert.match(hive, /isOwnLeftoverOnPrompt/, 'must call the real, directly-tested decision function, not reimplement it inline');
  const guardRe = /const box = target\.ptyId \? terminalPromptBlock\(target\.ptyId\) : null;\s*const ownLeftover = result\?\.reason === SLASH_ON_PROMPT_REASON && target\.ptyId\s*&& isOwnLeftoverOnPrompt\(box, typed\);\s*if \(ownLeftover\) \{\s*const discarded = clearTerminalDraft\(target\.ptyId!\);[\s\S]{0,400}?return \{ sent: false \};\s*\}/;
  assert.match(hive, guardRe, 'the call must pass the freshly-read box and THIS attempt\'s own `typed` text, and on a match call clearTerminalDraft and return early');
  const guardAt = hive.search(guardRe);
  const backoffAt = hive.indexOf('blockedBackoff.current.blocked(blockedKey, now);');
  assert.ok(guardAt >= 0 && backoffAt > guardAt, 'the own-leftover clear must come BEFORE the backoff bump, so it is never counted toward the give-up');
  assert.match(hive, /isOwnLeftoverOnPrompt,\s*retryUnsubmittedEnter/, 'the import must bring in the real function');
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
