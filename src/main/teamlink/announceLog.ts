/**
 * t-898 — whether an announce is worth a row in log.jsonl.
 *
 * MEASURED FIRST, on the real log.jsonl (125,074 lines, 241.6 h), because the card's premise did
 * not survive contact with the data and the numbers decide the shape:
 *
 *   `team-candidate` is 59,776 rows = 47.8% of the WHOLE FILE — nearly half the log is this one
 *   event. The beat itself is healthy: 36,223 inter-announce gaps of exactly 30s.
 *
 *   The multiplier is 1.59x, NOT the 2-4x the card assumed, and it does NOT come from joining
 *   membership per interface: 6 of the 7 peers announce from exactly ONE address. What is actually
 *   there is the SAME datagram delivered more than once (same address, same second) — 15,409
 *   seconds carrying 2 rows and 2,162 carrying 4.
 *
 *   And the finding that matters: DEDUP ALONE DOES NOT FIX THE GROWTH. Perfectly deduped still
 *   leaves 37,580 rows (~37% of the file), because one row per peer per 30s is 2,880 rows per day
 *   per peer by construction. Deduplication buys 37% once; the volume is not duplication, it is
 *   recording a healthy, unchanged, periodic heartbeat at all.
 *
 * So the decision is split from the plumbing. `shouldLogAnnounce` answers one question — is this
 * announce NEWS? — and the three policies the measurement leaves open (dedup only / changes only /
 * changes plus a periodic summary) differ in the rule passed in, not in the wiring. That is why
 * this module exists before the policy is chosen.
 *
 * WHAT IS NEVER SUPPRESSED, stated so a future reader does not have to infer it: this module sees
 * only accepted candidate announces. `team-identity-conflict` and `team-spoof-refused` are separate
 * events on separate paths and nothing here can quiet them — a refused or spoofed announce is news
 * every single time.
 *
 * `addr` STAYS in the identity, and that is free rather than a compromise: measured, keying on
 * (team, addr, second) and on (team, second) collapse to the SAME 37,580 rows, because a peer's
 * address is effectively constant. So keeping the "which address do we hear them on" diagnostic
 * (the thing t-888 and t-890 needed) costs no deduplication at all.
 */

/** What identifies an announce for logging purposes. */
import { OFFLINE_AFTER_MS } from './discovery';

export interface AnnounceIdentity {
  team_id: string;
  fingerprint: string;
  addr: string;
}

/**
 * What we remember about a peer between announces. TWO clocks, and they are not interchangeable —
 * collapsing them is the bug this module was first written with:
 *
 *   `writtenAt` answers "have I already said this?"  -> it drives SUPPRESSION.
 *   `seenAt`    answers "were they actually gone?"   -> it drives the RETURN and the SUMMARY.
 *
 * With one clock, a peer announcing every 30s without interruption looked like it "returned" every
 * 90s: the written row kept aging while the heartbeats were correctly suppressed, so the gap from
 * the last WRITTEN row crossed the offline threshold even though the peer never went quiet. The
 * summary row was unreachable for the same reason — every gap long enough to deserve a summary had
 * already been misread as a return.
 */
export interface LoggedAnnounce extends AnnounceIdentity {
  /** When we last WROTE a row for this peer. */
  writtenAt: number;
  /** When we last SAW an announce from it, whether or not a row was written. */
  seenAt: number;
  /** Beats suppressed since the last row. Rides ON the summary row, so a reader can tell "quiet
   *  because nobody is there" from "quiet because we stopped repeating ourselves" — the one thing
   *  the old one-row-per-beat log said implicitly and this must keep saying explicitly. */
  heartbeats: number;
}

/**
 * The policy in force, per god's decision on t-898: news plus one summary row per peer per hour.
 * It lives here rather than at the call site so the rule and the numbers that justify it are read
 * together — the summary interval is what keeps "I saw them at 14:35" derivable to the hour, which
 * is the property that made plain change-only logging too lossy to accept.
 */
export const TEAM_ANNOUNCE_LOG_POLICY: AnnouncePolicy = {
  kind: 'changes-with-summary',
  offlineAfterMs: OFFLINE_AFTER_MS,
  summaryMs: 3_600_000
};

export type AnnouncePolicy =
  /** (A) The card's letter: collapse repeats inside one window, log the rest. */
  | { kind: 'dedup'; windowMs: number }
  /** (B) News only: first sight, a return from offline, or a changed identity/address. */
  | { kind: 'changes'; offlineAfterMs: number }
  /** (C) News, plus one row per peer per `summaryMs` so liveness stays derivable from the log. */
  | { kind: 'changes-with-summary'; offlineAfterMs: number; summaryMs: number };

export type LogReason = 'first-sight' | 'returned' | 'identity-changed' | 'address-changed' | 'window' | 'summary';

export interface LogDecision {
  log: boolean;
  /** Why it is news. Present only when `log` is true — the caller puts it ON the row, so a reader
   *  of log.jsonl can tell "this peer just came back" from "this is the hourly summary". */
  reason?: LogReason;
}

/**
 * The whole decision, pure. `previous` carries both clocks (see {@link LoggedAnnounce}); the caller
 * updates `seenAt` on EVERY accepted announce and `writtenAt` only when this function says to log.
 */
export function shouldLogAnnounce(
  announce: AnnounceIdentity,
  previous: LoggedAnnounce | undefined,
  now: number,
  policy: AnnouncePolicy
): LogDecision {
  if (!previous) return { log: true, reason: 'first-sight' };

  // An identity change is news under EVERY policy, including plain dedup: a pinned team_id whose
  // fingerprint moved is the one thing an operator must never have collapsed into a repeat.
  if (previous.fingerprint !== announce.fingerprint) return { log: true, reason: 'identity-changed' };

  if (policy.kind === 'dedup') {
    if (previous.addr !== announce.addr) return { log: true, reason: 'address-changed' };
    // Dedup is about how often we WRITE, so it reads the written clock.
    return now - previous.writtenAt >= policy.windowMs
      ? { log: true, reason: 'window' }
      : { log: false };
  }

  // A peer that actually went quiet past the offline threshold and came back is news — that gap is
  // what the operator is trying to see when a link flaps. It reads the SEEN clock: a peer we heard
  // from 30s ago did not return, however long ago we last wrote about it.
  if (now - previous.seenAt >= policy.offlineAfterMs) return { log: true, reason: 'returned' };
  if (previous.addr !== announce.addr) return { log: true, reason: 'address-changed' };

  // The periodic summary keeps "I saw them at 14:35" derivable to the hour without the heartbeat
  // volume. It reads the WRITTEN clock, because what it rate-limits is rows, not sightings — and
  // it is reachable now only because the return above no longer fires on a peer that never left.
  if (policy.kind === 'changes-with-summary' && now - previous.writtenAt >= policy.summaryMs) {
    return { log: true, reason: 'summary' };
  }
  return { log: false };
}
