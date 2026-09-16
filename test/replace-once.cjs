'use strict';

/**
 * t-660 (generalising t-656): the shared guard for the reconstruction harnesses.
 *
 * Several test files rebuild an OLDER version of a source file by matching whole blocks of the
 * current one BY LITERAL TEXT (t532-card-tail's strip(), t517a-monitor-stat-cards'
 * reconstructPreT517a(), and any future sibling). A String.replace whose literal stops matching is a
 * SILENT NO-OP: it returns the input unchanged and says nothing, so the reconstruction quietly drifts
 * and the only symptom is a sha mismatch at the bottom of the file, pointing nowhere.
 *
 * That is not hypothetical. t-644 edited the Pro InboxScreen call site in CommandCenterPanel.tsx; one
 * of t532's literals stopped matching; the failure named nothing and cost a debugging round.
 *
 * WHY IT IS ONE HELPER AND NOT ONE PER FILE: these harnesses reconstruct THE SAME source file, so
 * they share the literals themselves — t517a's and t532's are the same strings. A single edit to that
 * source can invalidate a literal in both files at once, which makes this a class rather than a set
 * of unrelated bugs, and the guard belongs in one place.
 *
 * THE RULE IT ENFORCES, which the message states when it throws: in these harnesses the NEWEST card's
 * undo() must run BEFORE any step that matches literal text — otherwise the newest edit is still
 * present and the older literal cannot match. The guard subsumes that rule: break the order and the
 * literal simply stops matching, loudly, instead of drifting.
 *
 * Usage:
 *   const { makeReplaceOnce } = require('./replace-once.cjs');
 *   const replaceOnce = makeReplaceOnce('t-517a reconstructPreT517a()');
 *   s = replaceOnce(s, before, after);
 */

/**
 * THE `where` CONTRACT (t-661, when the second consumer arrived): every caller passes a label that
 * names ITS OWN harness, and every caller pins that label in its own teeth test - asserting both that
 * the throw names itself AND that it never names the other consumer. Once two harnesses share one
 * implementation, this argument is the only thing that says who is speaking, and a guard that
 * misattributes is worse than none: on t-660 a mutation gave a textbook 11/11 -> 9/11 that proved
 * nothing, because the throw came from a different module than the one under test. Right number,
 * wrong reason. Neither half of that teeth pair is sufficient alone - collapse both labels onto one
 * value and ONLY the other file notices - so a third consumer adds its label and its half together,
 * in the same card.
 *
 * Build a replaceOnce bound to a harness name (used in the error so the failure says WHERE).
 * The returned function replaces `before` with `after` exactly once, and throws otherwise —
 * naming the literal that moved, and the usual cause.
 *
 * `after` is applied through the FUNCTION form of String.replace, so `$&`, `$'` and `$1` in a
 * replacement are inert rather than expanded as patterns.
 */
function makeReplaceOnce(where) {
  return function replaceOnce(src, before, after) {
    const hits = src.split(before).length - 1;
    if (hits !== 1) {
      throw new Error(
        `${where}: a verbatim literal matched ${hits} times, expected exactly 1. The source it was ` +
          'written against has changed - most often a NEWER card edited this block and its undo() has ' +
          'not run yet (the newest undo must come first). Literal: ' +
          JSON.stringify(String(before).slice(0, 90))
      );
    }
    return src.replace(before, () => after);
  };
}

module.exports = { makeReplaceOnce };
