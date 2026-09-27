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
export interface AnnounceIdentity {
  team_id: string;
  fingerprint: string;
  addr: string;
}

/** The last row we actually wrote for this peer. */
export interface LoggedAnnounce extends AnnounceIdentity {
  at: number;
}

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
 * The whole decision, pure. `previous` is the last row WRITTEN for this team_id (not the last
 * announce seen) — that distinction is the module's one subtlety: comparing against the last row
 * written is what makes a suppressed heartbeat stay suppressed instead of re-arming the next one.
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
    return now - previous.at >= policy.windowMs
      ? { log: true, reason: 'window' }
      : { log: false };
  }

  // Both change-based policies: a peer that went quiet past the offline threshold and came back is
  // news, because that gap is exactly what the operator is trying to see when a link flaps.
  if (now - previous.at >= policy.offlineAfterMs) return { log: true, reason: 'returned' };
  if (previous.addr !== announce.addr) return { log: true, reason: 'address-changed' };

  if (policy.kind === 'changes-with-summary' && now - previous.at >= policy.summaryMs) {
    return { log: true, reason: 'summary' };
  }
  return { log: false };
}
