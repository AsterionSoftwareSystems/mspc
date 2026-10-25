/**
 * t-2062 S9 — what the startup banner should DO, as a pure decision.
 *
 * Split out of `astralDefaultPreflight` in index.ts (which needs Electron, a hive and a config) so
 * the part with the rules in it executes in a test: when to open the card, when to leave it alone,
 * and — the branch that would otherwise never be exercised — when to CLOSE it because a later
 * start can run ASTRAL again. A banner that never clears is a banner people learn to ignore.
 */
export type BannerAction =
  /** Nothing to say: the default is served, and no card of ours is open. */
  | { kind: 'none' }
  /** First time, or our card is gone from the ledger: write it. */
  | { kind: 'open' }
  /** Our card is already there and still open: refresh its text, never a second card. */
  | { kind: 'update' }
  /** It works now (or the operator asked for another backend): close the card we opened. */
  | { kind: 'close' };

export interface BannerFacts {
  /** The configured mode. Only `astral` — the default — is this card's business. */
  mode: 'git' | 'astral' | 'auto';
  /** Why the default cannot be served, or null when it can. */
  reason: string | null;
  /** The status of OUR card in the ledger, or undefined when there is none. */
  cardStatus: string | undefined;
}

export function bannerAction(f: BannerFacts): BannerAction {
  // An operator who asked for git is not blocked by this, and `auto` has its own logged fallback.
  // Either way a card we opened earlier has stopped being true, so it closes.
  if (f.mode !== 'astral' || f.reason === null) {
    return f.cardStatus !== undefined && f.cardStatus !== 'done' ? { kind: 'close' } : { kind: 'none' };
  }
  if (f.cardStatus === undefined) return { kind: 'open' };
  // A card someone already marked done, for a problem that is back: open it again rather than
  // leaving the floor silent about a condition that stops every spawn.
  return f.cardStatus === 'done' ? { kind: 'open' } : { kind: 'update' };
}
