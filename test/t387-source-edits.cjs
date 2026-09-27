'use strict';
// t-387: the exact source text this card put in CommandCenterPanel.tsx ([before, after] in
// application order), and undo(), for the tests that reconstruct an older panel byte-for-byte
// (t517a, t532). GENERATED FROM the file against its main parent, never retyped.
//
// ONE PAIR, AND IT IS A COMMENT. The engine Select's docstring used to describe the ctx% signal
// as something the god filter required, which reads as enforcement; it never was - isGodEligible
// resolves `godEligible ?? canReceiveInbox`, which says nothing about a context meter, and five of
// the ten god-eligible engines report none. t-387 corrected the claim and declared the fact in the
// preset instead (`reportsContext`), where it cannot drift the way a comment did.
//
// Registered here for the reason t-718's one line is: these harnesses hash the WHOLE reconstructed
// file, so a comment breaks them exactly as much as code, and registering an edit does not weaken
// a pin - it makes "removing this card's edits rebuilds <sha>" true again.
//
// WHY THERE IS NO SECOND PAIR: the visible ctx% notice t-387 adds sits in the ONBOARDING picker
// only. The same notice beside this Select changes what the roster renders, which the FOUR t-559
// stage suites pin, along with t805-panel-stub-coverage (the panel stub must export whatever the
// panel imports). Among those pins are the three OFFICE render hashes t559-s3 holds against
// 6cb0a54 as its evidence that t-559 stage 3 was a pure refactor, plus stage 4's Pro card renders.
// Re-recording pins that carry other cards' claims is a human's call, so it is held;
// t387-reports-context (k) pins the deferral and goes red if the notice appears here.
//
// A NOTE ON ORDER, since several comments in those two harnesses each call themselves "newest":
// they were each newest when written. The truth is the ORDER OF THE CALLS, not the labels. This
// undo runs first because it is the newest edit as of this card.
const CCP_EDITS = [
 [
  "        {/* isGodEligible, NOT canReceiveInbox: this Select PERSISTS godProvider\n            (Apply, below), so it is one of the real god pickers. Receiving mail\n            is necessary but not sufficient to run the floor \u2014 a provider with no\n            ctx% signal cannot be routed against. Same filter as the models\n            dropdown above (modelProvidersForAgent) and the onboarding radios. */}\n",
  "        {/* isGodEligible, NOT canReceiveInbox: this Select PERSISTS godProvider\n            (Apply, below), so it is one of the real god pickers. Receiving mail\n            is necessary but not sufficient to run the floor. Same filter as the\n            models dropdown above (modelProvidersForAgent) and the onboarding\n            radios.\n\n            THE FILTER SAYS NOTHING ABOUT ctx%. Until t-387 this comment ended\n            by describing the ctx% signal as something the filter required, which\n            reads as if it were enforced here; it never was. (The old sentence is\n            paraphrased, not quoted: t387-reports-context (j) forbids the claim as\n            a string, and a verbatim quote would trip it.) Five of the ten\n            eligible engines report no context meter and every one of them is in\n            this list. They stay \u2014 Nicolas' ruling \u2014 and the onboarding\n            picker discloses the missing meter per engine. The same note HERE is\n            deferred: it changes what the roster renders, and that is pinned by the\n            FOUR t-559 stage suites (s1-s4) and by t805-panel-stub-coverage, which\n            requires the panel stub to export whatever this file imports. Among those\n            pins are the three OFFICE render hashes t559-s3 holds against 6cb0a54 as\n            its evidence that stage 3 was a pure refactor, plus stage 4's Pro card\n            renders. Re-recording pins that carry other cards' claims is a human's\n            call, so the notice waits. (The affected SUITES were identified by name;\n            no assertion count is quoted here, because the run that had the notice in\n            place was read through a `tail` and its first failures were cut off.)\n            A COMMENT here, by contrast, costs exactly two file-hash registrations \u2014\n            which is why this block is registered in t387-source-edits.cjs. */}\n",
  false
 ]
];
function undo(s) {
  for (const [before, after] of [...CCP_EDITS].reverse()) {
    const n = s.split(after).length - 1;
    if (n !== 1) {
      throw new Error(
        `t387-source-edits: expected exactly 1 occurrence of this card's text, found ${n}. `
        + 'A 0 means the edit was changed or reverted without updating this module; a 2 means it '
        + 'was duplicated. Never loosen this into a skip: a skip blinds the reconstruction to '
        + 'these bytes permanently, which is the lax direction.'
      );
    }
    s = s.split(after).join(before);
  }
  return s;
}
module.exports = { CCP_EDITS, undo };
