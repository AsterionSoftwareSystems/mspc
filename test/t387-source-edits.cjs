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
// only. Adding it beside this Select is t-880's subject, because it touches FOUR other cards'
// suites (t559-s1..s4) plus the shared panel stub, and that gets reviewed rather than smuggled in
// here. NOT, as an earlier version of this header said, because it forces re-recording render
// hashes that carry another card's claim: measured, with the badge applied and `contextMeterNote`
// taught to the five stub tables, all four t-559 suites are GREEN and NO render hash moves — the
// badge renders nothing when the engine HAS a meter and the pinned fixtures' engine has one. The
// wrong version came from reading a probe's 14 reds as broken pins when the error was
// `contextMeterNote is not a function`, i.e. the renders dying before any hash existed.
// t387-reports-context (k) pins the deferral and goes red if the notice appears here.
//
// A NOTE ON ORDER, since several comments in those two harnesses each call themselves "newest":
// they were each newest when written. The truth is the ORDER OF THE CALLS, not the labels. This
// undo runs first because it is the newest edit as of this card.
const CCP_EDITS = [
 [
  "        {/* isGodEligible, NOT canReceiveInbox: this Select PERSISTS godProvider\n            (Apply, below), so it is one of the real god pickers. Receiving mail\n            is necessary but not sufficient to run the floor \u2014 a provider with no\n            ctx% signal cannot be routed against. Same filter as the models\n            dropdown above (modelProvidersForAgent) and the onboarding radios. */}\n",
  "        {/* isGodEligible, NOT canReceiveInbox: this Select PERSISTS godProvider\n            (Apply, below), so it is one of the real god pickers. Receiving mail\n            is necessary but not sufficient to run the floor. Same filter as the\n            models dropdown above (modelProvidersForAgent) and the onboarding\n            radios.\n\n            THE FILTER SAYS NOTHING ABOUT ctx%. Until t-387 this comment ended\n            by describing the ctx% signal as something the filter required, which\n            reads as if it were enforced here; it never was. (The old sentence is\n            paraphrased, not quoted: t387-reports-context (j) forbids the claim as\n            a string, and a verbatim quote would trip it.) Five of the ten\n            eligible engines report no context meter and every one of them is in\n            this list. They stay \u2014 Nicolas' ruling \u2014 and the onboarding\n            picker discloses the missing meter per engine. The same note HERE is\n            deferred to t-880, where it is the SUBJECT and gets reviewed as such:\n            it touches four other cards' suites, which is not something to smuggle\n            through here.\n\n            WHAT IT COSTS, MEASURED \u2014 an earlier version of this comment guessed, and\n            guessed WRONG. The badge needs `contextMeterNote` taught to five stub\n            tables (test/commandCenterPanelStubs.cjs plus the four private ones in\n            t559-s1/s2/s3/s4), and the registered pair below extended so t532 and\n            t517a reconstruct again: about six one-line edits. **Zero render hashes\n            move.** The badge renders nothing when the engine HAS a meter, and the\n            pinned fixtures' engine has one. What the wrong guess rested on: the first\n            probe showed 14 reds that looked like broken pins and were not \u2014 they were\n            `contextMeterNote is not a function`, the renders dying before any hash was\n            computed. A fixture with a METERLESS engine would move a render, but that\n            is a NEW pin for a new state rather than a re-record of t-559's, and it is\n            probably what t-880 should add, since without it the badge lands\n            unexercised by any render.\n\n            A COMMENT here, by contrast, costs exactly two file-hash registrations \u2014\n            which is why this block is registered in t387-source-edits.cjs. */}\n",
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
