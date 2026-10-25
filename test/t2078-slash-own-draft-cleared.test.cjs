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
 * Policy: when the blocking slash text is recognized as OUR OWN automation draft (an
 * unsubmitted queue item, or an Enter-retry long past its staleness window), clear it with the
 * existing Ctrl-U path (t-591b's clearTerminalDraft) and let the next flush retry -- never
 * counting it toward the give-up. A foreign slash command stays untouched, per t-851.
 *
 * useHive.ts and terminalPool.ts cannot run under node:test (Electron app/window.cth
 * side effects at module load -- see t629c-wiring.test.cjs's header and t2021's for the
 * established exception), so their wiring is pinned as source text, the same pattern t-2021
 * and t-591b already use for this exact pair of files. submitVerify.ts has no such
 * dependency, so its half is a real behavioural test.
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

// ------------------------------------------------------- terminalPool.ts / useHive.ts (pinned)

test('t-2078: terminalPool exports isOwnAutomationDraft, reading the same automationDraft computed state isTerminalAutomationSafe already gates on', () => {
  const pool = code('src/renderer/src/components/terminalPool.ts');
  assert.match(
    pool,
    /export function isOwnAutomationDraft\(ptyId: string \| undefined, now = Date\.now\(\)\): boolean \{[\s\S]{0,160}?return automationStateOf\(entry, now\)\.automationDraft;/,
    'isOwnAutomationDraft must read automationStateOf(...).automationDraft -- the same value isTerminalAutomationSafe uses -- not a private re-derivation that can drift from it'
  );
});

test('t-2078: useHive\'s blocked branch clears and retries OUR OWN stale draft before touching the give-up backoff at all', () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  // Anchored on the exact guard: must check BOTH the reason and that it is recognized as ours,
  // and must run before blockedBackoff.current.blocked(...) is ever called for this attempt --
  // a mutant that moved this after the backoff bump would still count our own text toward the
  // give-up, defeating the whole point.
  const guardRe = /if \(result\?\.reason === SLASH_ON_PROMPT_REASON && target\.ptyId && isOwnAutomationDraft\(target\.ptyId\)\) \{\s*const discarded = clearTerminalDraft\(target\.ptyId\);[\s\S]{0,700}?return \{ sent: false \};\s*\}/;
  assert.match(hive, guardRe, 'the own-draft-cleared branch must call clearTerminalDraft and return early');
  const guardAt = hive.search(guardRe);
  const backoffAt = hive.indexOf('blockedBackoff.current.blocked(blockedKey, now);');
  assert.ok(guardAt >= 0 && backoffAt > guardAt, 'the own-draft clear must come BEFORE the backoff bump, so it is never counted toward the give-up');
  // The import must bring in the real functions, not a locally-shadowed stand-in.
  assert.match(hive, /isOwnAutomationDraft,\s*clearTerminalDraft/);
  assert.match(hive, /SLASH_ON_PROMPT_REASON/);
});

test('t-2078 control: deleting the own-draft guard from the source makes the pin fail (the pin is not vacuous)', () => {
  const hive = code('src/renderer/src/hooks/useHive.ts');
  const mutated = hive.replace(
    /if \(result\?\.reason === SLASH_ON_PROMPT_REASON && target\.ptyId && isOwnAutomationDraft\(target\.ptyId\)\) \{[\s\S]{0,700}?return \{ sent: false \};\s*\}\s*(if \(result\?\.typed\) markAutomationDraft)/,
    '$1'
  );
  assert.notEqual(mutated, hive, 'the replace must actually have matched something to remove');
  assert.doesNotMatch(mutated, /isOwnAutomationDraft\(target\.ptyId\)/);
});
