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
  /** True only if `ticket` is newer than anything that has already settled. */
  accepts: (ticket: number) => boolean;
}

export function createMirrorSequence(): MirrorSequence {
  let issued = 0;
  let settled = 0;
  return {
    issue: () => (issued += 1),
    accepts(ticket: number): boolean {
      // `<=`, not `<`: a ticket that already settled must not be able to settle twice.
      if (ticket <= settled) return false;
      settled = ticket;
      return true;
    }
  };
}
