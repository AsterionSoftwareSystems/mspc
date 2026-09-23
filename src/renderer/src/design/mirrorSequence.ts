/**
 * Which answer from a fire-and-forget mirror is allowed to win.
 *
 * Every "write it, and report what actually landed" control in this card has the same race:
 * the value is adopted on screen at once and the write settles later, so two quick edits put
 * two writes in flight and **the one that wins is the one that RESOLVES last, which is not
 * necessarily the one asked for last.**
 *
 * For a theme toggle (t-773 phase 2) the damage is a stale notice. For a text field (phase 3)
 * it is worse, because the loser also carries a VALUE: a slow first write that is refused can
 * re-read, find the pre-edit value, and put it back on screen after a second write has already
 * stored the new one — leaving the screen and the disk disagreeing, with no warning, which is
 * the exact defect this card exists to remove. Angela measured that path in the phase-3 review.
 *
 * EXTRACTED, NOT ABSTRACTED. Phase 3 first declined to share phase 2's code on the grounds that
 * "two uses are not a shape". Angela's correction was right and worth writing down: that rule
 * is about COPY and about domain abstractions, not about a CORRECTNESS guard. A second site
 * with the same race needs the same guard, and re-deriving it per site is how one of them ends
 * up subtly different.
 */
export interface MirrorSequence {
  /** Take a ticket before starting a write. */
  issue: () => number;
  /** True only for the LAST ticket issued, and only once. */
  accepts: (ticket: number) => boolean;
}

export function createMirrorSequence(): MirrorSequence {
  let issued = 0;
  let settled = 0;
  return {
    issue: () => (issued += 1),
    accepts(ticket: number): boolean {
      // R4 (Angela, phase-3 verification round) — GUARD AGAINST WHAT WAS ISSUED, NOT AGAINST
      // WHAT HAS SETTLED. The first version asked "is this newer than the last answer we took?",
      // which silently assumed answers arrive in the order they were asked for. They do not, and
      // she reproduced the hole with these very modules:
      //
      //   A(v1) hangs -> B(v2) is issued -> A is refused and its RE-READ runs before B lands, so
      //   it reads the pre-edit value -> A settles FIRST, and against `settled === 0` it was
      //   ACCEPTED -> the old value is painted back -> B lands `mirrored`, which clears the note
      //   and does not re-assert a value. Screen shows old, disk holds v2, nothing said.
      //
      // "Only the newest answer wins" was the wrong rule; "only the answer to the newest question
      // is wanted at all" is the right one. A superseded ticket is dropped even when it is the
      // first to come back, because the user has already asked a different question.
      //
      // THE COST, stated rather than discovered later: a refusal that has been superseded is now
      // silent. If the newer write then never settles, nothing is reported for either. That is the
      // right trade — reporting v1's failure while the field shows v2 is the confusion this guard
      // exists to prevent — but it is a trade, not a free win.
      if (ticket !== issued || ticket <= settled) return false;
      settled = ticket;
      return true;
    }
  };
}
